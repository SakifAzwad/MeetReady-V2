# Day 35: Booking details, cancel and no-show, and the APK from CI (Flutter, part 3)

**Result:**

- **Tapping a booking opens its details** (`GET /api/v1/bookings/{id}`): title, date and time on the host's clock
  with the length, the guest's own time when their clock differs ("9:00 AM for Ada, London"), Moved / No-show /
  Booked-through chips, the guest's notes and answers, and the AI brief in its own card labelled "Written by AI
  from Ada's answers".
- **Join Google Meet** opens the Meet app (or the browser); tapping the guest's email opens a new email. Both through
  `url_launcher`, behind a provider the tests replace.
- **Cancel** (with an optional reason, in a dialog that says who gets an email) and **Didn't show up / Undo
  no-show**. Each button shows only when the booking's `actions` flag says so: the server's rules, never the app's.
- **The screen asks again when the answer can change:** on resume, on pull to refresh, after a 409, and by a timer
  at the meeting's start and end (when `cancel` turns off and `markNoShow` turns on).
- **After a change** the server's booking replaces the screen's, and the agenda's weeks are fetched again.
- **The APK is a CI artifact:** a new `apk` job in `mobile.yml`, after the checks, on `main` and on manual runs.
  Release build, arm64, signed with a stable upload key from GitHub secrets, version code = the run number, kept 14
  days. Without the secrets the job fails instead of signing with a throwaway key.
- **Tests:** 20 new Dart tests (37 in all): 2 for the model, 5 for the screen's sentences, 4 for the calls on the
  wire, 9 widget tests for the screen with real Dio and a fake server that applies the server's rules.
- **Checked on the phone** (Samsung, Android 16) with the signed release APK from CI, installed over the laptop's
  release build: sign-in, details, the guest's own time, Join and email, cancel with a reason (agenda and email
  updated), no-show and undo, Cancel disappearing at the start, and cancel while offline. Getting there took one
  Gradle fix for Windows (story 5).

## 1. Decisions

### One notifier per booking, and it owns the changes

`bookingProvider` is an `AsyncNotifierProvider.autoDispose.family<BookingController, Booking, String>`, keyed by
the booking's id:

- `build()` fetches the booking.
- `cancel()` and `setNoShow()` send the change and put the server's answer into `state`. Every write endpoint
  answers with the whole booking AFTER the change, so there's nothing to refetch and nothing to guess.
- On success it invalidates `weekBookingsProvider` (all weeks): the agenda underneath is still alive in the
  navigator's stack, so its tile and the strip's dots update before the host gets back to it.

**Why not a `FutureProvider` and calls from the screen:** a `FutureProvider` can't take a new value, only refetch.
And the screen would then hold "what is this booking now" in two places (the provider and whatever the last call
returned). The notifier keeps it in one class, which the tests drive.

**Why keyed by id alone:** Day 36's notifications will open a booking with nothing but its id. One path now, not a
second one later. The agenda's copy isn't reused as a preview while loading (a spinner for one request).

### No optimistic updates

The button shows a spinner and the screen changes when the server answers.

- **Cancel** emails the guest and can't be undone. Showing "Cancelled" first and taking it back after a 409 ("the
  meeting has started") would tell the host something false, and they may have already closed the app.
- **No-show** is reversible and silent, so it could be optimistic, but one pattern for both is simpler to explain,
  and the request takes a fraction of a second.

### `actions` is the only rule, and the screen asks again when it can change

The server sends `actions: { cancel, markNoShow }`, computed with the same conditions as the SQL that does each
change (`handlers.ts`). The app shows a button only when its flag is true, and never compares times itself. If it
did, the rule would live in two languages and drift.

But a flag is true NOW. A host who opens a meeting at 9:59 and looks at it until 10:01 would still see Cancel.
So the screen fetches again at the two moments the answer can change:

- **A timer at the next boundary:** the start if it's still ahead (cancel turns off), else the end (no-show turns
  on), plus 2 seconds so the server's clock has passed it too. The timer doesn't decide anything; it just asks.
  It's cancelled in `dispose`, and rescheduled each time the booking changes (`ref.listenManual`).
- **On resume** (`AppLifecycleListener`): timers don't run while Android has the app in the background.
- **After a 409 or 404** (`invalidateSelf`): the server just said our copy is out of date.

If all of that misses, the server still refuses: a stale button costs a snackbar, never a wrong change.

### Errors, by `code`

| What came back       | What the screen does                                                     |
| -------------------- | ------------------------------------------------------------------------ |
| `not_changeable` 409 | The server's sentence in a snackbar, then the booking is fetched again   |
| `not_found` 404      | "This booking isn't available." (another host's booking answers 404 too) |
| `offline` / timeout  | "Can't reach MeetReady…" in a snackbar; the screen keeps what it had     |
| `invalid_token` etc. | The auth layer signs out and the router moves to sign-in (Day 34)        |

**Retrying is safe.** If a cancel times out after the server did it, a second cancel answers 200 with the cancelled
booking (Day 33), so "try again" can't email the guest twice. The interceptor's 401 → refresh → retry also stays
safe on a POST: a 401 is decided before the handler runs, so the first attempt changed nothing.

### The cancel dialog

- Says who gets an email ("Ada will get an email", plus "and the other hosts" for a team meeting) before the host
  commits.
- The reason is optional, trimmed, and capped at 500 characters with a counter: the server's limit
  (`cancelBodySchema`). Dart's `String.length` and JavaScript's both count UTF-16 code units, so the counter and
  the server agree on an emoji.
- It answers a record `({String? reason})?`: `null` = kept, `(reason: null)` = cancel without one. A bare
  `String?` couldn't tell those apart.
- The destructive button is red and says what it does ("Cancel meeting"); the other says "Keep it", not "Cancel"
  (a "Cancel" button that doesn't cancel the meeting is a classic trap).

No-show has no dialog: it sends no email and "Undo no-show" is right there, same as the web.

### The guest's own time

`guestLocalTime` (in `booking_text.dart`, unit-tested) adds a line when the guest's clock reads differently:

- "9:00 AM for Ada, London", or "Wed 1:00 AM for Mina, Seoul" when it's another DAY for them, which is exactly when
  a host gets it wrong.
- Nothing when the zones agree, even under two names (Dhaka and Thimphu are both UTC+6).
- Nothing when the guest's zone isn't in the bundled database. `HostClock` falls back to UTC for an unknown name
  (right for the agenda, which must show something); here that would print a confidently wrong time, so the
  screen asks `HostClock.knows(zone)` first and says nothing instead.

### Opening links

`url_launcher` (Flutter's own package) with `LaunchMode.externalApplication`: a Meet link opens the Meet app when
it's installed, else the browser, never a web view inside our app. The manifest declares `https` (VIEW) and
`mailto` (SENDTO) under `<queries>`: since Android 11 an app only sees the other apps it declares an interest in.

The launcher is behind `openLinkProvider`, so a widget test records which links were opened instead of calling a
platform channel that doesn't exist in tests.

### The APK in CI

A second job, `apk`, in `mobile.yml`:

- **`needs: check`:** never an APK from code that fails the analyzer or the tests.
- **Only on `main` and `workflow_dispatch`:** a PR's checks already catch a broken build, and building costs minutes.
  Secrets aren't given to PRs from forks anyway.
- **Release, not debug:** compiled ahead of time (fast on the phone, like what a user would get), and R8 shrinks it.
  The debug build would carry the JIT and the debugger, several times the size, and run slower.
- **arm64 only** (`--target-platform android-arm64`): Sakif's phone and nearly every phone of recent years.
  About a third of the all-architecture APK.
- **`--build-number ${{ github.run_number }}`** becomes the versionCode: each APK is newer than the last (Android
  refuses to install an older one over a newer one), and the number names the run that built it.
- **Java 17 pinned** (`actions/setup-java`, Gradle cache): not whatever the runner image has this month.
- **Uploaded** as `meetready-apk-<run>`, kept 14 days.

### Signing: a stable upload key from secrets

Android installs an update only if it's signed with the SAME key as the installed app. A CI runner makes a fresh
debug key every run, so APK #12 couldn't be installed over APK #11: the host would have to uninstall, which also
wipes the tokens (signed out).

So the app has a real key, made once on Sakif's laptop:

- **Gradle** reads `android/key.properties` (gitignored, as are `*.jks`) and signs release builds with it. Without the
  file, release builds fall back to the debug key, so `flutter run --release` still works on a fresh clone.
- **CI** writes the keystore and `key.properties` from two secrets (`ANDROID_KEYSTORE_BASE64`,
  `ANDROID_KEYSTORE_PASSWORD`; the alias is `upload`, not a secret). If either is missing, the job FAILS: the
  fallback that's right on a laptop would be a silent bug in CI.
- **PKCS12 keystore**: one password for the store and the key (PKCS12 requires that), so two secrets, not four.
- **It's the upload key Play would use later.** With Play App Signing, Google holds the key users' phones see; a
  lost upload key can be reset through Play support. Until then, losing it means one uninstall. Backed up anyway.

Setup (once), on the laptop, in PowerShell:

```powershell
# keytool comes with Android Studio's Java ("flutter doctor -v" shows its folder).
& "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe" -genkeypair -v `
  -keystore "$env:USERPROFILE\meetready-upload.jks" -storetype PKCS12 `
  -keyalg RSA -keysize 2048 -validity 10000 -alias upload
# Letters and digits only for the password: it goes into a .properties file.

# The keystore as one line of base64, on the clipboard:
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$env:USERPROFILE\meetready-upload.jks")) | Set-Clipboard
```

Then on GitHub: the repo → Settings → Secrets and variables → Actions → New repository secret:
`ANDROID_KEYSTORE_BASE64` (paste) and `ANDROID_KEYSTORE_PASSWORD`. And `mobile\android\key.properties` on the
laptop (forward slashes; Java reads backslashes as escapes):

```properties
storeFile=C:/Users/<you>/meetready-upload.jks
storePassword=<password>
keyAlias=upload
keyPassword=<password>
```

## 2. Files

```
mobile/
  lib/features/booking/models.dart            Booking (the summary's fields + details), Answer, Brief, BookingActions
  lib/features/booking/booking_repository.dart GET, POST cancel, PUT/DELETE no-show; every failure an ApiProblem
  lib/features/booking/booking_providers.dart BookingController (AsyncNotifier family), openLinkProvider
  lib/features/booking/booking_text.dart      guestLocalTime, cancelledLine, hostsLine, firstName, lengthOf
  lib/features/booking/booking_screen.dart    the details screen (replaces Day 34's placeholder)
  lib/features/booking/cancel_dialog.dart     "Cancel this meeting?" with the optional reason
  lib/core/color.dart                         parseHexColor (moved from the agenda, now shared)
  lib/core/time.dart                          + HostClock.knows(zone)
  lib/features/agenda/agenda_screen.dart      uses parseHexColor
  pubspec.yaml, pubspec.lock                  + url_launcher 6.3.3
  android/app/build.gradle.kts                release signing from key.properties
  android/gradle.properties                   kotlin.incremental=false (story 5)
  android/app/src/main/AndroidManifest.xml    <queries> for https and mailto
  test/features/booking/                      sample_booking, models, booking_text, booking_repository, booking_screen
.github/workflows/mobile.yml                  + workflow_dispatch, + the apk job
```

## 3. First run on the laptop (written blind)

As on Day 34, nothing here has been compiled before Sakif's first run. What to look at first if something fails:

- **Riverpod 3:** `AsyncNotifierProvider.autoDispose.family<BookingController, Booking, String>(BookingController.new)`
  (arguments through the constructor), `ref.invalidateSelf()`, `ref.listenManual(…, fireImmediately: true)` in
  `initState`, and `ProviderContainer(retry: …)` in the widget test.
- **Dart 3 patterns in collections:** `if (b.meetUrl case final url? when !cancelled) ...[…]`.
- **The widget tests run Dio inside `testWidgets`'s fake time.** The fake adapter answers without real I/O, so it
  should complete in `pumpAndSettle`; if a test hangs there, that's the first suspect.
- **The release build is new.** R8 shrinks release code, and a plugin missing its keep rules fails only there (sign-in,
  secure storage). Build and install the release APK on the laptop BEFORE pushing (steps below).

**How it went:** the one failure was in Gradle, building a plugin's Kotlin on Windows (story 5). Once that was fixed,
the CI run went green (analyze and tests in `check`, then the signed APK), and every check on the phone passed in the
release build.

## 4. Likely interview questions

- **Why does the server send `actions` instead of the app working it out?** One rule, in one place: the same
  conditions as the SQL WHERE that does the change. If the app had its own copy, the two would drift (a new
  status, a grace period) and the app would offer what the server refuses.
- **The flag can go stale while the screen is open. Then what?** The screen asks again at the two moments it can
  change (a timer at start and end), on resume and after a 409. And if all that misses, the server refuses and
  says why: a stale button costs a snackbar, not a wrong change.
- **Why no optimistic update for cancel?** It emails the guest and can't be undone. If the server says 409 after
  the screen already said "Cancelled", the app has lied about something with consequences.
- **The cancel request timed out. Is retrying safe?** Yes, by design: cancelling a cancelled booking answers 200
  with it as it is, and only a real change starts the email job. A POST isn't idempotent by HTTP's definition, so
  the API makes it so.
- **Why an AsyncNotifier and not a FutureProvider?** The write endpoints answer with the new booking; a notifier can
  take that as its state. A FutureProvider can only refetch.
- **Why can't each CI build use its own debug key?** Android only installs an update signed with the same key as
  the installed app. A new key per run means uninstalling (and signing out) for every new APK.
- **Where's the signing key, and what if it leaks or is lost?** In a password-protected PKCS12 file on the laptop
  (backed up) and as a GitHub secret; never in git. Lost: one uninstall today; with Play App Signing, a reset of the
  upload key. Leaked: someone could sign an "update" for phones that sideloaded the APK, which is why it's a secret.
- **Why release and arm64 in CI?** Release is what a user runs (AOT, shrunk); arm64 is every phone that matters
  here, at a third of the size.
- **How do the widget tests avoid the network but still test the HTTP code?** Fake at the edge: the server is a
  function behind Dio's adapter, and it applies the server's rules to a clock the test controls. The repository,
  Dio, the JSON parsing and the notifier all run for real.

## 5. Stories (problems hit and how they were solved)

### 1. The details model can't "extend" the summary

**Problem:** on the server, the details schema is `bookingSummarySchema.extend({...})`: the summary's fields plus a
few more. freezed classes can't extend each other, and the JSON is flat, so nesting a `BookingSummary` inside a
`Booking` would need a hand-written `fromJson`.

**What I did:** repeated the summary's 15 fields in `Booking`, in the same order, with a comment saying why, and
made the model test parse a full response shaped like the server's. If a field is renamed or missed, that test
fails, not the screen.

**Lesson:** when a language can't express "the same as that, plus", repeat it on purpose and put a test where
drift would show.

### 2. A button that's right when the screen opens, wrong a minute later

**Problem:** `actions` makes the server the only judge of "can this be cancelled?". But the answer is true at the
moment of the GET. Open a 10:00 meeting at 9:59, look at it for two minutes, and Cancel is still there; the server
would refuse it.

**What I did:** didn't move the rule into the app. Instead, the screen asks the server again at exactly the two
moments the answer can change: a timer for the start (or, once started, the end), 2 seconds late so the server's
clock is past it too. Plus on resume (timers don't run in the background) and after any 409. A widget test moves
the fake server's clock past the start and checks the screen fetches again and the button goes.

**Lesson:** "the server decides" and "the screen is up to date" are separate problems. Keep the rule on the server
and solve freshness with WHEN to ask, not with a copy of the rule.

### 3. A fallback that's right on the laptop and a bug in CI

**Problem:** Flutter's documented Gradle pattern signs release builds with the debug key when `key.properties` is
missing. That's what a fresh clone needs. In CI it's a trap: a missing secret would quietly produce an APK signed by
the runner's one-off key, which installs fine the first time and refuses every update after.

**What I did:** kept the fallback in Gradle (for laptops) and made CI check for the secrets first and fail with a
message naming them.

**Lesson:** the same fallback can be a convenience in one place and a hidden bug in another (Day 34 story 5 again,
with zones). Decide per environment, and make the strict one fail loudly.

### 4. The guest's time would have been wrong, confidently

**Problem:** the guest's local time uses the same `HostClock`, which falls back to UTC for a zone it doesn't know
(so the agenda still shows something). For a guest line that's the worst outcome: "3:00 AM for Ada" with nothing
to say it's a guess.

**What I did:** `HostClock.knows(zone)`, and the line appears only for a known zone whose clock reads differently
from the host's. Tests cover an unknown zone, two names for the same offset, and a guest for whom it's already the
next day.

**Lesson:** a fallback is a decision about what to show when you don't know. It has to be made per screen: "show
something" for the agenda, "show nothing" for a detail someone will act on.

### 5. The release build failed in a plugin's Kotlin, only on Windows

**Problem:** the first local `flutter build apk --release` stopped after six minutes in
`:url_launcher_android:compileReleaseKotlin`: "Could not close incremental caches in
D:\MeetReady V2\…\build\url_launcher_android\kotlin\…". Nothing in our Dart; `url_launcher` was new today and is the
first plugin with Kotlin sources that this build compiled.

**What I did:** read the path in the error. The build folder is on D:, but the plugin's source lives in the pub cache
on C: (`%LOCALAPPDATA%\Pub\Cache`). Kotlin's incremental compiler stores paths relative to each other in its
caches, and on Windows there is no relative path from one drive to another, so it can't write them. Two ways out:
move the pub cache to D: (every machine would have to know), or turn incremental Kotlin compilation off for the
project. I added `kotlin.incremental=false` to `android/gradle.properties`, with the reason beside it, then
`flutter clean` and built again: it passed. The cost is small: plugins compile once per clean build, and our app
has no Kotlin of its own.

**Lesson:** read the paths in a build error, not just its last line. "Different drives" is a Windows-only failure
that CI on Linux would never show, so it's the laptop's build that has to be tried before pushing, which is why the
steps put the local release build first.

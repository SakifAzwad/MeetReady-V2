# Day 34: The Flutter host app: sign-in and agenda (Flutter, part 2)

**Result:**

- **`mobile/`**: a Flutter app for hosts (Android for now) that signs in with MeetReady's own OAuth server and shows
  the host's bookings, a day at a time, with the week in a strip. It calls the Day 33 API (`/api/v1/me`,
  `/api/v1/bookings`) on production by default; `--dart-define=API_BASE=…` points it at a local server.
- **Sign-in in the system browser** (`flutter_appauth`, a Chrome Custom Tab): PKCE, the explicit endpoints (no
  discovery), and `resource=urn:meetready:api`. The app never shows a password field.
- **The code exchange, refresh and revoke are plain HTTP in Dart** (`OAuthApi`), so every request carries `resource`
  and the tests see each one on the wire.
- **Tokens in `flutter_secure_storage`** (AES-GCM, key wrapped by the Android Keystore), one entry for the whole set,
  kept out of backups.
- **ONE refresh at a time** (`TokenManager`): the server's refresh tokens rotate and work once, so two parallel
  refreshes would sign the host out. The interceptor retries a 401 once, and tells "offline" apart from "signed out".
- **The agenda is on the host's MeetReady clock** (`timeZone` from `/me`), not the phone's, with a note when the two
  differ. One request per week; pull to refresh; refreshed when the app comes back to the foreground.
- **Stack:** Riverpod 3 (providers written by hand), go_router with one auth redirect, dio, freezed +
  json_serializable (models by hand, generated code not committed), Material 3 seeded from the web's navy.
- **Tests:** 17 Dart tests: 6 for token refresh (real Dio and interceptor, fake server), 6 for the week maths, 2 for
  the models, 3 widget tests for the agenda. A new GitHub Actions workflow (`mobile.yml`) runs format, analyze and
  test when `mobile/` changes.
- **Checked on the phone** (Samsung, Android 16) against production: sign-in, agenda, refresh, resume, restart,
  offline, Disconnect, sign-out and another phone timezone. Getting there took two web fixes (stories 7 and 8)
  and one manifest fix (story 9).
- **Not yet:** booking details, cancel, no-show and the APK artifact (Day 35). Tapping a booking opens a placeholder.

## 1. Decisions

### Production by default, a flag for local

`AppConfig.fromEnvironment()` reads `API_BASE` at build time (`--dart-define`), default
`https://meetreadyv2.vercel.app`. A plain `flutter run` then works with no server on the laptop. For local work:
`adb reverse tcp:3000 tcp:3000` makes the phone's `localhost:3000` the laptop's, so the issuer, the redirect rules
and the cookies are exactly the web's. AppAuth refuses plain `http` unless told; `allowInsecure` is true only in a
debug build pointed at `http`.

### The browser does the sign-in, Dart does the tokens

AppAuth opens the authorize page in the system browser, makes the PKCE pair, and checks the redirect's `state`.
Then it stops: `authorize()`, not `authorizeAndExchangeCode()`. The exchange happens in `OAuthApi` because:

- The server needs `resource=urn:meetready:api` on the token and refresh requests too, or it issues a token for no
  API and every call is a 401 (docs/api.md). In Dart that's one line I can see; inside AppAuth's native code it's
  a question.
- Refresh has to be single-flight and testable. Refresh in Dart means the same code path the tests run.

**Why the system browser, not a WebView:** Google refuses sign-in inside WebViews (`disallowed_useragent`), and in
a real browser the app can't read the password or the cookies. RFC 8252 says the same.

**Explicit endpoints, no discovery:** one fewer request at sign-in, and the paths are fixed by Better Auth anyway.

### One refresh at a time

The server rotates refresh tokens with a reuse interval of 0: `r1` gets `a2` + `r2`, and `r1` is then dead. Open
the agenda after an hour and two requests (`/me` and `/bookings`) both get a 401. If each refreshed, the second
would send the dead `r1`, be refused, and sign the host out.

`TokenManager.refresh()` is `_refreshing ??= _refresh().whenComplete(() => _refreshing = null)`: the first caller
starts the refresh, every caller during it gets the same Future. The interceptor also checks whether the token on
the failed request is older than the one held now: if another request already refreshed, it just retries.

Three outcomes, kept apart on purpose:

| Refresh result        | Meaning                           | What happens                                       |
| --------------------- | --------------------------------- | -------------------------------------------------- |
| New tokens            | Normal                            | Saved (rotated), the request retried once          |
| 4xx (`invalid_grant`) | The session is over (Disconnect…) | Storage wiped, `sessionEnded` → the sign-in screen |
| No answer / 5xx       | Offline or the server is down     | Session kept, the screen says "Can't reach…"       |

Tokens are also refreshed 60 seconds BEFORE they expire, so a normal request rarely sees a 401 at all.

### Secure storage, out of backups

`flutter_secure_storage` 11 encrypts with AES-GCM; the AES key is wrapped by an RSA key in the Android Keystore,
which never leaves the phone. The whole set is one JSON entry, so a write can't leave a new access token beside an
old refresh token. `allowBackup="false"` and `data_extraction_rules.xml` keep it out of Google backups and
phone-to-phone transfers: a restored copy couldn't be decrypted on another phone anyway. Version 11 needs Android 7
(minSdk 24).

### Sign-out revokes, but doesn't wait

Sign-out wipes the tokens locally, then sends the refresh token to `/api/auth/oauth2/revoke` without awaiting it.
Offline, the revoke fails quietly and the refresh token dies at its natural expiry; awaiting it would hold the
screen for the whole timeout.

### State and navigation

- **Riverpod 3, providers by hand** (no generator): fewer moving parts to explain, and the generator adds a second
  build step on top of freezed's.
- **`authProvider`** (an `AsyncNotifier`) is the only thing the router watches: loading (reading storage: splash),
  signed in, signed out. It also listens to `TokenManager.sessionEnded`, so a host disconnected on the web lands on
  sign-in from any screen.
- **go_router's `redirect`** is the one place that knows about signing in. A `ValueNotifier` bridges Riverpod to
  go_router's `refreshListenable`.
- **Riverpod's automatic retry is off** (`ProviderScope(retry: …)`): the errors here are "offline" or "signed out",
  where retrying in a loop only drains the battery. Pull to refresh and "Try again" are the retries.

### The host's clock, not the phone's

The web dashboard, the emails and the booking page all use the host's MeetReady timezone. A host in Dhaka on a
trip to London still means "my Monday" at home, so `DateTime.toLocal()` (the phone's zone) is wrong. `HostClock`
uses the `timezone` package (the IANA database, bundled with the app):

- **Day** is a record `({year, month, day})`: equal by value, so it works as a provider argument.
- **`startOf(day)`** builds midnight from the date in the host's zone. It never adds 24 hours to the previous
  midnight: the week the clocks go forward in London is 167 hours, and a test checks it.
- **Weeks start on Monday**, like the web's calendar. One `GET /bookings` per week (the strip's dots need the whole
  week anyway; changing day inside the week needs no request).

### Models by hand, generated code not committed

freezed 4 + json_serializable, written to mirror `src/server/api/schemas.ts` (the server promises a field is
`null`, never missing, so each is `required` and nullable where the schema says so). The `.freezed.dart` and
`.g.dart` files are generated by `build_runner` and ignored by git; CI generates them. `pubspec.lock` IS committed:
an app (unlike a library) pins exact versions, and CI runs `pub get --enforce-lockfile`.

### Not yet: fonts

The web's Bricolage Grotesque and Figtree are in the repo only as woff2 (`@fontsource`), which Flutter can't load.
The app uses the platform font for now; bundling the TTFs is in the backlog.

## 2. Files

```
mobile/
  lib/main.dart                       time zones, ProviderScope (retry off)
  lib/app/{app,router,theme}.dart     MaterialApp.router, the auth redirect, Material 3 navy
  lib/core/config.dart                API_BASE, client id, redirect, resource, scopes, endpoints
  lib/core/providers.dart             configProvider, clockProvider
  lib/core/time.dart                  HostClock, Day
  lib/core/http/api_client.dart       Dio for /api/v1 + AuthInterceptor
  lib/core/http/auth_interceptor.dart Bearer, 401 → refresh once → retry
  lib/core/http/problem.dart          ApiProblem (RFC 9457 code; offline; unexpected)
  lib/features/auth/                  tokens, oauth_api, browser_sign_in, token_manager, auth_controller, sign_in_screen
  lib/features/agenda/                models, agenda_repository, agenda_providers, agenda_screen
  lib/features/booking/booking_screen.dart   placeholder for Day 35
  test/                               support/fake_adapter, core/time, features/auth, features/agenda
  android/app/src/main/res/xml/data_extraction_rules.xml
  analysis_options.yaml, .gitignore, README.md
.github/workflows/mobile.yml          format, analyze, test (only when mobile/ changes)
```

## 3. First run on the laptop (written blind)

Claude's workspace can't download Flutter or pub.dev packages, so this code was written against the exact versions
in `pubspec.lock` but never compiled before Sakif's first `flutter analyze`. The riskiest calls, to check first if
something fails:

- `ProviderScope(retry: …)`, `ref.mounted`, and `weekBookingsProvider.overrideWith((ref, monday) …)` (Riverpod 3).
- `FlutterAppAuthUserCancelledException` (closing the browser counts as "cancelled", not an error).
- `package:material_ui/material_ui.dart` exporting everything `package:flutter/material.dart` did.
- intl's time format uses a narrow no-break space before AM/PM; the widget test matches it with `\s`.

## 4. Likely interview questions

- **Two requests get a 401 at the same time. What happens?** One refresh. The first starts it; the second gets the
  same Future (or, if it arrives after, sees a newer token and just retries). Rotating refresh tokens make this a
  correctness issue, not an optimisation: a second refresh with the old token would sign the user out.
- **How do you tell "signed out" from "offline"?** By who answered. A 4xx from the token endpoint is the server's
  verdict: wipe and sign in. No answer or a 5xx says nothing about the token: keep it, show "Can't reach".
- **Where are the tokens and why there?** Secure storage: encrypted with a key in the Android Keystore. Not
  SharedPreferences (plain text on a rooted phone, in backups). Excluded from backups.
- **Why no client secret?** Anyone can unpack an APK. PKCE proves the app that exchanges the code is the one that
  started the sign-in.
- **Why the system browser?** Google blocks WebView sign-in, and the app shouldn't be able to read the password.
- **Why Riverpod and not setState/Provider?** Async state with dependencies (auth → me → clock → week), caching per
  week, and overrides for tests (the widget test replaces three providers and needs no network).
- **What does `redirect` buy you?** One rule for every route. Screens never navigate to sign-in themselves; when the
  auth state changes, the router re-runs the rule wherever the user is.
- **Why is the week 167 hours?** DST. Each day's start is computed from the date in the host's zone, never by
  adding 24 hours.
- **Why generate code and not commit it?** The source of truth is the model class; generated files in git cause
  merge noise and can drift. CI regenerates them, and `--enforce-lockfile` keeps the generator's version fixed.

## 5. Stories (problems hit and how they were solved)

### 1. The first build failed before any of my code ran

**Problem:** Sakif's first `flutter run` after adding `flutter_appauth` failed in Gradle: the manifest merger
couldn't find `appAuthRedirectScheme`. AppAuth's own manifest declares the activity that receives the browser's
redirect, with a placeholder for the scheme that the app has to fill.

**What I did:** added `manifestPlaceholders["appAuthRedirectScheme"] = "io.github.sakifazwad.meetready"` to
`defaultConfig`. It's the same string as the `applicationId` and the server's registered redirect (migration 0017),
so all three agree.

**Lesson:** a plugin's native half has setup of its own, and it shows up as a build error, not a Dart one. The
redirect scheme now lives in three places (Gradle, `AppConfig`, the migration); the doc says so, and a mismatch
fails at sign-in with "redirect_uri mismatch", not silently.

### 2. Material isn't in the SDK any more

**Problem:** every Flutter tutorial starts with `import 'package:flutter/material.dart'`. Sakif's `pubspec.yaml` from
`flutter create` on Flutter 3.50 has `material_ui` as a dependency: Material moved out of the framework into its
own package (since 3.47).

**What I did:** asked for `pubspec.lock` and the Gradle files before writing a line, and coded against those
versions: `package:material_ui/material_ui.dart`, freezed 4 (`abstract class … with _$X`), Riverpod 3 (no
`StateProvider` outside `legacy.dart`), flutter_secure_storage 11 (minSdk 24).

**Lesson:** for code I can't compile, the lock file is the spec. Memory of an API is a guess; the versions on his
laptop are a fact.

### 3. Offline must not look like signed out

**Problem:** the obvious interceptor passes on the ORIGINAL 401 when the refresh fails. With no network, that 401's
body says `invalid_token`, the screen reads `endsSession` and offers "Sign in again", to a host who is only on a
train. I caught this while writing the offline test, tracing which error reaches the screen.

**What I did:** when the refresh throws, the interceptor passes on the REFRESH's error instead (no response → the
`offline` problem), and TokenManager keeps the session. Test 5 in `token_refresh_test.dart` pins both: the error has
no response, and the refresh token is still stored.

**Lesson:** the same symptom (a 401) has different causes, and the right user action depends on the cause. Write the
test for the sad path you'd hit on a train, not just the one the server sends.

### 4. Testing code I can't run

**Problem:** the refresh logic is the part most likely to be wrong and least likely to show up in a quick manual
try (it needs an expired token, two requests at once, and the network dropping at the right moment).

**What I did:** made the network the only fake. `FakeAdapter` replaces Dio's socket; Dio, the interceptor,
TokenManager and OAuthApi all run for real. The fake token endpoint waits 20 ms, so two 401s really do overlap the
refresh. Six tests: two together → one refresh; expiring → refreshed first; refused → wiped; still 401 → no loop;
offline → kept; sign-out → revoked.

**Lesson:** fake at the edge, not in the middle. A mocked TokenManager would have tested the mock.

### 5. Dhaka was UTC in the tests, and nothing said so

**Problem:** the first `flutter test` on the laptop: 15 passed, 2 failed. Both were Dhaka tests, and both got
answers that were exactly UTC's (30 Nov instead of 1 Dec; midnight at 00:00Z instead of 18:00Z the day before). The
London test in the same file passed, so the zone data and the maths were fine.

**What I did:** the difference was WHEN each clock was made. London's `HostClock` is built inside its test. Dhaka's
is built in the `group` body, and Dart runs group bodies while it collects the tests, before any `setUpAll`. So
Dhaka was looked up before `initTimeZones()` had loaded the database, `getLocation` threw, and my fallback ("unknown
zone → UTC") quietly turned it into UTC. Two fixes:

- The test loads the zones at the top of `main()`, before anything is declared.
- `HostClock` now tells two cases apart: an empty database is a bug and throws ("call initTimeZones() first"); only
  a name missing from a loaded database falls back to UTC.

**Lesson:** a fallback meant for bad data also swallows bugs, unless it checks which case it's in. Here, being
wrong quietly would have put every meeting six hours off for a host, with no error anywhere. And in a test file,
code in a `group` body runs at declaration time, not test time.

### 6. `ref.refresh` wants its result used

**Problem:** the analyzer warned `unused_result` on `await ref.refresh(provider.future)` in pull to refresh.
Riverpod marks `refresh` with `@useResult`, because it's meant for "refetch and give me the value".

**What I did:** `ref.invalidate(provider)` then `await ref.read(provider.future)`: the same refetch, and the spinner
still stops when the new week arrives. Riverpod's docs suggest this pair when you don't need the value.

**Lesson:** an analyzer warning on a library call is often the library's author telling you which method you meant.

### 7. Stuck on "Connecting…" on the phone

**Problem:** the first real sign-in on Sakif's phone stopped on the consent page: Allow was tapped, the button said
"Connecting…", and nothing else happened. The E2E test had passed, because it reads the code from the consent
answer and never follows the redirect (Day 33 story 2).

**What I did:** traced what the page does after Allow. The consent page sends the answer with `fetch`, and Better
Auth's client then sets `window.location.href` to the redirect: here the app's address,
`io.github.sakifazwad.meetready:/oauth/callback?code=…`. Chrome on Android only hands a page over to another app
when the navigation comes from a tap; a script that runs after a network request has no tap behind it any more, so
Chrome drops the navigation without a word. For an assistant (an https redirect) that's fine, which is why the
MCP flow never showed it. The fix is on the web side: when the redirect isn't http(s), the consent page also shows
**Open the MeetReady app**, a plain link to the same address. Tapping it is a fresh tap, so Chrome opens the app,
and AppAuth gets the code. The E2E now checks the link and its address.

**Lesson:** an end-to-end test that stops one step short of the real hand-off can't catch a failure in that
hand-off. Browsers treat "a person did this" and "a script did this" differently for anything that leaves the
page (popups, other apps, downloads): when the last step crosses that line, give the person something to tap.

### 8. CI failed at 8 AM: the third clock-dependent test

**Problem:** the push after Day 34 went red in `e2e`, in a test Day 34 didn't touch: round-robin expected a
9:00 AM time and the first one shown was 9:30. CI ran at 8:05 in Dhaka.

**What I did:** reproduced it first, on the same morning (same error, same line), then read the helper.
`openRoomyDay(first, 24)` takes the first day with at least 24 free times. A full day for this team is 28
(anyone free 9 AM–11 PM, every half hour). At 8:05, the hour's minimum notice makes 9:00 too soon, but today still
has 27 times, so the helper picked today, and the "Sakif only" check for 9:00 failed. It fails every weekday
between 8 and 10 AM Dhaka. The fix asks for 28: a whole day, which today can never be once the first time is
gone. Three runs in a row pass at the failing time.

**Lesson:** "roomy enough" is not "whole". A test that checks the FIRST time of a day must pick a day nobody has
started yet, and the minimum it asks for should come from the hours it asserts, with the arithmetic written
next to it. Third story of this kind (Day 31 story 5, Day 33 story 1): before trusting a date-picking helper,
ask what it picks at the worst hour.

### 9. Back on the sign-in screen, with nothing to go on

**Problem:** with the consent page fixed, signing in on the phone opened the browser, flashed MeetReady, came back
to the app, and showed the sign-in screen again: no error, no message. The app logged nothing, so there was
nothing to read.

**What I did:** didn't guess. First I added one debug-only log line per step (`DebugLog` on both Dio clients,
plus `[auth]` lines in sign-in and TokenManager: method, path, status, problem `code`, and why a session ended;
never tokens, headers or bodies). The next run showed:

```
W/AppAuth: No stored state - unable to handle response
I/flutter: [auth] browser closed without signing in
```

So the server had sent the code, and AppAuth threw it away. Flutter's current template puts
`android:taskAffinity=""` on `MainActivity` (it keeps the app's screens in a task of their own). AppAuth starts the
sign-in inside that task, but the browser's redirect lands in the app's DEFAULT task, where a fresh copy of
AppAuth's activity has none of the saved request (state, PKCE verifier), so it reports "cancelled". Removing
`android:taskAffinity=""` puts both in the same task. Sign-in worked, and all nine checks on the phone passed
(agenda, refresh, resume, restart, offline, Disconnect, sign-out, another timezone, the booking tap).

**Lesson:** when a failure has no message, the first fix is to make it say something. Ten lines of logging found in
one run what an hour of guessing wouldn't have. And a template default can collide with a library's assumptions:
the log named the library, the library's message named the missing state, and the manifest explained why.

### 10. The Mobile workflow failed on formatting

**Problem:** after the last push, `Mobile / check` went red at `dart format --set-exit-if-changed`: 8 files
"changed". Seven were the files from the logging and analyzer fixes, committed without running `dart format`.
The eighth was `models.g.dart`, which isn't even in git.

**What I did:** two causes, two fixes.

- **Generated code was being format-checked.** CI ran `build_runner` first, then checked formatting over `lib/`,
  generated files included. The generator lays out its output its own way, not at our page width of 100. The format
  step now runs BEFORE `build_runner`, so it checks only files we write.
- **Nothing formatted Dart before a commit.** The web side has had that since Day 1: Husky runs lint-staged,
  which runs Prettier on staged files. Now lint-staged also runs `dart format` on staged `mobile/**/*.dart`, so an
  unformatted Dart file can't be committed (it needs `dart` on the PATH, which Flutter puts there).

**Lesson:** check only what you own (generated code is the generator's business), and put a rule where it can't be
forgotten: in the commit hook, not in a list of steps someone runs by hand.

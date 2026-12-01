# Day 36: Push notifications (Flutter, part 4)

**Result:**

- **A booking reaches the host's phone in seconds:** "New booking: Intro call" / "Ada Lovelace, Tue 1 Dec, 3:00 PM",
  on the host's own clock. Moves and cancellations too. Tapping it opens that booking (Day 35's screen).
- **The full path, end to end:** a guest books → the booking's job (Inngest) runs a `push` step beside the emails →
  Firebase Cloud Messaging (HTTP v1, plain `fetch`, no SDK) → Android shows it → a tap opens `/bookings/{id}`.
- **Only what a lock screen should show:** the meeting type, the guest's name and the time. Never notes, answers or
  a cancellation reason: those stay behind the app's sign-in.
- **Not to the host who made the change:** cancelling on your phone doesn't buzz it (the same rule as the emails,
  `hostIsTold`). Team meetings: every other host's phones, each on their own clock.
- **Phones are a REST resource:** `PUT /api/v1/devices/{installId}` with `{ fid }` registers (idempotent, also
  if Firebase changes the phone's installation ID), `DELETE` at sign-out. Table `push_devices` (migration 0018). Disconnect on the
  dashboard deletes the app's phones in the same transaction.
- **The app asks when the host chooses:** a card on the agenda ("Get a notification when someone books, moves or
  cancels") with **Turn on** / **Not now**; once refused, it says where in Settings. While the app is open, a
  notification becomes a snackbar with **View** and the agenda refreshes.
- **Words updated with the data:** the privacy page, Firebase in the subprocessors, the consent page's sentence about
  where the app's data goes, the landing page (the phone app moved from "Coming" to the host features, plus an FAQ).
- **Tests:** 24 new server unit tests (FCM client 8, devices 6, push text 3, job 7) + 4 API tests; the app's E2E
  test now registers a phone, books, checks the fake FCM got the notification without the notes, checks the host's
  own cancel sent nothing, and that Disconnect deleted the phone. Flutter: 16 new tests (53 in all).
- **Checked on the phone** (Samsung, Android 16) against production: the permission card, a notification for a
  guest's booking with the app closed, a tap opening that booking, the snackbar with the app open, no notification
  for the host's own cancel, and the device row gone after sign-out and back after sign-in. Getting there took six
  fixes after the first run (stories 6–11): two tests, the move to Firebase Installation IDs, CI's Java, and the
  service account's role.

## 1. Decisions

### FCM over plain `fetch`, signed with Node's own crypto

Two HTTP calls: swap a service-account JWT for an access token at Google, then `POST
/v1/projects/{project}/messages:send`. `firebase-admin` would do it in one line, but it's a large package (gRPC,
Firestore, Auth…) for two calls, on serverless functions where size is cold-start time. And Google Calendar (Day 15)
already set the pattern: plain `fetch`, a fake server in E2E. The JWT is RS256, signed with `node:crypto`
(`createSign("RSA-SHA256")`): no JWT library either. A test verifies it with the key's PUBLIC half, independently.

The access token is cached until 5 minutes before its hour is up. A 401 drops the cache and tries once more (a
revoked token, a clock skew). Failures are sorted by what to do next:

| FCM answers                               | Meaning                                    | What happens                          |
| ----------------------------------------- | ------------------------------------------ | ------------------------------------- |
| 200                                       | Sent                                       | Counted                               |
| `UNREGISTERED`, `SENDER_ID_MISMATCH`, 404 | The app was uninstalled (or wrong project) | The device row is deleted             |
| 429, 5xx, no answer                       | Busy or unreachable                        | The step throws, Inngest retries      |
| Anything else (`INVALID_ARGUMENT`, 403…)  | Our request is wrong                       | Reported (the code only), not retried |

### The push step: beside the emails, never twice on screen

`booking-changed` runs four branches side by side: the guest's email, the host side (brief, then emails), webhooks,
and now `push`. A slow FCM holds up nothing else. The step:

- reads the booking and skips it if a newer change overtook it (`sequence`), like the emails;
- picks the hosts with `hostIsTold`: every host of the meeting except the one who made the change by hand;
- sends to every phone of those hosts, each on its owner's timezone;
- deletes the rows FCM calls `UNREGISTERED`, reports refusals, and throws only after every phone got its try.

**FCM has no idempotency key.** A retried step (Inngest re-runs it after a failure) sends again to phones that
already got it. So every notification carries an Android **tag**, `booking-{id}-{sequence}`: a second notification
with the same tag REPLACES the first on the phone. The host sees one. A different change of the same booking has a
different tag, so "New booking" and a later "Cancelled" both show.

**Inngest stores step results**, so the step returns counts only (`{ sent, forgotten, rejected }`), never names or
tokens (the Day 17 rule).

### Phones as a REST resource keyed by an install id

- The app makes a random UUID once per install and keeps it in secure storage. `PUT /devices/{installId}` is
  idempotent: registering at every launch is safe, and repairs anything the server lost.
- The FID goes in the body, never in a URL. URLs are logged (Vercel), and the FID is a long-lived address
  for the phone.
- `bookings:read` scope: being told about bookings is reading them.
- `DELETE` answers `204` whether or not the row was there, and only ever deletes the caller's own row: another
  account's install id changes nothing and reveals nothing.

### A phone belongs to whoever signed in on it last

`fid` is UNIQUE. Registering a FID that's already in the table deletes the other row first, in the same
transaction. Why it matters: Ada signs out while offline (her row can't be deleted), then Grace signs in on the same
phone. With a plain `(user, install)` key, Ada's row would still point at that phone, and Ada's guests' names would
appear on Grace's lock screen. With the FID unique, Grace's registration takes the phone, and Ada's row goes.

Sign-out also unregisters the phone at FCM (`unregister()`). Even if the DELETE didn't reach the server, the old
token now reaches nothing, FCM answers `UNREGISTERED` at the next send, and the server drops the row.

### Disconnect stops notifications at once

`disconnectAssistant` deletes the app's devices in the same transaction as the consent and the refresh tokens. The
rows carry the OAuth client they were registered with (the token's `azp`), so disconnecting Claude leaves the
phone alone, and disconnecting the app leaves Claude alone.

### Firebase starts natively, before any Dart

Two ways to configure Firebase in Flutter: options in Dart (`Firebase.initializeApp(options: …)`), or
`google-services.json` read by the Google Services Gradle plugin into Android resources. I chose the second. A
notification can start a CLOSED app: Android starts FCM's service in the app's process before Flutter has run any
Dart, and that service needs Firebase configured from resources. With Dart-only options it's configured only once
`main()` runs. The plugin's version (4.5.0) is the one Firebase's Android docs list now, checked rather than
remembered.

`google-services.json` is committed: it names the project and the app; it isn't a credential. Sending needs the
service account's private key, which lives only in Vercel. GitHub may flag the API key inside it as a secret: close
that alert as "used in the app".

### The permission: asked when the host chooses

Android 13+ shows notifications only after the user allows them, and after two refusals it stops showing the prompt
for good. So the app never asks at launch. A card on the agenda explains first, and **Turn on** shows Android's
prompt. Refused: the card says where to turn them on in Settings (the app can't ask again). **Not now** closes it
for good (kept in secure storage). On Android 12 and older nothing is asked: notifications are allowed, and the
phone registers at once.

### The app: one interface for Firebase, one notifier for the card

- `PushService` wraps everything from Firebase (permission, token, rotations, taps, arrivals). The real one is
  `FirebasePushService`; every test uses `FakePushService`. Firebase's plugins need a real phone.
- `PushDevices`: register and forget, as plain methods that never throw. A failed registration (offline at launch)
  is tried again at the next launch.
- `PushController` (an `AsyncNotifier`): rebuilt when the auth state changes, so signing in registers the phone; it
  sends every FID FCM delivers (`onRegistered`) while signed in; `enable()` and `dismiss()` for the card. Kept alive by the app
  root (`ref.listen`), so registration doesn't depend on which screen is open.
- **Sign-out forgets the phone FIRST,** while the access token still works (the DELETE needs it), at most 5 seconds,
  then wipes the tokens. A session the server ended can't call the API, so it only unregisters at FCM.
- `PushListener` sits above the app: a tap opens the booking (`router.go`), an arrival while open shows a snackbar
  and refreshes the agenda and that booking. After a tap from CLOSED, it waits for sign-in to be read from storage
  first: otherwise the router's redirect from the splash screen would send the host to the agenda and lose the
  booking. Signed out, the redirect shows sign-in, then the agenda.

### The notification's look

A white calendar silhouette (`res/drawable/ic_notification.xml`), tinted navy: Android draws notification icons from
their alpha channel only, so a full-colour icon becomes a grey square. FCM's default channel ("Miscellaneous") for
now; channels per kind of change are in the backlog.

## 2. Files

```
drizzle/0018_push_devices.sql                 push_devices (install id, user, OAuth client, unique FID)
src/db/schema.ts                              pushDevices
src/server/push/fcm.ts                        service account, RS256 JWT, token cache, messages:send, error sorting
src/server/push/devices.ts                    register (token moves), remove (own only), devicesOf, removeByToken
src/server/push/notifications.ts              the text: "New booking: …" / "Ada, Tue 1 Dec, 3:00 PM", tag, data
src/server/jobs/handlers.ts                   sendBookingPushes + the push branch in onBookingChanged
src/server/jobs/index.ts                      FCM wired when FCM_SERVICE_ACCOUNT is set
src/server/api/{schemas,handlers,endpoint,openapi}.ts   PUT/DELETE /devices/{installId}; 204 for null data
src/app/api/v1/devices/[installId]/route.ts
src/server/mcp/clients.ts                     Disconnect deletes the app's devices
src/lib/env-schema.ts, .env.example           FCM_SERVICE_ACCOUNT, FCM_API_URL (E2E)
src/app/privacy/page.tsx, src/app/oauth/consent/page.tsx, src/app/page.tsx   the words
e2e/support/fake-fcm.mjs, e2e/fixtures.ts, e2e/api.spec.ts, playwright.config.ts, e2e/support/config.ts
mobile/lib/core/local_store.dart              small values in secure storage
mobile/lib/features/push/                     push_service, install_id, device_repository, push_controller, push_listener
mobile/lib/features/auth/auth_controller.dart sign-out forgets the phone first; a server-ended session unregisters at FCM
mobile/lib/features/agenda/agenda_screen.dart the notifications card
mobile/lib/app/app.dart, mobile/lib/main.dart PushListener, scaffoldMessengerKey, Firebase.initializeApp
mobile/android/settings.gradle.kts, app/build.gradle.kts   the Google Services plugin (4.5.0)
mobile/android/app/src/main/AndroidManifest.xml            POST_NOTIFICATIONS, the icon and colour
mobile/android/app/src/main/res/drawable/ic_notification.xml, res/values/colors.xml
mobile/android/app/google-services.json       (Sakif's, from the Firebase console)
mobile/pubspec.yaml, pubspec.lock             firebase_core 5.2, firebase_messaging 17.1
```

## 3. First run (written blind)

**How it went:** the server side ran here first and passed. On the laptop and in CI it took: a Windows-only test bug
(story 6), the analyzer flagging firebase_messaging 17's deprecated token API, which moved everything to FIDs
(story 7), two Riverpod test fixes (story 8), an older clock-dependent E2E test (story 9), Java 21 for the CI APK
(story 10), and the role on the right service account (story 11). Then every check in runbook step 27 passed.

The server side ran here: unit tests, typecheck, lint and the app's E2E test against the production build. The
Flutter side has not been compiled. What to look at first:

- **Gradle:** the Google Services plugin 4.5.0 with AGP 9.3.1. If it fails, the error names the plugin; the version
  is the one line in `settings.gradle.kts`.
- **`google-services.json` in `mobile/android/app/`:** without it the build fails with "File google-services.json is
  missing".
- **firebase_messaging 17's API:** `getNotificationSettings`, `requestPermission`, `getInitialMessage`,
  `onMessageOpenedApp`, `onMessage`, `register`, `onRegistered`, `unregister` (in `push_service.dart` only).
- **Riverpod 3:** `ProviderContainer(retry: …)` in the controller test; `AsyncNotifier` overridden with a subclass in
  the agenda test.

## 4. Likely interview questions

- **Walk me through a notification.** The guest's booking commits; `after()` sends `booking/changed` to Inngest; its
  `push` step reads the booking, picks the hosts to tell, signs a JWT with our service account, gets an access token,
  posts one message per phone (by its FID) to FCM; Google delivers it to Android; a tap starts the app and `PushListener` opens
  `/bookings/{id}`.
- **What if the step is retried after it already sent?** FCM has no idempotency key, so the message goes twice, but
  with the same Android tag: the second replaces the first on screen. The host sees one.
- **Why not put the guest's notes in the notification?** It passes through Google and sits on a lock screen. The
  name and time are enough to decide whether to open the app, where the rest is behind sign-in.
- **A phone is sold, or a second person signs in on it. Whose notifications does it get?** The latest account's. The
  FID is unique in the table; registering it moves it. Sign-out also unregisters the phone at FCM, so even a
  failed DELETE leaves nothing that reaches it.
- **How does Disconnect stop notifications?** The device rows carry the OAuth client; Disconnect deletes them in the
  same transaction as the consent and refresh tokens.
- **Why not `firebase-admin`?** Two HTTP calls don't need a large SDK on serverless, and a plain client is easy to
  fake in E2E. The JWT signing is 10 lines of `node:crypto`, verified by a test with the public key.
- **Why least privilege for the service account?** Firebase's default Admin SDK account can read and write the whole
  project. The key in Vercel can only send notifications: if it leaked, that's all it could do.
- **Why ask for the permission from a card, not at launch?** On Android a "no" twice is final. Asking after the host
  has seen what it's for gets more yeses, and a refusal is then their informed choice.
- **Why does the app wait for sign-in before opening a tapped notification?** On a cold start, the router's redirect
  runs when storage has been read; navigating earlier would be overwritten by the splash screen's redirect.

## 5. Stories (problems hit and how they were solved)

### 1. The phone that changes hands

**Problem:** the first table design keyed devices by (user, install). Then I walked through sign-out while offline:
Ada's DELETE never reaches the server, her row stays, and when Grace signs in on the same phone, both rows point at
the same FID. Ada's next booking would put her guest's name on Grace's lock screen.

**What I did:** made the FID UNIQUE and let a registration take it over (delete the other row, then upsert, in
one transaction). Added `unregister()` on the phone at sign-out, so a stale row reaches nothing and is dropped at
the next send (`UNREGISTERED`). A test registers the same token for two accounts and checks only the second remains.

**Lesson:** design the unhappy path of the lifecycle (offline sign-out, a second user), not only register and
unregister. The constraint that matters for privacy is on the thing that actually routes the message (the FID),
not on the thing that identifies the row.

### 2. A retry that would buzz twice

**Problem:** every side effect in the jobs is safe to repeat (Day 17): Google writes are idempotent, emails carry an
idempotency key. FCM has neither, so a step retried after a partial send would notify the host twice.

**What I did:** looked for idempotency on the receiving end instead. Android replaces a notification that has the
same tag, so each message carries `booking-{id}-{sequence}`. A test makes FCM fail once, lets the step retry, and
checks both sends carried the same tag (and the emails weren't sent again).

**Lesson:** "exactly once" isn't always available at the sender. Then make the effect idempotent where it lands.

### 3. Firebase has to start before Dart

**Problem:** the lighter setup is Dart-only (`Firebase.initializeApp(options: …)`, no Gradle plugin). But a
notification can wake a closed app, and Android starts FCM's service natively, before Flutter runs `main()`.

**What I did:** used `google-services.json` with the Google Services Gradle plugin, which turns it into Android
resources that Firebase reads at process start. Checked the plugin's current version in Firebase's docs (4.5.0)
rather than writing the one I remembered, because this project is on AGP 9.

**Lesson:** for code that can run before your app does (a push service, a broadcast receiver), configuration has to
be native. And a version number from memory is a guess; the docs are the fact (Day 34 story 2 again).

### 4. "It talks to MeetReady only" stopped being true

**Problem:** the consent page told the host the app "talks to MeetReady only", and the privacy page said the same.
With notifications, the guest's name and the time pass through Google.

**What I did:** searched for every sentence about where the app's data goes and rewrote them: the consent page, the
privacy page (a section on notifications, Firebase among the subprocessors), and the landing page's FAQ. The
landing page also still listed the phone app as "Coming": it moved to the host features.

**Lesson:** words on screen are claims about data flows (Day 30 story 5). A new flow means searching for the old
claims, not just adding a new paragraph.

### 5. An error report that says what to fix

**Problem:** writing the runbook's "if no notification arrives", I listed the likely failures. A missing IAM role
comes back from FCM as 403 with no FCM error code, so the report would have said only "HTTP 403".

**What I did:** the reason now falls back to Google's status word (`PERMISSION_DENIED`), still never Google's
message, which can quote the request. A test covers it, and the runbook maps each word to its fix.

**Lesson:** write the troubleshooting section while building, from the reports the code will actually produce.
If the report can't tell two failures apart, the person on call can't either.

### 6. A test that only passed on Linux

**Problem:** Sakif's first run of the server tests on his Windows laptop failed in `openapi.test.ts`, a Day 33
test that CI (Linux) had passed every day since: every route came out as `/bookings\` or `/bookings\{id}\cancel\`
instead of `/bookings/{id}/cancel`. Day 36 didn't touch it; it was the first time this file ran on Windows.

**What I did:** read the paths in the diff. The test turns route files into URL paths with `path.relative`, which
uses the OS's separator: `\` on Windows. The regex that strips `/route.ts` only knew `/`, so the backslashes stayed.
The test now joins the path's parts with `/` (`split(sep).join("/")`), and I checked the conversion with
`path.win32` on a Windows-style path.

**Lesson:** a file path is not a URL path. Converting between them means normalising the separator. And a check that
only runs on one OS (CI on Linux) can hide a bug for weeks on the OS the developer uses; run the tests where you
write the code.

### 7. A brand-new feature on a deprecated API

**Problem:** Sakif's first `flutter analyze` reported three deprecations: `getToken`, `onTokenRefresh` and
`deleteToken`. firebase_messaging 17 replaces FCM's registration tokens with Firebase Installation IDs (FIDs):
`register()` and the `onRegistered` stream on the phone, and on the server the HTTP v1 message's `fid` field, with
`token` marked deprecated. Firebase also warns against mixing the two APIs.

**What I did:** didn't silence the warnings. Read Firebase's Flutter guide and the HTTP v1 reference first, then moved
the whole path to FIDs: the manifest turns on FID mode (`firebase_messaging_installation_id_enabled`); the app
listens to `onRegistered`, then calls `register()` (Firebase's order: the FID arrives on the stream, not as a
result); sign-out calls `unregister()`; the API takes `{ "fid": "…" }`; the column is `fid`; the server sends
`message.fid`. Day 36 wasn't deployed yet, so migration 0018 could still change (after a deploy it would have been a
new, additive migration). The fake FCM now refuses a message without `fid`, so a regression to `token` fails E2E.

**Lesson:** a deprecation warning in new code is a design question, not lint noise. The code was written blind
against my memory of the API; the analyzer, run against the real package, knew better. Read the current docs for
both ends (client and server) before changing either.

### 8. Tests that waited for a rebuild that never came

**Problem:** the first `flutter test` on the laptop: 45 passed, and all 8 `PushController` tests timed out after 30
seconds, each at its first `await container.read(pushControllerProvider.future)`, followed by "disposed during
loading state".

**What I did:** traced the order of events. The test's fake auth is an `AsyncNotifier`, so it starts loading. The
controller built once while auth was loading (not signed in), then auth finished, which marks the controller for a
rebuild. Riverpod 3 rebuilds only providers that someone is LISTENING to, and a `read` doesn't listen: the rebuild
never ran, and `.future` waited for it forever. The app was fine, because `MeetReadyApp` listens to the controller
for the app's whole life (that's why the `ref.listen` is there). The tests now do the same (`container.listen`), and
each one waits for auth before reading the controller (`launched()`), so they see the state after sign-in.

**Lesson:** in Riverpod 3, `read` is a snapshot, not a subscription. A test of a provider that depends on another
async provider has to keep it listened, as the app does, or it tests a lifecycle the app never has.

### 9. CI failed at 6:25 PM: the fourth clock-dependent test

**Problem:** the push of Day 36 went red in `e2e`, in `round-robin.spec.ts`, which Day 36 didn't touch: on Grace's
Move page, `timeButtons(gracePage).nth(1)` waited for a second time that never appeared. CI ran at 18:25 Dhaka. My
rerun at 18:31 passed.

**What I did:** worked out the window instead of retrying. Grace works 9–5 London, which is 3–11 PM on the guest's
Dhaka clock, and the page folds times after 8 PM away as night, unless NONE are in daytime. `openRoomyDay(page)` took
the first day with 4 times. With the hour's notice, between 18:00 and 18:30 Dhaka today still has 6 of Grace's times
but only one in daytime (7:30 PM): one visible button. Before 18:00 there are two or more; after 18:30 there are none
in daytime, so nothing is folded. That's why 18:31 passed. To prove it, I ran a copy of the test with Grace's page on
India time (UTC+5:30, where it was then 18:02): same error, same line. The fix asks for a whole day of Grace's
(`openRoomyDay(gracePage, 16)`: 9–5 is 16 half-hour starts), which today never is once her day has begun. Both the
real test and the India-time copy pass.

**Lesson:** fourth story of this kind (Day 31 story 5, Day 33 story 1, Day 34 story 8). A day picked by "at least N
times" says nothing about how many are VISIBLE: folding, notice and timezones all cut it down. A test that clicks
the nth time asks for a whole day. And a failure that depends on the hour can be reproduced at any hour by moving the
test's timezone instead of waiting for the clock.

### 10. The APK built on the laptop and failed in CI

**Problem:** with Day 36 pushed, `Mobile / apk` failed after four minutes, though the same commit had built a release
APK on Sakif's laptop. The error: `:firebase_core:lintVitalAnalyzeRelease` crashed with "Unexpected failure during lint
analysis of FlutterFirebaseCorePlugin.kt", and underneath, `NoSuchMethodError: java.util.List.removeLast()`.

**What I did:** read the bottom of the cause, not the top. Release builds run "lint vital" on every module, plugins
included, and lint analyses Kotlin with code that calls `List.removeLast()`, a method that only exists from Java 21
(sequenced collections). CI was pinned to Java 17; the laptop builds with Android Studio's bundled Java 21. Day 35's
APK built on 17 because no plugin's Kotlin reached that path; firebase_core's does. The fix is one line: CI's
`setup-java` uses 21. The app still compiles to Java 17 bytecode (`compileOptions`, `jvmTarget`), so nothing on the
phone changes. Turning lint off for release builds would also have made it green, and hidden whatever lint vital
exists to catch.

**Lesson:** "works on my machine" for a build usually means a different toolchain. Pin CI to the same versions as the
machine that works (Flutter was already pinned; the JDK wasn't matched), and read a `NoSuchMethodError` as "compiled
for a newer runtime than it's running on".

### 11. The role was in the description box

**Problem:** with everything deployed, no notification arrived, and Sentry reported `FCM refused a notification:
PERMISSION_DENIED` from the `push` step. So the job ran, found the phone, and got an access token from Google (a
broken key fails earlier, at the token swap): FCM itself refused the send.

**What I did:** checked who holds the permission, not just whether a role exists. The IAM page listed
`firebase-adminsdk-fbsvc` with _Firebase Cloud Messaging API Admin_, and no `meetready-push` at all. The Service
Accounts page showed why: `meetready-push`, whose key was in Vercel, had "Firebase Cloud Messaging API Admin" in its
**Description**, a free-text label that grants nothing. Google's create wizard asks for a description on its first
page; the role is on an optional second one. The fix: grant the role to `meetready-push` on the IAM page, and remove
the extra one from Firebase's admin account. No redeploy or new key was needed, because Google checks the role on
every send. The runbook's step 1 now says where the role goes and how to check it on the IAM page.

**Lesson:** the error was exact, and the runbook already mapped `PERMISSION_DENIED` to "the role is missing". The
mistake was checking that the role existed somewhere, not that the account whose key we use held it. For access
problems, start from the credential in use and look at what IT can do.

### 12. Cancelled, not failed

**Problem:** the wrap-up commit's `CI / check` was "Cancelled after 10m": no test had failed.

**What I did:** compared the job's steps across the last runs, through the GitHub CLI. `npm test` had gone from 5 m
52 s (before Day 36) to 6 m 06 s, 7 m 05 s and over 7 m 42 s, and the whole job from 7 m 45 s to 9 m 11 s and then past
the 10-minute limit. Day 36 added 28 unit tests, each test file making its own in-memory Postgres (PGlite), and GitHub's
runners vary by a minute or more. The limit is now 15 minutes, like `e2e`'s.

**Lesson:** a timeout set close to today's run time is a failure waiting for the next feature. Leave headroom, and
when a job slows down, look at step times across runs, not at one log. (If it reaches 15, the next step is splitting
the unit tests across two runners, which Vitest supports with `--shard`.)

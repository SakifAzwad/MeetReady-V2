# Day 38: Cleanup before the next release

**Result:**

- **Team E2E tests no longer expire on 28 March 2027.** Four specs (`team-booking`, `team-meetings`,
  `round-robin`, `assistant`) worked out shared hours with Grace in London, assuming London is on UTC+0. They now
  use `GMT_ALL_YEAR` (`e2e/support/zones.ts`): `Atlantic/Reykjavik`, UTC+0 all year. The file checks on import
  that the zone really has one offset in January and July, so switching it back to London fails every spec at once
  with a message.
- **The release job pins the signing key.** `mobile/android/upload-cert.sha256` holds the upload key's certificate
  fingerprint (from the published 1.0.0). The release job refuses an APK signed by any other key, before
  attesting or publishing anything.
- **FCM refusals say why.** A report now reads `FCM refused a notification: PERMISSION_DENIED: SERVICE_DISABLED`
  (or `…: IAM_PERMISSION_DENIED`, `…: API_KEY_ANDROID_APP_BLOCKED`), from Google's `ErrorInfo` detail. Only
  uppercase code words are kept; Google's message text never is.
- **The Firebase API key is restricted** (done by hand, recorded in runbook step 27): Android apps only, the app's
  package with the upload and debug certificates' SHA-1. Notifications still arrive. GitHub's secret-scanning alert
  for it is closed as "Won't fix", with the reason.
- **No app changes, no release.** The version display waits for 1.0.1, with the next app feature (Sakif's call).
- **Checks:** the new FCM test failed on the old `fcm.ts` first; push and jobs unit tests (50) pass; the 4 changed
  specs (10 tests) pass against a production build and Postgres; actionlint on the workflow; typecheck, lint,
  format.

## 1. Decisions

### A zone without summer time, not hours worked out in the test

The specs say things like "Sakif works 9–5 in Dhaka, Grace 9–5 in London: both only between 09:00 and 11:00 UTC,
3–5 PM in Dhaka", then expect `3:00 PM` and `4:30 PM`, 28 times a day, "Hosts in Dhaka and London". Two ways to
keep them true all year:

- **Compute the hours in each test** from London's offset on the picked day. Every expectation becomes arithmetic
  that mirrors the code under test, and a mistake in both would agree with itself.
- **Use a zone with one offset all year** (one of the two fixes the known issue suggested). The specs keep their
  plain, readable numbers.

These specs test teams (shared hours, who gets the booking), not summer time. Summer time is tested where it lives:
the slot-generation unit tests convert wall times date by date across the changes. Reykjavik is
UTC+0 all year (Iceland has had no summer time since 1968), so the numbers match what London gave in winter and
nothing else changes. Its city name ("Reykjavik") comes out of `cityName` as London's did.

The zone lives in one place, `GMT_ALL_YEAR`, and that file checks itself when imported: the offset in January and
July must both be 0 minutes. A future "let's use London, it's more familiar" fails every team spec at once, with a
message saying why, instead of passing until March.

### The certificate pin is a file in the repo, not a repository variable

The release job already printed the certificate; nothing compared it. A pin can live in a repository variable
(Settings → Variables) or in a committed file. The file wins:

- A change to it is a commit: visible in the diff, in the history, in review. Rotating the key becomes a deliberate
  act with a reason in the message.
- A variable changes silently in the settings, and the workflow can't show what it used to be.
- The fingerprint isn't secret (it's in every APK and in the release notes), so nothing argues for hiding it.

The check runs in the `release` job right after `apksigner`, before the provenance and before publishing: a wrong
key stops the release with nothing public. It doesn't run on `main` builds: those are for Sakif's phone, and a
wrong key there shows up as "App not installed" at once.

### FCM: the reason, filtered to code words

Google's error body has a human message ("Firebase Cloud Messaging API has not been used in project 8171… before or
it is disabled…") and structured details. The message can quote the request and project ids, and Sentry is told
only codes (Day 36). The `ErrorInfo` detail's `reason` is a code word too, so it's added after the status:
`PERMISSION_DENIED: SERVICE_DISABLED`. Anything that isn't `^[A-Z][A-Z0-9_]*$` is dropped, so a reason that ever
carries text can't leak it. The FCM error code (`UNREGISTERED`, …) still decides what to do (forget the device,
retry, report); the reason only adds words to the report.

### The Firebase API key: restrict it, don't hide it

GitHub flagged the API key in `mobile/android/app/google-services.json` as a "Public leak". It is public: it's
inside every APK, including the 1.0.0 release anyone can download. Firebase's API keys only identify the project;
what a caller may do is decided by IAM, security rules and App Check. The thing that sends notifications, the
`meetready-push` service account's key, is only in Vercel.

What protects it is restriction. In Google Cloud → Credentials → "Android key (auto created by Firebase)":
Application restrictions = Android apps, with `io.github.sakifazwad.meetready` and two SHA-1s (the upload key for
releases and CI builds, the debug key for `flutter run`). API restrictions stay as Firebase set them: removing one
could break registration. A copy of the key used from anything but MeetReady's own signed app is now refused. The
alert is closed as "Won't fix" with that reasoning.

### No release today

Nothing in the app changed, so there's nothing to ship, and the pin gets its first real use on 1.0.1. The version
line in the app (`package_info_plus`) goes into 1.0.1 with the next app feature, so testers have one update, not
two.

## 2. Files

```
e2e/support/zones.ts               GMT_ALL_YEAR (Atlantic/Reykjavik), checked on import: one offset all year
e2e/team-booking.spec.ts           Grace's zone from GMT_ALL_YEAR
e2e/team-meetings.spec.ts          same, and "Hosts in Dhaka and Reykjavik"
e2e/round-robin.spec.ts            same
e2e/assistant.spec.ts              same for Grace; the guest "in Reykjavik" instead of London
mobile/android/upload-cert.sha256  the pinned certificate fingerprint
.github/workflows/mobile.yml       release job: the APK's certificate must equal the pin
src/server/push/fcm.ts             googleReason(): ErrorInfo's reason after the status, code words only
src/server/push/fcm.test.ts        SERVICE_DISABLED, IAM_PERMISSION_DENIED, a non-word reason dropped
mobile/README.md                   "If the key changes"
docs/deploy.md                     step 27: restricting the Firebase API key; the reasons in troubleshooting
docs/backlog.md, docs/handoff.md   updated
```

## 3. Likely interview questions

- **Why not just compute the expected hours from London's offset?** The test would then do the same arithmetic as
  the code it tests, and a shared mistake would pass. These tests are about teams; a zone with one offset keeps
  their numbers readable and true. Summer time has its own unit tests, with both changes in them.
- **How do you stop someone switching the zone back?** It's in one constant, and the file asserts on import that
  the offset is the same in January and July. A wrong zone fails every team spec immediately, with the reason.
- **What does pinning the certificate protect against?** A replaced keystore secret, or a build signed with the
  debug key by mistake. Android installs an update only if it's signed like the installed app, so such a release
  would strand every phone. The release job now fails before publishing anything.
- **Why a committed file and not a CI variable?** Changing it should be a reviewed commit with a reason, not a
  silent settings edit. It's not a secret: it's in every APK.
- **GitHub says your Google API key leaked. What do you do?** First check what the key can do. A Firebase key is
  shipped in every app by design and only identifies the project; I restricted it to my package and signing
  certificates, kept the real secret (the service account key) in Vercel only, and closed the alert with the reason.
- **Why only code words in error reports?** Error messages from APIs can echo the request: ids, tokens, sometimes
  personal data. Reports keep the parts with a fixed vocabulary; the rest is dropped, enforced by a regex and a test.

## 4. Stories (problems hit and how they were solved)

### 1. A test with an expiry date

**Problem:** on Day 34 we noticed the round-robin spec expects "9 AM–11 PM your time" because Grace works 9–5 in
London, which is UTC+0 in winter. From 28 March 2027 London is on UTC+1 and the spec would fail. Looking again
today, it wasn't one spec: four of them worked out times the same way, including the assistant's "the host works
until 5 PM Dhaka = 11 AM London".

**What I did:** one constant, `GMT_ALL_YEAR` = Reykjavik (UTC+0 all year), used by all four, and a check in the
same file that refuses a zone whose offset differs between January and July.

**Lesson:** a test that depends on the calendar has an expiry date. When you find one, search for the pattern, not
the instance (the Day 30 rule), and fix it before it fires: a red CI in March would have looked like a real
regression.

### 2. My guard refused the right zone

**Problem:** the first run of the four specs failed before any test ran: "Atlantic/Reykjavik must be on UTC+0 all
year (January GMT+00:00, July GMT+00:00)". The zone was right. The check compared text: in my shell, Intl wrote a
zero offset as `GMT`; in the Node that Playwright ran, as `GMT+00:00`. Both mean zero.

**What I did:** parse the offset into minutes (`GMT`, `GMT+00:00`, `GMT+05:30` all handled) and compare numbers.
Then checked it both ways: Reykjavik passes, London fails with "January 0 min, July 60 min".

**Lesson:** compare values, not their spelling. A formatted string is for people; its exact form changes between
versions and locales. And a guard needs testing like any code: run it once with the wrong input and once with the
right one.

### 3. "Signed" isn't "signed by us"

**Problem:** Day 37's release job checked that the APK had a signer and printed the certificate. Nothing compared it
to anything. If the keystore secret were ever replaced (a new laptop, a typo when pasting it back), the release
would publish an APK signed by a different key: valid, attested, immutable, and impossible to install over 1.0.0.

**What I did:** pinned the 1.0.0 fingerprint in `mobile/android/upload-cert.sha256`; the release job compares the
APK's certificate with it and stops before attesting or publishing. A new key now needs a commit that changes the
pin, with a reason.

**Lesson:** a check should ask the question that matters. "Is there a signature?" was always going to be yes; "is
it OUR signature?" is the one an update depends on.

### 4. One word for two problems

**Problem:** on Day 36 (story 11) notifications failed with `PERMISSION_DENIED`. There were two causes in a row:
the service account had no role, and then the API needed enabling. The report said the same word both times, and
telling them apart meant reading Google's console by hand.

**What I did:** read the `ErrorInfo` detail Google puts in the error body, and add its reason after the status:
`PERMISSION_DENIED: IAM_PERMISSION_DENIED` vs `PERMISSION_DENIED: SERVICE_DISABLED`. Only code words are kept. The
new test failed on the old code first, then passed.

**Lesson:** an error report should name the cause, not the category. Most APIs send both; keep the structured part
and drop the prose.

### 5. A "leaked" key that ships in every copy of the app

**Problem:** GitHub's secret scanning flagged the Google API key in `google-services.json` as a public leak, in red.
The first instinct is to rotate it and scrub it from history.

**What I did:** checked what the key does first. It's the Firebase Android key, compiled into every APK; it
identifies the project, and anyone can read it from the 1.0.0 release. Rotating it would change nothing. What
limits it is a restriction: Android apps only, MeetReady's package and signing certificates. Applied it, booked a
test meeting (the notification still arrived), and closed the alert as "Won't fix" with that reasoning. The secret
that can send notifications is the service account key, in Vercel only.

**Lesson:** "secret" is about what a value lets someone do, not what it looks like. Public identifiers get
restricted, real secrets get hidden; mixing them up wastes time on the first and gives false comfort about the
second.

### 6. A contributor who isn't in the history

**Problem:** the repo's sidebar lists "claude" as a second contributor, and Sakif doesn't want it there. The obvious
fix is rewriting history.

**What I did:** checked before touching anything. All 86 commits on `main` (and the tag) are authored and committed
by Sakif, with no `Co-authored-by` lines, and GitHub's own API (`/repos/…/contributors`) lists only him. The sidebar
is a separate, cached list, probably left from an earlier history rewrite. Nothing to remove; rewriting would only
have moved commits under an immutable release's tag. The next normal commit to `main` usually rebuilds the cache;
if it doesn't, GitHub Support can clear it.

**Lesson:** check the source of truth (the API) before acting on what a page shows. A destructive fix for a display
problem is worse than the problem.

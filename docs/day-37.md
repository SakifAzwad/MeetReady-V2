# Day 37: The app's first release (Flutter, part 5)

**Result:**

- **A GitHub Release from a tag:** pushing `mobile-v1.0.0` runs the `Mobile` workflow's checks, builds the signed
  APK, and publishes **MeetReady for Android 1.0.0** with `meetready-1.0.0.apk` and its `.sha256`. No hands on the
  file between the build and the download page.
- **Guards before and after the build:** the tag must match `pubspec.yaml`'s version and have a section in
  `mobile/CHANGELOG.md` (checked first, in seconds). After the build, `aapt2` checks the APK's version name and
  code, and `apksigner` its signature; the certificate's fingerprint goes into the notes.
- **Provable origin:** a signed build provenance (`actions/attest-build-provenance`: this file came from this
  workflow, at this commit) and an immutable release (its files and tag can't change after publishing; GitHub signs
  a release attestation). Anyone can check both with `gh`.
- **Honest install notes,** written by `mobile/tool/release_notes.sh`: what Android will ask (installing from a
  browser, Play Protect), that later releases install over it, the 2027 developer-verification change, and how to
  check the download.
- **Version 1.0.0** in `pubspec.yaml`; the version code stays the workflow's run number, shared with the `main`
  builds, so the release installs over any CI APK already on a phone.
- **README:** a "Mobile app" section (three phone screenshots, a GIF of a notification arriving and opening its
  booking, a download link, what to read in `mobile/`), a highlight for the app, FCM in the architecture diagram,
  current test counts, Flutter in the stack.
- **Landing page:** **Get the Android app** under "MeetReady on your phone" and at the end of the phone FAQ, both to
  the latest release's page. The smoke test checks the link after each deploy. The "Tested" tile's counts updated.
- **Phone screenshots by script:** `mobile/tool/shots.ps1` captures from the phone over adb, with Android's demo
  mode for a clean status bar and light mode, both put back at the end, and turns the recording into a GIF.
- **The app's own icon** (added after the first screenshots, story 8): an adaptive launcher icon drawn from the
  web logo, the day's colours behind a white window, as vector drawables, with a monochrome layer for Android's
  themed icons and PNGs from `src/app/icon.svg` for Android 7. It replaces Flutter's template logo on the home
  screen and in the notification shade.
- **No Dart changes**, so the 53 Flutter tests stand. Checked here: `actionlint` + shellcheck on the workflow, a
  dry run of the guard and the notes (good tag, wrong version, wrong prefix, missing or empty changelog section),
  the shots script end to end against a fake `adb` (including a failure halfway: the phone's settings were put
  back), typecheck, lint, format, and the landing page in a browser at desktop and phone width.

## 1. Decisions

### A release is a tag, built by CI

The alternative was downloading the `main` artifact and uploading it on GitHub's website. That leaves a gap where
any file could be uploaded, and nothing ties the download to a commit. With a tag, the same workflow that tests the
code builds the file, signs it, attests it and publishes it. The tag also names the exact commit in the repo
forever.

Tag names are `mobile-vX.Y.Z`: the repo holds two products, and the web app isn't versioned (it ships on every push
to `main`). The `mobile-` prefix keeps a later web or API version from colliding.

### In `mobile.yml`, not a new `release.yml`

The version code Android compares is the workflow's run number (Day 35). **Each workflow counts its own runs.** A
new `release.yml` would build its first release as version code 1, below every CI APK already installed, and
Android refuses that (`INSTALL_FAILED_VERSION_DOWNGRADE`). In `mobile.yml`, a tag's run is numbered after every
`main` build, so the release installs over them. The `release` job only adds to the run: `check` → `apk` →
`release`, the same APK the `main` path builds.

Tags trigger even with the workflow's path filter: GitHub doesn't evaluate path filters for tag pushes. That's what
we want: a release tag always runs.

### The guard runs before the build

`tool/release_notes.sh check` is the first step of `check`: the tag must be `mobile-v` + `pubspec.yaml`'s version,
and `CHANGELOG.md` must have a non-empty section for it. A typo in the tag fails in seconds instead of after a
10-minute build, and a release can't go out without notes or with a version Android would show differently.

After the build, the `release` job checks the file itself: `aapt2 dump badging` must show `versionName='1.0.0'`
and `versionCode='<run number>'`, and `apksigner verify --print-certs` must find a signer. Belt and braces: the
first guard checks what we asked for, the second what we got.

### Least privilege per job

The workflow's default token stays read-only. Only `release` gets `contents: write` (create the release),
`id-token: write` (an OIDC token, exchanged with Sigstore for a short-lived signing certificate) and
`attestations: write` (store the attestation). `check` runs our tests and third-party packages; it never holds a
token that can publish.

### Provenance and immutability: two different proofs

| Check               | Proves                                                 | From                              |
| ------------------- | ------------------------------------------------------ | --------------------------------- |
| SHA-256             | The download wasn't corrupted                          | `.sha256` file, the notes         |
| Build provenance    | This file was built by this workflow, from this commit | `actions/attest-build-provenance` |
| Release attestation | This file is the one published, unchanged since        | Immutable releases (a setting)    |
| Signing certificate | Same publisher as every earlier version: updates work  | `apksigner`, in the notes         |

A SHA-256 next to the file only proves the download matches the page: whoever could swap the file could swap the
hash. The two attestations are signed outside our control (Sigstore, GitHub), so they still hold if the page is
edited. Immutability also locks the tag to its commit: `mobile-v1.0.0` can never point at different code.

Immutability changes the publishing order: nothing can be added after publishing, so the files must be there
first. `gh release create` with files makes a draft, uploads them, then publishes: exactly that order.

### Notes from the changelog, not generated

`gh release create --generate-notes` lists the merged pull requests or commits since the last release. For a first
release that's 36 days of commits, almost all about the web app. `mobile/CHANGELOG.md` holds a short section per
version, written for the person installing it; the script appends the install and check sections. GitHub shows
every newline in release notes as a line break, so the script joins the changelog's wrapped lines back into
paragraphs (story 2).

### The landing page links the release page, not the APK

`/releases/latest` always points at the newest release, so the site never changes for a new version. It's the
page, not `/releases/latest/download/…`: a visitor should read the install notes (Android will warn about
installing from a browser) and see the checksums before the file. Mobile releases are the repo's only releases;
if the web app ever gets releases, this link needs the mobile one specifically.

### Screenshots from the phone, by a script

The README's other images are retaken by a Playwright script from seeded data (Day 23). The app's can't be:
Flutter's widget tests draw the app alone with a placeholder font, and a notification belongs to Android's system
UI, not the app. So `mobile/tool/shots.ps1` captures the real phone over adb while Sakif drives it:

- **Demo mode** (`com.android.systemui.demo`): a fixed clock (10:00), full battery and signal, and no notification
  icons, so the status bar doesn't leak other apps or change between shots. Part of Android; a phone that ignores
  it just shows its real status bar.
- **Light mode** (`cmd uimode night no`) like the web screenshots, and the previous setting put back.
- **Everything put back in `finally`,** each step on its own `try`, so one failure (or Ctrl+C) can't leave the
  phone in demo mode.
- **The GIF:** `screenrecord` on the phone, stopped with SIGINT (`pkill -INT`) so it writes a valid MP4, then
  ffmpeg with a palette made for the clip (`palettegen` + `paletteuse`): 320 px wide, 12 fps.
  `-ConvertOnly -GifStart -GifLength` trims it again without re-recording.
- **Originals in `mobile/build/shots`** (gitignored); the committed images are 540 px wide.

Data: production, the demo account, with invented guests at `example.com` (so their names match the web
screenshots' style, and no real address appears). The briefs are real Groq output from the notes typed below.

### The launcher icon: vectors on the adaptive grid

Android 8+ draws launcher icons from two layers on a 108dp canvas, masked to the phone's shape (a circle, a
squircle on Samsung), of which about the middle 72dp shows, and anything important must sit inside a 66dp circle.
The web logo (64 units) is mapped onto that visible 72dp (scale 1.125, offset 18), so the background's gradient
lands where it does on the web and the white window sits well inside the safe zone. Both layers are vector
drawables (`<gradient>` through `aapt:attr`, minSdk 24 allows it): one file per layer instead of five PNG sizes,
sharp at any density. The monochrome layer (Android 13 themed icons) is the window alone, coloured by the system.
Android 7 (API 24–25) doesn't know adaptive icons: it gets `mipmap-*/ic_launcher.png`, rendered from
`src/app/icon.svg` with `rsvg-convert` (48 to 192 px). Samsung's notification shade shows this icon next to every
notification, which is how the template's Flutter logo was found (story 8).

### Developer verification: told, not solved

Google requires apps on certified Android phones to come from registered developers: from 30 September 2026 in
Brazil, Indonesia, Singapore and Thailand, everywhere from 2027. There, an unregistered developer's app needs an
"advanced" install flow with a 24-hour wait; `adb install` keeps working. Bangladesh isn't in the first group.
Registering means verifying Sakif's identity with Google (a free limited-distribution account exists for students
and hobbyists), so it's his decision: it's in the backlog for before 2027, and the install notes say it plainly.

## 2. Files

```
.github/workflows/mobile.yml       tag trigger mobile-v*; the guard step in check; the release job
mobile/tool/release_notes.sh       check: tag = pubspec version + changelog section; notes: the release's Markdown
mobile/tool/shots.ps1              README phone screenshots and GIF over adb (demo mode, light mode, restored)
mobile/CHANGELOG.md                ## 1.0.0
mobile/pubspec.yaml                version 1.0.0+1, a real description
mobile/android/app/src/main/res/   mipmap-anydpi-v26/ic_launcher.xml (adaptive icon), drawable/ic_launcher_
                                   background|foreground|monochrome.xml, mipmap-*dpi/ic_launcher.png (Android 7)
mobile/README.md                   Install the app, Releasing, Screenshots for the README, layout
src/lib/site.ts                    ANDROID_RELEASE_URL
src/app/page.tsx                   Get the Android app (feature + FAQ), test counts
e2e/smoke/live.spec.ts             the landing page's link
README.md                          Mobile app section, highlight, FCM in the diagram, counts, stack, Day 37
docs/deploy.md                     step 28: immutable releases, the tag, checking a release
docs/backlog.md, docs/handoff.md   updated
docs/images/app-*.png, app-notification.gif   (from shots.ps1, on the laptop)
```

## 3. First run (written blind)

**How it went:** the screenshots needed a second take: the first showed Flutter's template icon and the title
"intro" (story 8), and the GIF was cut before the tap (fixed by trimming the same recording with `-ConvertOnly`).
Samsung ignored demo mode, as expected, so the shots show the real status bar. The first `mobile-v1.0.0` run failed
in `release` on the certificate check (story 9); after the fix and a new tag, **MeetReady for Android 1.0.0** was
published on 2 Dec 2026.

The workflow can't run outside GitHub, and Flutter and the phone are on the laptop. What ran here: the guard and
notes script against the real `pubspec.yaml` and `CHANGELOG.md` (and broken copies), `actionlint` with shellcheck,
the PowerShell script under PowerShell 7 against a fake `adb` (Windows PowerShell 5.1 should behave the same: no
7-only syntax). What to look at first:

- **The `release` job's tools:** `aapt2` and `apksigner` come from the runner's Android SDK (`$ANDROID_HOME`, the
  newest `build-tools`). If the step says "No such file", the runner image changed: the log shows the path tried.
- **`actions/attest-build-provenance@v3`** needs the three permissions on the job; "Resource not accessible by
  integration" means one is missing.
- **On the phone:** if the status bar still shows the real time, the phone ignores demo mode (some Samsung
  versions do); the shots are still fine. If `screenrecord` fails on Android 16, record with the phone's own screen
  recorder and pass `-Video <file.mp4>`.

### Taking the screenshots

1. **Bookings on production** for the demo account, from a private window on the laptop
   (`/sakifazwad18/intro`, this week, during your hours). Spread them over different days so the agenda isn't one
   column:
   - **Ada Lovelace**, `ada@example.com`, timezone London. Notes: "I'd like to walk through moving our team's
     scheduling off a shared spreadsheet. We're six people between Dhaka and London, and double bookings keep
     happening."
   - **Grace Hopper**, `grace@example.com`, New York. Notes: "Quick intro. I read about your MCP server and want to
     ask how the confirm step stops a model from booking on its own."
   - **Alan Turing**, `alan@example.com`, no notes (a booking without a brief looks different).
   - For the GIF, fill in but don't submit: **Katherine Johnson**, `katherine@example.com`, notes "Can we look at
     how you handle timezones around daylight saving? Our launch window crosses the change."

   Limits: 5 bookings per 10 minutes from one IP, so four is fine. Each `example.com` email is refused by Resend's
   test sender: one expected Sentry issue per guest (Day 29 story 5). Wait a minute for the briefs (Groq).

2. **On the phone:** the release or the latest CI APK, signed in as the demo account, notifications on. Clear other
   notifications. Swipe the home screen to an empty page.
3. **Run it** from the repo root: `.\mobile\tool\shots.ps1`. Follow the four prompts. For step 2, open Ada's
   booking and scroll so the brief and **Join** both show.
4. **Look at every image** in `docs\images\app-*` before committing (names, times, the brief, the status bar).
   Trim the GIF if needed: `.\mobile\tool\shots.ps1 -ConvertOnly -GifStart 2 -GifLength 12`.
5. Afterwards, cancel the four bookings on the web dashboard if you don't want them as demo data (each cancel is
   one more refused email), or leave them: they're on the demo account only.

## 4. Likely interview questions

- **How does a release get from your code to someone's phone?** A tag `mobile-v1.0.0` on a green commit runs the
  `Mobile` workflow: tests, then a release build signed with the upload key from secrets, then a job that checks
  the APK's version and signature, attests its provenance, and publishes it with `gh release create`. They
  download it from the release page in the phone's browser.
- **How would someone know the APK wasn't tampered with?** Three independent checks: `gh attestation verify`
  (Sigstore-signed: built by this repo's workflow at this commit), `gh release verify-asset` (unchanged since
  published; immutable release), and the signing certificate's fingerprint, the same in every release. A SHA-256
  alone only proves the download matches the page.
- **Why is the version code the run number, and what breaks if you change that?** Android installs an update only
  if its version code is higher and the signer is the same. The run number always grows, so `main` builds and
  releases share one counter. A separate release workflow would restart at 1 and every phone would refuse it.
- **What if the keystore secret were replaced by mistake?** The build would succeed, signed by another key, and
  every existing install would refuse it as an update (Android checks the signer). The fingerprint in the notes
  makes it visible; pinning it in the workflow so the release fails is in the backlog.
- **Why not Google Play?** For a portfolio app: a $25 account, a privacy form and a review per version, for one
  user. The upload key already exists for when it's worth it. One catch: with Play App Signing, Play re-signs with
  Google's key, so a Play install and a GitHub install can't update each other; people would pick one.
- **Why only one job with write permissions?** The test job runs third-party code (pub packages, build scripts).
  If it held a token that can publish releases, any compromised package could publish one.
- **What's an immutable release for, if you're the only one who can push?** Mistakes and stolen tokens. Once
  published, nobody, including me, can swap the file or move the tag. The fix for a bad release is a new version.
- **Why does the landing page link to the release page, not the file?** Installing from outside Play triggers
  warnings; the page explains them and gives the checks first. And `/releases/latest` needs no change per release.

## 5. Stories (problems hit and how they were solved)

### 1. The release that every phone would have refused

**Problem:** the obvious design was a new `release.yml`, triggered by tags. Walking through the first install, the
version code didn't add up: it's `github.run_number` (Day 35), and that number belongs to the workflow. A new file
starts again at 1, while the phone already has CI build 40-something. Android refuses a lower version code
(`INSTALL_FAILED_VERSION_DOWNGRADE`), the same error Day 35's README warns about for laptop builds.

**What I did:** added the tag trigger and a `release` job to `mobile.yml` instead, so releases and `main` builds
share one counter. The job's comment says why, so nobody "cleans it up" into its own file. The release step also
checks with `aapt2` that the APK's version code really is the run number.

**Lesson:** when a value comes from a counter, know the counter's scope before moving the code that reads it. The
same rule that broke laptop installs on Day 35 would have broken every install of the first release.

### 2. Release notes with a line break every 110 characters

**Problem:** the first dry run of the notes looked right in the terminal. But the changelog, like every doc in the
repo, is hard-wrapped at 110 columns, and GitHub shows every newline in a release's notes as a line break (it
renders them like comments, not like README files). Each bullet would have broken in mid-sentence.

**What I did:** an `unwrap` step in the script joins lines back into one per paragraph or list item (it starts a
new line only at a heading, a bullet, a numbered item or a blank line, and leaves code blocks alone), and the
install text in the script is written one line per paragraph. The dry run now shows one line per bullet.

**Lesson:** Markdown isn't one format: where it's shown decides what a newline means. Check generated text where it
will be read, not only in the terminal.

### 3. Would a tag even start a path-filtered workflow?

**Problem:** `mobile.yml` runs only when `mobile/**` changes. A release tag usually points at a commit that already
ran, so it changes no files compared to anything: would the tag be filtered out?

**What I did:** checked GitHub's rules instead of guessing: path filters aren't evaluated for tag pushes, so every
`mobile-v*` tag runs. Then wrote it in the workflow's header comment, because it's surprising either way.

**Lesson:** trigger rules combine in ways that aren't obvious (branches and tags with paths). Read the rule once and
leave a note where the next person will wonder.

### 4. Immutable means "complete before publishing"

**Problem:** with immutable releases on, a workflow that publishes a release and then uploads its files fails: the
upload is refused because the release can no longer change. Several projects hit exactly that after turning the
setting on.

**What I did:** publish with `gh release create <tag> <files…>`, which creates a draft, uploads the files, then
publishes. The checksum file is made before that call, so both files go up together. The runbook turns the setting
on before the first tag, since it only covers releases published after it.

**Lesson:** when something becomes immutable at a moment, everything it needs must exist before that moment. Order
the steps around the lock.

### 5. A screenshot no test can take

**Problem:** the README's web images are retaken by Playwright from seeded data (Day 23), and the natural move was
the same for the app with Flutter screenshot tests. But widget tests render the app alone, with a placeholder font,
and the point of the GIF is a notification, which Android's system UI draws, not the app.

**What I did:** a PowerShell script that captures the real phone over adb while I drive it, with demo mode for a
status bar that leaks nothing, light mode, and everything put back in a `finally`. I tested it here against a fake
`adb` that logs every call, including one where the second screenshot fails: the log showed demo mode exited, the
night-mode setting restored and the temporary folder removed.

**Lesson:** reproducible doesn't have to mean fully automatic; a script with prompts still makes the same images
every time. A script that changes a device's settings must undo them on every path, and the failure path needs a
test of its own.

### 6. Install notes are a promise about the future

**Problem:** Android's developer verification was announced in 2025 with dates that moved since. Install notes
written from memory could tell people something false, either a scare or a missed warning.

**What I did:** looked up the current timeline before writing: from 30 September 2026 in four countries, everywhere
from 2027, with an extra install flow and a 24-hour wait for unregistered developers, and `adb` still working. The
notes say what's true now and that MeetReady isn't registered yet; registering is in the backlog with a date.

**Lesson:** anything shown to users about someone else's platform has a date on it. Look it up when writing, say
what you haven't done, and put the follow-up where it will be seen.

### 7. Two documents that had fallen behind

**Problem:** the README said "about 900 unit tests and 58 browser tests" and the landing page "800+ and 50+". Both
were true once. Neither mentioned the 53 Flutter tests, and the README's highlights didn't mention the app at all,
three days after it shipped.

**What I did:** updated both while adding the app's section, and added the app to the highlights and to the
architecture diagram (FCM from the background jobs to the phone).

**Lesson:** the Day 28 rule again: the landing page and the README are documentation. A feature isn't done until
they describe it.

### 8. The Flutter logo in the showcase screenshot

**Problem:** the first notification screenshot showed the Flutter logo beside "New booking: intro". Samsung draws
the app's launcher icon next to each notification, and the app still had the icon `flutter create` gives every
app. It had been on the phone's home screen since Day 34; nobody looked, because the app was opened from
`flutter run`. The same shots showed the meeting type titled "intro", its slug-like title on production.

**What I did:** stopped before committing, since a published 1.0.0 can't be changed. Drew an adaptive icon from
the web logo (vector layers on Android's 108dp grid, a monochrome layer, PNGs for Android 7), renamed the event type
to "Intro call" on the dashboard (the link keeps the slug `intro`), and retook the shots with the new build.

**Lesson:** a screenshot is a review: it shows what the people who'll see the app will see, including template
leftovers you stopped noticing. Look at it before shipping, especially when shipping can't be undone.

### 9. "apksigner found no signer" on a signed APK

**Problem:** the first `mobile-v1.0.0` run passed `check` and `apk`, then failed in `release` at "Check the APK":
`apksigner found no signer`. But `aapt2` had just read the APK (`versionCode='11' versionName='1.0.0'`) and
`apksigner` exited 0, so the APK was signed. The step searched apksigner's output for one exact line, `Signer #1
certificate SHA-256 digest:`, and the runner's build-tools 37 didn't print it that way. The step also hid the
output it was parsing, so the log couldn't show what came back.

**What I did:** match only the end of the line (`certificate SHA-256 digest:`), which every format has, take the
first match, and print apksigner's full output in the log. Then deleted the tag (nothing had been published, so it
wasn't protected yet), pushed the fix, and tagged again.

**Lesson:** don't parse a tool's human-readable output by its exact wording, and when you must, log what you parsed.
"Not found" with no evidence turns a one-minute fix into guesswork. The guard did its job: it stopped before
publishing, and that's why the tag could still be moved.

# MeetReady for hosts (Flutter)

The host's companion app: sign in with MeetReady, see your bookings on your own clock, open one, join it, cancel it
or mark a no-show, and get a notification when someone books, moves or cancels. Android for now. It talks to the web app's REST API ([docs/api.md](../docs/api.md)); how and why
it's built: [docs/day-34.md](../docs/day-34.md), [docs/day-35.md](../docs/day-35.md) and
[docs/day-36.md](../docs/day-36.md); its first release: [docs/day-37.md](../docs/day-37.md).

## Run it

Needs Flutter 3.50 (`flutter doctor` all green) and a phone with USB debugging, or an emulator.

```powershell
cd mobile
flutter pub get
dart run build_runner build --delete-conflicting-outputs   # models: *.freezed.dart, *.g.dart
flutter run                                                 # signs in on https://meetreadyv2.vercel.app
```

Against a local server (`npm run dev` in the repo root):

```powershell
adb reverse tcp:3000 tcp:3000      # the phone's localhost:3000 is the laptop's
flutter run --dart-define=API_BASE=http://localhost:3000
```

## Install the app

**The release:** <https://github.com/SakifAzwad/MeetReady-V2/releases/latest>. Open it on the phone, download
`meetready-X.Y.Z.apk` and follow the install notes there. Each release is checked and signed by CI (Day 37).

## Install the latest build (no laptop needed)

Between releases, every push to `main` that touches `mobile/` builds a signed release APK (Day 35). On GitHub: **Actions → Mobile →**
the latest run → **Artifacts → meetready-apk-N**, unzip, and open the `.apk` on the phone (allow installs from that
app once). Each one installs over the last: same key, higher version code. Kept 14 days; **Run workflow** on the
Mobile page builds one by hand.

A build from the laptop (`flutter run`, debug) is signed with the laptop's debug key, so switching between it and a
CI build needs one uninstall (`adb uninstall io.github.sakifazwad.meetready`) and a new sign-in.

A laptop RELEASE build has the same key as CI's, but version code 1 (from `pubspec.yaml`), and Android refuses to
install an older version code over a newer one (`INSTALL_FAILED_VERSION_DOWNGRADE`). Either uninstall first, or give
the laptop build a number above the latest CI run: `flutter build apk --release --build-number <run + 1>`.

## Release builds and signing

Release builds are signed with the upload key named in `android/key.properties` (gitignored; without it they use
the debug key). CI writes that file from the `ANDROID_KEYSTORE_BASE64` and `ANDROID_KEYSTORE_PASSWORD` secrets and
fails without them. Making the key and the secrets: [docs/day-35.md](../docs/day-35.md), "Signing".

```powershell
flutter build apk --release --target-platform android-arm64
adb install -r build\app\outputs\flutter-apk\app-release.apk
```

## Releasing

A tag `mobile-vX.Y.Z` publishes a GitHub Release ([docs/day-37.md](../docs/day-37.md); one-time setup in
[docs/deploy.md](../docs/deploy.md) step 28):

1. Set `version:` in `pubspec.yaml` (1.0.1 for fixes, 1.1.0 for features; leave `+1`, CI sets the build number).
2. Add a `## X.Y.Z` section at the top of [CHANGELOG.md](CHANGELOG.md): it becomes the release notes.
3. Push to `main`, wait for **Mobile** to go green, then tag that commit:
   ```powershell
   git tag -a mobile-v1.0.1 -m "MeetReady for Android 1.0.1"
   git push origin mobile-v1.0.1
   ```

The `Mobile` workflow then checks the tag against `pubspec.yaml` and the changelog (`tool/release_notes.sh check`,
before building), builds and signs the APK as on `main`, checks its version (`aapt2`) and signature (`apksigner`),
signs its build provenance, and publishes the APK with its SHA-256 (`gh release create`). The version code is the
workflow's run number, shared with the `main` builds, so a release always installs over them.

Every release must be signed by the same key: Android refuses an update signed differently. Since Day 38 the
release job checks it: the APK's certificate must equal the fingerprint in
[`android/upload-cert.sha256`](android/upload-cert.sha256), or the release stops before anything is published.

**If the key changes** (the keystore is lost; there's no other reason to change it): make a new upload key, put it in
the CI secrets (Day 35), replace the fingerprint in `android/upload-cert.sha256` in its own commit saying why, and
tell anyone who installed the app that they must uninstall it first: the new release can't update the old one.

## Screenshots for the README

`tool/shots.ps1` (Day 37) takes `docs/images/app-*.png` and `app-notification.gif` from a phone over adb: you drive
the app, it captures, with a clean status bar (Android's demo mode) and light mode, both put back at the end. Needs
`adb` and `ffmpeg` (`winget install Gyan.FFmpeg`). What to book first: [docs/day-37.md](../docs/day-37.md).

```powershell
.\mobile\tool\shots.ps1                                 # from the repo root
.\mobile\tool\shots.ps1 -ConvertOnly -GifStart 3 -GifLength 11   # trim the GIF without recording again
```

## Notifications (Day 36)

Firebase project `meetready-513906`. Its Android config, `android/app/google-services.json`, is committed (it names
the project; sending needs the server's service account key, which is only in Vercel). The Google Services Gradle
plugin reads it at build time. The server side and its key: `docs/deploy.md` step 27.

## Check it

```powershell
dart format lib test
flutter analyze
flutter test
```

CI runs the same (`.github/workflows/mobile.yml`) when anything in `mobile/` changes.

## Layout

- `lib/core/`: config, the HTTP client and its auth interceptor, API problems, the host's clock.
- `lib/features/auth/`: tokens, secure storage, the OAuth calls, sign-in.
- `lib/features/agenda/`: models, the repository, providers, the agenda screen.
- `lib/features/booking/`: one booking's details, cancel and no-show (Day 35).
- `lib/features/push/`: notifications (Day 36): Firebase behind `PushService`, the phone's registration, taps.
- `lib/app/`: the router (one auth redirect) and the theme.
- `tool/`: `release_notes.sh` (the release's guard and notes, run by CI) and `shots.ps1` (README screenshots).
- `CHANGELOG.md`: one section per release, used as its notes.

Debug builds print one line per request and sign-in step (`[api]`, `[oauth]`, `[auth]`), never tokens.

**Don't add `android:taskAffinity=""` to `MainActivity`** (newer `flutter create` templates do): the sign-in
redirect then lands in another task and AppAuth drops it ("No stored state"). See docs/day-34.md story 9.

The OAuth client (`meetready-mobile`) and its redirect `io.github.sakifazwad.meetready:/oauth/callback` are
registered on the server by migration 0017. The scheme must match `applicationId` and the `appAuthRedirectScheme`
placeholder in `android/app/build.gradle.kts`.

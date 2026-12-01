# MeetReady for hosts (Flutter)

The host's companion app: sign in with MeetReady, see your bookings on your own clock, open one, join it, cancel it
or mark a no-show, and get a notification when someone books, moves or cancels. Android for now. It talks to the web app's REST API ([docs/api.md](../docs/api.md)); how and why
it's built: [docs/day-34.md](../docs/day-34.md), [docs/day-35.md](../docs/day-35.md) and
[docs/day-36.md](../docs/day-36.md).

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

## Install the latest build (no laptop needed)

Every push to `main` that touches `mobile/` builds a signed release APK (Day 35). On GitHub: **Actions → Mobile →**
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

Debug builds print one line per request and sign-in step (`[api]`, `[oauth]`, `[auth]`), never tokens.

**Don't add `android:taskAffinity=""` to `MainActivity`** (newer `flutter create` templates do): the sign-in
redirect then lands in another task and AppAuth drops it ("No stored state"). See docs/day-34.md story 9.

The OAuth client (`meetready-mobile`) and its redirect `io.github.sakifazwad.meetready:/oauth/callback` are
registered on the server by migration 0017. The scheme must match `applicationId` and the `appAuthRedirectScheme`
placeholder in `android/app/build.gradle.kts`.

# MeetReady for hosts (Flutter)

The host's companion app: sign in with MeetReady, see your bookings on your own clock. Android for now. It talks to
the web app's REST API ([docs/api.md](../docs/api.md)); how and why it's built: [docs/day-34.md](../docs/day-34.md).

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
- `lib/app/`: the router (one auth redirect) and the theme.

Debug builds print one line per request and sign-in step (`[api]`, `[oauth]`, `[auth]`), never tokens.

**Don't add `android:taskAffinity=""` to `MainActivity`** (newer `flutter create` templates do): the sign-in
redirect then lands in another task and AppAuth drops it ("No stored state"). See docs/day-34.md story 9.

The OAuth client (`meetready-mobile`) and its redirect `io.github.sakifazwad.meetready:/oauth/callback` are
registered on the server by migration 0017. The scheme must match `applicationId` and the `appAuthRedirectScheme`
placeholder in `android/app/build.gradle.kts`.

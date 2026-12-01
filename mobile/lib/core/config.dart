import 'package:flutter/foundation.dart';

/// Where the app signs in and which API it calls (Day 34).
///
/// Production by default. For a local server, build with
/// `--dart-define=API_BASE=http://localhost:3000` and run
/// `adb reverse tcp:3000 tcp:3000`, so the phone's "localhost" is the
/// laptop's: the issuer and the redirect rules are then exactly the web's.
class AppConfig {
  const AppConfig({required this.origin});

  factory AppConfig.fromEnvironment() {
    const base = String.fromEnvironment('API_BASE', defaultValue: 'https://meetreadyv2.vercel.app');
    return AppConfig(origin: Uri.parse(base));
  }

  final Uri origin;

  /// The app's OAuth client, registered by migration 0017 on the server.
  /// Public: no secret (anyone can unpack an APK), PKCE instead.
  static const clientId = 'meetready-mobile';

  /// The browser hands the sign-in result back on this address. Its scheme is
  /// the applicationId, declared in android/app/build.gradle.kts.
  static const redirectUri = 'io.github.sakifazwad.meetready:/oauth/callback';

  /// The API's OAuth resource. Sent on the authorize, token AND refresh
  /// requests: without it the server issues a token for no API, and every call
  /// answers 401 (docs/api.md).
  static const resource = 'urn:meetready:api';

  /// offline_access is what gets a refresh token (no sign-in every hour).
  static const scopes = ['bookings:read', 'bookings:write', 'offline_access'];

  String get authorizationEndpoint => _at('/api/auth/oauth2/authorize');
  String get tokenEndpoint => _at('/api/auth/oauth2/token');
  String get revocationEndpoint => _at('/api/auth/oauth2/revoke');

  /// Trailing slash: dio joins relative paths ("me") onto it.
  String get apiBase => _at('/api/v1/');

  /// AppAuth refuses plain http unless told otherwise. Allowed only for a local
  /// server in a debug build; a release build always needs https.
  bool get allowInsecure => kDebugMode && origin.scheme == 'http';

  String _at(String path) => origin.replace(path: path).toString();
}

import 'package:flutter_appauth/flutter_appauth.dart';

import '../../core/config.dart';

/// What the browser hands back: the one-time code, and the PKCE verifier that
/// AppAuth generated for this sign-in (it sent only its hash to the server).
class AuthorizationResult {
  const AuthorizationResult({required this.code, required this.codeVerifier});

  final String code;
  final String codeVerifier;
}

/// The browser half of signing in. An interface so tests can stand in for it.
abstract interface class BrowserSignIn {
  /// Null when the browser came back without a code.
  Future<AuthorizationResult?> authorize();
}

/// AppAuth opens the sign-in page in the SYSTEM browser (a Chrome Custom Tab),
/// not a web view inside the app. Two reasons: Google refuses sign-in inside
/// web views (`disallowed_useragent`), and in a real browser the app never sees
/// the password or Google's cookies. AppAuth also makes the PKCE pair and checks
/// that the redirect's `state` matches the request.
class AppAuthBrowserSignIn implements BrowserSignIn {
  AppAuthBrowserSignIn(this._config, [FlutterAppAuth? appAuth])
    : _appAuth = appAuth ?? FlutterAppAuth();

  final AppConfig _config;
  final FlutterAppAuth _appAuth;

  @override
  Future<AuthorizationResult?> authorize() async {
    final AuthorizationResponse? response = await _appAuth.authorize(
      AuthorizationRequest(
        AppConfig.clientId,
        AppConfig.redirectUri,
        serviceConfiguration: AuthorizationServiceConfiguration(
          authorizationEndpoint: _config.authorizationEndpoint,
          tokenEndpoint: _config.tokenEndpoint,
        ),
        scopes: AppConfig.scopes,
        additionalParameters: const {'resource': AppConfig.resource},
        allowInsecureConnections: _config.allowInsecure,
      ),
    );
    final code = response?.authorizationCode;
    final verifier = response?.codeVerifier;
    if (code == null || verifier == null) return null;
    return AuthorizationResult(code: code, codeVerifier: verifier);
  }
}

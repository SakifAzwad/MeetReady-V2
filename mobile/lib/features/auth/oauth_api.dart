import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

import '../../core/config.dart';
import '../../core/http/debug_log.dart';
import 'tokens.dart';

/// The server said no (a 4xx from the token endpoint): the code or refresh
/// token is dead. Only signing in again helps.
class OAuthRejected implements Exception {
  const OAuthRejected(this.error);

  /// OAuth's error code, e.g. `invalid_grant`.
  final String error;

  @override
  String toString() => 'OAuthRejected($error)';
}

/// The token endpoint, over plain HTTP (Day 34).
///
/// AppAuth only opens the browser and checks the redirect (state, PKCE
/// challenge). Exchanging the code, refreshing and revoking happen here instead,
/// so every request carries `resource` exactly as the server needs, and the tests
/// can see each one on the wire. This Dio has no auth interceptor: these calls
/// ARE how tokens are made.
class OAuthApi {
  OAuthApi(this._config, [Dio? dio]) : _dio = dio ?? _defaultDio();

  static Dio _defaultDio() {
    final dio = Dio(BaseOptions(
      connectTimeout: const Duration(seconds: 15),
      receiveTimeout: const Duration(seconds: 15),
    ));
    if (kDebugMode) dio.interceptors.add(DebugLog('oauth'));
    return dio;
  }

  final AppConfig _config;
  final Dio _dio;

  /// The code from the browser, plus the PKCE verifier only this app instance
  /// knows: someone who caught the code without the verifier gets nothing.
  Future<TokenSet> exchangeCode({
    required String code,
    required String codeVerifier,
    required DateTime now,
  }) =>
      _token({
        'grant_type': 'authorization_code',
        'code': code,
        'code_verifier': codeVerifier,
        'redirect_uri': AppConfig.redirectUri,
        'client_id': AppConfig.clientId,
        'resource': AppConfig.resource,
      }, now);

  Future<TokenSet> refresh(String refreshToken, DateTime now) => _token({
        'grant_type': 'refresh_token',
        'refresh_token': refreshToken,
        'client_id': AppConfig.clientId,
        'resource': AppConfig.resource,
      }, now);

  /// RFC 7009. Best effort: signing out on the phone must work offline too, so
  /// a failure here is swallowed (the token then dies when it would anyway).
  Future<void> revoke(String refreshToken) async {
    try {
      await _dio.post<void>(
        _config.revocationEndpoint,
        data: {
          'token': refreshToken,
          'token_type_hint': 'refresh_token',
          'client_id': AppConfig.clientId,
        },
        options: Options(contentType: Headers.formUrlEncodedContentType),
      );
    } catch (_) {
      // Nothing to do: see above.
    }
  }

  Future<TokenSet> _token(Map<String, String> form, DateTime now) async {
    try {
      final response = await _dio.post<Map<String, dynamic>>(
        _config.tokenEndpoint,
        data: form,
        options: Options(contentType: Headers.formUrlEncodedContentType),
      );
      final json = response.data!;
      debugPrint('[oauth] granted: scope="${json['scope']}", '
          'refresh_token=${json['refresh_token'] != null}, expires_in=${json['expires_in']}');
      return TokenSet.fromTokenResponse(json, now);
    } on DioException catch (e) {
      final status = e.response?.statusCode;
      if (status != null && status >= 400 && status < 500) {
        final data = e.response?.data;
        throw OAuthRejected(
          data is Map && data['error'] is String ? data['error'] as String : 'http_$status',
        );
      }
      // No answer, or a 5xx: not a verdict on the token. The caller keeps the session.
      rethrow;
    }
  }
}

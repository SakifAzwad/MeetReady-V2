import 'package:dio/dio.dart';

import '../../features/auth/token_manager.dart';

/// Puts the access token on every API request, and survives an expired one
/// (Day 34).
///
/// On a 401: if the token on the failed request is older than the one held now,
/// another request already refreshed, so just retry with the new one. Otherwise
/// refresh (shared with every other request doing the same: see TokenManager)
/// and retry ONCE. A second 401 is passed on: no loop.
class AuthInterceptor extends Interceptor {
  // Private named parameters: callers still write `tokens:` and `dio:`.
  AuthInterceptor({required this._tokens, required this._dio});

  final TokenManager _tokens;

  /// The same Dio this interceptor sits on, to replay the request.
  final Dio _dio;

  static const _retried = 'meetready.retried';

  @override
  Future<void> onRequest(
    RequestOptions options,
    RequestInterceptorHandler handler,
  ) async {
    try {
      final token = await _tokens.accessToken();
      if (token != null) options.headers['Authorization'] = 'Bearer $token';
      handler.next(options);
    } catch (e) {
      // A refresh that couldn't reach the server: the request fails as offline.
      handler.reject(
        DioException(requestOptions: options, error: e, type: DioExceptionType.unknown),
      );
    }
  }

  @override
  Future<void> onError(
    DioException err,
    ErrorInterceptorHandler handler,
  ) async {
    final options = err.requestOptions;
    if (err.response?.statusCode != 401 || options.extra[_retried] == true) {
      handler.next(err);
      return;
    }
    try {
      final sent = options.headers['Authorization'];
      final held = _tokens.currentAccessToken;
      final token = held != null && sent != 'Bearer $held' ? held : await _tokens.refresh();
      if (token == null) {
        // The server ended the session; TokenManager told the app to sign out.
        handler.next(err);
        return;
      }
      options.headers['Authorization'] = 'Bearer $token';
      options.extra[_retried] = true;
      handler.resolve(await _dio.fetch<dynamic>(options));
    } on DioException catch (e) {
      handler.next(e);
    } catch (_) {
      handler.next(err);
    }
  }
}

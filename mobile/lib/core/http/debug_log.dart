import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

/// One line per request in DEBUG builds (Day 34 story 9): method, path, status
/// and the problem's `code`. Never headers or bodies, so no token is printed.
/// Release builds don't add it.
class DebugLog extends Interceptor {
  DebugLog(this.tag);

  final String tag;

  @override
  void onRequest(RequestOptions options, RequestInterceptorHandler handler) {
    debugPrint('[$tag] → ${options.method} ${options.uri.path}');
    handler.next(options);
  }

  @override
  void onResponse(Response<dynamic> response, ResponseInterceptorHandler handler) {
    debugPrint('[$tag] ← ${response.statusCode} ${response.requestOptions.uri.path}');
    handler.next(response);
  }

  @override
  void onError(DioException err, ErrorInterceptorHandler handler) {
    final data = err.response?.data;
    final code = data is Map ? (data['code'] ?? data['error']) : null;
    debugPrint(
      '[$tag] ✗ ${err.response?.statusCode ?? err.type.name} '
      '${err.requestOptions.uri.path}${code != null ? ' ($code)' : ''}',
    );
    handler.next(err);
  }
}

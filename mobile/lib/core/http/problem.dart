import 'package:dio/dio.dart';

/// An error from the API, as RFC 9457 problem details (docs/api.md).
///
/// The app decides what to do from [code], which is stable. [detail] is a
/// sentence for people and may change: never switch on it.
class ApiProblem implements Exception {
  const ApiProblem({required this.status, required this.code, required this.detail});

  /// Any failure from a request, as a problem. The server's own problem when it
  /// sent one; `offline` when there was no answer at all; `unexpected` otherwise.
  factory ApiProblem.from(Object error) {
    if (error is ApiProblem) return error;
    if (error is DioException) {
      final response = error.response;
      if (response == null) return offline;
      final data = response.data;
      final status = response.statusCode ?? 0;
      if (data is Map && data['code'] is String) {
        return ApiProblem(
          status: status,
          code: data['code'] as String,
          detail: data['detail'] is String ? data['detail'] as String : '',
        );
      }
      return ApiProblem(
        status: status,
        code: 'unexpected',
        detail: 'Something went wrong ($status). Try again.',
      );
    }
    return const ApiProblem(
      status: 0,
      code: 'unexpected',
      detail: 'Something went wrong. Try again.',
    );
  }

  static const offline = ApiProblem(
    status: 0,
    code: 'offline',
    detail: "Can't reach MeetReady. Check your connection and try again.",
  );

  final int status;
  final String code;
  final String detail;

  /// The session is over (token missing, expired beyond refresh, or the app was
  /// disconnected on the dashboard): only signing in again helps.
  bool get endsSession => code == 'missing_token' || code == 'invalid_token';

  @override
  String toString() => 'ApiProblem($status, $code)';
}

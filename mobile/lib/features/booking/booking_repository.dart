import 'package:dio/dio.dart';

import '../../core/http/problem.dart';
import 'models.dart';

/// One booking's calls to /api/v1 (Day 35). Every call answers with the
/// booking as it is AFTER the call, so the screen never guesses what changed.
/// Every failure comes out as an ApiProblem.
class BookingRepository {
  BookingRepository(this._dio);

  final Dio _dio;

  Future<Booking> get(String id) => _send(() => _dio.get<Map<String, dynamic>>(_path(id)));

  /// Cancels and emails the guest. Safe to repeat: a second cancel answers 200
  /// with the cancelled booking, so retrying after a lost answer is harmless.
  Future<Booking> cancel(String id, {String? reason}) =>
      _send(() => _dio.post<Map<String, dynamic>>('${_path(id)}/cancel', data: {'reason': reason}));

  /// PUT marks the no-show, DELETE removes it: both idempotent by HTTP's own
  /// definition (the no-show is a small resource that exists or doesn't).
  Future<Booking> setNoShow(String id, {required bool noShow}) => _send(
    () => noShow
        ? _dio.put<Map<String, dynamic>>('${_path(id)}/no-show')
        : _dio.delete<Map<String, dynamic>>('${_path(id)}/no-show'),
  );

  /// The id comes from a route (later, from a notification): encoded, so it
  /// can only ever be one path segment.
  static String _path(String id) => 'bookings/${Uri.encodeComponent(id)}';

  Future<Booking> _send(Future<Response<Map<String, dynamic>>> Function() request) async {
    try {
      final response = await request();
      return Booking.fromJson(response.data!);
    } catch (e) {
      throw ApiProblem.from(e);
    }
  }
}

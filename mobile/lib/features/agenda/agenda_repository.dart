import 'package:dio/dio.dart';

import '../../core/http/problem.dart';
import 'models.dart';

/// The agenda's calls to /api/v1 (Day 34). Every failure comes out as an
/// ApiProblem, so the screens handle one error type.
class AgendaRepository {
  AgendaRepository(this._dio);

  final Dio _dio;

  Future<Me> me() => _get('me', Me.fromJson);

  /// Bookings overlapping [from, to), cancelled ones included.
  Future<BookingList> bookings({required DateTime from, required DateTime to}) => _get(
    'bookings',
    BookingList.fromJson,
    query: {'from': from.toUtc().toIso8601String(), 'to': to.toUtc().toIso8601String()},
  );

  Future<T> _get<T>(
    String path,
    T Function(Map<String, dynamic>) parse, {
    Map<String, dynamic>? query,
  }) async {
    try {
      final response = await _dio.get<Map<String, dynamic>>(path, queryParameters: query);
      return parse(response.data!);
    } catch (e) {
      // Also a body that doesn't parse: shown as "unexpected", not a crash.
      throw ApiProblem.from(e);
    }
  }
}

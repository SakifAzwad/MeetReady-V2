import 'package:dio/dio.dart';

import '../../core/http/problem.dart';

/// PUT and DELETE /api/v1/devices/{installId} (Day 36). The FID goes in the
/// body, never in the URL: URLs end up in request logs.
class DeviceRepository {
  DeviceRepository(this._dio);

  final Dio _dio;

  Future<void> register(String installId, String fid) =>
      _send(() => _dio.put<Object?>(_path(installId), data: {'fid': fid}));

  Future<void> remove(String installId) => _send(() => _dio.delete<Object?>(_path(installId)));

  static String _path(String installId) => 'devices/${Uri.encodeComponent(installId)}';

  Future<void> _send(Future<Response<Object?>> Function() request) async {
    try {
      await request();
    } catch (e) {
      throw ApiProblem.from(e);
    }
  }
}

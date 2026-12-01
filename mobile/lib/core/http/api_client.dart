import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../features/auth/auth_controller.dart';
import '../providers.dart';
import 'auth_interceptor.dart';
import 'debug_log.dart';

/// The HTTP client for /api/v1 (Day 34). Relative paths: `get('me')`.
///
/// Timeouts so a dead network fails in seconds instead of spinning forever; the
/// screens then show the "offline" problem with a retry.
final apiProvider = Provider<Dio>((ref) {
  final dio = Dio(
    BaseOptions(
      baseUrl: ref.watch(configProvider).apiBase,
      connectTimeout: const Duration(seconds: 15),
      receiveTimeout: const Duration(seconds: 15),
      headers: {'Accept': 'application/json'},
    ),
  );
  if (kDebugMode) dio.interceptors.add(DebugLog('api'));
  dio.interceptors.add(AuthInterceptor(tokens: ref.watch(tokenManagerProvider), dio: dio));
  ref.onDispose(dio.close);
  return dio;
});

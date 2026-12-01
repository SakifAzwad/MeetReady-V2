import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:meetready/core/config.dart';
import 'package:meetready/core/http/auth_interceptor.dart';
import 'package:meetready/features/auth/oauth_api.dart';
import 'package:meetready/features/auth/token_manager.dart';
import 'package:meetready/features/auth/tokens.dart';

import '../../support/fake_adapter.dart';

/// The refresh logic (Day 34): the part that, done wrong, signs people out at
/// random. Real Dio and real interceptor; only the server is fake.
void main() {
  final now = DateTime.utc(2026, 12, 1, 9);
  final config = AppConfig(origin: Uri.parse('https://meetready.test'));

  late MemoryTokenStore store;
  late List<Map<String, dynamic>> refreshForms;
  late FakeHandler tokenEndpoint;
  late FakeHandler api;
  late List<String?> sentTokens;

  TokenSet tokens({
    String access = 'a1',
    String? refresh = 'r1',
    Duration life = const Duration(hours: 1),
  }) => TokenSet(accessToken: access, refreshToken: refresh, expiresAt: now.add(life));

  ({TokenManager manager, Dio dio, FakeAdapter apiAdapter}) build() {
    final oauthAdapter = FakeAdapter((request) {
      if (request.path.endsWith('/token')) {
        refreshForms.add(Map<String, dynamic>.from(request.data as Map));
      }
      return tokenEndpoint(request);
    });
    final manager = TokenManager(
      store: store,
      oauth: OAuthApi(config, fakeDio(oauthAdapter)),
      clock: () => now,
    );
    final apiAdapter = FakeAdapter((request) {
      sentTokens.add(request.headers['Authorization'] as String?);
      return api(request);
    });
    final dio = fakeDio(apiAdapter, baseUrl: config.apiBase);
    dio.interceptors.add(AuthInterceptor(tokens: manager, dio: dio));
    return (manager: manager, dio: dio, apiAdapter: apiAdapter);
  }

  /// The server's answers: a2 is the only access token it accepts.
  FakeReply acceptsOnlyA2(RequestOptions request) => request.headers['Authorization'] == 'Bearer a2'
      ? const FakeReply(200, {'ok': true})
      : const FakeReply(401, {'code': 'invalid_token', 'detail': 'Expired.'});

  Future<FakeReply> rotates(RequestOptions request) async {
    // Slow enough that a second 401 arrives while the refresh is running.
    await Future<void>.delayed(const Duration(milliseconds: 20));
    return const FakeReply(200, {'access_token': 'a2', 'refresh_token': 'r2', 'expires_in': 3600});
  }

  setUp(() {
    store = MemoryTokenStore(tokens());
    refreshForms = [];
    sentTokens = [];
    tokenEndpoint = rotates;
    api = acceptsOnlyA2;
  });

  test('two requests hit 401 together: exactly one refresh, both succeed', () async {
    final (:manager, :dio, apiAdapter: _) = build();

    final responses = await Future.wait([dio.get<dynamic>('bookings'), dio.get<dynamic>('me')]);

    expect(responses.map((r) => r.statusCode), [200, 200]);
    expect(refreshForms, hasLength(1), reason: 'a second refresh would reuse r1 and be refused');
    expect(refreshForms.single, {
      'grant_type': 'refresh_token',
      'refresh_token': 'r1',
      'client_id': AppConfig.clientId,
      'resource': AppConfig.resource,
    });
    expect(store.value?.refreshToken, 'r2', reason: 'the rotated token is saved');
    expect(manager.currentAccessToken, 'a2');
  });

  test('a token about to expire is refreshed before the request, not after a 401', () async {
    store = MemoryTokenStore(tokens(life: const Duration(seconds: 30)));
    final (manager: _, :dio, apiAdapter: _) = build();

    await dio.get<dynamic>('me');

    expect(sentTokens, ['Bearer a2']);
    expect(refreshForms, hasLength(1));
  });

  test('the server refuses the refresh: session ends, storage is wiped', () async {
    tokenEndpoint = (_) => const FakeReply(400, {'error': 'invalid_grant'});
    final (:manager, :dio, apiAdapter: _) = build();
    final ended = manager.sessionEnded.first;

    await expectLater(
      dio.get<dynamic>('me'),
      throwsA(isA<DioException>().having((e) => e.response?.statusCode, 'status', 401)),
    );
    await ended;
    expect(store.value, isNull);
    expect(manager.hasSession, isFalse);
  });

  test('still 401 after a refresh: gives up after one retry, no loop', () async {
    api = (_) => const FakeReply(401, {'code': 'invalid_token', 'detail': 'Disconnected.'});
    final (manager: _, :dio, :apiAdapter) = build();

    await expectLater(dio.get<dynamic>('me'), throwsA(isA<DioException>()));

    expect(apiAdapter.requests, hasLength(2));
    expect(refreshForms, hasLength(1));
  });

  test('offline during the refresh: the session is kept', () async {
    tokenEndpoint = (request) =>
        throw DioException.connectionError(requestOptions: request, reason: 'offline');
    final (:manager, :dio, apiAdapter: _) = build();
    var ended = false;
    manager.sessionEnded.listen((_) => ended = true);

    await expectLater(
      dio.get<dynamic>('me'),
      throwsA(isA<DioException>().having((e) => e.response, 'response', isNull)),
    );
    expect(ended, isFalse);
    expect(store.value?.refreshToken, 'r1', reason: 'being offline is not signing out');
  });

  test('sign-out wipes storage and revokes the refresh token', () async {
    final revoked = <Map<String, dynamic>>[];
    tokenEndpoint = (request) {
      revoked.add(Map<String, dynamic>.from(request.data as Map));
      return const FakeReply(200);
    };
    final (:manager, dio: _, apiAdapter: _) = build();
    await manager.load();

    await manager.signOut();
    await Future<void>.delayed(const Duration(milliseconds: 10)); // the revoke isn't awaited

    expect(store.value, isNull);
    expect(revoked.single, {
      'token': 'r1',
      'token_type_hint': 'refresh_token',
      'client_id': AppConfig.clientId,
    });
  });
}

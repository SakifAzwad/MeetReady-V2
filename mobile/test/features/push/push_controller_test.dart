import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:meetready/core/local_store.dart';
import 'package:meetready/features/auth/auth_controller.dart';
import 'package:meetready/features/push/device_repository.dart';
import 'package:meetready/features/push/install_id.dart';
import 'package:meetready/features/push/push_controller.dart';
import 'package:meetready/features/push/push_service.dart';

import '../../support/fake_adapter.dart';
import 'fake_push_service.dart';

/// The phone's registration for notifications (Day 36). Real Dio and the real
/// repository; Firebase and the server are fakes.
class _FixedAuth extends AuthController {
  _FixedAuth(this.status);

  final AuthStatus status;

  @override
  Future<AuthStatus> build() async => status;
}

/// The FID arrives on a stream and the PUT follows: let both run.
Future<void> settle() => Future<void>.delayed(const Duration(milliseconds: 20));

/// A launch: auth read from storage first (the fake is async, like the real one), then the
/// controller as it is after that, signed in or not.
Future<PushStatus> launched(ProviderContainer c) async {
  await c.read(authProvider.future);
  await settle();
  return c.read(pushControllerProvider.future);
}

void main() {
  late FakePushService push;
  late MemoryLocalStore store;
  late List<RequestOptions> calls;
  late FakeHandler server;

  setUp(() {
    push = FakePushService();
    store = MemoryLocalStore();
    calls = [];
    server = (_) =>
        const FakeReply(200, {'installId': 'x', 'updatedAt': '2026-12-01T09:00:00.000Z'});
  });

  ProviderContainer container({AuthStatus auth = AuthStatus.signedIn}) {
    final adapter = FakeAdapter((request) {
      calls.add(request);
      return server(request);
    });
    final c = ProviderContainer(
      retry: (_, _) => null,
      overrides: [
        pushServiceProvider.overrideWithValue(push),
        localStoreProvider.overrideWithValue(store),
        deviceRepositoryProvider.overrideWithValue(
          DeviceRepository(fakeDio(adapter, baseUrl: 'https://meetready.test/api/v1/')),
        ),
        authProvider.overrideWith(() => _FixedAuth(auth)),
      ],
    );
    addTearDown(c.dispose);
    // Listened, like the app root does (`ref.listen` in MeetReadyApp). Riverpod 3 doesn't rebuild a
    // provider nobody listens to: when the fake auth finished loading, the controller would wait for
    // a rebuild that never ran, and `.future` would hang (Day 36 story 8).
    c.listen(pushControllerProvider, (_, _) {});
    return c;
  }

  List<String> sent() => [for (final r in calls) '${r.method} ${r.uri.path}'];

  test(
    'signed in, notifications allowed: PUT with the FID, under one install id for good',
    () async {
      final status = await launched(container());
      await settle();

      expect(status.showCard, isFalse);
      expect(push.registers, 1);
      final id = store.values[installIdKey]!;
      expect(sent(), ['PUT /api/v1/devices/$id']);
      expect(calls.single.data, {'fid': 'fid-1'});

      // The next launch: a new process, so a new Firebase (a shared fake would also reach the first
      // launch's still-open listener), the same storage: the same id, registered again.
      push = FakePushService();
      await launched(container());
      await settle();
      expect(sent(), ['PUT /api/v1/devices/$id', 'PUT /api/v1/devices/$id']);
    },
  );

  test(
    'not allowed yet: nothing is sent and the card shows; Turn on asks Android, then registers',
    () async {
      push.permitted = false;
      final c = container();
      expect((await launched(c)).showCard, isTrue);
      expect(calls, isEmpty);
      expect(push.permissionRequests, 0, reason: 'never asked at launch');

      await c.read(pushControllerProvider.notifier).enable();
      await settle();

      expect(push.permissionRequests, 1);
      expect(c.read(pushControllerProvider).value!.showCard, isFalse);
      expect(sent(), hasLength(1));
    },
  );

  test('refused: the card stays, saying where to turn them on; nothing is sent', () async {
    push
      ..permitted = false
      ..grantOnRequest = false;
    final c = container();
    await launched(c);
    await c.read(pushControllerProvider.notifier).enable();

    final status = c.read(pushControllerProvider).value!;
    expect(status.refused, isTrue);
    expect(status.showCard, isTrue);
    expect(calls, isEmpty);
  });

  test('signed out: nothing is registered, even with notifications allowed', () async {
    await launched(container(auth: AuthStatus.signedOut));
    await settle();
    expect(push.registers, 0);
    expect(calls, isEmpty);
  });

  test('Firebase changes the FID: the new one is sent', () async {
    final c = container();
    await launched(c);
    await settle();
    push.registered.add('fid-2');
    await settle();

    expect(calls.map((r) => (r.data as Map)['fid']), ['fid-1', 'fid-2']);
  });

  test('offline at launch: no error to the screen; the next launch tries again', () async {
    server = (_) => throw StateError('no network');
    final status = await launched(container());
    await settle();
    expect(status.allowed, isTrue);
  });

  test('"Not now" closes the card for good', () async {
    push.permitted = false;
    final c = container();
    await launched(c);
    await c.read(pushControllerProvider.notifier).dismiss();
    expect(c.read(pushControllerProvider).value!.showCard, isFalse);

    expect((await launched(container())).showCard, isFalse);
  });

  test('sign-out: the server forgets the phone, then FCM forgets the FID, even offline', () async {
    final c = container();
    await launched(c);
    await settle();
    final id = store.values[installIdKey]!;

    await c.read(pushDevicesProvider).forget();
    expect(sent().last, 'DELETE /api/v1/devices/$id');
    expect(push.unregisters, 1);

    server = (_) => throw StateError('no network');
    await c.read(pushDevicesProvider).forget();
    expect(
      push.unregisters,
      2,
      reason: 'a dead FID reaches nothing; the server drops it at its next send',
    );
  });
}

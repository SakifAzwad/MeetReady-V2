import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/http/api_client.dart';
import '../../core/local_store.dart';
import '../auth/auth_controller.dart';
import 'device_repository.dart';
import 'install_id.dart';
import 'push_service.dart';

final deviceRepositoryProvider = Provider<DeviceRepository>(
  (ref) => DeviceRepository(ref.watch(apiProvider)),
);

/// This phone's registration with the server (Day 36). Plain methods that
/// never throw: a notification is a convenience, and a failed registration
/// (offline at launch) is simply tried again at the next launch.
class PushDevices {
  PushDevices({required this.push, required this.store, required this.devices});

  final PushService push;
  final LocalStore store;
  final DeviceRepository devices;

  /// PUT this install's FID, as FCM delivered it. Every launch while signed in
  /// with notifications allowed: idempotent, and it repairs anything the server
  /// lost (a Disconnect, then signing in again).
  Future<bool> register(String fid) async {
    try {
      await devices.register(await installIdOf(store), fid);
      debugPrint('[push] registered');
      return true;
    } catch (e) {
      debugPrint('[push] not registered: $e');
      return false;
    }
  }

  /// At sign-out, BEFORE the tokens are wiped (the DELETE needs them): the
  /// server forgets this phone, and FCM forgets its FID too, so even if the
  /// DELETE didn't get through (offline), the old FID reaches nothing and the
  /// server drops it at the next send (UNREGISTERED). Waits 5 s at most.
  Future<void> forget() async {
    final installId = await store.read(installIdKey);
    if (installId != null) {
      try {
        await devices.remove(installId).timeout(const Duration(seconds: 5));
      } catch (e) {
        debugPrint('[push] server not told: $e');
      }
    }
    await unregister();
  }

  /// When the session ended without us (the server refused a refresh): no
  /// token to call the API with, so only FCM can be told.
  Future<void> unregister() async {
    try {
      await push.unregister();
    } catch (e) {
      debugPrint('[push] FCM not told: $e');
    }
  }
}

final pushDevicesProvider = Provider<PushDevices>(
  (ref) => PushDevices(
    push: ref.watch(pushServiceProvider),
    store: ref.watch(localStoreProvider),
    devices: ref.watch(deviceRepositoryProvider),
  ),
);

/// What the agenda's notifications card needs to know.
class PushStatus {
  const PushStatus({required this.allowed, required this.refused, required this.dismissed});

  /// Android lets the app show notifications.
  final bool allowed;

  /// The host was asked and said no (or Android no longer asks): only Settings can turn them on.
  final bool refused;

  /// The host closed the card; it stays closed.
  final bool dismissed;

  bool get showCard => !allowed && !dismissed;

  PushStatus copyWith({bool? refused, bool? dismissed}) => PushStatus(
    allowed: allowed,
    refused: refused ?? this.refused,
    dismissed: dismissed ?? this.dismissed,
  );
}

const _dismissedKey = 'meetready.push.cardDismissed';

/// Notifications for the signed-in host (Day 36).
///
/// Rebuilt when the auth state changes, so signing in registers the phone, and
/// at every launch it registers again (cheap and idempotent). While signed in
/// with notifications allowed, every FID FCM delivers is sent to the server.
///
/// It never asks for the permission by itself: the agenda's card asks, when the
/// host chooses to. Someone asked before they've seen the app tends to say no,
/// and on Android a "no" twice is final.
class PushController extends AsyncNotifier<PushStatus> {
  @override
  Future<PushStatus> build() async {
    // Every watch before the first await: what this provider depends on is decided up front.
    final push = ref.watch(pushServiceProvider);
    final devices = ref.watch(pushDevicesProvider);
    final store = ref.watch(localStoreProvider);
    final signedIn = ref.watch(authProvider.select((auth) => auth.value)) == AuthStatus.signedIn;
    final allowed = await push.isPermitted();
    final dismissed = await store.read(_dismissedKey) == '1';
    // Rebuilt meanwhile (signed out during the await): the newer build does the registering.
    if (signedIn && allowed && ref.mounted) {
      // Firebase's order: listen, then register; the FID arrives on the stream
      // (now, and again if Firebase ever changes it).
      final sub = push.registrations.listen((fid) => unawaited(devices.register(fid)));
      ref.onDispose(sub.cancel);
      try {
        await push.register();
      } catch (e) {
        debugPrint('[push] FCM registration failed: $e'); // offline: next launch
      }
    }
    return PushStatus(allowed: allowed, refused: false, dismissed: dismissed);
  }

  /// "Turn on": Android's prompt. Allowed → build again, which registers.
  Future<void> enable() async {
    final allowed = await ref.read(pushServiceProvider).requestPermission();
    if (!ref.mounted) return;
    if (allowed) {
      ref.invalidateSelf();
      await future;
    } else {
      state = AsyncData(state.requireValue.copyWith(refused: true));
    }
  }

  /// "Not now" / "OK": the card goes, for good. Notifications can still be
  /// turned on later in Android's settings; the next launch registers then.
  Future<void> dismiss() async {
    await ref.read(localStoreProvider).write(_dismissedKey, '1');
    if (ref.mounted) state = AsyncData(state.requireValue.copyWith(dismissed: true));
  }
}

final pushControllerProvider = AsyncNotifierProvider<PushController, PushStatus>(
  PushController.new,
);

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// A notification the host tapped, or one that arrived while the app was open.
/// Built from the message's data (the server sends `bookingId` and `change`).
class PushMessage {
  const PushMessage({required this.bookingId, required this.title, required this.body});

  final String bookingId;
  final String title;
  final String body;

  /// Null for a message without a booking id (nothing to open).
  static PushMessage? fromData(Map<String, dynamic> data, {String? title, String? body}) {
    final id = data['bookingId'];
    if (id is! String || id.isEmpty) return null;
    return PushMessage(bookingId: id, title: title ?? '', body: body ?? '');
  }
}

/// Everything the app needs from push notifications (Day 36), behind one
/// interface: Firebase's plugins need a real phone, so the tests swap in a fake
/// and drive every path (permission, registration, taps) without one.
abstract interface class PushService {
  /// May the app show notifications now? (Android 13+ asks; before that, yes.)
  Future<bool> isPermitted();

  /// Shows Android's prompt (13+). Answers whether notifications are allowed.
  /// After two refusals Android stops showing it and this answers false at once.
  Future<bool> requestPermission();

  /// Registers this install with FCM. Its address, the Firebase Installation ID
  /// (FID), arrives on [registrations], not as a return value: listen first.
  Future<void> register();

  /// This install's FID: after every [register], and again whenever Firebase
  /// changes it (rare: data cleared, a restore).
  Stream<String> get registrations;

  /// FCM forgets this install's FID: nothing more reaches it until [register].
  Future<void> unregister();

  /// The notification whose tap started the app from closed, if any.
  Future<PushMessage?> initialTap();

  /// Taps on a notification while the app was in the background.
  Stream<PushMessage> get taps;

  /// Notifications that arrived while the app was open (Android doesn't show those).
  Stream<PushMessage> get arrivals;
}

class FirebasePushService implements PushService {
  // A getter, not a field: FirebaseMessaging.instance needs Firebase.initializeApp() first,
  // which main() does; nothing touches it before a method is called.
  FirebaseMessaging get _fcm => FirebaseMessaging.instance;

  static bool _allowed(NotificationSettings s) =>
      s.authorizationStatus == AuthorizationStatus.authorized ||
      s.authorizationStatus == AuthorizationStatus.provisional;

  @override
  Future<bool> isPermitted() async => _allowed(await _fcm.getNotificationSettings());

  @override
  Future<bool> requestPermission() async => _allowed(await _fcm.requestPermission());

  // Firebase Installation IDs (Day 36 story 7): firebase_messaging 17 deprecated the
  // registration-token calls (getToken, onTokenRefresh, deleteToken), and Firebase
  // says not to mix the two. FID mode is on in the manifest
  // (firebase_messaging_installation_id_enabled).
  @override
  Future<void> register() => _fcm.register();

  @override
  Stream<String> get registrations => _fcm.onRegistered;

  @override
  Future<void> unregister() => _fcm.unregister();

  @override
  Future<PushMessage?> initialTap() async => _toMessage(await _fcm.getInitialMessage());

  @override
  Stream<PushMessage> get taps => FirebaseMessaging.onMessageOpenedApp
      .map(_toMessage)
      .where((m) => m != null)
      .cast<PushMessage>();

  @override
  Stream<PushMessage> get arrivals =>
      FirebaseMessaging.onMessage.map(_toMessage).where((m) => m != null).cast<PushMessage>();

  static PushMessage? _toMessage(RemoteMessage? message) => message == null
      ? null
      : PushMessage.fromData(
          message.data,
          title: message.notification?.title,
          body: message.notification?.body,
        );
}

final pushServiceProvider = Provider<PushService>((ref) => FirebasePushService());

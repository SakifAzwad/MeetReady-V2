import 'dart:async';

import 'package:meetready/features/push/push_service.dart';

/// Stands in for Firebase (Day 36): the tests decide what Android allows, what
/// FID FCM gives, and when a notification arrives or is tapped.
class FakePushService implements PushService {
  FakePushService({this.permitted = true, this.grantOnRequest = true, this.fid = 'fid-1'});

  bool permitted;
  bool grantOnRequest;

  /// What FCM hands out on register() (null: Play services couldn't register).
  String? fid;
  PushMessage? initial;
  int permissionRequests = 0;
  int registers = 0;
  int unregisters = 0;

  final registered = StreamController<String>.broadcast();
  final tapped = StreamController<PushMessage>.broadcast();
  final arrived = StreamController<PushMessage>.broadcast();

  @override
  Future<bool> isPermitted() async => permitted;

  @override
  Future<bool> requestPermission() async {
    permissionRequests++;
    permitted = grantOnRequest;
    return permitted;
  }

  /// Like FCM: the FID arrives on the stream, not as the result.
  @override
  Future<void> register() async {
    registers++;
    final id = fid;
    if (id != null) registered.add(id);
  }

  @override
  Stream<String> get registrations => registered.stream;

  @override
  Future<void> unregister() async => unregisters++;

  @override
  Future<PushMessage?> initialTap() async => initial;

  @override
  Stream<PushMessage> get taps => tapped.stream;

  @override
  Stream<PushMessage> get arrivals => arrived.stream;
}

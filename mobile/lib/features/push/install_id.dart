import 'dart:math';

import '../../core/local_store.dart';

/// This install of the app, as the server knows it (Day 36): the key of its
/// row in `push_devices`. Made once, kept in secure storage, gone with the app.
///
/// A random UUID rather than anything from the phone (Android's ids are either
/// shared with other apps or reset on their own schedule): it identifies the
/// install, nothing more, and a reinstall is rightly a new device.
const installIdKey = 'meetready.installId';

Future<String> installIdOf(LocalStore store, {Random? random}) async {
  final existing = await store.read(installIdKey);
  if (existing != null) return existing;
  final id = newUuidV4(random ?? Random.secure());
  await store.write(installIdKey, id);
  return id;
}

/// RFC 9562 version 4: 122 random bits, with the version (4) and variant (10)
/// bits set. Random.secure() in the app: the id shouldn't be guessable, since
/// it's what a DELETE names.
String newUuidV4(Random random) {
  final bytes = List<int>.generate(16, (_) => random.nextInt(256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-'
      '${hex.substring(16, 20)}-${hex.substring(20)}';
}

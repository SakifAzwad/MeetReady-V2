import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:meetready/core/local_store.dart';
import 'package:meetready/features/push/install_id.dart';

/// The install id (Day 36): a UUID the server accepts (`z.uuid()`), made once.
void main() {
  final uuid = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');

  test('version 4, variant 10, lower-case hex: what the server validates', () {
    final random = Random(1);
    for (var i = 0; i < 200; i++) {
      expect(newUuidV4(random), matches(uuid));
    }
  });

  test('made once, then read back: the same phone keeps one row on the server', () async {
    final store = MemoryLocalStore();
    final first = await installIdOf(store);
    expect(await installIdOf(store), first);
    expect(store.values[installIdKey], first);
  });
}

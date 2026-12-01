import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Small values the app keeps between launches (Day 36): the install id, and
/// whether the host dismissed the notifications card. In secure storage like
/// the tokens: the install id names this phone to the server, and like the
/// tokens it stays out of backups (a restored phone is a new install).
abstract interface class LocalStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
}

class SecureLocalStore implements LocalStore {
  SecureLocalStore([FlutterSecureStorage? storage]) : _storage = storage ?? FlutterSecureStorage();

  final FlutterSecureStorage _storage;

  @override
  Future<String?> read(String key) => _storage.read(key: key);

  @override
  Future<void> write(String key, String value) => _storage.write(key: key, value: value);
}

/// For tests.
class MemoryLocalStore implements LocalStore {
  final values = <String, String>{};

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async => values[key] = value;
}

final localStoreProvider = Provider<LocalStore>((ref) => SecureLocalStore());

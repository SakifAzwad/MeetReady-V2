import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// The tokens of one signed-in session.
class TokenSet {
  const TokenSet({required this.accessToken, required this.refreshToken, required this.expiresAt});

  /// From the token endpoint's JSON (`access_token`, `refresh_token`,
  /// `expires_in` in seconds). [now] is when the response arrived.
  factory TokenSet.fromTokenResponse(Map<String, dynamic> json, DateTime now) {
    final expiresIn = json['expires_in'];
    return TokenSet(
      accessToken: json['access_token'] as String,
      refreshToken: json['refresh_token'] as String?,
      expiresAt: now.toUtc().add(Duration(seconds: expiresIn is num ? expiresIn.toInt() : 3600)),
    );
  }

  /// A JWT, sent as `Authorization: Bearer …`. Lives an hour.
  final String accessToken;

  /// Gets a new pair. Rotates: each one works ONCE (the server's reuse
  /// interval is 0), which is why only one refresh may run at a time.
  final String? refreshToken;

  /// UTC.
  final DateTime expiresAt;

  bool expiresWithin(Duration margin, DateTime now) => !expiresAt.isAfter(now.toUtc().add(margin));

  String encode() => jsonEncode({
    'accessToken': accessToken,
    'refreshToken': refreshToken,
    'expiresAt': expiresAt.toUtc().toIso8601String(),
  });

  /// Null for anything unreadable: a broken entry means "signed out", not a crash.
  static TokenSet? decode(String? raw) {
    if (raw == null) return null;
    try {
      final json = jsonDecode(raw) as Map<String, dynamic>;
      return TokenSet(
        accessToken: json['accessToken'] as String,
        refreshToken: json['refreshToken'] as String?,
        expiresAt: DateTime.parse(json['expiresAt'] as String).toUtc(),
      );
    } catch (_) {
      return null;
    }
  }
}

/// Where the session is kept between launches.
abstract interface class TokenStore {
  Future<TokenSet?> read();
  Future<void> write(TokenSet tokens);
  Future<void> clear();
}

/// Android: values encrypted with AES-GCM, its key wrapped by an RSA key in the
/// Android Keystore (the plugin's default ciphers since v10). One entry for the
/// whole set, so a write can't leave a new access token beside an old refresh
/// token.
class SecureTokenStore implements TokenStore {
  SecureTokenStore([FlutterSecureStorage? storage]) : _storage = storage ?? FlutterSecureStorage();

  static const _key = 'meetready.session';
  final FlutterSecureStorage _storage;

  @override
  Future<TokenSet?> read() async => TokenSet.decode(await _storage.read(key: _key));

  @override
  Future<void> write(TokenSet tokens) => _storage.write(key: _key, value: tokens.encode());

  @override
  Future<void> clear() => _storage.delete(key: _key);
}

/// For tests.
class MemoryTokenStore implements TokenStore {
  MemoryTokenStore([this.value]);

  TokenSet? value;

  @override
  Future<TokenSet?> read() async => value;

  @override
  Future<void> write(TokenSet tokens) async {
    value = tokens;
  }

  @override
  Future<void> clear() async {
    value = null;
  }
}

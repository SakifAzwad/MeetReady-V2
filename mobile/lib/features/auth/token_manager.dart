import 'dart:async';

import 'package:flutter/foundation.dart';

import 'oauth_api.dart';
import 'tokens.dart';

/// Owns the session's tokens (Day 34): reads them once from secure storage,
/// hands out a valid access token, and refreshes it.
///
/// The one rule that matters: ONE refresh at a time. Refresh tokens rotate and
/// work once (the server's reuse interval is 0). If two requests each refreshed
/// with the same refresh token, the second would be refused and the app signed
/// out. So every caller during a refresh gets the same Future.
class TokenManager {
  TokenManager({
    required this._store,
    required this._oauth,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  final TokenStore _store;
  final OAuthApi _oauth;
  final DateTime Function() _clock;

  /// Refresh this long before expiry, not at it: a token that expires while a
  /// request is in flight costs a 401 and a retry.
  static const refreshMargin = Duration(seconds: 60);

  TokenSet? _tokens;
  Future<void>? _loading;
  Future<String?>? _refreshing;
  final _ended = StreamController<void>.broadcast();

  /// Fires when the server ends the session (a refresh it refused). The app then
  /// shows the sign-in screen.
  Stream<void> get sessionEnded => _ended.stream;

  bool get hasSession => _tokens != null;

  /// The access token held now, without refreshing.
  String? get currentAccessToken => _tokens?.accessToken;

  /// Reads secure storage once; later calls wait for the same read.
  Future<void> load() => _loading ??= _readStore();

  Future<void> _readStore() async {
    final stored = await _store.read();
    _tokens ??= stored; // a sign-in that finished first wins
  }

  Future<void> startSession(TokenSet tokens) async {
    _tokens = tokens;
    await _store.write(tokens);
  }

  /// A token to send now, refreshed first if it expires within [refreshMargin].
  /// Null when signed out. Throws when a needed refresh couldn't reach the server.
  Future<String?> accessToken() async {
    await load();
    final tokens = _tokens;
    if (tokens == null) return null;
    if (tokens.expiresWithin(refreshMargin, _clock())) return refresh();
    return tokens.accessToken;
  }

  /// A new access token. Every caller while one is running shares it.
  /// Null when the server refused (the session has ended); throws when the server
  /// couldn't be reached (the session is kept: being offline isn't signing out).
  Future<String?> refresh() =>
      _refreshing ??= _refresh().whenComplete(() => _refreshing = null);

  Future<String?> _refresh() async {
    await load();
    final current = _tokens;
    final refreshToken = current?.refreshToken;
    if (current == null || refreshToken == null) {
      await _end(current == null ? 'no session to refresh' : 'no refresh token');
      return null;
    }
    try {
      final next = await _oauth.refresh(refreshToken, _clock());
      // A server may skip rotation and send no new refresh token: keep the old one then.
      final merged = next.refreshToken != null
          ? next
          : TokenSet(
              accessToken: next.accessToken,
              refreshToken: refreshToken,
              expiresAt: next.expiresAt,
            );
      _tokens = merged;
      await _store.write(merged);
      return merged.accessToken;
    } on OAuthRejected catch (e) {
      await _end('refresh refused: ${e.error}');
      return null;
    }
  }

  /// Signing out on purpose: forget the tokens here, and ask the server to
  /// revoke the refresh token so a copy of it is useless too.
  ///
  /// The revoke isn't awaited: offline it would hold the sign-out screen for
  /// the whole timeout, and it's best effort anyway (OAuthApi.revoke).
  Future<void> signOut() async {
    final refreshToken = _tokens?.refreshToken;
    _tokens = null;
    await _store.clear();
    if (refreshToken != null) unawaited(_oauth.revoke(refreshToken));
  }

  Future<void> _end(String reason) async {
    debugPrint('[auth] session ended: $reason');
    _tokens = null;
    await _store.clear();
    _ended.add(null);
  }

  Future<void> dispose() => _ended.close();
}

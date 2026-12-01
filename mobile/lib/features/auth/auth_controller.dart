import 'package:flutter/foundation.dart';
import 'package:flutter_appauth/flutter_appauth.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';
import 'browser_sign_in.dart';
import 'oauth_api.dart';
import 'token_manager.dart';
import 'tokens.dart';

/// The auth objects, built once and shared. Tests override the store, the
/// browser and the HTTP clients.
final tokenStoreProvider = Provider<TokenStore>((ref) => SecureTokenStore());

final oauthApiProvider = Provider<OAuthApi>((ref) => OAuthApi(ref.watch(configProvider)));

final tokenManagerProvider = Provider<TokenManager>((ref) {
  final manager = TokenManager(
    store: ref.watch(tokenStoreProvider),
    oauth: ref.watch(oauthApiProvider),
    clock: ref.watch(clockProvider),
  );
  ref.onDispose(manager.dispose);
  return manager;
});

final browserSignInProvider = Provider<BrowserSignIn>(
  (ref) => AppAuthBrowserSignIn(ref.watch(configProvider)),
);

enum AuthStatus { signedOut, signedIn }

enum SignInResult { signedIn, cancelled }

/// Signed in or not: the one value the router redirects on (Day 34).
///
/// Loading while secure storage is read at launch (the splash screen), then
/// signedIn or signedOut. It also listens for TokenManager ending the session
/// (a refresh the server refused), so a revoked app lands on sign-in from any
/// screen without each screen checking.
class AuthController extends AsyncNotifier<AuthStatus> {
  @override
  Future<AuthStatus> build() async {
    final tokens = ref.watch(tokenManagerProvider);
    final sub = tokens.sessionEnded.listen((_) {
      state = const AsyncData(AuthStatus.signedOut);
    });
    ref.onDispose(sub.cancel);
    await tokens.load();
    return tokens.hasSession ? AuthStatus.signedIn : AuthStatus.signedOut;
  }

  /// Browser first (code + PKCE verifier), then the code exchange here.
  /// Throws OAuthRejected or a DioException when it fails; the screen words it.
  Future<SignInResult> signIn() async {
    AuthorizationResult? result;
    try {
      result = await ref.read(browserSignInProvider).authorize();
    } on FlutterAppAuthUserCancelledException {
      debugPrint('[auth] browser closed without signing in');
      return SignInResult.cancelled; // closed the browser: not an error
    } catch (e) {
      debugPrint('[auth] browser sign-in failed: $e');
      rethrow;
    }
    if (result == null) {
      debugPrint('[auth] browser came back without a code');
      return SignInResult.cancelled;
    }
    debugPrint('[auth] got a code; exchanging it');

    final tokens = await ref
        .read(oauthApiProvider)
        .exchangeCode(
          code: result.code,
          codeVerifier: result.codeVerifier,
          now: ref.read(clockProvider)(),
        );
    await ref.read(tokenManagerProvider).startSession(tokens);
    debugPrint('[auth] signed in');
    if (ref.mounted) state = const AsyncData(AuthStatus.signedIn);
    return SignInResult.signedIn;
  }

  Future<void> signOut() async {
    await ref.read(tokenManagerProvider).signOut();
    if (ref.mounted) state = const AsyncData(AuthStatus.signedOut);
  }
}

final authProvider = AsyncNotifierProvider<AuthController, AuthStatus>(AuthController.new);

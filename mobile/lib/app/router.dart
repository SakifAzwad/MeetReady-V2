import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../features/agenda/agenda_screen.dart';
import '../features/auth/auth_controller.dart';
import '../features/auth/sign_in_screen.dart';
import '../features/booking/booking_screen.dart';

/// Where the app can go, and the one rule for who may go there (Day 34).
///
/// The redirect is the only place that knows about signing in: screens never
/// push the sign-in page themselves. When the auth state changes (sign-in,
/// sign-out, a session the server ended), refreshListenable re-runs the
/// redirect, and the user lands on the right screen from wherever they were.
final routerProvider = Provider<GoRouter>((ref) {
  // go_router listens to a Listenable, Riverpod has providers: this bridges them.
  final auth = ValueNotifier<AsyncValue<AuthStatus>>(const AsyncLoading());
  ref.listen(authProvider, (_, next) => auth.value = next, fireImmediately: true);

  final router = GoRouter(
    initialLocation: '/splash',
    refreshListenable: auth,
    redirect: (context, state) {
      final at = state.matchedLocation;
      final value = auth.value;
      // Storage unreadable at launch: start from sign-in rather than hang.
      final status = value.hasError ? AuthStatus.signedOut : value.value;
      return switch (status) {
        null => at == '/splash' ? null : '/splash',
        AuthStatus.signedOut => at == '/sign-in' ? null : '/sign-in',
        AuthStatus.signedIn => at == '/sign-in' || at == '/splash' ? '/' : null,
      };
    },
    routes: [
      GoRoute(path: '/splash', builder: (_, _) => const SplashScreen()),
      GoRoute(path: '/sign-in', builder: (_, _) => const SignInScreen()),
      GoRoute(
        path: '/',
        builder: (_, _) => const AgendaScreen(),
        routes: [
          GoRoute(
            path: 'bookings/:id',
            builder: (_, state) => BookingScreen(id: state.pathParameters['id']!),
          ),
        ],
      ),
    ],
  );

  ref.onDispose(() {
    router.dispose();
    auth.dispose();
  });
  return router;
});

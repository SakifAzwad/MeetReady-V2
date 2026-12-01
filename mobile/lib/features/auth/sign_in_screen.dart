import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'auth_controller.dart';
import 'oauth_api.dart';

/// One button: sign in on the web's own page, in the browser (Day 34).
/// The app never shows a password field: Google or email sign-in, 2FA and the
/// consent screen all stay the web's job.
class SignInScreen extends ConsumerStatefulWidget {
  const SignInScreen({super.key});

  @override
  ConsumerState<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends ConsumerState<SignInScreen> {
  bool _busy = false;

  Future<void> _signIn() async {
    setState(() => _busy = true);
    String? error;
    try {
      await ref.read(authProvider.notifier).signIn();
      // Signed in: the router moves to the agenda. Cancelled: stay, no message.
    } on OAuthRejected catch (e) {
      debugPrint('[auth] code exchange refused: ${e.error}');
      error = 'Sign-in didn’t go through. Please try again.';
    } on DioException catch (e) {
      debugPrint('[auth] code exchange failed: ${e.type.name} ${e.response?.statusCode}');
      error = 'Can’t reach MeetReady. Check your connection and try again.';
    } catch (e) {
      debugPrint('[auth] sign-in failed: $e');
      error = 'Sign-in failed. Please try again.';
    }
    if (!mounted) return;
    setState(() => _busy = false);
    if (error != null) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(error)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('MeetReady', style: theme.textTheme.headlineLarge, textAlign: TextAlign.center),
              const SizedBox(height: 8),
              Text(
                'Your meetings, on your phone.',
                style: theme.textTheme.bodyLarge,
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 48),
              FilledButton(
                onPressed: _busy ? null : _signIn,
                child: _busy
                    ? const SizedBox.square(
                        dimension: 20,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('Sign in'),
              ),
              const SizedBox(height: 12),
              Text(
                'Opens MeetReady in your browser.',
                style: theme.textTheme.bodySmall,
                textAlign: TextAlign.center,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// While secure storage is read at launch: a fraction of a second.
class SplashScreen extends StatelessWidget {
  const SplashScreen({super.key});

  @override
  Widget build(BuildContext context) =>
      const Scaffold(body: Center(child: CircularProgressIndicator()));
}

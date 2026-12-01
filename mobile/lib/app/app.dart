import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../features/auth/auth_controller.dart';
import '../features/push/push_controller.dart';
import '../features/push/push_listener.dart';
import 'router.dart';
import 'theme.dart';

class MeetReadyApp extends ConsumerStatefulWidget {
  const MeetReadyApp({super.key});

  @override
  ConsumerState<MeetReadyApp> createState() => _MeetReadyAppState();
}

class _MeetReadyAppState extends ConsumerState<MeetReadyApp> {
  /// Day 36: the snackbar for a notification that arrives while the app is open.
  final _messenger = GlobalKey<ScaffoldMessengerState>();

  /// A notification's booking. After a tap from closed, sign-in is still being read
  /// from storage: wait for it, or the router's redirect would send the splash
  /// screen's target to the agenda and lose the booking. Signed out, the redirect
  /// takes the host to sign-in, then the agenda.
  Future<void> _open(String location) async {
    try {
      await ref.read(authProvider.future);
    } catch (_) {
      // Storage unreadable: the redirect shows sign-in.
    }
    if (mounted) ref.read(routerProvider).go(location);
  }

  @override
  Widget build(BuildContext context) {
    // Day 36: kept alive for the app's life. It registers this phone for notifications at launch
    // and after sign-in, and sends every FID FCM delivers.
    ref.listen(pushControllerProvider, (_, _) {});
    return PushListener(
      open: _open,
      messengerKey: _messenger,
      child: MaterialApp.router(
        title: 'MeetReady',
        theme: buildTheme(Brightness.light),
        darkTheme: buildTheme(Brightness.dark),
        scaffoldMessengerKey: _messenger,
        routerConfig: ref.watch(routerProvider),
      ),
    );
  }
}

import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../agenda/agenda_providers.dart';
import '../booking/booking_providers.dart';
import 'push_service.dart';

/// Where a notification leads: its booking (Day 35's screen, opened by id).
String bookingLocation(String bookingId) => '/bookings/${Uri.encodeComponent(bookingId)}';

/// Turns notifications into navigation (Day 36). Sits above the app, so it
/// works whatever screen is showing:
///
///  - a TAP (app closed, or in the background) opens the booking;
///  - an ARRIVAL while the app is open (Android shows nothing then) refreshes
///    the agenda and that booking, and shows a snackbar with View.
///
/// [open] does the navigating (the app passes the router's `go`), and
/// [messengerKey] is the MaterialApp's, so tests can drive both.
class PushListener extends ConsumerStatefulWidget {
  const PushListener({
    super.key,
    required this.open,
    required this.messengerKey,
    required this.child,
  });

  final Future<void> Function(String location) open;
  final GlobalKey<ScaffoldMessengerState> messengerKey;
  final Widget child;

  @override
  ConsumerState<PushListener> createState() => _PushListenerState();
}

class _PushListenerState extends ConsumerState<PushListener> {
  final _subs = <StreamSubscription<PushMessage>>[];

  @override
  void initState() {
    super.initState();
    final push = ref.read(pushServiceProvider);
    _subs
      ..add(push.taps.listen(_opened))
      ..add(push.arrivals.listen(_arrived));
    // Started by a tap from closed: the message waits here until asked for.
    unawaited(
      push.initialTap().then((m) {
        if (m != null && mounted) _opened(m);
      }, onError: (Object _) {}),
    );
  }

  @override
  void dispose() {
    for (final s in _subs) {
      unawaited(s.cancel());
    }
    super.dispose();
  }

  void _refresh(PushMessage m) {
    ref.invalidate(weekBookingsProvider);
    ref.invalidate(bookingProvider(m.bookingId));
  }

  void _opened(PushMessage m) {
    _refresh(m);
    unawaited(widget.open(bookingLocation(m.bookingId)));
  }

  void _arrived(PushMessage m) {
    _refresh(m);
    widget.messengerKey.currentState
      ?..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text([m.title, m.body].where((t) => t.isNotEmpty).join('\n')),
          duration: const Duration(seconds: 6),
          action: SnackBarAction(
            label: 'View',
            onPressed: () => unawaited(widget.open(bookingLocation(m.bookingId))),
          ),
        ),
      );
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

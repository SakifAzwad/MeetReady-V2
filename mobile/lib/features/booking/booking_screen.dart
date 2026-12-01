import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/color.dart';
import '../../core/http/problem.dart';
import '../../core/providers.dart';
import '../../core/time.dart';
import '../agenda/agenda_providers.dart';
import '../agenda/agenda_screen.dart' show ProblemView;
import '../agenda/models.dart';
import 'booking_providers.dart';
import 'booking_text.dart';
import 'cancel_dialog.dart';
import 'models.dart';

enum _Change { cancel, noShow }

/// One booking: who, when, what they wrote, and what the host can do now
/// (Day 35). Opened from the agenda by id (later, from a notification).
class BookingScreen extends ConsumerStatefulWidget {
  const BookingScreen({super.key, required this.id});

  final String id;

  @override
  ConsumerState<BookingScreen> createState() => _BookingScreenState();
}

class _BookingScreenState extends ConsumerState<BookingScreen> {
  late final AppLifecycleListener _lifecycle;

  /// Fires when the booking's next start or end passes.
  Timer? _boundary;

  /// The change being sent: its button shows a spinner, the others wait.
  _Change? _busy;

  /// A little after the boundary, so the server's clock has passed it too
  /// (the phone's clock may run a second ahead).
  static const _margin = Duration(seconds: 2);

  @override
  void initState() {
    super.initState();
    // Back from the background: the guest may have cancelled meanwhile, or the
    // meeting started. Ask again.
    _lifecycle = AppLifecycleListener(onResume: _refetch);
    ref.listenManual(
      bookingProvider(widget.id),
      (_, next) => _scheduleBoundary(next.value),
      fireImmediately: true,
    );
  }

  @override
  void dispose() {
    _boundary?.cancel();
    _lifecycle.dispose();
    super.dispose();
  }

  void _refetch() => ref.invalidate(bookingProvider(widget.id));

  /// `actions` is true NOW. It changes when the meeting starts (no more
  /// cancel) and when it ends (no-show possible). The screen doesn't decide
  /// either: it asks the server again at those two moments.
  void _scheduleBoundary(Booking? booking) {
    _boundary?.cancel();
    _boundary = null;
    if (booking == null || booking.status != BookingStatus.confirmed) return;
    final now = ref.read(clockProvider)();
    final next = now.isBefore(booking.start)
        ? booking.start
        : now.isBefore(booking.end)
        ? booking.end
        : null;
    if (next == null) return;
    _boundary = Timer(next.difference(now) + _margin, _refetch);
  }

  Future<void> _pullToRefresh() async {
    _refetch();
    try {
      await ref.read(bookingProvider(widget.id).future);
    } catch (e) {
      _say(ApiProblem.from(e).detail);
    }
  }

  Future<void> _cancel(Booking booking) async {
    final answer = await showDialog<CancelAnswer>(
      context: context,
      builder: (_) =>
          CancelDialog(guestFirstName: firstName(booking.guest.name), team: booking.team != null),
    );
    if (answer == null || !mounted) return;
    await _send(
      _Change.cancel,
      (c) => c.cancel(reason: answer.reason),
      done: 'Meeting cancelled. ${firstName(booking.guest.name)} will get an email.',
    );
  }

  Future<void> _setNoShow({required bool noShow}) => _send(
    _Change.noShow,
    (c) => c.setNoShow(noShow: noShow),
    done: noShow ? 'Marked as a no-show.' : 'No-show mark removed.',
  );

  Future<void> _send(
    _Change change,
    Future<void> Function(BookingController controller) send, {
    required String done,
  }) async {
    setState(() => _busy = change);
    try {
      await send(ref.read(bookingProvider(widget.id).notifier));
      _say(done);
    } on ApiProblem catch (problem) {
      // The server's own sentence: "The meeting has started or is over."
      _say(problem.detail);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _open(Uri uri, {required String failed}) async {
    final opened = await ref.read(openLinkProvider)(uri);
    if (!opened) _say(failed);
  }

  void _say(String text) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(content: Text(text.isEmpty ? 'Something went wrong. Try again.' : text)),
      );
  }

  @override
  Widget build(BuildContext context) {
    final booking = ref.watch(bookingProvider(widget.id));
    final clock = ref.watch(hostClockProvider);
    final error = booking.error ?? clock.error;

    final Widget body;
    if (booking.value case final b? when clock.value != null) {
      body = RefreshIndicator(
        onRefresh: _pullToRefresh,
        child: _Details(
          booking: b,
          clock: clock.value!,
          now: ref.watch(clockProvider)(),
          busy: _busy,
          onCancel: () => _cancel(b),
          onNoShow: (noShow) => _setNoShow(noShow: noShow),
          onOpen: _open,
        ),
      );
    } else if (error != null) {
      final problem = ApiProblem.from(error);
      body = problem.code == 'not_found'
          ? const _NotFound()
          : ProblemView(
              problem: problem,
              onRetry: booking.hasError ? _refetch : () => ref.invalidate(meProvider),
            );
    } else {
      body = const Center(child: CircularProgressIndicator());
    }

    return Scaffold(
      appBar: AppBar(title: const Text('Meeting')),
      body: body,
    );
  }
}

class _NotFound extends StatelessWidget {
  const _NotFound();

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.all(32),
    child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        // Another host's booking answers 404 too, on purpose (no "exists but
        // isn't yours"), so the sentence doesn't claim it was deleted.
        const Text("This booking isn't available.", textAlign: TextAlign.center),
        const SizedBox(height: 16),
        OutlinedButton(onPressed: () => context.go('/'), child: const Text('Back to the agenda')),
      ],
    ),
  );
}

class _Details extends StatelessWidget {
  const _Details({
    required this.booking,
    required this.clock,
    required this.now,
    required this.busy,
    required this.onCancel,
    required this.onNoShow,
    required this.onOpen,
  });

  final Booking booking;
  final HostClock clock;
  final DateTime now;
  final _Change? busy;
  final VoidCallback onCancel;
  final void Function(bool noShow) onNoShow;
  final Future<void> Function(Uri uri, {required String failed}) onOpen;

  @override
  Widget build(BuildContext context) {
    final b = booking;
    final theme = Theme.of(context);
    final text = theme.textTheme;
    final cancelled = b.status == BookingStatus.cancelled;
    final time = DateFormat.jm();
    final start = clock.toLocal(b.start);
    final guest = firstName(b.guest.name);
    final guestTime = guestLocalTime(b, clock);
    final otherClock = clock.toLocal(now).timeZoneOffset != now.toLocal().timeZoneOffset;

    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.all(16),
      children: [
        if (cancelled)
          Card(
            color: theme.colorScheme.errorContainer,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    cancelledLine(b),
                    style: text.titleMedium?.copyWith(color: theme.colorScheme.onErrorContainer),
                  ),
                  if (b.cancellationReason case final reason?) ...[
                    const SizedBox(height: 4),
                    Text(
                      'Reason: $reason',
                      style: TextStyle(color: theme.colorScheme.onErrorContainer),
                    ),
                  ],
                ],
              ),
            ),
          ),
        const SizedBox(height: 8),
        Row(
          children: [
            Container(
              width: 4,
              height: 32,
              decoration: BoxDecoration(
                color: cancelled
                    ? theme.disabledColor
                    : parseHexColor(b.color, theme.colorScheme.primary),
                borderRadius: BorderRadius.circular(2),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(child: Text(b.title, style: text.headlineSmall)),
          ],
        ),
        const SizedBox(height: 12),
        Text(DateFormat.MMMMEEEEd().format(start), style: text.titleMedium),
        Text(
          '${time.format(start)} – ${time.format(clock.toLocal(b.end))} '
          '(${lengthOf(b.end.difference(b.start))})',
        ),
        if (otherClock) Text('Times are in ${clock.timeZone}.', style: text.bodySmall),
        if (guestTime != null) Text(guestTime, style: text.bodyMedium),
        if (b.rescheduled || b.noShow || b.bookedThrough != null) ...[
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            runSpacing: 4,
            children: [
              if (b.rescheduled) const Chip(label: Text('Moved')),
              if (b.noShow) const Chip(label: Text('No-show')),
              if (b.bookedThrough case final assistant?)
                Chip(label: Text('Booked through $assistant')),
            ],
          ),
        ],
        if (b.meetUrl case final url? when !cancelled) ...[
          const SizedBox(height: 16),
          FilledButton.icon(
            onPressed: () => onOpen(Uri.parse(url), failed: "Couldn't open the Meet link."),
            icon: const Icon(Icons.videocam_outlined),
            label: const Text('Join Google Meet'),
          ),
        ],
        _Section(
          title: 'Guest',
          children: [
            Text(b.guest.name, style: text.titleMedium),
            InkWell(
              onTap: () => onOpen(
                Uri(scheme: 'mailto', path: b.guest.email),
                failed: 'No email app to open.',
              ),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Text(
                  b.guest.email,
                  style: TextStyle(
                    color: theme.colorScheme.primary,
                    decoration: TextDecoration.underline,
                  ),
                ),
              ),
            ),
          ],
        ),
        if (b.team case final team?)
          _Section(title: 'Team: ${team.name}', children: [Text(hostsLine(b))]),
        if (b.notes case final notes?)
          _Section(title: 'Notes from $guest', children: [SelectableText(notes)]),
        if (b.answers.isNotEmpty)
          _Section(
            title: 'Answers',
            children: [
              for (final a in b.answers) ...[
                Text(a.question, style: text.labelLarge),
                SelectableText(a.answer),
                const SizedBox(height: 8),
              ],
            ],
          ),
        if (b.brief case final brief?) _BriefCard(brief: brief, guest: guest),
        if (b.actions.cancel || b.actions.markNoShow) ...[
          const SizedBox(height: 24),
          const Divider(),
          const SizedBox(height: 8),
          if (b.actions.markNoShow)
            OutlinedButton(
              onPressed: busy == null ? () => onNoShow(!b.noShow) : null,
              child: busy == _Change.noShow
                  ? const _Spinner()
                  : Text(b.noShow ? 'Undo no-show' : "Didn't show up"),
            ),
          if (b.actions.cancel)
            OutlinedButton(
              style: OutlinedButton.styleFrom(foregroundColor: theme.colorScheme.error),
              onPressed: busy == null ? onCancel : null,
              child: busy == _Change.cancel ? const _Spinner() : const Text('Cancel meeting'),
            ),
        ],
      ],
    );
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.title, required this.children});

  final String title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 24),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(title, style: Theme.of(context).textTheme.titleSmall),
        const SizedBox(height: 4),
        ...children,
      ],
    ),
  );
}

/// The AI brief (Day 18), labelled as AI wherever it's shown: the host must
/// know these sentences weren't written by the guest.
class _BriefCard extends StatelessWidget {
  const _BriefCard({required this.brief, required this.guest});

  final Brief brief;
  final String guest;

  @override
  Widget build(BuildContext context) {
    final text = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(top: 24),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text("Written by AI from $guest's answers", style: text.labelMedium),
              const SizedBox(height: 8),
              Text(brief.summary),
              if (brief.agenda.isNotEmpty) ..._list('Agenda', brief.agenda, text),
              if (brief.prepare.isNotEmpty) ..._list('To prepare', brief.prepare, text),
            ],
          ),
        ),
      ),
    );
  }

  static List<Widget> _list(String title, List<String> items, TextTheme text) => [
    const SizedBox(height: 12),
    Text(title, style: text.titleSmall),
    for (final item in items)
      Padding(
        padding: const EdgeInsets.only(top: 4),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('•  '),
            Expanded(child: Text(item)),
          ],
        ),
      ),
  ];
}

class _Spinner extends StatelessWidget {
  const _Spinner();

  @override
  Widget build(BuildContext context) =>
      const SizedBox.square(dimension: 16, child: CircularProgressIndicator(strokeWidth: 2));
}

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/color.dart';
import '../../core/http/problem.dart';
import '../../core/providers.dart';
import '../../core/time.dart';
import '../auth/auth_controller.dart';
import '../push/push_controller.dart';
import 'agenda_providers.dart';
import 'models.dart';

/// The host's bookings, one day at a time, with the week in a strip (Day 34).
class AgendaScreen extends ConsumerStatefulWidget {
  const AgendaScreen({super.key});

  @override
  ConsumerState<AgendaScreen> createState() => _AgendaScreenState();
}

class _AgendaScreenState extends ConsumerState<AgendaScreen> {
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    // Back from the background: bookings may have changed meanwhile (a guest
    // booked or cancelled on the web), so fetch the week again.
    _lifecycle = AppLifecycleListener(onResume: () => ref.invalidate(weekBookingsProvider));
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final clock = ref.watch(hostClockProvider);
    return Scaffold(
      appBar: AppBar(
        title: const Text('Agenda'),
        actions: [
          IconButton(
            tooltip: 'Sign out',
            icon: const Icon(Icons.logout),
            onPressed: () => ref.read(authProvider.notifier).signOut(),
          ),
        ],
      ),
      body: switch (clock) {
        AsyncData(:final value) => _Agenda(clock: value),
        AsyncError(:final error) => ProblemView(
          problem: ApiProblem.from(error),
          onRetry: () => ref.invalidate(meProvider),
        ),
        _ => const Center(child: CircularProgressIndicator()),
      },
    );
  }
}

class _Agenda extends ConsumerWidget {
  const _Agenda({required this.clock});

  final HostClock clock;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final now = ref.watch(clockProvider)();
    final today = clock.dayOf(now);
    final day = ref.watch(selectedDayProvider) ?? today;
    final monday = HostClock.weekStart(day);
    final week = ref.watch(weekBookingsProvider(monday));
    final bookings = week.value?.bookings ?? const <BookingSummary>[];
    final select = ref.read(selectedDayProvider.notifier).select;

    Future<void> refresh() async {
      try {
        ref.invalidate(weekBookingsProvider(monday));
        await ref.read(weekBookingsProvider(monday).future);
      } catch (_) {
        // Shown by the list below; the spinner just has to stop.
      }
    }

    // The phone is on another clock than the host's MeetReady timezone (a
    // trip, say): say which clock the times are on, or 9:00 reads as a lie.
    final otherClock = clock.toLocal(now).timeZoneOffset != now.toLocal().timeZoneOffset;

    return Column(
      children: [
        if (otherClock)
          Container(
            width: double.infinity,
            color: Theme.of(context).colorScheme.secondaryContainer,
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            child: Text('Times are in ${clock.timeZone}, your MeetReady timezone.'),
          ),
        const _NotificationsCard(),
        _WeekStrip(
          monday: monday,
          selected: day,
          today: today,
          busy: {
            for (final b in bookings)
              if (b.status == BookingStatus.confirmed) clock.dayOf(b.start),
          },
          onSelect: (d) => select(d == today ? null : d),
          onShift: (weeks) => select(HostClock.addDays(day, 7 * weeks)),
          onToday: day == today ? null : () => select(null),
        ),
        const Divider(height: 1),
        Expanded(
          child: RefreshIndicator(
            onRefresh: refresh,
            child: switch (week) {
              AsyncData(:final value) => _DayList(
                clock: clock,
                bookings: [
                  for (final b in value.bookings)
                    if (clock.dayOf(b.start) == day) b,
                ],
                truncated: value.truncated,
              ),
              AsyncError(:final error) => _Scrollable(
                child: ProblemView(
                  problem: ApiProblem.from(error),
                  onRetry: () => ref.invalidate(weekBookingsProvider(monday)),
                ),
              ),
              _ => const Center(child: CircularProgressIndicator()),
            },
          ),
        ),
      ],
    );
  }
}

class _WeekStrip extends StatelessWidget {
  const _WeekStrip({
    required this.monday,
    required this.selected,
    required this.today,
    required this.busy,
    required this.onSelect,
    required this.onShift,
    required this.onToday,
  });

  final Day monday;
  final Day selected;
  final Day today;

  /// Days with at least one confirmed booking: they get a dot.
  final Set<Day> busy;
  final ValueChanged<Day> onSelect;
  final ValueChanged<int> onShift;
  final VoidCallback? onToday;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final sunday = HostClock.asDate(HostClock.addDays(monday, 6));
    final range =
        '${DateFormat.MMMd().format(HostClock.asDate(monday))} – ${DateFormat.MMMd().format(sunday)}';
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 8, 4, 8),
      child: Column(
        children: [
          Row(
            children: [
              IconButton(
                tooltip: 'Previous week',
                icon: const Icon(Icons.chevron_left),
                onPressed: () => onShift(-1),
              ),
              Expanded(
                child: Text(range, textAlign: TextAlign.center, style: theme.textTheme.titleMedium),
              ),
              if (onToday != null) TextButton(onPressed: onToday, child: const Text('Today')),
              IconButton(
                tooltip: 'Next week',
                icon: const Icon(Icons.chevron_right),
                onPressed: () => onShift(1),
              ),
            ],
          ),
          Row(
            children: [
              for (final d in HostClock.weekDays(monday))
                Expanded(
                  child: _DayChip(
                    day: d,
                    selected: d == selected,
                    today: d == today,
                    busy: busy.contains(d),
                    onTap: () => onSelect(d),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

class _DayChip extends StatelessWidget {
  const _DayChip({
    required this.day,
    required this.selected,
    required this.today,
    required this.busy,
    required this.onTap,
  });

  final Day day;
  final bool selected;
  final bool today;
  final bool busy;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final date = HostClock.asDate(day);
    final foreground = selected ? colors.onPrimary : (today ? colors.primary : colors.onSurface);
    return Semantics(
      selected: selected,
      button: true,
      label: DateFormat.MMMMEEEEd().format(date),
      excludeSemantics: true,
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Container(
          margin: const EdgeInsets.symmetric(horizontal: 2),
          padding: const EdgeInsets.symmetric(vertical: 6),
          decoration: BoxDecoration(
            color: selected ? colors.primary : null,
            borderRadius: BorderRadius.circular(12),
          ),
          child: Column(
            children: [
              Text(DateFormat.E().format(date), style: TextStyle(fontSize: 12, color: foreground)),
              const SizedBox(height: 2),
              Text(
                '${day.day}',
                style: TextStyle(
                  fontSize: 16,
                  fontWeight: today || selected ? FontWeight.bold : FontWeight.normal,
                  color: foreground,
                ),
              ),
              const SizedBox(height: 2),
              Container(
                width: 5,
                height: 5,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: busy ? (selected ? colors.onPrimary : colors.primary) : Colors.transparent,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _DayList extends StatelessWidget {
  const _DayList({required this.clock, required this.bookings, required this.truncated});

  final HostClock clock;
  final List<BookingSummary> bookings;
  final bool truncated;

  @override
  Widget build(BuildContext context) {
    if (bookings.isEmpty) {
      return const _Scrollable(
        child: Padding(
          padding: EdgeInsets.all(32),
          child: Text('No meetings this day.', textAlign: TextAlign.center),
        ),
      );
    }
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      children: [
        for (final b in bookings) _BookingTile(clock: clock, booking: b),
        if (truncated)
          const Padding(
            padding: EdgeInsets.all(16),
            child: Text("Some bookings this week aren't shown. See them on the web dashboard."),
          ),
      ],
    );
  }
}

class _BookingTile extends StatelessWidget {
  const _BookingTile({required this.clock, required this.booking});

  final HostClock clock;
  final BookingSummary booking;

  @override
  Widget build(BuildContext context) {
    final b = booking;
    final cancelled = b.status == BookingStatus.cancelled;
    final time = DateFormat.jm();
    final when = '${time.format(clock.toLocal(b.start))} – ${time.format(clock.toLocal(b.end))}';
    final who = [b.guest.name, if (b.team != null) b.team!.name].join(' · ');
    final theme = Theme.of(context);
    return ListTile(
      leading: Container(
        width: 4,
        height: 40,
        decoration: BoxDecoration(
          color: cancelled
              ? theme.disabledColor
              : parseHexColor(b.color, theme.colorScheme.primary),
          borderRadius: BorderRadius.circular(2),
        ),
      ),
      title: Text(
        b.title,
        style: cancelled ? const TextStyle(decoration: TextDecoration.lineThrough) : null,
      ),
      subtitle: Text('$when\n$who'),
      isThreeLine: true,
      trailing: cancelled ? const Text('Cancelled') : null,
      onTap: () => context.go('/bookings/${b.id}'),
    );
  }
}

/// Day 36: asks for notifications when the HOST chooses, not at launch. Shown
/// until notifications are on or the card is closed; once refused, it says
/// where to turn them on instead (Android stops showing its prompt).
class _NotificationsCard extends ConsumerWidget {
  const _NotificationsCard();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final status = ref.watch(pushControllerProvider).value;
    if (status == null || !status.showCard) return const SizedBox.shrink();
    final push = ref.read(pushControllerProvider.notifier);
    return Card(
      margin: const EdgeInsets.fromLTRB(12, 8, 12, 0),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 8, 4),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              status.refused
                  ? 'Notifications are off for MeetReady. To get them, turn them on in Settings, '
                        'Apps, MeetReady, Notifications.'
                  : 'Get a notification when someone books, moves or cancels a meeting.',
            ),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                if (status.refused)
                  TextButton(onPressed: push.dismiss, child: const Text('OK'))
                else ...[
                  TextButton(onPressed: push.dismiss, child: const Text('Not now')),
                  FilledButton(onPressed: push.enable, child: const Text('Turn on')),
                ],
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Pull-to-refresh needs something scrollable, even when there's no list.
class _Scrollable extends StatelessWidget {
  const _Scrollable({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) =>
      ListView(physics: const AlwaysScrollableScrollPhysics(), children: [child]);
}

/// An ApiProblem for people: its sentence, and the one action that helps.
class ProblemView extends ConsumerWidget {
  const ProblemView({super.key, required this.problem, required this.onRetry});

  final ApiProblem problem;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Padding(
      padding: const EdgeInsets.all(32),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            problem.detail.isEmpty ? 'Something went wrong.' : problem.detail,
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: 16),
          if (problem.endsSession)
            FilledButton(
              onPressed: () => ref.read(authProvider.notifier).signOut(),
              child: const Text('Sign in again'),
            )
          else
            OutlinedButton(onPressed: onRetry, child: const Text('Try again')),
        ],
      ),
    );
  }
}

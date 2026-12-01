import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/http/api_client.dart';
import '../../core/http/problem.dart';
import '../../core/time.dart';
import '../auth/auth_controller.dart';
import 'agenda_repository.dart';
import 'models.dart';

final agendaRepositoryProvider = Provider<AgendaRepository>(
  (ref) => AgendaRepository(ref.watch(apiProvider)),
);

/// The signed-in host. Watches the auth state, so signing in as someone else
/// fetches the new host instead of showing the old one, and signing out makes
/// no doomed request.
final meProvider = FutureProvider<Me>((ref) {
  final status = ref.watch(authProvider.select((auth) => auth.value));
  if (status != AuthStatus.signedIn) {
    throw const ApiProblem(status: 401, code: 'missing_token', detail: 'Signed out.');
  }
  return ref.watch(agendaRepositoryProvider).me();
});

final hostClockProvider = FutureProvider<HostClock>(
  (ref) async => HostClock((await ref.watch(meProvider.future)).timeZone),
);

/// The day picked in the strip. Null means "today", worked out at build time,
/// so an app left open past midnight moves on by itself.
class SelectedDay extends Notifier<Day?> {
  @override
  Day? build() => null;

  void select(Day? day) => state = day;
}

final selectedDayProvider = NotifierProvider<SelectedDay, Day?>(SelectedDay.new);

/// One week of bookings, keyed by its Monday. One request per week (not per
/// day): the strip's dots need the whole week anyway, and paging through days
/// is then instant. autoDispose: weeks scrolled away from are let go.
final weekBookingsProvider = FutureProvider.autoDispose.family<BookingList, Day>((
  ref,
  monday,
) async {
  final clock = await ref.watch(hostClockProvider.future);
  return ref
      .watch(agendaRepositoryProvider)
      .bookings(from: clock.startOf(monday), to: clock.startOf(HostClock.addDays(monday, 7)));
});

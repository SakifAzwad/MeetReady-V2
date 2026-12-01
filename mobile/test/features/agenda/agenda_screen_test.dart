import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:meetready/core/local_store.dart';
import 'package:meetready/core/providers.dart';
import 'package:meetready/core/time.dart';
import 'package:meetready/features/agenda/agenda_providers.dart';
import 'package:meetready/features/agenda/agenda_screen.dart';
import 'package:meetready/features/agenda/models.dart';
import 'package:meetready/features/push/push_controller.dart';

import 'sample_data.dart';

/// Day 36: the notifications state, fixed (no Firebase in tests).
class _FixedPush extends PushController {
  _FixedPush(this.status);

  final PushStatus status;

  @override
  Future<PushStatus> build() async => status;
}

/// The agenda on the host's clock (Day 34). No network: the providers it reads
/// are replaced with fixed answers, and "now" is fixed.
void main() {
  setUpAll(initTimeZones);

  final requestedWeeks = <Day>[];

  Widget app({
    PushStatus push = const PushStatus(allowed: true, refused: false, dismissed: false),
  }) => ProviderScope(
    retry: (_, _) => null,
    overrides: [
      // 09:00 on Tue 1 Dec in Dhaka (03:00 UTC).
      clockProvider.overrideWithValue(() => DateTime.utc(2026, 12, 1, 3)),
      meProvider.overrideWith(
        (ref) async => const Me(
          id: 'u1',
          name: 'Sakif',
          email: 'sakif@example.com',
          username: 'sakif',
          timeZone: 'Asia/Dhaka',
          image: null,
        ),
      ),
      pushControllerProvider.overrideWith(() => _FixedPush(push)),
      localStoreProvider.overrideWithValue(MemoryLocalStore()),
      weekBookingsProvider.overrideWith((ref, monday) async {
        requestedWeeks.add(monday);
        return BookingList.fromJson(sampleBookingListJson);
      }),
    ],
    child: const MaterialApp(home: AgendaScreen()),
  );

  setUp(requestedWeeks.clear);

  testWidgets("opens on the host's today, with that day's meetings", (tester) async {
    await tester.pumpWidget(app());
    await tester.pumpAndSettle();

    expect(requestedWeeks, [(year: 2026, month: 11, day: 30)]);
    expect(find.text('Nov 30 – Dec 6'), findsOneWidget);
    expect(find.text('Intro call'), findsOneWidget);
    // \s: intl puts a narrow no-break space (U+202F) before AM, per CLDR.
    expect(find.textContaining(RegExp(r'10:00\sAM – 10:30\sAM')), findsOneWidget);
    expect(find.text('Design review'), findsNothing, reason: 'that one is on Wednesday');
  });

  testWidgets('another day of the week shows its meetings, cancelled ones marked', (tester) async {
    await tester.pumpWidget(app());
    await tester.pumpAndSettle();

    await tester.tap(find.text('2'));
    await tester.pumpAndSettle();

    expect(find.text('Design review'), findsOneWidget);
    expect(find.text('Cancelled'), findsOneWidget);
    expect(find.textContaining('Mina Park · Design'), findsOneWidget);
    expect(find.text('Intro call'), findsNothing);
    expect(requestedWeeks, hasLength(1), reason: 'same week: no new request');
  });

  testWidgets('the next week asks for the next week', (tester) async {
    await tester.pumpWidget(app());
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('Next week'));
    await tester.pumpAndSettle();

    expect(find.text('Dec 7 – Dec 13'), findsOneWidget);
    expect(requestedWeeks.last, (year: 2026, month: 12, day: 7));
    expect(find.text('Today'), findsOneWidget);
  });

  testWidgets('Day 36: offers notifications until they are on or the card is closed', (
    tester,
  ) async {
    await tester.pumpWidget(
      app(push: const PushStatus(allowed: false, refused: false, dismissed: false)),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('Get a notification when someone books'), findsOneWidget);
    await tester.tap(find.text('Not now'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Get a notification'), findsNothing);
    expect(find.text('Intro call'), findsOneWidget, reason: 'the agenda is still there');
  });

  testWidgets('Day 36: no card once notifications are on', (tester) async {
    await tester.pumpWidget(app());
    await tester.pumpAndSettle();
    expect(find.textContaining('Get a notification'), findsNothing);
  });
}

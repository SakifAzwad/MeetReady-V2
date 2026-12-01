import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:meetready/core/providers.dart';
import 'package:meetready/core/time.dart';
import 'package:meetready/features/agenda/agenda_providers.dart';
import 'package:meetready/features/agenda/models.dart';
import 'package:meetready/features/booking/booking_providers.dart';
import 'package:meetready/features/booking/booking_repository.dart';
import 'package:meetready/features/booking/booking_screen.dart';

import '../../support/fake_adapter.dart';
import 'sample_booking.dart';

/// The details screen (Day 35). The repository, Dio and the JSON all run for
/// real; only the server is fake, and it answers by the server's own rules
/// (`actions` worked out from ITS clock, `now` here), so the screen is tested
/// for following `actions`, not for knowing the rules itself.
void main() {
  setUpAll(initTimeZones);

  const monday = (year: 2026, month: 11, day: 30);
  final start = DateTime.utc(2026, 12, 1, 9); // 3 PM in Dhaka
  const length = Duration(minutes: 30);

  late DateTime now;
  late FakeHandler server;
  late FakeAdapter adapter;
  late List<Uri> opened;
  late int weekFetches;

  /// The server's rules (handlers.ts `details`), for a confirmed booking.
  Map<String, dynamic> booking({
    DateTime? at,
    bool noShow = false,
    String status = 'confirmed',
    String? cancelledBy,
    String? cancellationReason,
  }) {
    final from = at ?? start;
    final confirmed = status == 'confirmed';
    return sampleBookingJson(
      start: from,
      length: length,
      status: status,
      noShow: noShow,
      cancelledBy: cancelledBy,
      cancellationReason: cancellationReason,
      cancel: confirmed && from.isAfter(now),
      markNoShow: confirmed && !from.add(length).isAfter(now),
    );
  }

  List<String> calls() => [for (final r in adapter.requests) '${r.method} ${r.uri.path}'];

  setUp(() {
    now = DateTime.utc(2026, 12, 1, 3); // 9 AM in Dhaka
    server = (_) => FakeReply(200, booking());
    opened = [];
    weekFetches = 0;
  });

  Future<ProviderContainer> open(WidgetTester tester) async {
    // Tall enough that the whole list is built (ListView builds lazily).
    tester.view.physicalSize = const Size(800, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    adapter = FakeAdapter((request) => server(request));
    final container = ProviderContainer(
      retry: (_, _) => null,
      overrides: [
        clockProvider.overrideWithValue(() => now),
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
        bookingRepositoryProvider.overrideWithValue(
          BookingRepository(fakeDio(adapter, baseUrl: 'https://meetready.test/api/v1/')),
        ),
        openLinkProvider.overrideWithValue((uri) async {
          opened.add(uri);
          return true;
        }),
        weekBookingsProvider.overrideWith((ref, monday) async {
          weekFetches++;
          return const BookingList(bookings: [], truncated: false);
        }),
      ],
    );
    addTearDown(container.dispose);
    // The agenda under this screen keeps its week alive; so does this.
    container.listen(weekBookingsProvider(monday), (_, _) {});

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: const MaterialApp(home: BookingScreen(id: sampleBookingId)),
      ),
    );
    await tester.pumpAndSettle();
    return container;
  }

  final cancelButton = find.widgetWithText(OutlinedButton, 'Cancel meeting');

  testWidgets("the meeting on the host's clock, the guest's own time, the brief labelled as AI", (
    tester,
  ) async {
    await open(tester);

    expect(calls(), ['GET /api/v1/bookings/$sampleBookingId']);
    expect(find.text('Discovery call'), findsOneWidget);
    expect(find.text('Tuesday, December 1'), findsOneWidget);
    expect(find.textContaining(RegExp(r'3:00\sPM – 3:30\sPM \(30 min\)')), findsOneWidget);
    expect(find.textContaining(RegExp(r'9:00\sAM for Ada, London')), findsOneWidget);
    expect(find.text('Keen to talk about the Q1 launch.'), findsOneWidget);
    expect(find.text('Pricing and onboarding'), findsOneWidget);
    expect(find.text("Written by AI from Ada's answers"), findsOneWidget);
    expect(find.text('Ada wants to plan the Q1 launch.'), findsOneWidget);
    expect(find.text('Join Google Meet'), findsOneWidget);
    // Upcoming: it can be cancelled, not marked.
    expect(cancelButton, findsOneWidget);
    expect(find.text("Didn't show up"), findsNothing);
  });

  testWidgets('over: no-show instead of cancel, and it toggles with PUT and DELETE', (
    tester,
  ) async {
    now = DateTime.utc(2026, 12, 1, 10); // after the meeting
    var noShow = false;
    server = (request) {
      if (request.method == 'PUT') noShow = true;
      if (request.method == 'DELETE') noShow = false;
      return FakeReply(200, booking(noShow: noShow));
    };
    await open(tester);

    expect(cancelButton, findsNothing);
    await tester.tap(find.text("Didn't show up"));
    await tester.pumpAndSettle();

    expect(find.text('Undo no-show'), findsOneWidget);
    expect(find.widgetWithText(Chip, 'No-show'), findsOneWidget);
    expect(find.text('Marked as a no-show.'), findsOneWidget);

    await tester.tap(find.text('Undo no-show'));
    await tester.pumpAndSettle();

    expect(find.text("Didn't show up"), findsOneWidget);
    expect(calls().skip(1).toList(), [
      'PUT /api/v1/bookings/$sampleBookingId/no-show',
      'DELETE /api/v1/bookings/$sampleBookingId/no-show',
    ]);
  });

  testWidgets('cancelled: who and why, no buttons, no Meet link', (tester) async {
    server = (_) => FakeReply(
      200,
      booking(status: 'cancelled', cancelledBy: 'guest', cancellationReason: 'Ill, sorry'),
    );
    await open(tester);

    expect(find.text('Ada cancelled.'), findsOneWidget);
    expect(find.text('Reason: Ill, sorry'), findsOneWidget);
    expect(cancelButton, findsNothing);
    expect(find.text("Didn't show up"), findsNothing);
    expect(find.text('Join Google Meet'), findsNothing);
  });

  testWidgets("cancel: confirm with a reason, then the server's booking and a fresh agenda", (
    tester,
  ) async {
    server = (request) => request.method == 'POST'
        ? FakeReply(
            200,
            booking(
              status: 'cancelled',
              cancelledBy: 'host',
              cancellationReason: (request.data as Map)['reason'] as String?,
            ),
          )
        : FakeReply(200, booking());
    final container = await open(tester);
    expect(weekFetches, 1);

    await tester.tap(cancelButton);
    await tester.pumpAndSettle();
    expect(find.text('Ada will get an email.'), findsOneWidget);

    await tester.enterText(find.byType(TextField), '  Running late, sorry  ');
    await tester.tap(find.widgetWithText(FilledButton, 'Cancel meeting'));
    await tester.pumpAndSettle();

    expect(calls().last, 'POST /api/v1/bookings/$sampleBookingId/cancel');
    expect(adapter.requests.last.data, {'reason': 'Running late, sorry'}, reason: 'trimmed');
    expect(find.text('You cancelled.'), findsOneWidget);
    expect(find.text('Reason: Running late, sorry'), findsOneWidget);
    expect(cancelButton, findsNothing);
    expect(find.text('Meeting cancelled. Ada will get an email.'), findsOneWidget);
    // The agenda's week was thrown away and fetched again.
    await container.read(weekBookingsProvider(monday).future);
    expect(weekFetches, 2);
  });

  testWidgets('"Keep it" sends nothing', (tester) async {
    await open(tester);

    await tester.tap(cancelButton);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Keep it'));
    await tester.pumpAndSettle();

    expect(calls(), hasLength(1), reason: 'only the first GET');
    expect(cancelButton, findsOneWidget);
  });

  testWidgets("a 409 shows the server's sentence and fetches the booking again", (tester) async {
    server = (request) {
      if (request.method == 'POST') {
        now = start.add(const Duration(minutes: 1)); // it started meanwhile
        return const FakeReply(409, {
          'code': 'not_changeable',
          'detail': 'The meeting has started or is over.',
        });
      }
      return FakeReply(200, booking());
    };
    await open(tester);

    await tester.tap(cancelButton);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Cancel meeting'));
    await tester.pumpAndSettle();

    expect(find.text('The meeting has started or is over.'), findsOneWidget);
    expect(calls().where((c) => c.startsWith('GET')), hasLength(2));
    expect(cancelButton, findsNothing, reason: "the server's new actions");
  });

  testWidgets('when the meeting starts, the screen asks the server again', (tester) async {
    now = start.subtract(const Duration(minutes: 1));
    await open(tester);
    expect(cancelButton, findsOneWidget);

    // A minute passes on both clocks; the timer fires 2 s after the start.
    now = start.add(const Duration(seconds: 3));
    await tester.pump(const Duration(minutes: 1, seconds: 2));
    await tester.pumpAndSettle();

    expect(calls(), hasLength(2));
    expect(cancelButton, findsNothing);
  });

  testWidgets("someone else's booking or a deleted one: not available", (tester) async {
    server = (_) => const FakeReply(404, {'code': 'not_found', 'detail': 'No such booking.'});
    await open(tester);

    expect(find.text("This booking isn't available."), findsOneWidget);
    expect(find.text('Back to the agenda'), findsOneWidget);
  });

  testWidgets('Join opens the Meet link; the email opens a new email', (tester) async {
    await open(tester);

    await tester.tap(find.text('Join Google Meet'));
    await tester.tap(find.text('ada@example.com'));
    await tester.pumpAndSettle();

    expect(opened, [Uri.parse(sampleMeetUrl), Uri.parse('mailto:ada@example.com')]);
  });
}

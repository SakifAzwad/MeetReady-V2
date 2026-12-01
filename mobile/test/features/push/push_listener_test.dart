import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:meetready/features/push/push_listener.dart';
import 'package:meetready/features/push/push_service.dart';

import 'fake_push_service.dart';

/// Notifications become navigation (Day 36): a tap opens the booking; one that
/// arrives while the app is open shows a snackbar with View.
void main() {
  late FakePushService push;
  late List<String> opened;

  const message = PushMessage(
    bookingId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
    title: 'New booking: Intro call',
    body: 'Ada Lovelace, Tue 1 Dec, 3:00 PM',
  );
  const location = '/bookings/7c9e6679-7425-40de-944b-e07fc1f90ae7';

  setUp(() {
    push = FakePushService();
    opened = [];
  });

  Widget app() {
    final messenger = GlobalKey<ScaffoldMessengerState>();
    return ProviderScope(
      overrides: [pushServiceProvider.overrideWithValue(push)],
      child: PushListener(
        open: (location) async => opened.add(location),
        messengerKey: messenger,
        child: MaterialApp(
          scaffoldMessengerKey: messenger,
          home: const Scaffold(body: Text('Agenda')),
        ),
      ),
    );
  }

  testWidgets('a tap while in the background opens that booking', (tester) async {
    await tester.pumpWidget(app());
    push.tapped.add(message);
    await tester.pump();
    expect(opened, [location]);
  });

  testWidgets('a tap that started the app from closed opens that booking too', (tester) async {
    push.initial = message;
    await tester.pumpWidget(app());
    await tester.pump();
    expect(opened, [location]);
  });

  testWidgets('while open: a snackbar with the text, and View opens the booking', (tester) async {
    await tester.pumpWidget(app());
    push.arrived.add(message);
    await tester.pumpAndSettle();

    expect(find.text('New booking: Intro call\nAda Lovelace, Tue 1 Dec, 3:00 PM'), findsOneWidget);
    expect(opened, isEmpty, reason: "arriving isn't opening");
    await tester.tap(find.text('View'));
    expect(opened, [location]);
  });

  test("a message without a booking id isn't a tap target", () {
    expect(PushMessage.fromData({'change': 'created'}), isNull);
    expect(PushMessage.fromData({'bookingId': 'b1'}, title: 'T')?.bookingId, 'b1');
  });
}

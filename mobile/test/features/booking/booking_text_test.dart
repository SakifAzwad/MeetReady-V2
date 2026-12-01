import 'package:flutter_test/flutter_test.dart';
import 'package:meetready/core/time.dart';
import 'package:meetready/features/booking/booking_text.dart';
import 'package:meetready/features/booking/models.dart';

import 'sample_booking.dart';

/// The screen's sentences (Day 35), without a widget.
void main() {
  // Zones first, before anything below builds a clock (Day 34 story 5).
  initTimeZones();
  final dhaka = HostClock('Asia/Dhaka');

  Booking booking({DateTime? start, String guestTimeZone = 'Europe/London'}) =>
      Booking.fromJson(sampleBookingJson(start: start, guestTimeZone: guestTimeZone));

  group("the guest's own time", () {
    test('same day: the time, their first name and their city', () {
      // 09:00 UTC: 3 PM in Dhaka, 9 AM in London (GMT in December).
      // \s: intl puts a narrow no-break space before AM/PM.
      expect(guestLocalTime(booking(), dhaka), matches(RegExp(r'^9:00\sAM for Ada, London$')));
    });

    test('another day for them: the weekday too', () {
      // 16:00 UTC on Tue: 10 PM Tuesday in Dhaka, 1 AM WEDNESDAY in Seoul.
      final evening = booking(start: DateTime.utc(2026, 12, 1, 16), guestTimeZone: 'Asia/Seoul');
      expect(guestLocalTime(evening, dhaka), matches(RegExp(r'^Wed 1:00\sAM for Ada, Seoul$')));
    });

    test("no line when the clocks agree, or when we can't know", () {
      expect(guestLocalTime(booking(guestTimeZone: 'Asia/Dhaka'), dhaka), isNull);
      // Another name, the same clock (Bhutan is UTC+6 too): nothing to add.
      expect(guestLocalTime(booking(guestTimeZone: 'Asia/Thimphu'), dhaka), isNull);
      // Not in the bundled data: HostClock would say UTC. No line beats a wrong time.
      expect(guestLocalTime(booking(guestTimeZone: 'Mars/Olympus_Mons'), dhaka), isNull);
    });
  });

  test('who cancelled', () {
    Booking cancelled(String? by, {bool team = false}) {
      final json = sampleBookingJson(status: 'cancelled', cancel: false, cancelledBy: by);
      if (team) json['team'] = {'name': 'Design', 'slug': 'design'};
      return Booking.fromJson(json);
    }

    expect(cancelledLine(cancelled('guest')), 'Ada cancelled.');
    expect(cancelledLine(cancelled('host')), 'You cancelled.');
    // A team meeting: the API doesn't say which host.
    expect(cancelledLine(cancelled('host', team: true)), 'A host cancelled.');
    expect(cancelledLine(cancelled(null)), 'Cancelled.');
    expect(cancelledLine(booking()), '', reason: 'not cancelled');
  });

  test('names, cities and lengths', () {
    expect(firstName('Ada Lovelace'), 'Ada');
    expect(firstName('  Ada  '), 'Ada');
    expect(firstName(''), 'The guest');
    expect(cityOf('America/Argentina/Buenos_Aires'), 'Buenos Aires');
    expect(cityOf('UTC'), 'UTC');
    expect(lengthOf(const Duration(minutes: 30)), '30 min');
    expect(lengthOf(const Duration(minutes: 60)), '1 h');
    expect(lengthOf(const Duration(minutes: 90)), '1 h 30 min');
  });
}

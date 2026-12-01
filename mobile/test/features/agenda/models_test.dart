import 'package:flutter_test/flutter_test.dart';
import 'package:meetready/features/agenda/models.dart';

import 'sample_data.dart';

/// The models read the API's real shapes (Day 34). If the server renames a
/// field, this fails here instead of as a blank screen.
void main() {
  test('a booking list, with nulls and a team meeting', () {
    final list = BookingList.fromJson(sampleBookingListJson);

    expect(list.truncated, isFalse);
    expect(list.bookings, hasLength(2));

    final personal = list.bookings[0];
    expect(personal.start, DateTime.utc(2026, 12, 1, 4));
    expect(personal.start.isUtc, isTrue);
    expect(personal.status, BookingStatus.confirmed);
    expect(personal.guest.name, 'Rahim Uddin');
    expect(personal.team, isNull);
    expect(personal.hosts, isEmpty);
    expect(personal.meetUrl, isNull);

    final team = list.bookings[1];
    expect(team.status, BookingStatus.cancelled);
    expect(team.team?.slug, 'design');
    expect(team.hosts.map((h) => h.name), ['Sakif', 'Nadia']);
  });

  test('me, before onboarding (no username yet)', () {
    final me = Me.fromJson({
      'id': 'u1',
      'name': 'Sakif',
      'email': 'sakif@example.com',
      'username': null,
      'timeZone': 'Asia/Dhaka',
      'image': null,
    });
    expect(me.username, isNull);
    expect(me.timeZone, 'Asia/Dhaka');
  });
}

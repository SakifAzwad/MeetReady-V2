import 'package:flutter_test/flutter_test.dart';
import 'package:meetready/core/time.dart';

/// The week maths (Day 34). Each case is one a naive DateTime version gets
/// wrong: the host's day differs from UTC's, or a week isn't 7 × 24 hours.
void main() {
  // Here, not in setUpAll: the group below builds its HostClock while the tests
  // are being DECLARED, which is before any setUpAll runs (story 5).
  initTimeZones();

  group('Asia/Dhaka (UTC+6, no DST)', () {
    final dhaka = HostClock('Asia/Dhaka');

    test('an instant late on Monday in UTC is already Tuesday for the host', () {
      expect(dhaka.dayOf(DateTime.utc(2026, 11, 30, 19)), (year: 2026, month: 12, day: 1));
    });

    test('weeks start on Monday, across a month boundary', () {
      expect(HostClock.weekStart((year: 2026, month: 12, day: 1)), (
        year: 2026,
        month: 11,
        day: 30,
      ));
      expect(HostClock.weekStart((year: 2026, month: 11, day: 30)), (
        year: 2026,
        month: 11,
        day: 30,
      ));
      expect(HostClock.weekStart((year: 2026, month: 12, day: 6)), (
        year: 2026,
        month: 11,
        day: 30,
      ));
    });

    test("the host's day starts at their midnight, as a UTC instant", () {
      expect(dhaka.startOf((year: 2026, month: 11, day: 30)), DateTime.utc(2026, 11, 29, 18));
    });

    test('adding days rolls over months and years', () {
      expect(HostClock.addDays((year: 2026, month: 12, day: 31), 1), (
        year: 2027,
        month: 1,
        day: 1,
      ));
      expect(HostClock.addDays((year: 2026, month: 3, day: 1), -1), (
        year: 2026,
        month: 2,
        day: 28,
      ));
    });
  });

  test('Europe/London: the week the clocks go forward is 167 hours long', () {
    final london = HostClock('Europe/London');
    const monday = (year: 2026, month: 3, day: 23);
    final from = london.startOf(monday);
    final to = london.startOf(HostClock.addDays(monday, 7));

    expect(from, DateTime.utc(2026, 3, 23)); // GMT
    expect(to, DateTime.utc(2026, 3, 29, 23)); // BST: midnight is 23:00 UTC
    expect(to.difference(from), const Duration(hours: 167));
  });

  test('an unknown timezone falls back to UTC instead of crashing', () {
    expect(
      HostClock('Mars/Olympus_Mons').startOf((year: 2026, month: 12, day: 1)),
      DateTime.utc(2026, 12, 1),
    );
  });
}

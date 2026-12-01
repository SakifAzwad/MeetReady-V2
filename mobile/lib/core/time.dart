import 'package:timezone/data/latest_all.dart' as tzdata;
import 'package:timezone/timezone.dart' as tz;

/// Loads the timezone database (bundled with the app, no network). Once, in main.
void initTimeZones() => tzdata.initializeTimeZones();

/// A calendar day with no time and no zone. A record: two Days with the same
/// fields are equal, so it works as a map key and a provider argument.
typedef Day = ({int year, int month, int day});

/// The host's clock (Day 34).
///
/// The agenda shows the host's MeetReady timezone (`timeZone` from /me), not the
/// phone's: the web dashboard, the emails and the booking page all use it, and
/// a host travelling with the phone still means "my Monday" at home. So the app
/// can't use DateTime.toLocal(), which is the phone's zone.
class HostClock {
  HostClock(this.timeZone) : location = _find(timeZone);

  final String timeZone;
  final tz.Location location;

  /// An unknown name (a newer zone than the bundled data) falls back to UTC
  /// rather than crashing the agenda. Data not loaded at all is a bug, not an
  /// unknown name: that one fails loudly (Day 34 story 5).
  static tz.Location _find(String name) {
    final zones = tz.timeZoneDatabase.locations;
    if (zones.isEmpty) {
      throw StateError('Time zone data not loaded: call initTimeZones() first.');
    }
    return zones[name] ?? tz.UTC;
  }

  /// Whether the bundled database has this zone. HostClock itself falls back to
  /// UTC for an unknown name; a caller that must not show a wrong time (the
  /// guest's local time, Day 35) asks first and shows nothing instead.
  static bool knows(String name) => tz.timeZoneDatabase.locations.containsKey(name);

  /// An instant on the host's clock. Its hour, day etc. are the host's.
  tz.TZDateTime toLocal(DateTime instant) => tz.TZDateTime.from(instant, location);

  Day dayOf(DateTime instant) {
    final local = toLocal(instant);
    return (year: local.year, month: local.month, day: local.day);
  }

  /// When [day] starts on the host's clock, as a UTC instant. Built from the
  /// date (not "previous start + 24h"), so a day with a DST change is 23 or
  /// 25 hours long, as it really is.
  DateTime startOf(Day day) {
    final start = tz.TZDateTime(location, day.year, day.month, day.day);
    return DateTime.fromMillisecondsSinceEpoch(start.millisecondsSinceEpoch, isUtc: true);
  }

  /// Calendar arithmetic, done in UTC where every day is 24 hours. Overflow
  /// rolls over: 31 Dec + 1 is 1 Jan.
  static Day addDays(Day day, int days) {
    final d = DateTime.utc(day.year, day.month, day.day + days);
    return (year: d.year, month: d.month, day: d.day);
  }

  /// The Monday of [day]'s week (ISO weeks, like the web's calendar).
  static Day weekStart(Day day) {
    final weekday = DateTime.utc(day.year, day.month, day.day).weekday; // Mon = 1
    return addDays(day, 1 - weekday);
  }

  static List<Day> weekDays(Day start) => [for (var i = 0; i < 7; i++) addDays(start, i)];

  /// For formatting a Day (DateFormat needs a DateTime). Only the date is used.
  static DateTime asDate(Day day) => DateTime(day.year, day.month, day.day);
}

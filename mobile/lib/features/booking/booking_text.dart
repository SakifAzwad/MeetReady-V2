import 'package:intl/intl.dart';

import '../../core/time.dart';
import '../agenda/models.dart';
import 'models.dart';

/// The sentences on the details screen (Day 35), as plain functions: the rules
/// in them (which clock, whose name, when to say nothing) are unit-tested
/// without building a widget.

/// "Ada Lovelace" → "Ada". Used in "Ada's answers", "Ada will get an email".
String firstName(String name) {
  final trimmed = name.trim();
  if (trimmed.isEmpty) return 'The guest';
  return trimmed.split(RegExp(r'\s+')).first;
}

/// "Europe/London" → "London", "America/Argentina/Buenos_Aires" → "Buenos Aires".
String cityOf(String timeZone) => timeZone.split('/').last.replaceAll('_', ' ');

/// 30 → "30 min", 60 → "1 h", 90 → "1 h 30 min".
String lengthOf(Duration duration) {
  final minutes = duration.inMinutes;
  if (minutes < 60) return '$minutes min';
  final hours = minutes ~/ 60;
  final rest = minutes % 60;
  return rest == 0 ? '$hours h' : '$hours h $rest min';
}

/// When the meeting starts for the GUEST, if their clock reads differently from
/// the host's: "3:00 PM for Ada, London". The weekday is added when it's
/// another day for them ("Wed 2:00 AM for Mina, Seoul"), which is exactly when
/// a host would otherwise get it wrong.
///
/// Null (no line) when the clocks agree, or when the guest's zone isn't in the
/// bundled database: no line beats a wrong time.
String? guestLocalTime(Booking booking, HostClock host) {
  final zone = booking.guest.timeZone;
  if (zone == host.timeZone || !HostClock.knows(zone)) return null;
  final guest = HostClock(zone);
  final theirs = guest.toLocal(booking.start);
  if (theirs.timeZoneOffset == host.toLocal(booking.start).timeZoneOffset) return null;
  final otherDay = guest.dayOf(booking.start) != host.dayOf(booking.start);
  final when = DateFormat.jm().format(theirs);
  final day = otherDay ? '${DateFormat.E().format(theirs)} ' : '';
  return '$day$when for ${firstName(booking.guest.name)}, ${cityOf(zone)}';
}

/// Who cancelled, in words. The API says "host" or "guest"; for a team meeting
/// "host" may be another host (the API doesn't say which), so it says "a host".
String cancelledLine(Booking booking) {
  if (booking.status != BookingStatus.cancelled) return '';
  return switch (booking.cancelledBy) {
    CancelledBy.guest => '${firstName(booking.guest.name)} cancelled.',
    CancelledBy.host => booking.team == null ? 'You cancelled.' : 'A host cancelled.',
    null => 'Cancelled.',
  };
}

/// "Sakif (organizer), Nadia". The organizer is the host whose Google Calendar
/// holds the event; the API lists them first.
String hostsLine(Booking booking) =>
    [for (final h in booking.hosts) h.id == booking.organizerId ? '${h.name} (organizer)' : h.name]
        .join(', ');

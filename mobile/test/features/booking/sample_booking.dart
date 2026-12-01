/// One booking as GET /api/v1/bookings/{id} returns it (src/server/api/schemas.ts,
/// `bookingSchema`). The host is in Asia/Dhaka (UTC+6), the guest in London.
/// By default: Tue 1 Dec 2026, 15:00–15:30 in Dhaka (09:00 UTC), upcoming.
const sampleBookingId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const sampleMeetUrl = 'https://meet.google.com/abc-defg-hij';

Map<String, dynamic> sampleBookingJson({
  DateTime? start,
  Duration length = const Duration(minutes: 30),
  String status = 'confirmed',
  bool cancel = true,
  bool markNoShow = false,
  bool noShow = false,
  String? cancelledBy,
  String? cancellationReason,
  String guestTimeZone = 'Europe/London',
}) {
  final from = start ?? DateTime.utc(2026, 12, 1, 9);
  return {
    'id': sampleBookingId,
    'start': from.toIso8601String(),
    'end': from.add(length).toIso8601String(),
    'status': status,
    'title': 'Discovery call',
    'color': '#1d2540',
    'guest': {'name': 'Ada Lovelace', 'email': 'ada@example.com', 'timeZone': guestTimeZone},
    'team': null,
    'hosts': <Object>[],
    'organizerId': 'u1',
    'meetUrl': sampleMeetUrl,
    'rescheduled': false,
    'noShow': noShow,
    'hasNotes': true,
    'hasBrief': true,
    'notes': 'Keen to talk about the Q1 launch.',
    'answers': [
      {'question': 'Company size', 'answer': '11–50'},
      {'question': 'What do you want to cover?', 'answer': 'Pricing and onboarding'},
    ],
    'brief': {
      'summary': 'Ada wants to plan the Q1 launch.',
      'agenda': ['Launch timeline', 'Pricing'],
      'prepare': ['Bring the onboarding numbers'],
    },
    'cancelledBy': cancelledBy,
    'cancellationReason': cancellationReason,
    'bookedThrough': null,
    'actions': {'cancel': cancel, 'markNoShow': markNoShow},
  };
}

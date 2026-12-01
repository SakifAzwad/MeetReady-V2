/// Bookings as GET /api/v1/bookings returns them (src/server/api/schemas.ts).
/// Week of Mon 30 Nov 2026; the host is in Asia/Dhaka (UTC+6).
const sampleBookingListJson = <String, dynamic>{
  'truncated': false,
  'bookings': [
    {
      'id': '0b8f2a7e-1c34-4d5e-9f60-7a8b9c0d1e2f',
      'start': '2026-12-01T04:00:00.000Z', // Tue 1 Dec, 10:00 in Dhaka
      'end': '2026-12-01T04:30:00.000Z',
      'status': 'confirmed',
      'title': 'Intro call',
      'color': '#1d2540',
      'guest': {'name': 'Rahim Uddin', 'email': 'rahim@example.com', 'timeZone': 'Asia/Dhaka'},
      'team': null,
      'hosts': <Object>[],
      'organizerId': 'u1',
      'meetUrl': null,
      'rescheduled': false,
      'noShow': false,
      'hasNotes': true,
      'hasBrief': false,
    },
    {
      'id': '5d6e7f80-9a1b-4c2d-8e3f-405162738495',
      'start': '2026-12-02T08:00:00.000Z', // Wed 2 Dec, 14:00 in Dhaka
      'end': '2026-12-02T09:00:00.000Z',
      'status': 'cancelled',
      'title': 'Design review',
      'color': '#0f766e',
      'guest': {'name': 'Mina Park', 'email': 'mina@example.com', 'timeZone': 'Asia/Seoul'},
      'team': {'name': 'Design', 'slug': 'design'},
      'hosts': [
        {'id': 'u1', 'name': 'Sakif'},
        {'id': 'u2', 'name': 'Nadia'},
      ],
      'organizerId': 'u1',
      'meetUrl': 'https://meet.google.com/abc-defg-hij',
      'rescheduled': true,
      'noShow': false,
      'hasNotes': false,
      'hasBrief': false,
    },
  ],
};

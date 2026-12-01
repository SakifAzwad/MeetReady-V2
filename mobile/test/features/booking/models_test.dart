import 'package:flutter_test/flutter_test.dart';
import 'package:meetready/features/agenda/models.dart';
import 'package:meetready/features/booking/models.dart';

import 'sample_booking.dart';

/// The details model reads the API's real shape (Day 35). It repeats the
/// summary's fields by hand, so this is what notices a field renamed or missed.
void main() {
  test('a booking in full: notes, answers, brief and actions', () {
    final b = Booking.fromJson(sampleBookingJson());

    expect(b.id, sampleBookingId);
    expect(b.start, DateTime.utc(2026, 12, 1, 9));
    expect(b.start.isUtc, isTrue);
    expect(b.status, BookingStatus.confirmed);
    expect(b.guest.timeZone, 'Europe/London');
    expect(b.notes, 'Keen to talk about the Q1 launch.');
    expect(b.answers.map((a) => a.question), ['Company size', 'What do you want to cover?']);
    expect(b.brief?.agenda, ['Launch timeline', 'Pricing']);
    expect(b.cancelledBy, isNull);
    expect(b.bookedThrough, isNull);
    expect(b.actions, const BookingActions(cancel: true, markNoShow: false));
  });

  test('a cancelled booking says who cancelled and why', () {
    final b = Booking.fromJson(
      sampleBookingJson(
        status: 'cancelled',
        cancel: false,
        cancelledBy: 'guest',
        cancellationReason: 'Something came up',
      ),
    );

    expect(b.status, BookingStatus.cancelled);
    expect(b.cancelledBy, CancelledBy.guest);
    expect(b.cancellationReason, 'Something came up');
    expect(b.actions.cancel, isFalse);
  });
}

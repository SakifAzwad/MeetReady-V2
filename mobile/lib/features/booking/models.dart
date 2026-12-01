import 'package:freezed_annotation/freezed_annotation.dart';

import '../agenda/models.dart';

part 'models.freezed.dart';
part 'models.g.dart';

/// One booking in full, as GET /api/v1/bookings/{id} returns it (Day 35).
///
/// The server's `bookingSchema` is `bookingSummarySchema.extend({...})`. Dart
/// has no "extend" for a freezed class, so the summary's fields are repeated
/// here, in the same order, and models_test.dart parses a real response: a
/// field renamed on the server fails there, not as a blank screen.

@freezed
abstract class Answer with _$Answer {
  const factory Answer({required String question, required String answer}) = _Answer;

  factory Answer.fromJson(Map<String, dynamic> json) => _$AnswerFromJson(json);
}

/// Written by AI from the guest's answers (Day 18). Always shown labelled.
@freezed
abstract class Brief with _$Brief {
  const factory Brief({
    required String summary,
    required List<String> agenda,
    required List<String> prepare,
  }) = _Brief;

  factory Brief.fromJson(Map<String, dynamic> json) => _$BriefFromJson(json);
}

/// What the host can do NOW, decided by the server with the same rules as the
/// WHERE clauses that do it. The app shows a button only when its flag is true
/// and never compares times itself.
@freezed
abstract class BookingActions with _$BookingActions {
  const factory BookingActions({required bool cancel, required bool markNoShow}) = _BookingActions;

  factory BookingActions.fromJson(Map<String, dynamic> json) => _$BookingActionsFromJson(json);
}

enum CancelledBy { host, guest }

@freezed
abstract class Booking with _$Booking {
  const factory Booking({
    // ─── The summary's fields (BookingSummary) ───
    required String id,
    required DateTime start,
    required DateTime end,
    required BookingStatus status,
    required String title,
    required String color,
    required Guest guest,
    required Team? team,
    required List<Person> hosts,
    required String organizerId,
    required String? meetUrl,
    required bool rescheduled,
    required bool noShow,
    required bool hasNotes,
    required bool hasBrief,

    // ─── Only in the details ───
    /// Written by the guest.
    required String? notes,

    /// The guest's answers, in the host's order, already formatted as text.
    required List<Answer> answers,
    required Brief? brief,
    required CancelledBy? cancelledBy,
    required String? cancellationReason,

    /// The assistant the host booked it through (e.g. "Claude"). Null: the
    /// guest booked it on the booking page.
    required String? bookedThrough,
    required BookingActions actions,
  }) = _Booking;

  factory Booking.fromJson(Map<String, dynamic> json) => _$BookingFromJson(json);
}

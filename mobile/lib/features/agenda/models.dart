import 'package:freezed_annotation/freezed_annotation.dart';

part 'models.freezed.dart';
part 'models.g.dart';

/// The API's shapes, as Dart (Day 34). They mirror src/server/api/schemas.ts:
/// nullable there is `String?` here, and a field is never missing, only null.
///
/// freezed writes ==, hashCode, toString and copyWith; json_serializable writes
/// fromJson. Both into the .freezed.dart / .g.dart files, which are generated
/// by `dart run build_runner build` and not committed.

@freezed
abstract class Me with _$Me {
  const factory Me({
    required String id,
    required String name,
    required String email,
    required String? username,
    required String timeZone,
    required String? image,
  }) = _Me;

  factory Me.fromJson(Map<String, dynamic> json) => _$MeFromJson(json);
}

enum BookingStatus { confirmed, cancelled }

@freezed
abstract class Guest with _$Guest {
  const factory Guest({required String name, required String email, required String timeZone}) =
      _Guest;

  factory Guest.fromJson(Map<String, dynamic> json) => _$GuestFromJson(json);
}

@freezed
abstract class Team with _$Team {
  const factory Team({required String name, required String slug}) = _Team;

  factory Team.fromJson(Map<String, dynamic> json) => _$TeamFromJson(json);
}

@freezed
abstract class Person with _$Person {
  const factory Person({required String id, required String name}) = _Person;

  factory Person.fromJson(Map<String, dynamic> json) => _$PersonFromJson(json);
}

@freezed
abstract class BookingSummary with _$BookingSummary {
  const factory BookingSummary({
    required String id,

    /// UTC instants. Show with HostClock, never .toLocal().
    required DateTime start,
    required DateTime end,
    required BookingStatus status,
    required String title,

    /// The meeting type's colour, #rrggbb.
    required String color,
    required Guest guest,
    required Team? team,

    /// Organizer first. Empty for a personal booking.
    required List<Person> hosts,
    required String organizerId,
    required String? meetUrl,
    required bool rescheduled,
    required bool noShow,
    required bool hasNotes,
    required bool hasBrief,
  }) = _BookingSummary;

  factory BookingSummary.fromJson(Map<String, dynamic> json) => _$BookingSummaryFromJson(json);
}

@freezed
abstract class BookingList with _$BookingList {
  const factory BookingList({
    required List<BookingSummary> bookings,

    /// More bookings fell in the range than came back. A week never gets near
    /// the cap; the agenda says so if it ever does.
    required bool truncated,
  }) = _BookingList;

  factory BookingList.fromJson(Map<String, dynamic> json) => _$BookingListFromJson(json);
}

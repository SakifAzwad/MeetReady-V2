import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/http/api_client.dart';
import '../../core/http/problem.dart';
import '../agenda/agenda_providers.dart';
import 'booking_repository.dart';
import 'models.dart';

final bookingRepositoryProvider = Provider<BookingRepository>(
  (ref) => BookingRepository(ref.watch(apiProvider)),
);

/// One booking, and the changes the host can make to it (Day 35).
///
/// An AsyncNotifier rather than a FutureProvider: a FutureProvider can only
/// refetch, but cancel and no-show answer with the whole booking, so the
/// notifier puts the server's answer straight into its state. "What is this
/// booking now" lives in this one class, which the tests drive directly.
///
/// No optimistic updates: the screen changes when the server agrees. Cancel
/// emails the guest and can't be undone; showing "Cancelled" before a 409 says
/// otherwise would be a lie.
class BookingController extends AsyncNotifier<Booking> {
  BookingController(this.id);

  final String id;

  @override
  Future<Booking> build() => ref.watch(bookingRepositoryProvider).get(id);

  Future<void> cancel({String? reason}) => _change((repo) => repo.cancel(id, reason: reason));

  Future<void> setNoShow({required bool noShow}) =>
      _change((repo) => repo.setNoShow(id, noShow: noShow));

  /// Sends a change. On success the server's booking replaces ours, and every
  /// week of the agenda is fetched again (its tile and dots change too). On a
  /// problem the caller shows the server's sentence; if the booking moved on
  /// meanwhile (409: it started; 404: gone), it's also fetched again so the
  /// buttons match what's now allowed.
  Future<void> _change(Future<Booking> Function(BookingRepository repo) send) async {
    final repo = ref.read(bookingRepositoryProvider);
    try {
      final updated = await send(repo);
      if (!ref.mounted) return;
      state = AsyncData(updated);
      ref.invalidate(weekBookingsProvider);
    } on ApiProblem catch (problem) {
      if (ref.mounted && (problem.code == 'not_changeable' || problem.code == 'not_found')) {
        ref.invalidateSelf();
      }
      rethrow;
    }
  }
}

/// autoDispose: leaving the screen lets the booking go; opening it again
/// fetches it fresh. Keyed by id, so Day 36's notifications can open a booking
/// with nothing but its id.
final bookingProvider = AsyncNotifierProvider.autoDispose
    .family<BookingController, Booking, String>(BookingController.new);

/// Opens a link outside the app (Meet, the email app). A provider so widget
/// tests can see which link was opened without a platform channel. Answers
/// false when nothing on the phone can open it.
typedef OpenLink = Future<bool> Function(Uri uri);

final openLinkProvider = Provider<OpenLink>(
  (ref) => (uri) async {
    try {
      // externalApplication: a Meet link opens the Meet app if it's installed,
      // the browser otherwise; never a web view inside our app.
      return await launchUrl(uri, mode: LaunchMode.externalApplication);
    } on PlatformException {
      return false;
    }
  },
);

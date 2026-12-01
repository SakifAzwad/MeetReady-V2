import 'package:flutter_test/flutter_test.dart';
import 'package:meetready/core/http/problem.dart';
import 'package:meetready/features/agenda/models.dart';
import 'package:meetready/features/booking/booking_repository.dart';

import '../../support/fake_adapter.dart';
import 'sample_booking.dart';

/// The calls on the wire (Day 35): method, path and body, as docs/api.md
/// describes them. Real Dio, fake server.
void main() {
  const base = 'https://meetready.test/api/v1/';
  const path = '/api/v1/bookings/$sampleBookingId';

  late FakeHandler server;
  late FakeAdapter adapter;
  late BookingRepository repo;

  setUp(() {
    server = (_) => FakeReply(200, sampleBookingJson());
    adapter = FakeAdapter((request) => server(request));
    repo = BookingRepository(fakeDio(adapter, baseUrl: base));
  });

  test('get: GET /bookings/{id}', () async {
    final b = await repo.get(sampleBookingId);

    expect(b.title, 'Discovery call');
    expect(adapter.requests.single.method, 'GET');
    expect(adapter.requests.single.uri.path, path);
  });

  test('cancel: POST /bookings/{id}/cancel with the reason, or null for none', () async {
    server = (_) => FakeReply(200, sampleBookingJson(status: 'cancelled', cancel: false));

    final b = await repo.cancel(sampleBookingId, reason: 'Running late');
    await repo.cancel(sampleBookingId);

    expect(b.status, BookingStatus.cancelled, reason: "the server's answer, not a guess");
    expect(adapter.requests.map((r) => r.method), ['POST', 'POST']);
    expect(adapter.requests.first.uri.path, '$path/cancel');
    expect(adapter.requests.first.data, {'reason': 'Running late'});
    expect(adapter.requests.last.data, {'reason': null});
  });

  test('no-show: PUT marks it, DELETE removes it', () async {
    await repo.setNoShow(sampleBookingId, noShow: true);
    await repo.setNoShow(sampleBookingId, noShow: false);

    expect(adapter.requests.map((r) => '${r.method} ${r.uri.path}'), [
      'PUT $path/no-show',
      'DELETE $path/no-show',
    ]);
  });

  test("a 409 comes out as the server's problem, code and sentence", () async {
    server = (_) => const FakeReply(409, {
      'code': 'not_changeable',
      'detail': 'The meeting has started or is over.',
    });

    await expectLater(
      repo.cancel(sampleBookingId),
      throwsA(
        isA<ApiProblem>()
            .having((p) => p.status, 'status', 409)
            .having((p) => p.code, 'code', 'not_changeable')
            .having((p) => p.detail, 'detail', 'The meeting has started or is over.'),
      ),
    );
  });
}

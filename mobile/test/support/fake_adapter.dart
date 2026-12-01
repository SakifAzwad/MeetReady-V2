import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';

class FakeReply {
  const FakeReply(this.status, [this.body = const <String, dynamic>{}]);

  final int status;
  final Object? body;
}

typedef FakeHandler = FutureOr<FakeReply> Function(RequestOptions request);

/// Stands in for the network under Dio: every request goes to [handler], which
/// answers like the server would. Dio, the interceptors and the JSON decoding
/// all run for real; only the socket is fake.
class FakeAdapter implements HttpClientAdapter {
  FakeAdapter(this.handler);

  final FakeHandler handler;

  /// Every request, in order. Note Dio may change a request's headers later
  /// (the interceptor's retry), so tests read headers inside [handler].
  final requests = <RequestOptions>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    final reply = await handler(options);
    return ResponseBody.fromString(
      jsonEncode(reply.body),
      reply.status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

Dio fakeDio(FakeAdapter adapter, {String baseUrl = ''}) =>
    Dio(BaseOptions(baseUrl: baseUrl))..httpClientAdapter = adapter;

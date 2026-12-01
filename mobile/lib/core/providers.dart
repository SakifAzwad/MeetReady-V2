import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'config.dart';

/// App-wide values, as providers so a test can swap them (Day 34).

final configProvider = Provider<AppConfig>((ref) => AppConfig.fromEnvironment());

/// "Now". A provider rather than DateTime.now() in the code, so tests can fix
/// the date: which week the agenda opens on depends on it.
final clockProvider = Provider<DateTime Function()>((ref) => DateTime.now);

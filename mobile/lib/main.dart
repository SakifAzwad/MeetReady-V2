import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'app/app.dart';
import 'core/time.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  initTimeZones();
  runApp(
    ProviderScope(
      // Riverpod 3 retries a failed provider by itself. Off: an error here is
      // "offline" or "signed out", where retrying in a loop only drains the
      // battery. Pull to refresh and the Try again button are the retries.
      retry: (_, _) => null,
      child: const MeetReadyApp(),
    ),
  );
}

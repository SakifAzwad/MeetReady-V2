import 'package:firebase_core/firebase_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'app/app.dart';
import 'core/time.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  initTimeZones();
  // Day 36: push notifications. The project's settings come from
  // android/app/google-services.json (the Google Services Gradle plugin turns it
  // into Android resources), so no options are passed here.
  await Firebase.initializeApp();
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

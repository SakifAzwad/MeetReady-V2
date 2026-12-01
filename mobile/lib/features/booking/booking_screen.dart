import 'package:material_ui/material_ui.dart';

/// A booking's details. A placeholder on Day 34 so the route and the tap from
/// the agenda exist; Day 35 fills it (GET /bookings/{id}, cancel, no-show).
class BookingScreen extends StatelessWidget {
  const BookingScreen({super.key, required this.id});

  final String id;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Booking')),
    body: const Center(child: Text('Booking details are coming next.')),
  );
}

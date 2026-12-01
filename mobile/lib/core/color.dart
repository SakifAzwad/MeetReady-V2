import 'package:material_ui/material_ui.dart';

/// "#1d2540" → Color. Anything else gets the fallback: a bad colour from the
/// server shouldn't break a screen. (Day 34's agenda helper, shared since
/// Day 35 so the details screen paints the same bar.)
Color parseHexColor(String hex, Color fallback) {
  final value = hex.length == 7 && hex.startsWith('#')
      ? int.tryParse(hex.substring(1), radix: 16)
      : null;
  return value == null ? fallback : Color(0xFF000000 | value);
}

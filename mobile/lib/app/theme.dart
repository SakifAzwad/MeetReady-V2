import 'package:material_ui/material_ui.dart';

/// The web's navy as the seed (Day 34). Material 3 derives the whole palette
/// from one colour, light and dark, with contrast handled for us.
///
/// Fonts: the platform's for now. The web's fonts are in the repo only as woff2
/// (@fontsource), which Flutter can't use; bundling them as TTF is a later step.
const _navy = Color(0xFF1D2540);

ThemeData buildTheme(Brightness brightness) => ThemeData(
  colorScheme: ColorScheme.fromSeed(seedColor: _navy, brightness: brightness),
);

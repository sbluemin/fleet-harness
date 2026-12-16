package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val LightColors = lightColorScheme(
  primary = Color(0xFF1C1C1E),
  onPrimary = Color(0xFFFFFFFF),
  primaryContainer = Color(0xFFEAEAEF),
  onPrimaryContainer = Color(0xFF1C1C1E),
  secondary = Color(0xFF52525B),
  onSecondary = Color(0xFFFFFFFF),
  secondaryContainer = Color(0xFFF1F1F4),
  onSecondaryContainer = Color(0xFF27272A),
  background = Color(0xFFFAFAFB),
  onBackground = Color(0xFF18181B),
  surface = Color(0xFFFFFFFF),
  onSurface = Color(0xFF18181B),
  surfaceVariant = Color(0xFFF4F4F6),
  onSurfaceVariant = Color(0xFF52525B),
  outline = Color(0xFFD4D4D8),
  outlineVariant = Color(0xFFE4E4E7),
  error = Color(0xFFB8352F),
  onError = Color(0xFFFFFFFF),
  errorContainer = Color(0xFFFDECEC),
  onErrorContainer = Color(0xFF7F1D1D),
  // Material derives these from its purple baseline when left unset; cards, sheets, menus and
  // snackbars read them, so pin every one to the zinc neutrals above.
  tertiary = Color(0xFF52525B),
  onTertiary = Color(0xFFFFFFFF),
  tertiaryContainer = Color(0xFFF1F1F4),
  onTertiaryContainer = Color(0xFF27272A),
  surfaceTint = Color(0xFF1C1C1E),
  inverseSurface = Color(0xFF27272A),
  inverseOnSurface = Color(0xFFF4F4F5),
  inversePrimary = Color(0xFFD4D4D8),
  scrim = Color(0xFF000000),
  surfaceBright = Color(0xFFFFFFFF),
  surfaceDim = Color(0xFFE4E4E7),
  surfaceContainerLowest = Color(0xFFFFFFFF),
  surfaceContainerLow = Color(0xFFF7F7F9),
  surfaceContainer = Color(0xFFF4F4F6),
  surfaceContainerHigh = Color(0xFFEEEEF1),
  surfaceContainerHighest = Color(0xFFE8E8EC),
)

private val DarkColors = darkColorScheme(
  primary = Color(0xFFF4F4F5),
  onPrimary = Color(0xFF18181B),
  primaryContainer = Color(0xFF27272A),
  onPrimaryContainer = Color(0xFFF4F4F5),
  secondary = Color(0xFFA1A1AA),
  onSecondary = Color(0xFF18181B),
  secondaryContainer = Color(0xFF27272A),
  onSecondaryContainer = Color(0xFFE4E4E7),
  background = Color(0xFF0A0A0C),
  onBackground = Color(0xFFF4F4F5),
  surface = Color(0xFF141417),
  onSurface = Color(0xFFF4F4F5),
  surfaceVariant = Color(0xFF1F1F24),
  onSurfaceVariant = Color(0xFFA1A1AA),
  outline = Color(0xFF3F3F46),
  outlineVariant = Color(0xFF27272A),
  error = Color(0xFFE66767),
  onError = Color(0xFF2B0B0B),
  errorContainer = Color(0xFF3B1515),
  onErrorContainer = Color(0xFFFECACA),
  tertiary = Color(0xFFA1A1AA),
  onTertiary = Color(0xFF18181B),
  tertiaryContainer = Color(0xFF27272A),
  onTertiaryContainer = Color(0xFFE4E4E7),
  surfaceTint = Color(0xFFF4F4F5),
  inverseSurface = Color(0xFFE4E4E7),
  inverseOnSurface = Color(0xFF18181B),
  inversePrimary = Color(0xFF3F3F46),
  scrim = Color(0xFF000000),
  surfaceBright = Color(0xFF2A2A30),
  surfaceDim = Color(0xFF0A0A0C),
  surfaceContainerLowest = Color(0xFF0A0A0C),
  surfaceContainerLow = Color(0xFF17171B),
  surfaceContainer = Color(0xFF1B1B20),
  surfaceContainerHigh = Color(0xFF222228),
  surfaceContainerHighest = Color(0xFF2A2A30),
)

/** The same app preference as MaterialTheme, including explicit overrides of the device mode. */
internal val LocalFleetDarkTheme = staticCompositionLocalOf { false }

@Composable
fun FleetTheme(
  darkTheme: Boolean,
  content: @Composable () -> Unit,
) {
  CompositionLocalProvider(LocalFleetDarkTheme provides darkTheme) {
    MaterialTheme(
      colorScheme = if (darkTheme) DarkColors else LightColors,
      content = content,
    )
  }
}

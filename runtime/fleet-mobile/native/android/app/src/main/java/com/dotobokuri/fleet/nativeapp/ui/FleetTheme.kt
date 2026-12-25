package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

/**
 * Single source of truth for Fleet Mobile visual tokens, aligned with the rendered
 * Console achromatic dark/light palette (`theme.css` / `theme-tokens.json`).
 */
@Immutable
data class FleetTokens(
  val isDark: Boolean,
  // Achromatic canvas & surface hierarchy
  val canvas: Color,
  val canvasSide: Color,
  val surfacePanel: Color,
  val surfaceCapsule: Color,
  val surfaceCapsuleRim: Color,
  val surfaceRaised: Color,
  val rowSelected: Color,
  val controlRest: Color,
  val controlWash: Color,
  // Glass drawer surface & rim
  val drawerGlass: Color,
  val drawerRim: Color,
  val scrim: Color,
  // Hairlines
  val hairline: Color,
  val hairlineColumn: Color,
  val hairlineStrong: Color,
  // Text 3-step ladder
  val textPrimary: Color,
  val textSecondary: Color,
  val textTertiary: Color,
  // Primary monochrome action (brass)
  val brass: Color,
  val onBrass: Color,
  // Semantic 5-tone palette (muted pastel dark / rich crisp light)
  val aurora: Color,
  val auroraGlow: Color,
  val auroraInk: Color,
  val apex: Color,
  val apexGlow: Color,
  val apexInk: Color,
  val positive: Color,
  val positiveGlow: Color,
  val positiveInk: Color,
  val warn: Color,
  val warnGlow: Color,
  val warnInk: Color,
  val coral: Color,
  val coralGlow: Color,
  val coralInk: Color,
  val dangerFill: Color,
  val onDanger: Color,
  // Settings-only accent & switch OFF tokens
  val settingsAccent: Color,
  val switchOffTrack: Color,
  val switchOffRim: Color,
  val switchOffKnob: Color,
)

val FleetLightTokens = FleetTokens(
  isDark = false,
  canvas = Color(0xFFFCFCFC),
  canvasSide = Color(0xFFF0F0F0),
  surfacePanel = Color(0xFFFFFFFF),
  surfaceCapsule = Color(0xFFFFFFFF),
  surfaceCapsuleRim = Color(0xFFE4E4E4),
  surfaceRaised = Color(0xFFF0F0F0),
  rowSelected = Color(0xFFEBEBEB),
  controlRest = Color(0x0B2E2E2E),
  controlWash = Color(0x112D2D2D),
  drawerGlass = Color(0xECF5F5F5),
  drawerRim = Color(0xFFD1D1D1),
  scrim = Color(0x33000000),
  hairline = Color(0xFFD1D1D1),
  hairlineColumn = Color(0xFFD1D1D1),
  hairlineStrong = Color(0xFFB1B1B1),
  textPrimary = Color(0xFF1C1C1C),
  textSecondary = Color(0xFF656565),
  textTertiary = Color(0xFF6C6C6C),
  brass = Color(0xFF1C1C1C),
  onBrass = Color(0xFFFDFDFD),
  aurora = Color(0xFF007283),
  auroraGlow = Color(0x26007283),
  auroraInk = Color(0xFF005968),
  apex = Color(0xFF7154AF),
  apexGlow = Color(0x267154AF),
  apexInk = Color(0xFF583C8E),
  positive = Color(0xFF00774B),
  positiveGlow = Color(0x2600774B),
  positiveInk = Color(0xFF005E37),
  warn = Color(0xFF916A0B),
  warnGlow = Color(0x29916A0B),
  warnInk = Color(0xFF6E4C00),
  coral = Color(0xFFB33736),
  coralGlow = Color(0x26B33736),
  coralInk = Color(0xFF942124),
  dangerFill = Color(0xFFBD423A),
  onDanger = Color(0xFFFCFCFC),
  settingsAccent = Color(0xFF316BCB),
  switchOffTrack = Color(0xFFD7D7D7),
  switchOffRim = Color(0xFFAEAEAE),
  switchOffKnob = Color(0xFFFFFFFF),
)

val FleetDarkTokens = FleetTokens(
  isDark = true,
  canvas = Color(0xFF121212),
  canvasSide = Color(0xFF0E0E0E),
  surfacePanel = Color(0xFF1A1A1A),
  surfaceCapsule = Color(0xFF1F1F1F),
  surfaceCapsuleRim = Color(0xFF2A2A2A),
  surfaceRaised = Color(0xFF262626),
  rowSelected = Color(0xFF202020),
  controlRest = Color(0x0DEBEBEB),
  controlWash = Color(0x12F1F1F1),
  drawerGlass = Color(0xDB171717),
  drawerRim = Color(0x29ECECEC),
  scrim = Color(0x7A000000),
  hairline = Color(0xFF2A2A2A),
  hairlineColumn = Color(0xFF1F1F1F),
  hairlineStrong = Color(0xFF404040),
  textPrimary = Color(0xFFF5F5F5),
  textSecondary = Color(0xFFA7A7A7),
  textTertiary = Color(0xFF7A7A7A),
  brass = Color(0xFFF5F5F5),
  onBrass = Color(0xFF0B0B0B),
  aurora = Color(0xFF79CAD3),
  auroraGlow = Color(0x1F79CAD3),
  auroraInk = Color(0xFF79CAD3),
  apex = Color(0xFFAFA3E6),
  apexGlow = Color(0x1FAFA3E6),
  apexInk = Color(0xFFAFA3E6),
  positive = Color(0xFF7EC79D),
  positiveGlow = Color(0x1F7EC79D),
  positiveInk = Color(0xFF7EC79D),
  warn = Color(0xFFD1AF75),
  warnGlow = Color(0x1FD1AF75),
  warnInk = Color(0xFFD1AF75),
  coral = Color(0xFFDC7C75),
  coralGlow = Color(0x1FDC7C75),
  coralInk = Color(0xFFDC7C75),
  dangerFill = Color(0xFFBD423A),
  onDanger = Color(0xFFFCFCFC),
  settingsAccent = Color(0xFF316BCB),
  switchOffTrack = Color(0xFF262626),
  switchOffRim = Color(0xFF484848),
  switchOffKnob = Color(0xFFABABAB),
)

private val LightColors = lightColorScheme(
  primary = FleetLightTokens.brass,
  onPrimary = FleetLightTokens.onBrass,
  primaryContainer = Color(0xFFE8E8E8),
  onPrimaryContainer = FleetLightTokens.textPrimary,
  secondary = FleetLightTokens.textSecondary,
  onSecondary = FleetLightTokens.onBrass,
  secondaryContainer = FleetLightTokens.surfaceRaised,
  onSecondaryContainer = FleetLightTokens.textPrimary,
  background = FleetLightTokens.canvas,
  onBackground = FleetLightTokens.textPrimary,
  surface = FleetLightTokens.surfacePanel,
  onSurface = FleetLightTokens.textPrimary,
  surfaceVariant = FleetLightTokens.surfaceRaised,
  onSurfaceVariant = FleetLightTokens.textSecondary,
  outline = FleetLightTokens.hairlineStrong,
  outlineVariant = FleetLightTokens.hairline,
  error = FleetLightTokens.coral,
  onError = FleetLightTokens.onDanger,
  errorContainer = Color(0xFFFBE9E8),
  onErrorContainer = FleetLightTokens.coralInk,
  // Pin every M3 neutral/container role to pure achromatic neutrals (never M3 purple baseline).
  tertiary = FleetLightTokens.textSecondary,
  onTertiary = FleetLightTokens.onBrass,
  tertiaryContainer = FleetLightTokens.surfaceRaised,
  onTertiaryContainer = FleetLightTokens.textPrimary,
  surfaceTint = FleetLightTokens.brass,
  inverseSurface = Color(0xFF262626),
  inverseOnSurface = Color(0xFFF5F5F5),
  inversePrimary = Color(0xFFD1D1D1),
  scrim = Color(0xFF000000),
  surfaceBright = Color(0xFFFFFFFF),
  surfaceDim = Color(0xFFE8E8E8),
  surfaceContainerLowest = Color(0xFFFFFFFF),
  surfaceContainerLow = Color(0xFFF5F5F5),
  surfaceContainer = Color(0xFFF0F0F0),
  surfaceContainerHigh = Color(0xFFECECEC),
  surfaceContainerHighest = Color(0xFFE8E8E8),
)

private val DarkColors = darkColorScheme(
  primary = FleetDarkTokens.brass,
  onPrimary = FleetDarkTokens.onBrass,
  primaryContainer = FleetDarkTokens.surfaceRaised,
  onPrimaryContainer = FleetDarkTokens.textPrimary,
  secondary = FleetDarkTokens.textSecondary,
  onSecondary = FleetDarkTokens.onBrass,
  secondaryContainer = FleetDarkTokens.surfaceRaised,
  onSecondaryContainer = FleetDarkTokens.textPrimary,
  background = FleetDarkTokens.canvas,
  onBackground = FleetDarkTokens.textPrimary,
  surface = FleetDarkTokens.surfacePanel,
  onSurface = FleetDarkTokens.textPrimary,
  surfaceVariant = FleetDarkTokens.surfaceCapsule,
  onSurfaceVariant = FleetDarkTokens.textSecondary,
  outline = FleetDarkTokens.hairlineStrong,
  outlineVariant = FleetDarkTokens.hairline,
  error = FleetDarkTokens.coral,
  onError = FleetDarkTokens.onBrass,
  errorContainer = Color(0xFF331B1A),
  onErrorContainer = FleetDarkTokens.coral,
  tertiary = FleetDarkTokens.textSecondary,
  onTertiary = FleetDarkTokens.onBrass,
  tertiaryContainer = FleetDarkTokens.surfaceRaised,
  onTertiaryContainer = FleetDarkTokens.textPrimary,
  surfaceTint = FleetDarkTokens.brass,
  inverseSurface = Color(0xFFE8E8E8),
  inverseOnSurface = Color(0xFF121212),
  inversePrimary = Color(0xFF404040),
  scrim = Color(0xFF000000),
  surfaceBright = Color(0xFF2C2C2C),
  surfaceDim = Color(0xFF0E0E0E),
  surfaceContainerLowest = Color(0xFF0E0E0E),
  surfaceContainerLow = Color(0xFF161616),
  surfaceContainer = Color(0xFF1A1A1A),
  surfaceContainerHigh = Color(0xFF1F1F1F),
  surfaceContainerHighest = Color(0xFF262626),
)

/** The same app preference as MaterialTheme, including explicit overrides of the device mode. */
internal val LocalFleetDarkTheme = staticCompositionLocalOf { false }

internal val LocalFleetTokens = staticCompositionLocalOf { FleetLightTokens }

internal fun fleetTokens(darkTheme: Boolean): FleetTokens =
  if (darkTheme) FleetDarkTokens else FleetLightTokens

@Composable
fun FleetTheme(
  darkTheme: Boolean,
  content: @Composable () -> Unit,
) {
  val tokens = fleetTokens(darkTheme)
  CompositionLocalProvider(
    LocalFleetDarkTheme provides darkTheme,
    LocalFleetTokens provides tokens,
  ) {
    MaterialTheme(
      colorScheme = if (darkTheme) DarkColors else LightColors,
      typography = FleetTypography,
      content = content,
    )
  }
}

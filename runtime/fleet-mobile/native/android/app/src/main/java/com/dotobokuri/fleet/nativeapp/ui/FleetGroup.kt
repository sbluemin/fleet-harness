package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.ui.unit.Density
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.SwitchColors
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** Space between two settings groups. */
internal val FleetGroupGap = 32.dp

/** One flat card for rows that belong together. The only place where rows are separated by rules. */
@Composable
internal fun FleetGroup(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
  Surface(modifier.fillMaxWidth(), shape = FleetShape.Card, color = LocalFleetTokens.current.card) {
    Column(Modifier.fillMaxWidth(), content = content)
  }
}

@Composable
internal fun FleetGroupDivider(start: Dp = 16.dp) {
  HorizontalDivider(Modifier.padding(start = start), color = LocalFleetTokens.current.hairline)
}

/** The one line of explanation a group may carry, outside its card. */
@Composable
internal fun FleetGroupNote(text: String, modifier: Modifier = Modifier) {
  Text(
    text, modifier.fillMaxWidth().padding(horizontal = 16.dp),
    style = MaterialTheme.typography.bodySmall, color = LocalFleetTokens.current.textSecondary,
  )
}

/**
 * Icon, name, at most one current value. Large text moves the value under the name instead of cutting either.
 * Without [onClick] the row only reads.
 */
@Composable
internal fun FleetGroupRow(
  title: String,
  modifier: Modifier = Modifier,
  icon: ImageVector? = null,
  value: String? = null,
  valueColor: Color = LocalFleetTokens.current.textSecondary,
  titleColor: Color = LocalFleetTokens.current.textPrimary,
  enabled: Boolean = true,
  chevron: Boolean = true,
  onClick: (() -> Unit)? = null,
  trailing: (@Composable () -> Unit)? = null,
) {
  val tokens = LocalFleetTokens.current
  val alpha = if (enabled) 1f else 0.5f
  val stacked = !value.isNullOrBlank() && LocalDensity.current.fontScale >= 1.5f
  Row(
    modifier
      .fillMaxWidth()
      .then(if (onClick != null) Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick) else Modifier)
      .heightIn(min = 54.dp)
      .padding(horizontal = 16.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    if (icon != null) Icon(icon, null, Modifier.size(22.dp), tint = tokens.textPrimary.copy(alpha = alpha))
    Column(Modifier.weight(1f)) {
      Text(title, style = MaterialTheme.typography.bodyLarge, color = titleColor.copy(alpha = alpha))
      if (stacked) {
        Text(value.orEmpty(), style = MaterialTheme.typography.bodySmall, color = valueColor.copy(alpha = alpha))
      }
    }
    if (!value.isNullOrBlank() && !stacked) {
      Text(
        value, Modifier.widthIn(max = 200.dp), style = MaterialTheme.typography.bodyMedium,
        color = valueColor.copy(alpha = alpha), textAlign = TextAlign.End, maxLines = 2, overflow = TextOverflow.Ellipsis,
      )
    }
    trailing?.invoke()
    if (onClick != null && chevron) {
      Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, null, Modifier.size(20.dp), tint = tokens.textSecondary.copy(alpha = alpha))
    }
  }
}

/** One option of a sheet. The check is the only sign of the current choice. */
@Composable
internal fun FleetChoiceRow(
  title: String,
  isSelected: Boolean,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
  subtitle: String? = null,
  icon: ImageVector? = null,
  enabled: Boolean = true,
  role: Role = Role.RadioButton,
  leading: (@Composable () -> Unit)? = null,
  titleContent: (@Composable () -> Unit)? = null,
) {
  val tokens = LocalFleetTokens.current
  val alpha = if (enabled) 1f else 0.5f
  Row(
    modifier
      .fillMaxWidth()
      .semantics { selected = isSelected }
      .clickable(enabled = enabled, role = role, onClick = onClick)
      .heightIn(min = 52.dp)
      .padding(horizontal = FleetSpace.Page, vertical = 6.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    leading?.invoke()
    if (icon != null) Icon(icon, null, Modifier.size(22.dp), tint = tokens.textPrimary.copy(alpha = alpha))
    Column(Modifier.weight(1f)) {
      if (titleContent != null) titleContent()
      else Text(title, style = MaterialTheme.typography.bodyLarge, color = tokens.textPrimary.copy(alpha = alpha))
      if (!subtitle.isNullOrBlank()) {
        Text(subtitle, style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary.copy(alpha = alpha))
      }
    }
    if (isSelected) Icon(Icons.Rounded.Check, null, Modifier.size(22.dp), tint = tokens.textPrimary.copy(alpha = alpha))
  }
}

/** A dialog or sheet opens its own window, which drops the text size chosen in the app. Pass the caller's density in. */
@Composable
internal fun KeepTextSize(density: Density, content: @Composable () -> Unit) =
  CompositionLocalProvider(LocalDensity provides density, content = content)

/** A plain bottom sheet: a centered title and rows. Long content scrolls, a footer stays. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun FleetSheet(
  title: String,
  onDismiss: () -> Unit,
  modifier: Modifier = Modifier,
  isSecure: Boolean = false,
  footer: (@Composable ColumnScope.() -> Unit)? = null,
  content: @Composable ColumnScope.() -> Unit,
) {
  val tokens = LocalFleetTokens.current
  val density = LocalDensity.current
  ModalBottomSheet(
    onDismissRequest = onDismiss,
    modifier = modifier,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    shape = FleetShape.Sheet,
    containerColor = tokens.surfacePanel,
    contentColor = tokens.textPrimary,
    properties = ModalBottomSheetProperties(securePolicy = if (isSecure) SecureFlagPolicy.SecureOn else SecureFlagPolicy.Inherit),
  ) {
    KeepTextSize(density) {
      Text(
        title,
        Modifier.fillMaxWidth().padding(start = FleetSpace.Page, end = FleetSpace.Page, bottom = 12.dp).semantics { heading() },
        style = MaterialTheme.typography.titleMedium, color = tokens.textPrimary, textAlign = TextAlign.Center,
      )
      Column(Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(bottom = 16.dp)) {
        Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()), content = content)
        footer?.invoke(this)
      }
    }
  }
}

/** An action row of a sheet. */
@Composable
internal fun FleetSheetAction(
  icon: ImageVector,
  label: String,
  enabled: Boolean = true,
  danger: Boolean = false,
  onClick: () -> Unit,
) {
  val tokens = LocalFleetTokens.current
  val ink = (if (danger) tokens.coralInk else tokens.textPrimary).copy(alpha = if (enabled) 1f else 0.38f)
  Row(
    Modifier
      .fillMaxWidth()
      .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
      .heightIn(min = 52.dp)
      .padding(horizontal = FleetSpace.Page, vertical = 6.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Icon(icon, null, Modifier.size(22.dp), tint = ink)
    Text(label, style = MaterialTheme.typography.bodyLarge, color = ink)
  }
}

/** A heading inside a sheet or above a group. */
@Composable
internal fun FleetSectionLabel(text: String, modifier: Modifier = Modifier) {
  Text(
    text, modifier.semantics { heading() },
    style = MaterialTheme.typography.bodySmall, color = LocalFleetTokens.current.textSecondary,
  )
}

/** On and off read by position and brightness, not by a hue. */
@Composable
internal fun fleetSwitchColors(): SwitchColors {
  val tokens = LocalFleetTokens.current
  return SwitchDefaults.colors(
    checkedThumbColor = tokens.onBrass,
    checkedTrackColor = tokens.brass,
    checkedBorderColor = tokens.brass,
    uncheckedThumbColor = tokens.switchOffKnob,
    uncheckedTrackColor = tokens.switchOffTrack,
    uncheckedBorderColor = tokens.switchOffRim,
  )
}

package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.ripple
import androidx.compose.foundation.indication
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.offset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.PopupProperties

/** One quiet scale for every screen. Colors stay in [FleetTokens]. */
internal object FleetSpace {
  val Page = 20.dp
  val Composer = 12.dp
  val Paragraph = 16.dp
  val Turn = 24.dp
}

/** A grouped card on the page. The light panel is white, so without a rim it needs the raised tone. */
internal val FleetTokens.card: Color get() = if (isDark) surfacePanel else surfaceRaised

internal object FleetShape {
  val Large = RoundedCornerShape(26.dp)
  val Card = RoundedCornerShape(16.dp)
  val Sheet = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp)
}

internal object FleetMotion {
  const val POPOVER_MS = 130
  const val APPEAR_MS = 220
  const val PANEL_MS = 280
  val Ease = CubicBezierEasing(0.2f, 0f, 0f, 1f)
}

/** Title 20/28, body 16/24, supporting 14/20. Nothing meant to be read is smaller; code and diagrams keep their own size. */
internal val FleetTypography = Typography().let { base ->
  base.copy(
    titleLarge = base.titleLarge.copy(fontSize = 20.sp, lineHeight = 28.sp, fontWeight = FontWeight.Medium),
    bodyLarge = base.bodyLarge.copy(letterSpacing = 0.sp),
    bodyMedium = base.bodyMedium.copy(letterSpacing = 0.sp),
    bodySmall = base.bodySmall.copy(fontSize = 14.sp, lineHeight = 20.sp, letterSpacing = 0.sp),
    labelMedium = base.labelMedium.copy(fontSize = 14.sp, lineHeight = 20.sp, letterSpacing = 0.sp),
    labelSmall = base.labelSmall.copy(fontSize = 14.sp, lineHeight = 20.sp, letterSpacing = 0.sp),
  )
}

@Composable
internal fun FleetIconButton(
  icon: ImageVector,
  label: String,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
  enabled: Boolean = true,
) {
  IconButton(onClick, modifier.size(48.dp), enabled) {
    Icon(icon, label, Modifier.size(24.dp), tint = LocalFleetTokens.current.textPrimary.copy(alpha = if (enabled) 1f else 0.38f))
  }
}

/** A bar without a surface or a rule: one control on the left, a title, at most two on the right. */
@Composable
internal fun FleetTopBar(
  leading: @Composable () -> Unit,
  modifier: Modifier = Modifier,
  trailing: @Composable RowScope.() -> Unit = {},
  title: @Composable () -> Unit,
) {
  Row(
    modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    leading()
    Box(Modifier.weight(1f).padding(horizontal = 4.dp), contentAlignment = Alignment.Center) { title() }
    trailing()
  }
}

@Composable
internal fun FleetTitle(text: String, modifier: Modifier = Modifier) {
  Text(
    text, modifier, color = LocalFleetTokens.current.textPrimary,
    style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
  )
}

/**
 * A sheet's heading, centered in the sheet. A title too long for that moves off center into the room the
 * buttons leave, and only then wraps. It never runs under a button.
 */
@Composable
internal fun FleetSheetBar(
  title: String,
  modifier: Modifier = Modifier,
  maxLines: Int = 2,
  leading: @Composable () -> Unit = {},
  trailing: @Composable () -> Unit = {},
) {
  Layout(
    modifier = modifier.fillMaxWidth().heightIn(min = 48.dp),
    content = {
      Box { leading() }
      Text(
        title, Modifier.semantics { heading() }, color = LocalFleetTokens.current.textPrimary,
        style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center,
        maxLines = maxLines, overflow = TextOverflow.Ellipsis,
      )
      Box { trailing() }
    },
  ) { (start, name, end), constraints ->
    val loose = constraints.copy(minWidth = 0, minHeight = 0)
    val left = start.measure(loose)
    val right = end.measure(loose)
    val room = (constraints.maxWidth - left.width - right.width).coerceAtLeast(0)
    val center = name.measure(loose.copy(maxWidth = room))
    val height = maxOf(constraints.minHeight, center.height, maxOf(left.height, right.height))
    layout(constraints.maxWidth, height) {
      left.placeRelative(0, (height - left.height) / 2)
      val x = ((constraints.maxWidth - center.width) / 2).coerceIn(left.width, left.width + room - center.width)
      center.placeRelative(x, (height - center.height) / 2)
      right.placeRelative(constraints.maxWidth - right.width, (height - right.height) / 2)
    }
  }
}

/**
 * An overflow menu. It never takes focus: a focusable popup would blur the roster's protected
 * window and hide it. Back closes the menu first.
 */
@Composable
internal fun FleetMenuButton(
  label: String,
  modifier: Modifier = Modifier,
  icon: ImageVector = Icons.Outlined.MoreHoriz,
  enabled: Boolean = true,
  items: @Composable (dismiss: () -> Unit) -> Unit,
) {
  var open by remember { mutableStateOf(false) }
  Box(modifier) {
    FleetIconButton(icon, label, { open = true }, enabled = enabled)
    FleetPopover(open, { open = false }) { items { open = false } }
  }
}

@Composable
internal fun FleetPopover(open: Boolean, onDismiss: () -> Unit, items: @Composable () -> Unit) {
  BackHandler(enabled = open, onBack = onDismiss)
  FleetDropdownMenu(
    expanded = open,
    onDismissRequest = onDismiss,
    shape = FleetShape.Large,
    containerColor = LocalFleetTokens.current.surfaceCapsule,
    properties = PopupProperties(focusable = false),
  ) { items() }
}

@Composable
internal fun FleetMenuItem(
  icon: ImageVector,
  label: String,
  danger: Boolean = false,
  enabled: Boolean = true,
  onClick: () -> Unit,
) {
  val tokens = LocalFleetTokens.current
  val ink = if (danger) tokens.coralInk else tokens.textPrimary
  DropdownMenuItem(
    text = { Text(label, style = MaterialTheme.typography.bodyLarge, color = ink.copy(alpha = if (enabled) 1f else 0.38f)) },
    leadingIcon = { Icon(icon, null, Modifier.size(20.dp), tint = ink.copy(alpha = if (enabled) 1f else 0.38f)) },
    enabled = enabled,
    onClick = onClick,
  )
}

/** A filter over a list: the chosen one is a low, borderless pill, the others are plain words. The touch target stays 48dp. */
@Composable
internal fun FleetFilterChip(label: String, isSelected: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
  val tokens = LocalFleetTokens.current
  val touches = remember { MutableInteractionSource() }
  Box(
    modifier
      .heightIn(min = 48.dp)
      .selectable(isSelected, interactionSource = touches, indication = null, role = Role.Tab, onClick = onClick),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      label,
      Modifier
        .clip(CircleShape)
        .background(if (isSelected) tokens.surfaceRaised else Color.Transparent)
        .indication(touches, ripple())
        .widthIn(min = 56.dp)
        .padding(horizontal = 12.dp, vertical = 7.dp),
      style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center,
      color = if (isSelected) tokens.textPrimary else tokens.textSecondary,
      maxLines = 1,
    )
  }
}

/** The one mark a row may carry at its end. */
internal enum class FleetMark { NEEDS_YOU, FAILED, UNREAD }

internal fun FleetMark.label(korean: Boolean): String = when (this) {
  FleetMark.NEEDS_YOU -> if (korean) "답 필요" else "Needs you"
  FleetMark.FAILED -> if (korean) "실패" else "Failed"
  FleetMark.UNREAD -> if (korean) "읽지 않음" else "Unread"
}

@Composable
internal fun FleetRowMark(mark: FleetMark, label: String) {
  val tokens = LocalFleetTokens.current
  val color = when (mark) {
    FleetMark.NEEDS_YOU -> tokens.warnInk
    FleetMark.FAILED -> tokens.coralInk
    FleetMark.UNREAD -> tokens.textPrimary
  }
  if (mark == FleetMark.UNREAD) {
    Box(Modifier.size(8.dp).clip(CircleShape).background(color).semantics { contentDescription = label })
  } else {
    Text(label, style = MaterialTheme.typography.bodySmall, color = color, maxLines = 1)
  }
}

/** One line, an optional second fact, an optional mark. Rows are separated by space, not rules. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun FleetRow(
  title: String,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
  subtitle: String? = null,
  isSelected: Boolean = false,
  /** True on a page that already pads its content: the row's text then lines up with that content. */
  inPage: Boolean = false,
  onLongClick: (() -> Unit)? = null,
  onLongClickLabel: String? = null,
  leading: (@Composable () -> Unit)? = null,
  titleContent: (@Composable () -> Unit)? = null,
  trailing: (@Composable () -> Unit)? = null,
) {
  val tokens = LocalFleetTokens.current
  Row(
    modifier
      .fillMaxWidth()
      .then(if (inPage) Modifier.bleed(12.dp) else Modifier.padding(horizontal = 8.dp))
      .clip(FleetShape.Card)
      .background(if (isSelected) tokens.rowSelected else Color.Transparent)
      .semantics { selected = isSelected }
      .combinedClickable(role = Role.Button, onLongClick = onLongClick, onLongClickLabel = onLongClickLabel, onClick = onClick)
      .heightIn(min = 52.dp)
      .padding(horizontal = 12.dp, vertical = 6.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    leading?.invoke()
    Column(Modifier.weight(1f)) {
      if (titleContent != null) titleContent()
      else Text(title, style = MaterialTheme.typography.bodyLarge, color = tokens.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
      if (!subtitle.isNullOrBlank()) {
        Text(subtitle, style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
      }
    }
    trailing?.invoke()
  }
}

/** Lets the pressed background reach past the page padding while the text stays on it. */
private fun Modifier.bleed(by: Dp): Modifier = layout { measurable, constraints ->
  val extra = by.roundToPx() * 2
  val placeable = measurable.measure(constraints.offset(horizontal = extra))
  layout(placeable.width - extra, placeable.height) { placeable.place(-extra / 2, 0) }
}

/** Shows send only when there is something to send. The same place stops a running turn. */
@Composable
internal fun ComposerAction(
  canSend: Boolean,
  isSending: Boolean,
  sendLabel: String,
  sendingLabel: String,
  onSend: () -> Unit,
  stopLabel: String = "",
  isStopping: Boolean = false,
  onStop: (() -> Unit)? = null,
) {
  val tokens = LocalFleetTokens.current
  val stops = !canSend && !isSending && onStop != null
  if (!canSend && !isSending && !stops) return
  IconButton(
    onClick = { if (stops) onStop?.invoke() else if (canSend) onSend() },
    enabled = if (stops) !isStopping else canSend,
    modifier = Modifier.size(48.dp).semantics {
      contentDescription = if (stops) stopLabel else if (isSending) sendingLabel else sendLabel
    },
  ) {
    Box(Modifier.sizeIn(minWidth = 36.dp, minHeight = 36.dp).clip(CircleShape).background(tokens.brass), contentAlignment = Alignment.Center) {
      when {
        isSending || (stops && isStopping) -> CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = tokens.onBrass)
        stops -> Icon(Icons.Rounded.Stop, null, Modifier.size(20.dp), tint = tokens.onBrass)
        else -> Icon(Icons.Rounded.ArrowUpward, null, Modifier.size(20.dp), tint = tokens.onBrass)
      }
    }
  }
}

/** The single line that says work is going on. It has no moving part and disappears when the turn ends. */
@Composable
internal fun WorkingLine(text: String, modifier: Modifier = Modifier) {
  Text(
    text, modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
    style = MaterialTheme.typography.bodySmall, color = LocalFleetTokens.current.textSecondary,
    maxLines = 1, overflow = TextOverflow.Ellipsis,
  )
}

/** A link-like row target with the touch height of a control. */
internal fun Modifier.quietLink(label: String? = null, onClick: () -> Unit): Modifier =
  clickable(onClickLabel = label, role = Role.Button, onClick = onClick).heightIn(min = 48.dp)

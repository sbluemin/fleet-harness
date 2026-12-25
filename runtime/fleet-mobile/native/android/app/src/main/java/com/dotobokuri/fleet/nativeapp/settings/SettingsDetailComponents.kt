package com.dotobokuri.fleet.nativeapp.settings

import com.dotobokuri.fleet.nativeapp.ui.FleetAlertDialog
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuItem
import com.dotobokuri.fleet.nativeapp.ui.FleetShape
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import kotlinx.coroutines.delay

/** Polls usage and follows Console events only while this screen is visible. */
@Composable
internal fun WatchConsoleExtras(controller: SettingsConsoleExtrasController, sessionEpoch: Long) {
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  LaunchedEffect(controller, lifecycle, sessionEpoch) {
    lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { controller.watchLive() }
  }
}

@Composable
internal fun rememberClock(intervalMs: Long): Long {
  var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
  LaunchedEffect(intervalMs) {
    while (true) {
      now = System.currentTimeMillis()
      delay(intervalMs)
    }
  }
  return now
}

@Composable
internal fun severityColor(severity: QuotaSeverity): Color = when (severity) {
  QuotaSeverity.CRITICAL -> LocalFleetTokens.current.coral
  QuotaSeverity.WARNING -> LocalFleetTokens.current.warn
  QuotaSeverity.NORMAL -> MaterialTheme.colorScheme.primary
}

internal enum class NoticeTone { NEUTRAL, WARNING, ERROR }

/** A short line. Only a failure or something the person must act on gets color, and never a filled box. */
@Composable
internal fun ExtrasNotice(
  text: String,
  tone: NoticeTone = NoticeTone.NEUTRAL,
  modifier: Modifier = Modifier,
  actionLabel: String? = null,
  onAction: () -> Unit = {},
) {
  val tokens = LocalFleetTokens.current
  val color = when (tone) {
    NoticeTone.NEUTRAL -> tokens.textSecondary
    NoticeTone.WARNING -> tokens.warnInk
    NoticeTone.ERROR -> tokens.coralInk
  }
  Row(
    modifier = modifier
      .fillMaxWidth()
      .then(if (tone == NoticeTone.ERROR) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier)
      .padding(start = 16.dp, end = if (actionLabel == null) 16.dp else 4.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = color)
    if (actionLabel != null) TextButton(onClick = onAction) { Text(actionLabel) }
  }
}

/** The undo offer after a removal. The controller withdraws it after five seconds. */
@Composable
internal fun UndoBar(text: String, actionLabel: String, onUndo: () -> Unit, modifier: Modifier = Modifier) {
  Surface(
    modifier = modifier
      .fillMaxWidth()
      .semantics { liveRegion = LiveRegionMode.Polite },
    shape = FleetShape.Card,
    color = MaterialTheme.colorScheme.inverseSurface,
  ) {
    Row(
      modifier = Modifier.padding(start = 16.dp, end = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.inverseOnSurface,
        modifier = Modifier.weight(1f).padding(vertical = 12.dp),
      )
      TextButton(onClick = onUndo) {
        Text(
          text = actionLabel,
          style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold),
          color = MaterialTheme.colorScheme.inverseOnSurface,
        )
      }
    }
  }
}

/** The refresh item every Console-backed page keeps in its bar menu. */
@Composable
internal fun SectionMenu(
  strings: SettingsStrings,
  busy: Boolean,
  onRefresh: () -> Unit,
  extra: @Composable (dismiss: () -> Unit) -> Unit = {},
) {
  FleetMenuButton(strings.detail.menuLabel) { dismiss ->
    FleetMenuItem(Icons.Rounded.Refresh, strings.usageRefresh, enabled = !busy) {
      dismiss()
      onRefresh()
    }
    extra(dismiss)
  }
}

@Composable
internal fun StateText(text: String, color: Color = LocalFleetTokens.current.textSecondary) {
  Text(text, style = MaterialTheme.typography.bodySmall, color = color, maxLines = 1)
}

/** Says something only when a limit is close. The usage page has the rest. */
@Composable
internal fun QuotaBadgeText(badge: ProviderQuotaBadge, strings: SettingsStrings) {
  val tokens = LocalFleetTokens.current
  when (badge.severity) {
    QuotaSeverity.CRITICAL -> StateText(strings.usageUsedPercent(badge.usedPercent), tokens.coralInk)
    QuotaSeverity.WARNING -> StateText(strings.usageUsedPercent(badge.usedPercent), tokens.warnInk)
    QuotaSeverity.NORMAL -> Unit
  }
}

/** "Select" for another account, "Active" for the one in use. Both keep the same 48dp slot. */
@Composable
internal fun AccountChoice(
  selected: Boolean,
  selecting: Boolean,
  enabled: Boolean,
  strings: SettingsStrings,
  onSelect: () -> Unit,
) {
  if (selected) {
    StateText(strings.usageUsingBadge)
    return
  }
  TextButton(onClick = onSelect, enabled = enabled) {
    if (selecting) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
    else Text(strings.usageSelectAccount)
  }
}

/** Email, workspace, and a short tag only when two accounts would otherwise read the same. */
internal fun SettingsAccountRow.displayName(rows: List<SettingsAccountRow>, strings: SettingsStrings): String {
  val ambiguous = email != null && rows.any {
    it.id != id && it.email.equals(email, ignoreCase = true) &&
      (it.workspace == null || workspace == null || it.workspace == workspace)
  }
  return listOfNotNull(
    email ?: strings.detail.accountFallback(shortTag),
    workspace,
    shortTag.takeIf { ambiguous },
  ).joinToString(" · ")
}

@Composable
internal fun ConfirmDialog(
  title: String,
  body: String,
  confirmLabel: String,
  cancelLabel: String,
  onConfirm: () -> Unit,
  onDismiss: () -> Unit,
) {
  FleetAlertDialog(
    onDismissRequest = onDismiss,
    title = { Text(title) },
    text = { Text(body) },
    confirmButton = {
      TextButton(onClick = onConfirm) { Text(confirmLabel, color = MaterialTheme.colorScheme.error) }
    },
    dismissButton = { TextButton(onClick = onDismiss) { Text(cancelLabel) } },
  )
}

/** Fill is what was spent, the tick is how far the window's clock ran, hatching is what this pace will spend. */
@Composable
internal fun QuotaMeterBar(
  usedPercent: Double,
  color: Color,
  modifier: Modifier = Modifier,
  elapsedFraction: Float? = null,
  projected: Boolean = false,
) {
  val track = MaterialTheme.colorScheme.outlineVariant
  val tick = MaterialTheme.colorScheme.onSurface
  Canvas(modifier = modifier.fillMaxWidth().height(12.dp)) {
    val barHeight = 6.dp.toPx()
    val top = (size.height - barHeight) / 2f
    val bar = Rect(Offset(0f, top), Size(size.width, barHeight))
    val fillEnd = size.width * (usedPercent / 100.0).coerceIn(0.0, 1.0).toFloat()
    val shape = Path().apply { addRoundRect(RoundRect(bar, CornerRadius(barHeight / 2f))) }
    clipPath(shape) {
      drawRect(track, bar.topLeft, bar.size)
      if (projected) {
        clipRect(left = fillEnd, top = bar.top, right = bar.right, bottom = bar.bottom) {
          var x = fillEnd - barHeight
          while (x < bar.right) {
            drawLine(color.copy(alpha = 0.7f), Offset(x, bar.bottom), Offset(x + barHeight, bar.top), 1.5.dp.toPx())
            x += 5.dp.toPx()
          }
        }
      }
      drawRect(color, bar.topLeft, Size(fillEnd, barHeight))
    }
    if (elapsedFraction != null) {
      val width = 2.dp.toPx()
      val x = (size.width * elapsedFraction - width / 2f).coerceIn(0f, size.width - width)
      drawRect(tick, Offset(x, 0f), Size(width, size.height))
    }
  }
}

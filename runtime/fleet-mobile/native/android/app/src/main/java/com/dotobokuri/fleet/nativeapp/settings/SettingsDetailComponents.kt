package com.dotobokuri.fleet.nativeapp.settings

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import androidx.compose.ui.draw.clip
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.dotobokuri.fleet.nativeapp.more.MoreTone
import com.dotobokuri.fleet.nativeapp.more.moreToneColors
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

@Composable
internal fun ExtrasNotice(
  text: String,
  tone: NoticeTone = NoticeTone.NEUTRAL,
  modifier: Modifier = Modifier,
  actionLabel: String? = null,
  onAction: () -> Unit = {},
) {
  val tokens = LocalFleetTokens.current
  val (container, content) = when (tone) {
    NoticeTone.NEUTRAL -> MaterialTheme.colorScheme.secondaryContainer to MaterialTheme.colorScheme.onSecondaryContainer
    NoticeTone.WARNING -> tokens.warnGlow to tokens.warnInk
    NoticeTone.ERROR -> MaterialTheme.colorScheme.errorContainer to MaterialTheme.colorScheme.onErrorContainer
  }
  Surface(
    modifier = modifier
      .fillMaxWidth()
      .then(if (tone == NoticeTone.ERROR) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier),
    shape = RoundedCornerShape(14.dp),
    color = container,
  ) {
    Column(modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 10.dp, bottom = if (actionLabel == null) 10.dp else 0.dp)) {
      Text(text = text, style = MaterialTheme.typography.bodySmall, color = content)
      if (actionLabel != null) {
        TextButton(onClick = onAction, modifier = Modifier.align(Alignment.End)) { Text(actionLabel) }
      }
    }
  }
}

/** The undo offer after a removal. The controller withdraws it after five seconds. */
@Composable
internal fun UndoBar(text: String, actionLabel: String, onUndo: () -> Unit, modifier: Modifier = Modifier) {
  Surface(
    modifier = modifier
      .fillMaxWidth()
      .semantics { liveRegion = LiveRegionMode.Polite },
    shape = RoundedCornerShape(14.dp),
    color = MaterialTheme.colorScheme.inverseSurface,
    shadowElevation = 6.dp,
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

@Composable
internal fun RefreshIconButton(label: String, busy: Boolean, enabled: Boolean, onClick: () -> Unit) {
  IconButton(onClick = onClick, enabled = enabled, modifier = Modifier.semantics { contentDescription = label }) {
    if (busy) {
      CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
    } else {
      Icon(imageVector = Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(20.dp))
    }
  }
}

@Composable
internal fun InfoPill(text: String, container: Color? = null, content: Color? = null) {
  Surface(shape = CircleShape, color = container ?: MaterialTheme.colorScheme.surfaceVariant) {
    Text(
      text = text,
      style = MaterialTheme.typography.labelSmall,
      color = content ?: MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
    )
  }
}

@Composable
internal fun QuotaBadgePill(badge: ProviderQuotaBadge, strings: SettingsStrings) {
  val tokens = LocalFleetTokens.current
  val text = strings.usageUsedPercent(badge.usedPercent)
  when (badge.severity) {
    QuotaSeverity.CRITICAL -> InfoPill(text, tokens.coralGlow, tokens.coralInk)
    QuotaSeverity.WARNING -> InfoPill(text, tokens.warnGlow, tokens.warnInk)
    QuotaSeverity.NORMAL -> InfoPill(text)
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
    Text(
      text = strings.usageUsingBadge,
      style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.primary,
    )
    return
  }
  val accent = moreToneColors(MoreTone.CERULEAN)
  val dim = if (enabled || selecting) 1f else 0.5f
  val content = accent.content.copy(alpha = dim)
  Box(
    modifier = Modifier
      .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
      .clip(RoundedCornerShape(12.dp))
      .clickable(enabled = enabled, role = Role.Button, onClick = onSelect),
    contentAlignment = Alignment.CenterEnd,
  ) {
    Surface(shape = CircleShape, color = accent.container.copy(alpha = accent.container.alpha * dim)) {
      Row(
        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        if (selecting) CircularProgressIndicator(modifier = Modifier.size(13.dp), strokeWidth = 2.dp, color = content)
        Text(
          text = strings.usageSelectAccount,
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
          color = content,
        )
      }
    }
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
  AlertDialog(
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

package com.dotobokuri.fleet.nativeapp.conversation

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.FormatQuote
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuItem
import com.dotobokuri.fleet.nativeapp.ui.FleetPopover
import java.text.DateFormat
import java.util.Date

/** Quote, copy and when it was said. The time lives here so the chat does not repeat it on every line. */
@Composable
internal fun MessageMenu(
  open: Boolean,
  at: Long,
  text: String,
  source: String,
  onQuote: ((ConversationQuote) -> Unit)?,
  onDismiss: () -> Unit,
) {
  val clipboard = LocalClipboardManager.current
  val korean = isAppKorean()
  val locale = rememberAppLocale()
  FleetPopover(open, onDismiss) {
    if (at > 0L) {
      val label = remember(at, locale) {
        DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT, locale).format(Date(at))
      }
      Text(
        label, Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
    if (onQuote != null) {
      FleetMenuItem(Icons.Outlined.FormatQuote, if (korean) "인용하기" else "Quote") {
        onDismiss()
        onQuote(ConversationQuote(excerpt = text, sourceLabel = source))
      }
    }
    FleetMenuItem(Icons.Outlined.ContentCopy, if (korean) "복사" else "Copy") {
      onDismiss()
      clipboard.setText(AnnotatedString(text))
    }
  }
}

/** The newest reply shows its actions; older ones keep the same ones behind a long press. */
@Composable
internal fun ReplyActions(at: Long, text: String, source: String, onQuote: ((ConversationQuote) -> Unit)?) {
  val clipboard = LocalClipboardManager.current
  val korean = isAppKorean()
  Row(Modifier.offset(x = (-15).dp)) {
    QuietAction(Icons.Outlined.ContentCopy, if (korean) "복사" else "Copy") { clipboard.setText(AnnotatedString(text)) }
    Box {
      var open by remember { mutableStateOf(false) }
      QuietAction(Icons.Outlined.MoreHoriz, if (korean) "답변 더보기" else "More for this reply") { open = true }
      MessageMenu(open, at, text, source, onQuote) { open = false }
    }
  }
}

@Composable
private fun QuietAction(icon: ImageVector, label: String, onClick: () -> Unit) {
  IconButton(onClick, Modifier.size(48.dp)) {
    Icon(icon, label, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
  }
}

/** Wraps one message so a long press, and the same action for a screen reader, opens its menu. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun HoldForMessageMenu(
  at: Long,
  text: String,
  source: String,
  onQuote: ((ConversationQuote) -> Unit)?,
  modifier: Modifier = Modifier,
  enabled: Boolean = true,
  content: @Composable BoxScope.() -> Unit,
) {
  var open by remember { mutableStateOf(false) }
  val hold = if (!enabled || text.isBlank()) Modifier else Modifier.combinedClickable(
    onClick = {},
    onLongClickLabel = if (isAppKorean()) "메시지 메뉴" else "Message menu",
    onLongClick = { open = true },
  )
  Box(modifier) {
    Box(hold, content = content)
    MessageMenu(open, at, text, source, onQuote) { open = false }
  }
}

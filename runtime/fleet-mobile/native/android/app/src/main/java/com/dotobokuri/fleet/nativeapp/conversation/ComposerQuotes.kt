package com.dotobokuri.fleet.nativeapp.conversation

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.HelpOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentComposerState
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentEditor
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings

// Editors stay in the protected roster window. Opening a separate window drops the room lease.
// FleetHomeScreen provides a top-level slot inside the same Activity window so full-screen editors
// render above floating conversation headers and bottom navigation chrome without stealing focus.
internal val LocalComposerOverlaySlot = staticCompositionLocalOf<MutableState<(@Composable () -> Unit)?>?> { null }

internal class ComposerEditors {
  var imageId by mutableStateOf<String?>(null)
  var quoteId by mutableStateOf<String?>(null)

  @Composable
  fun Overlay(
    state: AttachmentComposerState,
    strings: AttachmentStrings,
    quotes: List<ConversationQuote>,
    onChange: (List<ConversationQuote>) -> Unit,
  ) {
    val active = imageId != null || quoteId != null
    val hostSlot = LocalComposerOverlaySlot.current
    val currentState by rememberUpdatedState(state)
    val currentStrings by rememberUpdatedState(strings)
    val currentQuotes by rememberUpdatedState(quotes)
    val currentOnChange by rememberUpdatedState(onChange)
    val content: @Composable () -> Unit = remember(this) {
      {
        val focus = LocalFocusManager.current
        LaunchedEffect(Unit) { focus.clearFocus(force = true) }
        val items by currentState.items.collectAsState()
        items.find { it.id == imageId }?.let { item ->
          key(item.id) { AttachmentEditor(item, currentState, currentStrings) { imageId = null } }
        }
        currentQuotes.find { it.id == quoteId }?.let { quote ->
          key(quote.id) {
            QuoteEditor(quote, currentStrings.isKo, onClose = { quoteId = null }) { kind, note ->
              currentOnChange(ConversationQuoteCodec.edit(currentQuotes, quote.id, kind, note))
              quoteId = null
            }
          }
        }
      }
    }
    if (hostSlot != null) {
      DisposableEffect(hostSlot, active) {
        if (active) hostSlot.value = content
        onDispose { if (hostSlot.value === content) hostSlot.value = null }
      }
    } else if (active) {
      content()
    }
  }
}

@Composable
internal fun ConversationQuoteTray(
  quotes: List<ConversationQuote>,
  korean: Boolean,
  editors: ComposerEditors,
  onChange: (List<ConversationQuote>) -> Unit,
) {
  if (quotes.isEmpty()) return
  BoxWithConstraints(Modifier.fillMaxWidth()) {
    val width = minOf(maxWidth, 248.dp)
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(vertical = 4.dp),
      horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      for (quote in quotes) {
        QuoteCard(quote, korean, Modifier.width(width).clickable { editors.quoteId = quote.id }) {
          onChange(quotes.filterNot { it.id == quote.id })
        }
      }
    }
  }
}

@Composable
internal fun SentQuotes(quotes: List<ConversationQuote>, korean: Boolean) {
  for (quote in quotes) QuoteCard(quote, korean)
}

@Composable
private fun QuoteCard(quote: ConversationQuote, korean: Boolean, modifier: Modifier = Modifier, remove: (() -> Unit)? = null) {
  val question = quote.kind == "question"
  val colors = MaterialTheme.colorScheme
  Surface(
    modifier = modifier, shape = RoundedCornerShape(12.dp),
    color = if (question) colors.tertiaryContainer else colors.secondaryContainer,
    contentColor = if (question) colors.onTertiaryContainer else colors.onSecondaryContainer,
  ) {
    Row(Modifier.padding(start = 10.dp, top = 6.dp, bottom = 6.dp, end = 6.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      Icon(if (question) Icons.Outlined.HelpOutline else Icons.Outlined.ChatBubbleOutline,
        if (question) (if (korean) "질문" else "Question") else (if (korean) "댓글" else "Comment"), Modifier.size(18.dp))
      Column(Modifier.weight(1f, fill = remove != null)) {
        Text(quote.sourceLabel, style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(quote.excerpt, style = MaterialTheme.typography.bodySmall,
          maxLines = if (remove == null) 3 else 1, overflow = TextOverflow.Ellipsis)
        quote.note?.let {
          Text(it, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold,
            maxLines = if (remove == null) Int.MAX_VALUE else 1, overflow = TextOverflow.Ellipsis)
        }
      }
      if (remove != null) IconButton(onClick = remove, modifier = Modifier.size(32.dp)) {
        Icon(Icons.Outlined.Close, if (korean) "인용 제거" else "Remove quote", Modifier.size(16.dp))
      }
    }
  }
}

@Composable
private fun QuoteEditor(quote: ConversationQuote, korean: Boolean, onClose: () -> Unit, onSave: (String, String) -> Unit) {
  var kind by remember { mutableStateOf(quote.kind) }
  var note by remember { mutableStateOf(quote.note.orEmpty()) }
  BackHandler(onBack = onClose)
  Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
    Surface(Modifier.fillMaxSize().clickable(onClick = onClose), color = MaterialTheme.colorScheme.scrim.copy(alpha = 0.4f)) {}
    Surface(Modifier.statusBarsPadding().imePadding().widthIn(max = 480.dp).fillMaxWidth(), shape = RoundedCornerShape(20.dp)) {
      Column(Modifier.navigationBarsPadding().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(quote.sourceLabel, style = MaterialTheme.typography.titleSmall)
        Text(quote.excerpt, Modifier.heightIn(max = 108.dp).verticalScroll(rememberScrollState()),
          style = MaterialTheme.typography.bodyMedium)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          FilterChip(kind == "comment", { kind = "comment" }, { Text(if (korean) "댓글" else "Comment") })
          FilterChip(kind == "question", { kind = "question" }, { Text(if (korean) "질문" else "Question") })
        }
        val limit = ConversationQuoteCodec.MAX_NOTE
        OutlinedTextField(value = note, onValueChange = { note = it.take(limit) }, modifier = Modifier.fillMaxWidth(),
          label = { Text(if (korean) "메모" else "Note") }, supportingText = { Text("${note.length}/$limit") }, singleLine = true)
        Row(Modifier.align(Alignment.End)) {
          TextButton(onClick = onClose) { Text(if (korean) "취소" else "Cancel") }
          Button(onClick = { onSave(kind, note) }) { Text(if (korean) "저장" else "Save") }
        }
      }
    }
  }
}

@Composable
internal fun PasteQuoteItem(korean: Boolean, onQuote: (ConversationQuote) -> Unit, dismiss: () -> Unit) {
  val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
  DropdownMenuItem(text = { Text(if (korean) "인용 붙이기" else "Paste quote") }, onClick = {
    dismiss()
    val text = clipboard.getText()?.text.orEmpty()
    if (text.isNotBlank()) onQuote(ConversationQuote(excerpt = text, sourceLabel = if (korean) "클립보드" else "Clipboard"))
  })
}

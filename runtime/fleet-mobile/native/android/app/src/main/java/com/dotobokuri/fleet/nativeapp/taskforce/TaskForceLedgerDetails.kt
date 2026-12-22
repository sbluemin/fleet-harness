package com.dotobokuri.fleet.nativeapp.taskforce

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.KeyboardArrowUp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView

@Composable
internal fun NewReplyBoundary(label: String) {
  val color = MaterialTheme.colorScheme.primary
  Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
    HorizontalDivider(Modifier.weight(1f), color = color.copy(alpha = 0.55f))
    Text(label, style = MaterialTheme.typography.labelMedium, color = color)
    HorizontalDivider(Modifier.weight(1f), color = color.copy(alpha = 0.55f))
  }
}

@Composable
internal fun LedgerDisclosure(label: String, open: Boolean, toggle: () -> Unit) {
  Row(
    Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = toggle).heightIn(min = 44.dp),
    horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(label, Modifier.weight(1f, fill = false), color = MaterialTheme.colorScheme.onSurfaceVariant,
      style = MaterialTheme.typography.labelMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
    Icon(if (open) Icons.Outlined.KeyboardArrowUp else Icons.Outlined.KeyboardArrowDown, null, Modifier.size(18.dp))
  }
}

@Composable
internal fun TopicChange(entry: TaskForceEntry, strings: TaskForceStrings) {
  var open by rememberSaveable(entry.seq) { mutableStateOf(false) }
  Column {
    LedgerDisclosure("${strings.topicChanged} · ${extractTaskforceExcerpt(entry.text, 52)}", open) { open = !open }
    if (open) {
      Text(strings.topicCurrent, style = MaterialTheme.typography.labelMedium)
      Text(entry.text, style = MaterialTheme.typography.bodyMedium)
      entry.previousTopic?.let {
        Text(strings.topicPrevious, Modifier.padding(top = 8.dp), style = MaterialTheme.typography.labelMedium)
        Text(it, style = MaterialTheme.typography.bodyMedium)
      }
    }
  }
}

@Composable
internal fun LedgerReference(
  seq: Long, bySeq: Map<Long, TaskForceEntry>, replaces: Boolean,
  strings: TaskForceStrings, ink: Color, onReveal: (Long) -> Unit,
) {
  val excerpt = bySeq[seq]?.let { extractTaskforceExcerpt(it.text, 34) }
  Text(strings.reference(seq, excerpt, replaces),
    modifier = Modifier.clickable(role = Role.Button) { onReveal(seq) }.padding(vertical = 5.dp),
    style = MaterialTheme.typography.labelMedium, color = ink.copy(alpha = 0.78f),
    maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
internal fun PersonMessage(
  entry: TaskForceEntry, memberName: (String) -> String, avatarLooks: Map<String, AvatarLook>,
  style: TextStyle, ink: Color,
) {
  val names = entry.mentions.map { it to memberName(it) }.filter { it.second.isNotBlank() }
    .sortedByDescending { it.second.length }
  if (names.isEmpty()) {
    Text(entry.text, style = style, color = ink)
    return
  }
  val avatars = names.associate { (id, name) ->
    id to InlineTextContent(Placeholder(18.sp, 18.sp, PlaceholderVerticalAlign.TextCenter)) {
      MongleAvatarView(id, avatarLooks, null, null, name.take(1), size = 16.dp)
    }
  }
  val body = buildAnnotatedString {
    var start = 0
    while (start < entry.text.length) {
      val at = entry.text.indexOf('@', start)
      if (at < 0) {
        append(entry.text.substring(start))
        break
      }
      append(entry.text.substring(start, at))
      val match = names.firstOrNull { entry.text.startsWith(it.second, at + 1) }
      start = at + 1
      if (match == null) append('@')
      else {
        val (id, name) = match
        withStyle(SpanStyle(background = ink.copy(alpha = 0.14f), fontWeight = FontWeight.SemiBold)) {
          appendInlineContent(id, "@")
          append("\u00a0$name\u00a0")
        }
        start += name.length
      }
    }
  }
  Text(body, inlineContent = avatars, style = style, color = ink)
}

@Composable
internal fun RecipientFooter(
  ids: List<String>, label: (String) -> String, avatarLooks: Map<String, AvatarLook>, ink: Color,
) {
  HorizontalDivider(Modifier.padding(vertical = 8.dp), color = ink.copy(alpha = 0.12f))
  Row(Modifier.horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(5.dp)) {
    ids.forEach { id ->
      val name = label(id)
      MongleAvatarView(id, avatarLooks, null, null, name.take(1), size = 16.dp)
      Text(name, Modifier.padding(end = 5.dp), style = MaterialTheme.typography.labelMedium, color = ink.copy(alpha = 0.8f))
    }
  }
}

package com.dotobokuri.fleet.nativeapp.taskforce

import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.platform.LocalDensity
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
  val source = bySeq[seq]?.let { extractTaskforceExcerpt(it.text, Int.MAX_VALUE) }.orEmpty()
  val style = MaterialTheme.typography.labelMedium.copy(color = ink.copy(alpha = 0.78f))
  val measurer = rememberTextMeasurer()
  BoxWithConstraints(Modifier.clickable(role = Role.Button) { onReveal(seq) }.padding(vertical = 5.dp)) {
    val width = constraints.maxWidth
    val label = remember(source, seq, replaces, strings.isKorean, width, measurer, style) {
      fun fits(text: String) = measurer.measure(text, style, softWrap = false).size.width <= width
      val full = strings.reference(seq, source, replaces)
      if (fits(full)) full else {
        // Measure the entire label, including the suffix, so there is a single ellipsis and no gap.
        var low = 0
        var high = source.codePointCount(0, source.length)
        fun shortened(count: Int): String {
          val prefix = source.take(source.offsetByCodePoints(0, count)).trimEnd().trimEnd('…')
          return strings.reference(seq, "$prefix…", replaces)
        }
        while (low < high) {
          val mid = (low + high + 1) / 2
          if (fits(shortened(mid))) low = mid else high = mid - 1
        }
        shortened(low)
      }
    }
    Text(label, style = style, maxLines = 1, softWrap = false)
  }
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
  val measurer = rememberTextMeasurer()
  val density = LocalDensity.current
  val chipStyle = style.copy(fontWeight = FontWeight.SemiBold, fontSize = 14.sp, lineHeight = 20.sp)
  val chips = names.associate { (id, name) ->
    val width = with(density) { (measurer.measure(name, chipStyle, softWrap = false).size.width.toDp()
      .coerceAtMost(112.dp) + 36.dp).toSp() }
    id to InlineTextContent(Placeholder(width, 22.sp, PlaceholderVerticalAlign.TextCenter)) {
      Row(Modifier.fillMaxSize().background(ink.copy(alpha = 0.12f), CircleShape).padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        MongleAvatarView(id, avatarLooks, null, null, name.take(1), size = 16.dp)
        Text(name, style = chipStyle, color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
      }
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
        appendInlineContent(id, "@$name")
        start += name.length
      }
    }
  }
  Text(body, inlineContent = chips, style = style, color = ink)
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

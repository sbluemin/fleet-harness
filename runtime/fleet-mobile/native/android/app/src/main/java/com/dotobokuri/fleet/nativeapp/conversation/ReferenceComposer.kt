package com.dotobokuri.fleet.nativeapp.conversation

import androidx.activity.compose.BackHandler
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentComposerState
import com.dotobokuri.fleet.nativeapp.attachments.imagePaste
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import kotlin.math.roundToInt
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.ui.FleetShape
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import com.dotobokuri.fleet.nativeapp.ui.fleetTokens

private const val CHIP_TAG = "inline-reference"

internal data class ComposerDeckAction(
  val id: String,
  val label: String,
  val subtitle: String? = null,
  val value: String? = null,
  val searchText: String = "",
  val indented: Boolean = false,
  val disabled: Boolean = false,
  val checked: Boolean = false,
  val executionMode: String? = null,
  val icon: @Composable () -> Unit = {},
  val children: List<ComposerDeckAction> = emptyList(),
  val onSelect: () -> Unit = {},
)

internal data class ComposerDeckSection(
  val id: String,
  val title: String,
  val items: List<ComposerDeckAction>,
  val prefiltered: Boolean = false,
)

// Project a one-character object into a styled label. A tap inside snaps to the nearer edge.
internal class ReferenceTransformation(
  private val chips: Map<Int, ReferenceCandidate>,
  private val candidates: Map<String, ReferenceCandidate>,
  private val tint: Color,
  private val error: Color,
) : VisualTransformation {
  override fun filter(text: AnnotatedString): TransformedText {
    if (chips.isEmpty()) return TransformedText(text, OffsetMapping.Identity)
    val output = AnnotatedString.Builder()
    val offsets = IntArray(text.length + 1)
    text.text.forEachIndexed { index, char ->
      val chip = chips[index]?.takeIf { char == REFERENCE_MARK }
      if (chip == null) output.append(char)
      else {
        val current = candidates[chip.key] ?: candidates[chip.id]
        val ink = if (current == null && candidates.isNotEmpty()) error else tint
        val glyph = com.dotobokuri.fleet.nativeapp.objectives.objectiveGlyph((current ?: chip).executionMode)
        // Keep one em free for the avatar (plus a second em for its ObjectiveGlyph) without inserting anything in the IME buffer.
        output.pushStringAnnotation(CHIP_TAG, chip.key)
        output.pushStyle(SpanStyle(color = ink, fontWeight = FontWeight.SemiBold))
        output.append(if (glyph != null) "\u00a0\u2003\u2003\u00a0${current?.label ?: chip.label}\u00a0" else "\u00a0\u2003\u00a0${current?.label ?: chip.label}\u00a0")
        output.pop()
        output.pop()
      }
      offsets[index + 1] = output.length
    }
    return TransformedText(output.toAnnotatedString(), object : OffsetMapping {
      override fun originalToTransformed(offset: Int) = offsets[offset]
      override fun transformedToOriginal(offset: Int): Int {
        val index = offsets.binarySearch(offset)
        if (index >= 0) return index
        val end = -index - 1
        return if (offset - offsets[end - 1] < offsets[end] - offset) end - 1 else end
      }
    })
  }
}

// BasicTextField has no inline content slots. Lay out the decoration behind the transformed
// text and scroll both layers together. Only BasicTextField handles taps, selection and deletion.
@Composable
private fun ReferenceDecorations(
  layout: TextLayoutResult,
  members: Map<String, ReferenceCandidate>,
  chips: Map<Int, ReferenceCandidate>,
  tint: Color,
  error: Color,
  avatar: @Composable (ReferenceCandidate, Dp) -> Unit,
) {
  val text = layout.layoutInput.text
  val density = LocalDensity.current
  for (range in text.getStringAnnotations(CHIP_TAG, 0, text.length)) {
    val member = members[range.item]
    val candidate = member ?: chips.values.firstOrNull { it.key == range.item || it.id == range.item } ?: continue
    val color = if (member == null && members.isNotEmpty()) error else tint
    val startLine = layout.getLineForOffset(range.start)
    val endLine = layout.getLineForOffset(range.end - 1)
    for (line in startLine..endLine) {
      val start = maxOf(range.start, layout.getLineStart(line))
      val end = minOf(range.end, layout.getLineEnd(line))
      if (end <= start) continue
      val bounds = layout.getPathForRange(start, end).getBounds()
      val width = with(density) { bounds.width.toDp() }
      val height = with(density) { bounds.height.toDp() }
      Box(Modifier.absoluteOffset { IntOffset(bounds.left.roundToInt(), bounds.top.roundToInt()) }
        .size(width, height).background(color.copy(alpha = 0.16f), CircleShape))
    }
    val icon = layout.getBoundingBox(range.start + 1)
    val size = minOf(icon.width, icon.height)
    key("${range.start}:${range.item}") {
      Box(Modifier.absoluteOffset {
        IntOffset((icon.center.x - size / 2).roundToInt(), (icon.center.y - size / 2).roundToInt())
      }.clearAndSetSemantics { }) {
        avatar(candidate, with(density) { size.toDp() })
      }
    }
    val glyph = com.dotobokuri.fleet.nativeapp.objectives.objectiveGlyph(candidate.executionMode)
    if (glyph != null && range.start + 2 < text.length) {
      val glyphBox = layout.getBoundingBox(range.start + 2)
      val glyphPx = minOf(glyphBox.width, glyphBox.height) * 0.92f
      key("glyph:${range.start}:${range.item}") {
        Box(Modifier.absoluteOffset {
          IntOffset((glyphBox.center.x - glyphPx / 2f).roundToInt(), (glyphBox.center.y - glyphPx / 2f).roundToInt())
        }.clearAndSetSemantics { }) {
          com.dotobokuri.fleet.nativeapp.objectives.ObjectiveGlyphIcon(
            glyph = glyph,
            size = with(density) { glyphPx.toDp() },
            tint = color,
            decorative = true,
          )
        }
      }
    }
  }
}

@Composable
internal fun ReferencePicker(
  candidates: List<ReferenceCandidate>,
  avatar: @Composable (ReferenceCandidate) -> Unit,
  onPick: (ReferenceCandidate) -> Unit,
) {
  if (candidates.isEmpty()) return
  Surface(
    shape = RoundedCornerShape(18.dp), shadowElevation = 3.dp,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
  ) {
    LazyColumn(Modifier.heightIn(max = 196.dp), contentPadding = PaddingValues(vertical = 4.dp)) {
      items(candidates, key = { it.key }) { candidate ->
        Row(
          modifier = Modifier.fillMaxWidth().clickable(role = Role.Button) { onPick(candidate) }
            .heightIn(min = 48.dp).padding(horizontal = 16.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          avatar(candidate)
          Spacer(Modifier.width(10.dp))
          com.dotobokuri.fleet.nativeapp.objectives.ObjectiveTitleText(
            title = candidate.label,
            glyph = com.dotobokuri.fleet.nativeapp.objectives.objectiveGlyph(candidate.executionMode),
            style = MaterialTheme.typography.bodyMedium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
    }
  }
}

@Composable
internal fun UnifiedComposerDeck(
  sections: List<ComposerDeckSection>,
  note: String? = null,
  submenuTitle: String? = null,
  onBackSubmenu: (() -> Unit)? = null,
  onPick: (ComposerDeckAction) -> Unit,
) {
  if (sections.isEmpty() && submenuTitle == null) return
  Surface(
    shape = RoundedCornerShape(18.dp),
    shadowElevation = 4.dp,
    color = MaterialTheme.colorScheme.surface,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
  ) {
    Column(Modifier.fillMaxWidth()) {
      if (submenuTitle != null && onBackSubmenu != null) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onBackSubmenu)
            .padding(horizontal = 12.dp, vertical = 10.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Icon(Icons.AutoMirrored.Rounded.ArrowBack, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
          Text(
            submenuTitle,
            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))
      }
      LazyColumn(Modifier.heightIn(max = 240.dp), contentPadding = PaddingValues(vertical = 4.dp)) {
        for (section in sections) {
          if (section.items.isEmpty()) continue
          if (section.title.isNotBlank()) {
            item(key = "hdr:${section.id}") {
              Text(
                text = section.title,
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp),
              )
            }
          }
          items(section.items, key = { "${section.id}:${it.id}" }) { action ->
            val enabled = !action.disabled
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .then(
                  if (enabled) Modifier.clickable(role = Role.Button) { onPick(action) } else Modifier,
                )
                .alpha(if (enabled) 1f else 0.52f)
                .heightIn(min = 44.dp)
                .padding(start = if (action.indented) 32.dp else 16.dp, end = 14.dp, top = 6.dp, bottom = 6.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
              Box(Modifier.size(26.dp), contentAlignment = Alignment.Center) { action.icon() }
              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                com.dotobokuri.fleet.nativeapp.objectives.ObjectiveTitleText(
                  title = action.label,
                  glyph = com.dotobokuri.fleet.nativeapp.objectives.objectiveGlyph(action.executionMode),
                  style = MaterialTheme.typography.bodyMedium.copy(
                    fontWeight = if (action.checked) FontWeight.SemiBold else FontWeight.Normal,
                  ),
                  color = MaterialTheme.colorScheme.onSurface,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
                if (!action.subtitle.isNullOrBlank()) {
                  Text(
                    text = action.subtitle,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                }
              }
              if (!action.value.isNullOrBlank()) {
                Text(
                  text = action.value,
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.widthIn(max = 120.dp),
                )
              }
              if (action.checked) {
                Icon(Icons.Outlined.Check, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
              } else if (action.children.isNotEmpty()) {
                Icon(Icons.Rounded.ChevronRight, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
              }
            }
          }
        }
      }
      if (!note.isNullOrBlank()) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))
        Text(
          text = note,
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        )
      }
    }
  }
}

internal fun filterDeckSections(sections: List<ComposerDeckSection>, query: String): List<ComposerDeckSection> {
  val needle = query.trim()
  if (needle.isEmpty()) return sections.filter { it.items.isNotEmpty() }
  return sections.mapNotNull { section ->
    if (section.prefiltered) {
      section.takeIf { it.items.isNotEmpty() }
    } else {
      val matched = section.items.filter { item ->
        item.label.contains(needle, ignoreCase = true) ||
          (item.subtitle?.contains(needle, ignoreCase = true) == true) ||
          item.searchText.contains(needle, ignoreCase = true)
      }
      if (matched.isEmpty()) null else section.copy(items = matched)
    }
  }
}

@Composable
internal fun ReferenceComposer(
  document: ReferenceDocument,
  candidates: List<ReferenceCandidate>,
  onEdit: (ReferenceDocument) -> Unit,
  placeholder: String,
  composerLabel: String,
  pickLabel: String,
  canSend: Boolean,
  onSend: () -> Unit,
  onPickerVisibility: (Boolean) -> Unit,
  avatar: @Composable (ReferenceCandidate, Dp) -> Unit,
  tray: @Composable () -> Unit,
  leading: @Composable () -> Unit,
  trailing: @Composable () -> Unit,
  enabled: Boolean = true,
  showAtButton: Boolean = true,
  focusNonce: Long = 0L,
  triggerAtNonce: Long = 0L,
  referenceLimits: ReferenceLimits? = null,
  atSectionsProvider: ((query: String) -> List<ComposerDeckSection>)? = null,
  atDeckNote: String? = null,
  slashSectionsProvider: ((query: String) -> List<ComposerDeckSection>)? = null,
  onDeckModeChanged: ((mode: String?) -> Unit)? = null,
  imageInput: AttachmentComposerState? = null,
) {
  val tokens = fleetTokens(LocalFleetDarkTheme.current)
  val focus = remember { FocusRequester() }
  val keyboard = LocalSoftwareKeyboardController.current
  var focused by remember { mutableStateOf(false) }
  var dismissed by remember(document.value) { mutableStateOf(false) }
  var slashSubmenu by remember(document.value.text) { mutableStateOf<ComposerDeckAction?>(null) }

  LaunchedEffect(focusNonce) {
    if (focusNonce > 0L && enabled) {
      focus.requestFocus()
      keyboard?.show()
    }
  }
  LaunchedEffect(triggerAtNonce) {
    if (triggerAtNonce > 0L && enabled) {
      val next = document.startReference()
      onEdit(next)
      dismissed = false
      slashSubmenu = null
      focus.requestFocus()
      keyboard?.show()
    }
  }

  val atToken = if (enabled && focused && !dismissed) document.token() else null
  val slashToken = if (enabled && focused && !dismissed && atToken == null && slashSectionsProvider != null) {
    document.slashToken()
  } else null

  val useStructuredAt = atSectionsProvider != null
  val structuredAtSections = remember(atToken, atSectionsProvider, document.chips, candidates) {
    if (atToken != null && atSectionsProvider != null) {
      filterDeckSections(atSectionsProvider(atToken.query), atToken.query)
    } else emptyList()
  }
  val legacySuggestions = if (!useStructuredAt && atToken != null) {
    document.suggestions(candidates, referenceLimits)
  } else emptyList()

  val slashSections = remember(slashToken, slashSectionsProvider, slashSubmenu) {
    if (slashToken == null || slashSectionsProvider == null) emptyList()
    else {
      val sub = slashSubmenu
      if (sub != null) {
        listOf(ComposerDeckSection(id = "sub:${sub.id}", title = "", items = sub.children, prefiltered = true))
      } else {
        filterDeckSections(slashSectionsProvider(slashToken.query), slashToken.query)
      }
    }
  }

  val deckMode = when {
    slashSections.isNotEmpty() -> "slash"
    structuredAtSections.isNotEmpty() || legacySuggestions.isNotEmpty() -> "at"
    else -> null
  }
  val deckVisible = deckMode != null

  val tint = MaterialTheme.colorScheme.primary
  val error = MaterialTheme.colorScheme.error
  val members = remember(candidates) {
    buildMap {
      for (c in candidates) {
        put(c.key, c)
        putIfAbsent(c.id, c)
      }
    }
  }
  val transformation = remember(document.chips, members, tint, error) {
    ReferenceTransformation(document.chips, members, tint, error)
  }
  var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
  val scroll = rememberScrollState()
  SideEffect {
    onPickerVisibility(deckVisible)
    onDeckModeChanged?.invoke(deckMode)
  }
  fun apply(next: ReferenceDocument) {
    onEdit(next)
    dismissed = false
    slashSubmenu = null
    focus.requestFocus()
    keyboard?.show()
  }

  BackHandler(enabled = deckVisible) {
    if (slashSubmenu != null) {
      slashSubmenu = null
    } else {
      dismissed = true
    }
  }

  when {
    slashSections.isNotEmpty() -> {
      UnifiedComposerDeck(
        sections = slashSections,
        submenuTitle = slashSubmenu?.label,
        onBackSubmenu = slashSubmenu?.let { { slashSubmenu = null } },
        onPick = { action ->
          if (action.children.isNotEmpty()) {
            slashSubmenu = action
          } else {
            slashSubmenu = null
            action.onSelect()
          }
        },
      )
    }
    structuredAtSections.isNotEmpty() -> {
      UnifiedComposerDeck(
        sections = structuredAtSections,
        note = atDeckNote,
        onPick = { action ->
          dismissed = false
          action.onSelect()
        },
      )
    }
    legacySuggestions.isNotEmpty() -> {
      ReferencePicker(legacySuggestions, { avatar(it, 26.dp) }) { apply(document.select(it, referenceLimits)) }
    }
  }

  Surface(
    modifier = Modifier.fillMaxWidth(), color = tokens.surfaceCapsule, shape = FleetShape.Large,
    border = BorderStroke(1.dp, tokens.surfaceCapsuleRim),
  ) {
    Column {
      tray()
      ComposerFrame(
        // The words get their own line as soon as someone is writing.
        expanded = focused || document.value.text.isNotEmpty(),
        leading = {
          Row {
            leading()
            if (showAtButton && enabled) {
              IconButton(
                onClick = { apply(document.startReference()) },
                modifier = Modifier.size(48.dp),
              ) { Icon(Icons.Outlined.AlternateEmail, pickLabel, Modifier.size(20.dp)) }
            }
          }
        },
        trailing = trailing,
      ) {
        Box(contentAlignment = Alignment.CenterStart) {
          if (document.value.text.isEmpty()) {
            Text(placeholder, style = MaterialTheme.typography.bodyLarge,
              color = tokens.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
          }
          Box(Modifier.fillMaxWidth().heightIn(max = 184.dp).verticalScroll(scroll)) {
            if (document.chips.isNotEmpty()) layout?.let { result ->
              ReferenceDecorations(result, members, document.chips, tint, error, avatar)
            }
            BasicTextField(
              value = document.value,
              onValueChange = { if (enabled) onEdit(document.edit(it)) },
              enabled = enabled,
              visualTransformation = transformation,
              onTextLayout = { layout = it },
              textStyle = MaterialTheme.typography.bodyLarge.copy(
                color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
              ),
              cursorBrush = SolidColor(tint),
              keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
              modifier = Modifier.fillMaxWidth().imagePaste(imageInput.takeIf { enabled }).focusRequester(focus).onFocusChanged { focused = it.isFocused }
                .onPreviewKeyEvent {
                  if (it.type == KeyEventType.KeyDown && (it.key == Key.Enter || it.key == Key.NumPadEnter) &&
                    !it.isShiftPressed && document.value.composition == null && !deckVisible && canSend) {
                    onSend()
                    true
                  } else false
                }.semantics { contentDescription = composerLabel },
            )
          }
        }
      }
    }
  }
}

/**
 * One line at rest, two while writing: the words above, the controls below. A single layout keeps
 * the text field in place, so it holds focus and the keyboard while the shape changes.
 */
@Composable
private fun ComposerFrame(
  expanded: Boolean,
  leading: @Composable () -> Unit,
  trailing: @Composable () -> Unit,
  text: @Composable () -> Unit,
) {
  Layout(content = {
    Box { leading() }
    Box { trailing() }
    Box { text() }
  }) { (leadingNode, trailingNode, textNode), constraints ->
    val width = constraints.maxWidth
    val loose = Constraints(maxWidth = width)
    val start = leadingNode.measure(loose)
    val end = trailingNode.measure(loose)
    val inset = 16.dp.roundToPx()
    val gap = 4.dp.roundToPx()
    val bar = maxOf(start.height, end.height, 48.dp.roundToPx())
    if (expanded) {
      val body = textNode.measure(Constraints.fixedWidth((width - inset * 2).coerceAtLeast(0)))
      val top = 12.dp.roundToPx()
      layout(width, top + body.height + bar) {
        body.placeRelative(inset, top)
        start.placeRelative(0, top + body.height + (bar - start.height) / 2)
        end.placeRelative(width - end.width, top + body.height + (bar - end.height) / 2)
      }
    } else {
      val left = if (start.width == 0) inset else start.width + gap
      val right = if (end.width == 0) inset else end.width + gap
      val body = textNode.measure(Constraints.fixedWidth((width - left - right).coerceAtLeast(0)))
      val height = maxOf(52.dp.roundToPx(), bar, body.height + gap * 2)
      layout(width, height) {
        start.placeRelative(0, (height - start.height) / 2)
        body.placeRelative(left, (height - body.height) / 2)
        end.placeRelative(width - end.width, (height - end.height) / 2)
      }
    }
  }
}

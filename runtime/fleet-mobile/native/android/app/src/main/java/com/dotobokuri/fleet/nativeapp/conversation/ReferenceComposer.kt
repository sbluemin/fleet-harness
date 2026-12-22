package com.dotobokuri.fleet.nativeapp.conversation

import androidx.activity.compose.BackHandler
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
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import com.dotobokuri.fleet.nativeapp.ui.fleetTokens

private const val CHIP_TAG = "inline-reference"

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
        val current = candidates[chip.id]
        val ink = if (current == null) error else tint
        // Keep one em free for the avatar without inserting anything in the IME buffer.
        output.pushStringAnnotation(CHIP_TAG, chip.id)
        output.pushStyle(SpanStyle(color = ink, fontWeight = FontWeight.SemiBold))
        output.append("\u00a0\u2003\u00a0${current?.label ?: chip.label}\u00a0")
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
    val candidate = member ?: chips.values.firstOrNull { it.id == range.item } ?: continue
    val color = if (member == null) error else tint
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
    key(range.item) {
      Box(Modifier.absoluteOffset {
        IntOffset((icon.center.x - size / 2).roundToInt(), (icon.center.y - size / 2).roundToInt())
      }.clearAndSetSemantics { }) {
        avatar(candidate, with(density) { size.toDp() })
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
      items(candidates, key = { it.id }) { candidate ->
        Row(
          modifier = Modifier.fillMaxWidth().clickable(role = Role.Button) { onPick(candidate) }
            .heightIn(min = 48.dp).padding(horizontal = 16.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          avatar(candidate)
          Spacer(Modifier.width(10.dp))
          Text(candidate.label, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
      }
    }
  }
}

@Composable
internal fun ReferenceComposer(
  document: ReferenceDocument,
  candidates: List<ReferenceCandidate>,
  onEdit: (ReferenceDocument) -> Unit,
  accent: ConversationAccent,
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
) {
  val tokens = fleetTokens(LocalFleetDarkTheme.current)
  val focus = remember { FocusRequester() }
  val keyboard = LocalSoftwareKeyboardController.current
  var focused by remember { mutableStateOf(false) }
  var dismissed by remember(document.value) { mutableStateOf(false) }
  val suggestions = if (focused && !dismissed) document.suggestions(candidates) else emptyList()
  val tint = MaterialTheme.colorScheme.primary
  val error = MaterialTheme.colorScheme.error
  val members = remember(candidates) { candidates.associateBy { it.id } }
  val transformation = remember(document.chips, members, tint, error) {
    ReferenceTransformation(document.chips, members, tint, error)
  }
  var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
  val scroll = rememberScrollState()
  val maxHeight = with(LocalDensity.current) { 132.sp.toDp() }
  SideEffect { onPickerVisibility(suggestions.isNotEmpty()) }
  fun apply(next: ReferenceDocument) {
    onEdit(next)
    dismissed = false
    focus.requestFocus()
    keyboard?.show()
  }

  BackHandler(enabled = suggestions.isNotEmpty()) { dismissed = true }
  ReferencePicker(suggestions, { avatar(it, 26.dp) }) { apply(document.select(it)) }
  Surface(
    modifier = Modifier.fillMaxWidth(), color = tokens.surfaceCapsule, shape = RoundedCornerShape(25.dp),
    border = BorderStroke(1.dp, if (focused) accent.bubble else tokens.surfaceCapsuleRim),
  ) {
    Column {
      tray()
      Row(Modifier.fillMaxWidth().padding(horizontal = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        leading()
        IconButton(
          onClick = { apply(document.startReference()) },
          modifier = Modifier.size(40.dp),
        ) { Icon(Icons.Outlined.AlternateEmail, pickLabel, Modifier.size(20.dp)) }
        Box(Modifier.weight(1f).padding(vertical = 8.dp), contentAlignment = Alignment.CenterStart) {
          if (document.value.text.isEmpty()) {
            Text(placeholder, style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
          }
          Box(Modifier.fillMaxWidth().heightIn(max = maxHeight).verticalScroll(scroll)) {
            if (document.chips.isNotEmpty()) layout?.let { result ->
              ReferenceDecorations(result, members, document.chips, tint, error, avatar)
            }
            BasicTextField(
              value = document.value,
              onValueChange = { onEdit(document.edit(it)) },
              visualTransformation = transformation,
              onTextLayout = { layout = it },
              textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface, lineHeight = 22.sp),
              cursorBrush = SolidColor(tint),
              keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
              modifier = Modifier.fillMaxWidth().focusRequester(focus).onFocusChanged { focused = it.isFocused }
                .onPreviewKeyEvent {
                  if (it.type == KeyEventType.KeyDown && (it.key == Key.Enter || it.key == Key.NumPadEnter) &&
                    !it.isShiftPressed && document.value.composition == null && canSend) {
                    onSend()
                    true
                  } else false
                }.semantics { contentDescription = composerLabel },
            )
          }
        }
        trailing()
      }
    }
  }
}

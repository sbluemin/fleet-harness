package com.dotobokuri.fleet.nativeapp.attachments

import android.graphics.Bitmap
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Redo
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val inks = listOf(0xffe5484d, 0xff3e8ef7, 0xff3fb950, 0xff111111, 0xffffffff).map { it.toInt() }
private val widths = listOf(2f, 4f, 8f, 14f)

@Composable
internal fun AttachmentEditor(
  item: AttachmentDraftItem,
  state: AttachmentComposerState,
  strings: AttachmentStrings,
  close: () -> Unit,
) {
  val ko = strings.isKo
  val scope = rememberCoroutineScope()
  var base by remember { mutableStateOf<Bitmap?>(null) }
  var marks by remember { mutableStateOf(emptyList<AnnotationMark>()) }
  var redo by remember { mutableStateOf(emptyList<AnnotationMark>()) }
  var rendered by remember { mutableStateOf<Pair<List<AnnotationMark>, Bitmap>?>(null) }
  var textMark by remember { mutableStateOf<AnnotationMark?>(null) }
  var tool by remember { mutableStateOf(InkTool.View) }
  var color by remember { mutableIntStateOf(inks.first()) }
  var width by remember { mutableFloatStateOf(widths[1]) }
  var saving by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }
  var confirmExit by remember { mutableStateOf(false) }
  val preview = rendered?.takeIf { it.first == marks }?.second

  LaunchedEffect(item.id) {
    base = withContext(Dispatchers.Default) {
      runCatching { AttachmentWire.decodeDownsampledBitmap(item.bytes, AttachmentWire.LIGHTBOX_MAX_PIXEL_SIZE) }.getOrNull()
    }
    if (base == null) error = strings.previewUnavailableLabel
  }
  LaunchedEffect(base, marks) {
    val original = base ?: return@LaunchedEffect
    val snapshot = marks
    val bitmap = if (snapshot.isEmpty()) original else withContext(Dispatchers.Default) {
      runCatching { flattenAnnotations(original, snapshot) }.getOrNull()
    }
    if (bitmap != null) rendered = snapshot to bitmap else error = strings.previewUnavailableLabel
  }
  fun exit() {
    when {
      saving -> Unit
      textMark != null -> textMark = null
      marks.isNotEmpty() -> confirmExit = !confirmExit
      else -> close()
    }
  }
  fun push(mark: AnnotationMark) {
    marks = marks + mark
    redo = emptyList()
    error = null
  }
  fun save() {
    val image = preview ?: return
    saving = true
    val budget = minOf(state.remainingBytes + item.byteCount, state.limits.maxSingleImageBytes)
    scope.launch {
      val bytes = withContext(Dispatchers.Default) { runCatching { encodeAnnotations(image, budget) }.getOrNull() }
      if (bytes == null) error = strings.errorMessage(AttachmentValidationError.ByteBudgetExceeded(state.limits.maxTotalBytes))
      else if (state.replaceImage(item.id, bytes)) close() else error = state.errorMessage.value
      saving = false
    }
  }
  BackHandler { exit() }
  Surface(Modifier.fillMaxSize()) {
    Column(Modifier.safeDrawingPadding().imePadding()) {
      if (confirmExit) {
        EditorBar {
          TextButton(onClick = { confirmExit = false }) { Text(if (ko) "계속 편집" else "Keep editing") }
          TextButton(onClick = close) { Text(if (ko) "변경 취소" else "Discard changes", color = MaterialTheme.colorScheme.error) }
        }
      } else if (textMark == null) {
        EditorBar {
          IconButton(onClick = ::exit, enabled = !saving) { Icon(Icons.Outlined.Close, strings.closeLightboxLabel) }
          IconButton(enabled = marks.isNotEmpty() && !saving, onClick = {
            redo = redo + marks.last()
            marks = marks.dropLast(1)
          }) { Icon(Icons.AutoMirrored.Outlined.Undo, if (ko) "실행 취소" else "Undo") }
          IconButton(enabled = redo.isNotEmpty() && !saving, onClick = {
            marks = marks + redo.last()
            redo = redo.dropLast(1)
          }) { Icon(Icons.AutoMirrored.Outlined.Redo, if (ko) "다시 실행" else "Redo") }
          Button(onClick = ::save, enabled = preview != null && marks.isNotEmpty() && !saving) {
            if (saving) CircularProgressIndicator(Modifier.size(16.dp))
            else Text(if (ko) "저장" else "Save")
          }
          TextButton(enabled = marks.isNotEmpty() && !saving, onClick = {
            redo = emptyList()
            marks = emptyList()
            error = null
          }) { Text(if (ko) "지우기" else "Clear") }
          if (item.original != null) TextButton(enabled = !saving, onClick = {
            if (state.replaceImage(item.id, null)) close() else error = state.errorMessage.value
          }) { Text(if (ko) "원본 복원" else "Revert to original") }
        }
      }
      error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
      Box(Modifier.weight(1f).fillMaxWidth().background(Color(0xff18191c)), contentAlignment = Alignment.Center) {
        val bitmap = rendered?.second
        if (bitmap == null) {
          if (error == null) CircularProgressIndicator()
        } else {
          AnnotationStage(bitmap, tool, color, width, marks.count { it.tool == InkTool.Step } + 1,
            enabled = !saving && !confirmExit && textMark == null) {
            if (it.tool == InkTool.Text) textMark = it else push(it)
          }
        }
      }
      val pending = textMark
      if (pending != null) {
        val focus = remember { FocusRequester() }
        fun acceptText() {
          if (pending.label.isNotBlank()) push(pending.copy(label = pending.label.trim()))
          textMark = null
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
          IconButton(onClick = { textMark = null }) { Icon(Icons.Outlined.Close, if (ko) "취소" else "Cancel") }
          OutlinedTextField(pending.label, { textMark = pending.copy(label = it) },
            Modifier.weight(1f).focusRequester(focus), singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { acceptText() }))
          IconButton(onClick = ::acceptText) { Icon(Icons.Outlined.Check, if (ko) "적용" else "Apply") }
        }
        LaunchedEffect(Unit) { focus.requestFocus() }
      } else {
        EditorBar {
          for (option in InkTool.entries) {
            FilterChip(selected = tool == option, onClick = { tool = option },
              label = { Text(if (ko) option.ko else option.en) })
          }
        }
        EditorBar {
          val names = if (ko) listOf("빨강", "파랑", "초록", "검정", "흰색") else listOf("Red", "Blue", "Green", "Black", "White")
          inks.forEachIndexed { i, ink ->
            Box(Modifier.size(40.dp).clip(CircleShape).clickable { color = ink }.padding(5.dp)
              .border(if (color == ink) 3.dp else 1.dp, MaterialTheme.colorScheme.outline, CircleShape)
              .padding(4.dp).background(Color(ink), CircleShape).semantics { contentDescription = names[i] })
          }
          val labels = if (ko) listOf("얇게", "보통", "굵게", "아주 굵게") else listOf("Thin", "Medium", "Thick", "Heavy")
          widths.forEachIndexed { i, size ->
            FilterChip(selected = width == size, onClick = { width = size }, label = { Text(labels[i]) })
          }
        }
      }
    }
  }
}

@Composable
private fun EditorBar(content: @Composable RowScope.() -> Unit) {
  Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp), content = content)
}

@Composable
private fun AnnotationStage(
  image: Bitmap, tool: InkTool, color: Int, width: Float, step: Int, enabled: Boolean, commit: (AnnotationMark) -> Unit,
) {
  var zoom by remember { mutableFloatStateOf(1f) }
  var pan by remember { mutableStateOf(Offset.Zero) }
  var draft by remember { mutableStateOf<AnnotationMark?>(null) }
  val latestCommit by rememberUpdatedState(commit)
  val w = image.width.toFloat()
  val h = image.height.toFloat()
  val input = Modifier.pointerInput(tool, color, width, step, enabled) {
    if (!enabled) return@pointerInput
    val fit = minOf(size.width / w, size.height / h)
    if (tool == InkTool.View) {
      detectTransformGestures { _, delta, factor, _ ->
        zoom = (zoom * factor).coerceIn(1f, 6f)
        val dx = ((w * fit * zoom - size.width) / 2).coerceAtLeast(0f)
        val dy = ((h * fit * zoom - size.height) / 2).coerceAtLeast(0f)
        pan = Offset((pan.x + delta.x).coerceIn(-dx, dx), (pan.y + delta.y).coerceIn(-dy, dy))
      }
    } else {
      try {
        awaitEachGesture {
          val down = awaitFirstDown()
          val scale = fit * zoom
          val origin = Offset((size.width - w * scale) / 2, (size.height - h * scale) / 2) + pan
          val start = (down.position - origin) / scale
          if (start.x !in 0f..w || start.y !in 0f..h) return@awaitEachGesture
          down.consume()
          var mark = AnnotationMark(tool, color, width, start, label = if (tool == InkTool.Step) step.toString() else "")
          draft = mark
          val done = drag(down.id) { change ->
            change.consume()
            val point = (change.position - origin) / scale
            val end = Offset(point.x.coerceIn(0f, w), point.y.coerceIn(0f, h))
            mark = mark.copy(end = end, path = if (tool == InkTool.Pen) mark.path + end else emptyList())
            draft = mark
          }
          draft = null
          if (done) latestCommit(mark)
        }
      } finally {
        draft = null
      }
    }
  }
  Canvas(Modifier.fillMaxSize().then(input)) {
    val scale = minOf(size.width / w, size.height / h) * zoom
    val canvas = drawContext.canvas.nativeCanvas
    canvas.save()
    canvas.translate((size.width - w * scale) / 2 + pan.x, (size.height - h * scale) / 2 + pan.y)
    canvas.scale(scale, scale)
    canvas.clipRect(0f, 0f, w, h)
    canvas.drawBitmap(image, null, android.graphics.RectF(0f, 0f, w, h), null)
    draft?.draw(canvas)
    canvas.restore()
  }
}

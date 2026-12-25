package com.dotobokuri.fleet.nativeapp.chatfile

import com.dotobokuri.fleet.nativeapp.ui.FleetDialog
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentWire
import com.dotobokuri.fleet.nativeapp.attachments.ViewerExportActions
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.openui.FileRef
import com.dotobokuri.fleet.nativeapp.openui.formatFileRef
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * One tap on a chat file link. [body] is decided at tap time from the speaker's live scope; null
 * means ambiguous (nothing is sent). Plain values only, so an Activity recreation reopens the same file.
 */
@Immutable
internal data class ChatFileOpen(
  val token: Long,
  val sessionKey: String,
  val path: String,
  val line: Int?,
  val column: Int?,
  val body: String?,
) {
  val location: String get() = formatFileRef(FileRef(path, line, column))
  val fileName: String get() = path.trimEnd('/').substringAfterLast('/').ifEmpty { path }
}

private val ChatFileOpenSaver = Saver<MutableState<ChatFileOpen?>, List<Any?>>(
  save = { state ->
    state.value?.let { listOf(it.token, it.sessionKey, it.path, it.line ?: -1, it.column ?: -1, it.body) } ?: emptyList()
  },
  restore = { saved ->
    val value = if (saved.size == 6) runCatching {
      ChatFileOpen(
        token = saved[0] as Long,
        sessionKey = saved[1] as String,
        path = saved[2] as String,
        line = (saved[3] as Int).takeIf { it > 0 },
        column = (saved[4] as Int).takeIf { it > 0 },
        body = saved[5] as String?,
      )
    }.getOrNull() else null
    mutableStateOf(value)
  },
)

/**
 * Chat file links for one login. Screens ask it for an opener per message after their own speaker
 * checks; it re-reads the session and the speaker's live Theaters at tap time.
 */
class ChatFileLinks internal constructor(
  private val sessionKey: String,
  private val writable: () -> Boolean,
  private val commodore: (String) -> CommodoreItem?,
  private val show: (ChatFileOpen) -> Unit,
) {
  /** Full access on a live session only. Monitoring and read-only logins keep links as plain code. */
  val enabled: Boolean get() = writable()

  /** An opener for a message spoken by [commodoreId], or null when it must stay non-clickable. */
  fun openerFor(commodoreId: String): ((FileRef) -> Unit)? {
    if (commodoreId.isBlank() || !writable()) return null
    return { ref -> openForCommodore(commodoreId, ref) }
  }

  private fun openForCommodore(commodoreId: String, ref: FileRef) {
    if (!writable()) return
    // Only this speaker's own live list. A removed commodore has no scope, which is ambiguous.
    val item = commodore(commodoreId)
    val scope = item?.let { ChatFileScope.Commodore(it.id, it.theaters, it.theaterCount) }
    dispatch(ref, scope?.let { ChatFileContract.plan(it, ref) } ?: ChatFilePlan.Ambiguous)
  }

  /** Objective conversations: the server resolves the objective's own Theater. */
  fun openForObjective(objectiveId: String, ref: FileRef) {
    if (!writable()) return
    dispatch(ref, ChatFileContract.plan(ChatFileScope.Objective(objectiveId), ref))
  }

  private fun dispatch(ref: FileRef, plan: ChatFilePlan) {
    show(
      ChatFileOpen(
        // Unique across Activity recreation, so a restored viewer never shares a later tap's key.
        token = System.nanoTime(),
        sessionKey = sessionKey,
        path = ref.path,
        line = ref.line,
        column = ref.column,
        body = (plan as? ChatFilePlan.Request)?.body,
      ),
    )
  }
}

val LocalChatFileLinks = compositionLocalOf<ChatFileLinks?> { null }

/**
 * Provides [LocalChatFileLinks] for [session] and shows the viewer over whatever conversation opened it.
 * The viewer is a separate window: closing it (button or system Back) returns to the untouched
 * conversation and its scroll position. A new login drops the viewer and any response still in flight.
 */
@Composable
fun ChatFileLinkHost(
  session: ConsoleSessionHandle,
  commodores: List<CommodoreItem>,
  content: @Composable () -> Unit,
) {
  key(session.sessionKey) {
    val latestCommodores by rememberUpdatedState(commodores)
    val open = rememberSaveable(saver = ChatFileOpenSaver) { mutableStateOf<ChatFileOpen?>(null) }
    val links = remember(session) {
      ChatFileLinks(
        sessionKey = session.sessionKey,
        writable = { session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL },
        commodore = { id -> latestCommodores.firstOrNull { it.id == id } },
        show = { open.value = it },
      )
    }
    CompositionLocalProvider(LocalChatFileLinks provides links) {
      content()
    }
    val current = open.value
    if (current != null && current.sessionKey == session.sessionKey && session.isValid) {
      ChatFileViewerDialog(
        request = current,
        fetch = { body -> session.post(ConsoleRoute.CHAT_FILE_PREVIEW, body.toByteArray(Charsets.UTF_8)) },
        onDismiss = { if (open.value?.token == current.token) open.value = null },
      )
    }
  }
}

private sealed interface ViewerState {
  data object Loading : ViewerState
  class Text(val lines: List<String>, val bytes: ByteArray) : ViewerState
  class Image(val bitmap: ImageBitmap, val source: ChatFileOutcome.Image) : ViewerState
  data class Failed(val reason: ChatFileFailure, val retryable: Boolean) : ViewerState
}

@Composable
private fun ChatFileViewerDialog(
  request: ChatFileOpen,
  fetch: suspend (String) -> ConsoleJSONResponse,
  onDismiss: () -> Unit,
) {
  val strings = ChatFileStrings(isAppKorean())
  var attempt by remember(request.token) { mutableIntStateOf(0) }
  var state by remember(request.token) { mutableStateOf<ViewerState>(ViewerState.Loading) }

  LaunchedEffect(request.token, attempt) {
    val body = request.body
    if (body == null) {
      state = ViewerState.Failed(ChatFileFailure.AMBIGUOUS, retryable = false)
      return@LaunchedEffect
    }
    state = ViewerState.Loading
    state = try {
      val response = fetch(body)
      when (val outcome = withContext(Dispatchers.Default) { ChatFileContract.decode(response.status, response.body) }) {
        is ChatFileOutcome.Text -> withContext(Dispatchers.Default) {
          ViewerState.Text(splitLines(outcome.text), outcome.text.encodeToByteArray())
        }
        is ChatFileOutcome.Image -> {
          val bitmap = withContext(Dispatchers.Default) {
            AttachmentWire.decodeDownsampledBitmap(outcome.bytes, AttachmentWire.LIGHTBOX_MAX_PIXEL_SIZE)?.asImageBitmap()
          }
          bitmap?.let { ViewerState.Image(it, outcome) } ?: ViewerState.Failed(ChatFileFailure.UNSUPPORTED, retryable = false)
        }
        is ChatFileOutcome.Failure -> ViewerState.Failed(outcome.reason, retryable = outcome.reason == ChatFileFailure.FAILED)
      }
    } catch (cancelled: CancellationException) {
      // The session closed or the viewer left: never apply a stale answer.
      throw cancelled
    } catch (error: FleetException) {
      ViewerState.Failed(
        if (error.code == FleetErrorCode.ACCESS_DENIED) ChatFileFailure.READ_ONLY else ChatFileFailure.FAILED,
        retryable = error.code != FleetErrorCode.ACCESS_DENIED,
      )
    } catch (_: Exception) {
      ViewerState.Failed(ChatFileFailure.FAILED, retryable = true)
    }
  }

  FleetDialog(
    onDismissRequest = onDismiss,
    properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
  ) {
    val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
      Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
        ViewerHeader(request, state, strings, onDismiss)
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Box(Modifier.fillMaxSize()) {
          when (val current = state) {
            ViewerState.Loading -> Column(
              Modifier.align(Alignment.Center),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
              CircularProgressIndicator()
              Text(strings.loading, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            is ViewerState.Text -> SourceView(current.lines, request.line, request.column, strings, dark)
            is ViewerState.Image -> ZoomableImage(current.bitmap, request.fileName)
            is ViewerState.Failed -> FailureView(current, strings) { attempt += 1 }
          }
        }
      }
    }
  }
}

@Composable
private fun ViewerHeader(request: ChatFileOpen, state: ViewerState, strings: ChatFileStrings, onDismiss: () -> Unit) {
  val clipboard = LocalClipboardManager.current
  var copiedNotice by remember(request.token) { mutableStateOf<String?>(null) }
  Row(
    Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Column(Modifier.weight(1f)) {
      Text(
        request.fileName,
        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.semantics { heading() },
      )
      Text(
        copiedNotice ?: request.location,
        style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        // One line, elided in the middle, so the file name and line:column stay visible.
        maxLines = 1,
        softWrap = false,
        overflow = TextOverflow.MiddleEllipsis,
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
      )
    }
  }
  Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
    Box(Modifier.weight(1f)) {
      if (request.line != null && state is ViewerState.Text) {
        Surface(
          color = MaterialTheme.colorScheme.primaryContainer,
          shape = RoundedCornerShape(8.dp),
          modifier = Modifier.padding(horizontal = 4.dp),
        ) {
          Text(
            strings.coordinateBadge(request.line, request.column),
            style = MaterialTheme.typography.labelMedium.copy(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onPrimaryContainer,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
          )
        }
      }
    }
    when (state) {
      is ViewerState.Image -> ViewerExportActions(state.source.bytes, request.fileName, state.source.mime)
      is ViewerState.Text -> ViewerExportActions(state.bytes, request.fileName, "text/plain")
      else -> Unit
    }
    IconButton(onClick = {
      clipboard.setText(AnnotatedString(request.location))
      copiedNotice = strings.copied
    }) {
      Icon(Icons.Outlined.Link, contentDescription = strings.copyPath)
    }
    if (state is ViewerState.Text) {
      IconButton(onClick = {
        clipboard.setText(AnnotatedString(state.lines.joinToString("\n")))
        copiedNotice = strings.copied
      }) {
        Icon(Icons.Outlined.ContentCopy, contentDescription = strings.copyText)
      }
    }
    IconButton(onClick = onDismiss) {
      Icon(Icons.Outlined.Close, contentDescription = strings.close)
    }
  }
}

/** Lines of the literal text; a CRLF file shows no stray carriage returns. */
internal fun splitLines(text: String): List<String> {
  val lines = text.split('\n').map { it.removeSuffix("\r") }
  // A final newline ends the last line; it does not start an empty one.
  return if (lines.size > 1 && lines.last().isEmpty()) lines.dropLast(1) else lines
}

/** The 1-based line to reveal, clamped to the file, or null when no line was asked for. */
internal fun targetLine(requested: Int?, total: Int): Int? =
  requested?.takeIf { it >= 1 }?.coerceAtMost(total.coerceAtLeast(1))

@Composable
private fun SourceView(lines: List<String>, line: Int?, column: Int?, strings: ChatFileStrings, dark: Boolean) {
  val total = lines.size
  val target = targetLine(line, total)
  val outOfRange = line != null && line > total
  val listState = remember(lines) {
    LazyListState(firstVisibleItemIndex = ((target ?: 1) - 1 - 4).coerceAtLeast(0))
  }
  val gutterWidth = (total.toString().length * 9 + 14).dp
  val lineHighlight = if (dark) Color(0x33FFD54F) else Color(0x40FFE082)
  val columnHighlight = if (dark) Color(0xFFFFB300) else Color(0xFFFFA000)
  val ink = MaterialTheme.colorScheme.onSurface
  val muted = MaterialTheme.colorScheme.onSurfaceVariant
  Column(Modifier.fillMaxSize()) {
    if (outOfRange) {
      Surface(color = MaterialTheme.colorScheme.secondaryContainer, modifier = Modifier.fillMaxWidth()) {
        Text(
          strings.lineOutOfRange(line ?: 0, total),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSecondaryContainer,
          modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite },
        )
      }
    }
    LazyColumn(state = listState, modifier = Modifier.fillMaxSize().padding(vertical = 4.dp)) {
      itemsIndexed(lines, key = { index, _ -> index }) { index, content ->
        val number = index + 1
        val highlighted = number == target
        val columnIndex = if (highlighted && !outOfRange) column?.minus(1)?.takeIf { it in content.indices } else null
        Row(
          Modifier
            .fillMaxWidth()
            .background(if (highlighted) lineHighlight else Color.Transparent)
            .padding(end = 12.dp),
        ) {
          Text(
            number.toString(),
            style = SourceStyle,
            color = if (highlighted) ink else muted.copy(alpha = 0.7f),
            textAlign = TextAlign.End,
            modifier = Modifier.widthIn(min = gutterWidth).padding(end = 10.dp),
          )
          // Literal source: plain glyphs only, nothing is interpreted.
          val text = if (columnIndex == null) AnnotatedString(content) else buildAnnotatedString {
            append(content)
            addStyle(SpanStyle(background = columnHighlight, color = Color.Black, fontWeight = FontWeight.Bold), columnIndex, columnIndex + 1)
          }
          Text(
            text,
            style = SourceStyle,
            color = ink,
            modifier = Modifier.weight(1f).let {
              if (highlighted) it.semantics { contentDescription = "${strings.coordinateBadge(number, column)} $content" } else it
            },
          )
        }
      }
    }
  }
}

private val SourceStyle = androidx.compose.ui.text.TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.5.sp, lineHeight = 18.sp)

@Composable
internal fun ZoomableImage(
  bitmap: ImageBitmap,
  description: String,
  resetKey: Any = bitmap,
) {
  var scale by remember(resetKey) { mutableFloatStateOf(1f) }
  var offset by remember(resetKey) { mutableStateOf(Offset.Zero) }
  Box(Modifier.fillMaxSize().background(Color.Black)) {
    Image(
      bitmap = bitmap,
      contentDescription = description,
      contentScale = ContentScale.Fit,
      modifier = Modifier
        .fillMaxSize()
        .pointerInput(resetKey) {
          detectTransformGestures { _, pan, zoom, _ ->
            val updated = (scale * zoom).coerceIn(1f, 4f)
            scale = updated
            offset = if (updated > 1.01f) offset + pan else Offset.Zero
          }
        }
        .pointerInput(resetKey) {
          detectTapGestures(onDoubleTap = {
            if (scale > 1.1f) {
              scale = 1f
              offset = Offset.Zero
            } else {
              scale = 2.5f
            }
          })
        }
        .graphicsLayer {
          scaleX = scale
          scaleY = scale
          translationX = offset.x
          translationY = offset.y
        },
    )
  }
}

@Composable
private fun FailureView(state: ViewerState.Failed, strings: ChatFileStrings, onRetry: () -> Unit) {
  Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
    Column(
      Modifier.padding(28.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Icon(
        Icons.Outlined.ErrorOutline,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.size(36.dp),
      )
      Text(
        strings.failure(state.reason),
        style = MaterialTheme.typography.bodyLarge,
        textAlign = TextAlign.Center,
      )
      if (state.retryable) {
        OutlinedButton(onClick = onRetry) { Text(strings.retry) }
      }
    }
  }
}

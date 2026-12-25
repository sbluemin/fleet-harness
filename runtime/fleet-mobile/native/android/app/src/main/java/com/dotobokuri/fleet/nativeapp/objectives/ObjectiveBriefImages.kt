package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.ui.FleetAlertDialog
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentWire
import com.dotobokuri.fleet.nativeapp.attachments.LocalSystemPickerTrip
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import java.io.ByteArrayOutputStream
import java.io.InputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal fun readBriefImage(stream: InputStream): ByteArray {
  val buffer = ByteArray(16 * 1024)
  val out = ByteArrayOutputStream()
  while (true) {
    val count = stream.read(buffer)
    if (count < 0) break
    if (out.size() + count > ObjectiveFilesContract.MAX_FILE_BYTES) throw ObjectiveActionException("attachment_too_large")
    out.write(buffer, 0, count)
  }
  val bytes = out.toByteArray()
  if (AttachmentWire.sniffImageFormat(bytes) == null) throw ObjectiveActionException("attachment_type")
  return bytes
}

private suspend fun pickedImage(context: Context, uri: Uri): Pair<String, ByteArray> = withContext(Dispatchers.IO) {
  if (uri.scheme != "content") throw ObjectiveActionException("attachment_type")
  val resolver = context.contentResolver
  val bytes = resolver.openInputStream(uri)?.use(::readBriefImage) ?: throw ObjectiveActionException("attachment_type")
  val name = runCatching {
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(0) else null
    }
  }.getOrNull()?.substringAfterLast('/')?.substringAfterLast('\\')?.takeIf { it.isNotBlank() }
  (name ?: "image.${AttachmentWire.sniffImageFormat(bytes)!!.extension}") to bytes
}

internal class BriefImageActions(
  val sending: Boolean,
  val error: String?,
  val pick: () -> Unit,
  val retry: (() -> Unit)?,
  val discard: () -> Unit,
  val remove: (ObjectiveAttachment) -> Unit,
)

/** Keep the picker and pending uploads mounted when the briefing scrolls out of the lazy list. */
@Composable
internal fun rememberBriefImageActions(
  objective: ObjectiveItem,
  session: ConsoleSessionHandle,
  controller: ObjectivesBoardController,
  strings: ObjectivesStrings,
  locked: Boolean,
  submit: suspend (suspend () -> Unit) -> Unit,
  onClearError: () -> Unit,
): BriefImageActions {
  val context = LocalContext.current
  val trip = LocalSystemPickerTrip.current
  val scope = rememberCoroutineScope()
  val target = objective.selectionKey
  var pending by remember { mutableStateOf(emptyList<Uri>()) }
  var removing by remember { mutableStateOf<ObjectiveAttachment?>(null) }
  var sending by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }
  val room = MAX_BRIEF_IMAGES - objective.attachments.size
  val ko = strings.isKorean
  val enabled = !locked && !sending
  fun run(block: suspend () -> Unit) {
    if (!enabled || sending) return
    sending = true
    error = null
    scope.launch {
      try {
        submit(block)
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        error = strings.describeActionError(e)
      } finally {
        sending = false
      }
    }
  }
  fun upload() {
    if (pending.size > room) {
      error = strings.describeServerErrorCode("too_many_attachments")
      return
    }
    run {
      while (pending.isNotEmpty()) {
        val (name, bytes) = pickedImage(context, pending.first())
        controller.uploadBriefImage(session, target, name, bytes)
        pending = pending.drop(1)
      }
    }
  }
  fun picked(uris: List<Uri>) {
    trip?.end()
    if (uris.isEmpty()) return
    pending = uris
    upload()
  }
  val single = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { picked(listOfNotNull(it)) }
  val multiple = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(maxOf(2, room))) { picked(it) }
  val dismiss: () -> Unit = {
    if (enabled) {
      pending = emptyList()
      removing = null
      error = null
      onClearError()
    }
  }
  removing?.let { image ->
    FleetAlertDialog(
      onDismissRequest = dismiss,
      title = { Text(if (ko) "이미지 ${image.number}을 삭제할까요?" else "Delete image ${image.number}?") },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text(image.name)
          error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
      },
      confirmButton = {
        TextButton(enabled = enabled, onClick = {
          run {
            controller.removeBriefImage(session, target, image.id)
            removing = null
          }
        }) { Text(if (ko) "삭제" else "Delete", color = MaterialTheme.colorScheme.error) }
      },
      dismissButton = { TextButton(enabled = enabled, onClick = dismiss) { Text(strings.cancelButton) } },
    )
  }
  return BriefImageActions(
    sending = sending || locked,
    error = error.takeIf { removing == null },
    pick = {
      val request = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
      trip?.begin()
      try {
        if (room == 1) single.launch(request) else multiple.launch(request)
      } catch (_: RuntimeException) {
        trip?.end()
        error = if (ko) "이미지 선택기를 열지 못했습니다." else "Couldn’t open the image picker."
      }
    },
    retry = if (pending.isNotEmpty() && pending.size <= room) ({ upload() }) else null,
    discard = dismiss,
    remove = { removing = it },
  )
}

@Composable
internal fun BriefImageStrip(
  objective: ObjectiveItem,
  transport: ObjectiveFileTransport?,
  strings: ObjectivesStrings,
  actions: BriefImageActions?,
  onOpen: (ObjectiveAttachment) -> Unit,
) {
  val ko = strings.isKorean
  if (objective.attachments.isNotEmpty()) {
    LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
      items(objective.attachments, key = { it.id }) { image ->
        val route = ObjectiveFileRoute.BriefImage(objective.id, image.id)
        var bitmap by remember(route, transport) { mutableStateOf<ImageBitmap?>(null) }
        var failed by remember(route, transport) { mutableStateOf(false) }
        var retry by remember { mutableIntStateOf(0) }
        LaunchedEffect(route, transport, retry) {
          failed = false
          bitmap = try {
            val response = transport?.objectiveFileRead(route)
            if (response?.status != 200 || !transport.isValid) null else withContext(Dispatchers.Default) {
              AttachmentWire.decodeDownsampledBitmap(response.body, AttachmentWire.THUMBNAIL_MAX_PIXEL_SIZE)?.asImageBitmap()
            }
          } catch (e: CancellationException) {
            throw e
          } catch (_: Exception) {
            null
          }
          failed = bitmap == null
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
          Box(
            Modifier.size(100.dp).clip(MaterialTheme.shapes.medium).background(MaterialTheme.colorScheme.surfaceVariant)
              .clickable { if (failed) retry++ else onOpen(image) },
            contentAlignment = Alignment.Center,
          ) {
            when {
              failed -> Icon(Icons.Outlined.Refresh, strings.retry)
              bitmap != null -> Image(bitmap!!, image.name, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
              else -> CircularProgressIndicator(Modifier.size(22.dp))
            }
            Text(
              "#${image.number}", Modifier.align(Alignment.TopStart).background(Color.Black.copy(alpha = 0.7f)).padding(5.dp),
              color = Color.White, style = MaterialTheme.typography.labelMedium,
            )
          }
          if (actions != null) TextButton(
            enabled = !actions.sending && actions.error == null, onClick = { actions.remove(image) },
          ) { Text(if (ko) "삭제" else "Delete") }
        }
      }
    }
  }
  if (actions != null) {
    val count = objective.attachments.size
    if (actions.error != null) {
      Text(actions.error, color = MaterialTheme.colorScheme.error)
      Row {
        if (actions.retry != null) TextButton(onClick = actions.retry, enabled = !actions.sending) { Text(strings.retry) }
        TextButton(onClick = actions.discard, enabled = !actions.sending) { Text(strings.cancelButton) }
      }
    } else {
      OutlinedButton(enabled = !actions.sending && count < MAX_BRIEF_IMAGES, onClick = actions.pick) {
        Text((if (ko) "이미지 첨부" else "Attach images") + " ($count/$MAX_BRIEF_IMAGES)")
      }
    }
  }
}

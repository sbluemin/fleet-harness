package com.dotobokuri.fleet.nativeapp.objectives

import android.media.MediaDataSource
import android.media.MediaPlayer
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Pause
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.io.IOException
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking

internal class ObjectiveVideoException(val code: String?, val status: Int) : IOException("video read failed ($status)")

/**
 * Reads a sealed video in ranges over the paired console connection, so the certificate pin and the
 * session cookie apply to every byte. The platform player's own networking has neither.
 */
internal class ObjectiveVideoReader(
  private val transport: ObjectiveFileTransport,
  private val objectiveId: String,
  val video: ObjectiveSealVideo,
) {
  suspend fun read(offset: Long, length: Int): ByteArray {
    val response = transport.objectiveFileRead(ObjectiveFileRoute.VideoRange(objectiveId, video.id, offset, length))
    val body = response.body
    return when {
      response.status == 206 && body.isNotEmpty() && body.size <= length -> body
      // A server that ignores Range answers with the whole file.
      response.status == 200 && body.size > offset ->
        body.copyOfRange(offset.toInt(), minOf(body.size, offset.toInt() + length))
      else -> throw ObjectiveVideoException(ObjectiveFilesContract.parseServerErrorCode(body), response.status)
    }
  }

  companion object {
    const val CHUNK_BYTES = 1024 * 1024
  }
}

/** The player reads small pieces back and forth, so recent chunks are kept. Called on the player's own thread. */
internal class ObjectiveVideoSource(
  private val reader: ObjectiveVideoReader,
  private val onFailure: (Exception) -> Unit,
) : MediaDataSource() {
  private val job = Job()
  private val chunks = object : LinkedHashMap<Long, ByteArray>(8, 0.75f, true) {
    override fun removeEldestEntry(eldest: Map.Entry<Long, ByteArray>) = size > 6
  }

  override fun getSize(): Long = reader.video.bytes

  @Synchronized
  override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
    if (position >= getSize()) return -1
    if (size == 0) return 0
    val index = position / ObjectiveVideoReader.CHUNK_BYTES
    val start = index * ObjectiveVideoReader.CHUNK_BYTES
    val chunk = chunks.getOrPut(index) {
      try {
        runBlocking(job) { reader.read(start, minOf(ObjectiveVideoReader.CHUNK_BYTES.toLong(), getSize() - start).toInt()) }
      } catch (error: Exception) {
        if (job.isActive) onFailure(error)
        throw IOException(error)
      }
    }
    val from = (position - start).toInt()
    val count = minOf(size, chunk.size - from)
    if (count <= 0) throw IOException("short video chunk")
    chunk.copyInto(buffer, offset, from, from + count)
    return count
  }

  /** Not synchronized: it has to interrupt a read in progress. */
  override fun close() = job.cancel()
}

@Composable
internal fun ObjectiveVideoViewer(
  objectiveId: String,
  video: ObjectiveSealVideo,
  transport: ObjectiveFileTransport?,
  strings: ObjectivesStrings,
  onDismiss: () -> Unit,
) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  val reader = remember(transport, objectiveId, video) { transport?.let { ObjectiveVideoReader(it, objectiveId, video) } }
  var unplayable by remember(reader) { mutableStateOf(reader == null || video.bytes <= 0) }
  /** Why the bytes stopped coming, as opposed to a format the device cannot play. */
  var readFailure by remember(reader) { mutableStateOf<String?>(null) }
  var exporting by remember(video.id) { mutableStateOf(false) }
  var exportError by remember(video.id) { mutableStateOf<String?>(null) }

  fun describe(error: Exception): String = when (error) {
    is FleetException -> strings.describeError(error)
    is ObjectiveVideoException -> strings.describeFileLoadError(error.code, error.status)
    else -> strings.describeFileLoadError(null, null)
  }

  val export: () -> Unit = {
    if (reader == null || transport?.isValid != true) {
      exportError = strings.blockedSessionBody
    } else {
      exporting = true
      exportError = null
      scope.launch {
        try {
          val shared = shareExportFile(context, video.name, video.mediaType) { file ->
            // Written in pieces, so a large video never sits in memory whole.
            file.outputStream().use { out ->
              var offset = 0L
              while (offset < video.bytes) {
                val chunk = reader.read(offset, minOf(ObjectiveVideoReader.CHUNK_BYTES.toLong(), video.bytes - offset).toInt())
                out.write(chunk)
                offset += chunk.size
              }
            }
          }
          if (!shared) exportError = strings.fileViewerShareFailed
        } catch (e: CancellationException) {
          throw e
        } catch (e: FleetException) {
          exportError = describe(e)
        } catch (e: ObjectiveVideoException) {
          exportError = describe(e)
        } catch (_: IOException) {
          // Most likely no room left for the copy.
          exportError = strings.fileViewerShareFailed
        } finally {
          exporting = false
        }
      }
    }
  }

  Column(Modifier.fillMaxSize().background(Color.Black)) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
      Column(Modifier.weight(1f)) {
        Text(video.displayTitle, color = Color.White, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(strings.formatBytes(video.bytes), color = Color.White.copy(alpha = 0.75f), style = MaterialTheme.typography.bodySmall)
      }
      IconButton(onClick = export, enabled = !exporting) {
        if (exporting) CircularProgressIndicator(Modifier.size(20.dp), color = Color.White, strokeWidth = 2.dp)
        else Icon(Icons.Outlined.Share, strings.fileViewerShare, tint = Color.White)
      }
      IconButton(onClick = onDismiss) { Icon(Icons.Outlined.Close, strings.fileViewerCloseAria, tint = Color.White) }
    }
    val failure = readFailure
    if (reader != null && failure != null) {
      Column(
        Modifier.weight(1f).fillMaxWidth().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
      ) {
        Text(failure, color = Color.White, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium)
        Button(onClick = { readFailure = null }) { Text(strings.retry) }
      }
    } else if (reader != null && !unplayable) {
      VideoPlayback(
        reader, strings, Modifier.weight(1f),
        onReadFailure = { error -> scope.launch { readFailure = describe(error) } },
        // A failed read also ends in a player error, which says nothing about the format.
        onUnplayable = { scope.launch { if (readFailure == null) unplayable = true } },
      )
    } else {
      Column(
        Modifier.weight(1f).fillMaxWidth().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
      ) {
        Text(
          if (strings.isKorean) "이 기기에서 재생할 수 없는 동영상이에요. 저장하거나 공유해 다른 앱으로 열어 보세요."
          else "This device can't play this video. Save or share it to open in another app.",
          color = Color.White, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium,
        )
        Button(onClick = export, enabled = !exporting) {
          Text(if (exporting) strings.fileViewerDownloading else if (strings.isKorean) "저장 · 공유" else "Save or share")
        }
      }
    }
    exportError?.let {
      Text(it, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
    }
  }
}

@Composable
private fun VideoPlayback(
  reader: ObjectiveVideoReader,
  strings: ObjectivesStrings,
  modifier: Modifier,
  onReadFailure: (Exception) -> Unit,
  onUnplayable: () -> Unit,
) {
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  val player = remember(reader) { MediaPlayer() }
  var ready by remember(reader) { mutableStateOf(false) }
  var playing by remember(reader) { mutableStateOf(false) }
  var ratio by remember(reader) { mutableFloatStateOf(16f / 9f) }
  var position by remember(reader) { mutableIntStateOf(0) }
  var dragged by remember(reader) { mutableStateOf<Float?>(null) }

  DisposableEffect(player) {
    val source = ObjectiveVideoSource(reader, onReadFailure)
    player.setScreenOnWhilePlaying(true)
    player.setOnPreparedListener {
      ready = true
      // Preparing can finish after the person has left.
      if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
        it.start()
        playing = true
      }
    }
    player.setOnVideoSizeChangedListener { _, width, height -> if (width > 0 && height > 0) ratio = width.toFloat() / height }
    player.setOnCompletionListener { playing = false }
    player.setOnErrorListener { _, _, _ ->
      onUnplayable()
      true
    }
    try {
      player.setDataSource(source)
      player.prepareAsync()
    } catch (_: Exception) {
      onUnplayable()
    }
    onDispose {
      ready = false
      // First let go of a pending read, or release would wait for the network.
      source.close()
      player.release()
    }
  }
  // Losing the surface only blanks the picture; the sound would go on behind another app or a dark screen.
  LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
    if (playing) {
      player.pause()
      playing = false
    }
  }
  LaunchedEffect(player, playing) {
    while (playing) {
      if (ready) position = player.currentPosition
      delay(250)
    }
  }

  Column(modifier.fillMaxWidth()) {
    Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
      AndroidView(
        factory = { context ->
          SurfaceView(context).apply {
            holder.addCallback(object : SurfaceHolder.Callback {
              override fun surfaceCreated(holder: SurfaceHolder) { runCatching { player.setDisplay(holder) } }
              override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit
              override fun surfaceDestroyed(holder: SurfaceHolder) { runCatching { player.setDisplay(null) } }
            })
          }
        },
        modifier = Modifier.aspectRatio(ratio).testTag("objectiveVideoPlayer"),
      )
      if (!ready) CircularProgressIndicator(color = Color.White)
    }
    if (ready) {
      val duration = player.duration.coerceAtLeast(1)
      Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = {
          if (playing) player.pause() else player.start()
          playing = !playing
        }) {
          Icon(
            if (playing) Icons.Outlined.Pause else Icons.Outlined.PlayArrow,
            if (playing) (if (strings.isKorean) "일시정지" else "Pause") else if (strings.isKorean) "재생" else "Play",
            tint = Color.White,
          )
        }
        Slider(
          value = dragged ?: (position.toFloat() / duration).coerceIn(0f, 1f),
          onValueChange = { dragged = it },
          onValueChangeFinished = {
            dragged?.let {
              position = (it * duration).toInt()
              player.seekTo(position.toLong(), MediaPlayer.SEEK_CLOSEST)
            }
            dragged = null
          },
          modifier = Modifier.weight(1f),
        )
        Text(
          "${clock(position)} / ${clock(duration)}",
          Modifier.padding(horizontal = 8.dp), color = Color.White, style = MaterialTheme.typography.labelMedium,
        )
      }
    }
  }
}

private fun clock(ms: Int): String = String.format(Locale.ROOT, "%d:%02d", ms / 60_000, ms / 1000 % 60)

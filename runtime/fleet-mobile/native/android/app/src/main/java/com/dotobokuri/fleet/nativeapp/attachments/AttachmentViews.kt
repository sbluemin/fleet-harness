package com.dotobokuri.fleet.nativeapp.attachments

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AddPhotoAlternate
import androidx.compose.material.icons.rounded.BrokenImage
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.FitScreen
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Warning
import androidx.compose.material.icons.rounded.ZoomIn
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * A system picker round trip the app starts itself. The window's roster privacy treats the pause it
 * causes as a trip rather than leaving (see RosterWindow); [end] runs when the picker answers, is
 * cancelled or fails to open.
 */
interface SystemPickerTrip {
  fun begin()
  fun end()
}

val LocalSystemPickerTrip = staticCompositionLocalOf<SystemPickerTrip?> { null }

/**
 * The same window's trip, lent to UI that sits beside the roster's privacy boundary (the console
 * manager sheet). It forwards to the trip of the live boundary, and does nothing while there is none.
 */
class SystemPickerTripRelay : SystemPickerTrip {
  var target: SystemPickerTrip? = null
  override fun begin() { target?.begin() }
  override fun end() { target?.end() }
}

/**
 * Multi-select photo picker button wired to [AttachmentComposerState].
 */
@Composable
fun AttachmentPickerButton(
  state: AttachmentComposerState,
  enabled: Boolean = true,
  strings: AttachmentStrings = AttachmentStrings(),
  modifier: Modifier = Modifier,
  onLaunchPicker: ((remainingSlots: Int) -> Unit)? = null,
) {
  val context = LocalContext.current
  val trip = LocalSystemPickerTrip.current
  val items by state.items.collectAsState()
  val remainingSlots = maxOf(0, state.limits.maxCount - items.size)
  val totalBytes = items.sumOf { it.byteCount }
  val active = enabled && remainingSlots > 0 && totalBytes < state.limits.maxTotalBytes

  val multiPicker = rememberLauncherForActivityResult(
    contract = ActivityResultContracts.PickMultipleVisualMedia(maxItems = maxOf(2, state.limits.maxCount)),
  ) { uris ->
    trip?.end()
    if (uris.isNotEmpty()) {
      state.addContentUris(context, uris)
    }
  }

  val singlePicker = rememberLauncherForActivityResult(
    contract = ActivityResultContracts.PickVisualMedia(),
  ) { uri ->
    trip?.end()
    if (uri != null) {
      state.addContentUris(context, listOf(uri))
    }
  }

  IconButton(
    onClick = {
      if (onLaunchPicker != null) {
        onLaunchPicker(remainingSlots)
      } else {
        val request = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
        trip?.begin()
        try {
          if (remainingSlots == 1) {
            singlePicker.launch(request)
          } else {
            multiPicker.launch(request)
          }
        } catch (e: RuntimeException) {
          trip?.end()
          throw e
        }
      }
    },
    enabled = active,
    modifier = modifier.size(44.dp),
  ) {
    Icon(
      imageVector = Icons.Rounded.AddPhotoAlternate,
      contentDescription = strings.addImageLabel,
      tint = if (active) {
        MaterialTheme.colorScheme.onSurface
      } else {
        MaterialTheme.colorScheme.onSurface.copy(alpha = 0.38f)
      },
    )
  }
}

/**
 * Composer thumbnail strip showing selected images, upload progress/retry, removal,
 * count/size budget summary, and tap-to-zoom lightbox.
 */
@Composable
fun AttachmentDraftStrip(
  state: AttachmentComposerState,
  strings: AttachmentStrings = AttachmentStrings(),
  modifier: Modifier = Modifier,
) {
  val items by state.items.collectAsState()
  val errorMessage by state.errorMessage.collectAsState()
  var lightboxItem by remember { mutableStateOf<AttachmentDraftItem?>(null) }

  if (items.isEmpty() && errorMessage == null) return

  Column(
    modifier = modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    if (errorMessage != null) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Icon(
          imageVector = Icons.Rounded.Warning,
          contentDescription = null,
          tint = MaterialTheme.colorScheme.error,
          modifier = Modifier.size(16.dp),
        )
        Text(
          text = errorMessage.orEmpty(),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
          modifier = Modifier.weight(1f),
        )
        IconButton(
          onClick = { state.clearError() },
          modifier = Modifier.size(28.dp),
        ) {
          Icon(
            imageVector = Icons.Rounded.Close,
            contentDescription = strings.dismissErrorLabel,
            modifier = Modifier.size(16.dp),
          )
        }
      }
    }

    if (items.isNotEmpty()) {
      LazyRow(
        contentPadding = PaddingValues(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        items(items, key = { it.id }) { item ->
          AttachmentDraftThumbnailCard(
            item = item,
            strings = strings,
            onTap = { lightboxItem = item },
            onRetry = { state.retryUpload(item.id) },
            onRemove = { state.remove(item.id) },
          )
        }
      }

      Text(
        text = strings.summaryText(
          count = items.size,
          maxCount = state.limits.maxCount,
          totalBytes = items.sumOf { it.byteCount },
          maxTotalBytes = state.limits.maxTotalBytes,
        ),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 14.dp),
      )
    }
  }

  val preview = lightboxItem
  val initialPage = items.indexOfFirst { it.id == preview?.id }
  if (initialPage >= 0) {
    AttachmentGallery(items.size, initialPage, strings, { lightboxItem = null }) { page ->
      val item = items[page]
      GallerySource(item.bytes, item.fileName ?: strings.imagePreviewTitle)
    }
  }
}

@Composable
private fun AttachmentDraftThumbnailCard(
  item: AttachmentDraftItem,
  strings: AttachmentStrings,
  onTap: () -> Unit,
  onRetry: () -> Unit,
  onRemove: () -> Unit,
) {
  val bitmap = rememberDecodedImageBitmap(item.bytes, AttachmentWire.THUMBNAIL_MAX_PIXEL_SIZE)
  val hasError = item.state.failure != null
  val borderColor = if (hasError) {
    MaterialTheme.colorScheme.error
  } else {
    MaterialTheme.colorScheme.outlineVariant
  }

  Box(modifier = Modifier.padding(top = 6.dp, end = 6.dp)) {
    Box(
      modifier = Modifier
        .size(68.dp)
        .clip(RoundedCornerShape(12.dp))
        .background(MaterialTheme.colorScheme.surfaceVariant)
        .border(BorderStroke(if (hasError) 1.5.dp else 1.dp, borderColor), RoundedCornerShape(12.dp))
        .clickable(onClick = onTap),
      contentAlignment = Alignment.Center,
    ) {
      if (bitmap != null) {
        Image(
          bitmap = bitmap,
          contentDescription = item.fileName ?: strings.imagePreviewTitle,
          contentScale = ContentScale.Crop,
          modifier = Modifier.fillMaxSize(),
        )
      } else {
        Icon(
          imageVector = Icons.Rounded.Image,
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }

      if (item.state.isUploading) {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .background(Color.Black.copy(alpha = 0.35f))
            .semantics { contentDescription = strings.uploadingLabel },
          contentAlignment = Alignment.Center,
        ) {
          CircularProgressIndicator(
            modifier = Modifier.size(22.dp),
            strokeWidth = 2.dp,
            color = Color.White,
          )
        }
      } else if (hasError) {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .background(Color.Black.copy(alpha = 0.5f)),
          contentAlignment = Alignment.Center,
        ) {
          IconButton(onClick = onRetry, modifier = Modifier.size(32.dp)) {
            Icon(
              imageVector = Icons.Rounded.Refresh,
              contentDescription = strings.retryUploadLabel,
              tint = Color.White,
            )
          }
        }
      }
    }

    Surface(
      onClick = onRemove,
      shape = CircleShape,
      color = Color.Black.copy(alpha = 0.78f),
      modifier = Modifier
        .align(Alignment.TopEnd)
        .size(22.dp),
    ) {
      Box(contentAlignment = Alignment.Center) {
        Icon(
          imageVector = Icons.Rounded.Close,
          contentDescription = strings.removeImageLabel,
          tint = Color.White,
          modifier = Modifier.size(14.dp),
        )
      }
    }
  }
}

/**
 * Thumbnail strip rendered inside sent messages, with view/session-scoped preview state
 * (no global cache) and bounded downsampled decoding.
 */
@Composable
fun AttachmentMessageStrip(
  targets: List<AttachmentPreviewTarget>,
  transport: AttachmentTransport?,
  strings: AttachmentStrings = AttachmentStrings(),
  modifier: Modifier = Modifier,
) {
  val boundedTargets = remember(targets) { targets.take(AttachmentLimits.MAX_COMMODORE_IMAGES) }
  if (boundedTargets.isEmpty()) return
  var selected by remember(boundedTargets, transport) {
    mutableStateOf<Pair<AttachmentPreviewTarget, ByteArray>?>(null)
  }

  LazyRow(
    modifier = modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    items(boundedTargets, key = { it.cacheKey }) { target ->
      AttachmentRemoteThumbnailCard(
        target = target,
        transport = transport,
        strings = strings,
        onOpen = { selected = target to it },
      )
    }
  }

  val (target, bytes) = selected ?: return
  val initialPage = boundedTargets.indexOf(target)
  if (initialPage >= 0) {
    AttachmentGallery(boundedTargets.size, initialPage, strings, { selected = null }) { page ->
      if (page == initialPage) GallerySource(bytes, strings.imagePreviewTitle)
      else rememberRemoteImage(boundedTargets[page], transport, strings)
    }
  }
}

private class GallerySource(val bytes: ByteArray?, val title: String, val loading: Boolean = false)

@Composable
private fun rememberRemoteImage(
  target: AttachmentPreviewTarget,
  transport: AttachmentTransport?,
  strings: AttachmentStrings,
): GallerySource {
  var source by remember(target.cacheKey, transport) {
    mutableStateOf(GallerySource(null, strings.imagePreviewTitle, loading = true))
  }
  LaunchedEffect(target.cacheKey, transport) {
    val bytes = try {
      withContext(Dispatchers.IO) {
        transport?.fetchAttachmentPreview(target)?.bytes?.takeIf { it.size in 1..AttachmentLimits.MAX_PREVIEW_BYTES }
      }
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      null
    }
    source = GallerySource(bytes, strings.imagePreviewTitle)
  }
  return source
}

@Composable
private fun AttachmentRemoteThumbnailCard(
  target: AttachmentPreviewTarget,
  transport: AttachmentTransport?,
  strings: AttachmentStrings,
  onOpen: (ByteArray) -> Unit,
) {
  val source = rememberRemoteImage(target, transport, strings)
  val bytes = source.bytes
  val isLoading = source.loading
  val failed = !isLoading && bytes == null
  val bitmap = if (bytes != null) {
    rememberDecodedImageBitmap(bytes, AttachmentWire.THUMBNAIL_MAX_PIXEL_SIZE)
  } else {
    null
  }

  Box(
    modifier = Modifier
      .size(96.dp)
      .clip(RoundedCornerShape(12.dp))
      .background(MaterialTheme.colorScheme.surfaceVariant)
      .border(BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant), RoundedCornerShape(12.dp))
      .then(
        if (bytes != null && bitmap != null) {
          Modifier.clickable { onOpen(bytes) }
        } else {
          Modifier
        },
      ),
    contentAlignment = Alignment.Center,
  ) {
    when {
      bitmap != null -> {
        Image(
          bitmap = bitmap,
          contentDescription = strings.imagePreviewTitle,
          contentScale = ContentScale.Crop,
          modifier = Modifier.fillMaxSize(),
        )
      }
      isLoading -> {
        CircularProgressIndicator(
          modifier = Modifier
            .size(22.dp)
            .semantics { contentDescription = strings.loadingPreviewLabel },
          strokeWidth = 2.dp,
        )
      }
      else -> {
        Column(
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.Center,
          modifier = Modifier.padding(6.dp),
        ) {
          Icon(
            imageVector = if (failed) Icons.Rounded.BrokenImage else Icons.Rounded.Image,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          if (failed) {
            Spacer(modifier = Modifier.height(4.dp))
            Text(
              text = strings.previewUnavailableLabel,
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              textAlign = TextAlign.Center,
              maxLines = 2,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun AttachmentGallery(
  count: Int,
  initialPage: Int,
  strings: AttachmentStrings,
  onDismiss: () -> Unit,
  source: @Composable (Int) -> GallerySource,
) {
  val pager = rememberPagerState(initialPage = initialPage, pageCount = { count })
  Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
    Column(Modifier.fillMaxSize().background(Color.Black)) {
      Row(Modifier.fillMaxWidth().padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("${pager.currentPage + 1}/$count", color = Color.White, modifier = Modifier.weight(1f))
        IconButton(onClick = onDismiss) {
          Icon(Icons.Rounded.Close, strings.closeLightboxLabel, tint = Color.White)
        }
      }
      HorizontalPager(state = pager, modifier = Modifier.fillMaxWidth().weight(1f)) { page ->
        GalleryPage(source(page), strings)
      }
    }
  }
}

@Composable
private fun GalleryPage(source: GallerySource, strings: AttachmentStrings) {
  val bytes = source.bytes
  val ko = isAppKorean()
  var bitmap by remember(bytes) { mutableStateOf<ImageBitmap?>(null) }
  var decoding by remember(bytes) { mutableStateOf(bytes != null) }
  LaunchedEffect(bytes) {
    if (bytes != null) {
      bitmap = withContext(Dispatchers.Default) {
        AttachmentWire.decodeDownsampledBitmap(bytes, AttachmentWire.LIGHTBOX_MAX_PIXEL_SIZE)?.asImageBitmap()
      }
      decoding = false
    }
  }
  val image = bitmap
  if (image == null || bytes == null) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
      if (source.loading || decoding) CircularProgressIndicator(color = Color.White)
      else Text(strings.previewUnavailableLabel, color = Color.White)
    }
    return
  }
  var scale by remember(bytes) { mutableFloatStateOf(1f) }
  var viewport by remember { mutableStateOf(IntSize.Zero) }
  var offset by remember(bytes, viewport) { mutableStateOf(Offset.Zero) }
  fun toggleZoom() {
    scale = if (scale > 1f) 1f else 2.5f
    offset = Offset.Zero
  }
  val transform = rememberTransformableState { zoom, pan, _ ->
    scale = (scale * zoom).coerceIn(1f, 4f)
    val fit = minOf(viewport.width.toFloat() / image.width, viewport.height.toFloat() / image.height)
    val x = ((image.width * fit * scale - viewport.width) / 2).coerceAtLeast(0f)
    val y = ((image.height * fit * scale - viewport.height) / 2).coerceAtLeast(0f)
    offset = Offset((offset.x + pan.x).coerceIn(-x, x), (offset.y + pan.y).coerceIn(-y, y))
  }
  Column(Modifier.fillMaxSize()) {
    Image(
      bitmap = image,
      contentDescription = source.title,
      contentScale = ContentScale.Fit,
      modifier = Modifier.fillMaxWidth().weight(1f).clipToBounds()
        .onSizeChanged { viewport = it }
        .pointerInput(bytes) { detectTapGestures(onDoubleTap = { toggleZoom() }) }
        .transformable(state = transform, canPan = { scale > 1f })
        .graphicsLayer {
          scaleX = scale
          scaleY = scale
          translationX = offset.x
          translationY = offset.y
        },
    )
    Row(Modifier.fillMaxWidth().padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
      Text(source.title, Modifier.weight(1f), color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.labelMedium)
      IconButton(onClick = ::toggleZoom) {
        if (scale > 1f) Icon(Icons.Rounded.FitScreen, if (ko) "화면에 맞춤" else "Fit to screen", tint = Color.White)
        else Icon(Icons.Rounded.ZoomIn, if (ko) "확대" else "Zoom in", tint = Color.White)
      }
      ImageExportActions(bytes)
    }
  }
}

@Composable
private fun rememberDecodedImageBitmap(bytes: ByteArray, maxPixelSize: Int): ImageBitmap? {
  var decoded by remember(bytes, maxPixelSize) { mutableStateOf<ImageBitmap?>(null) }
  LaunchedEffect(bytes, maxPixelSize) {
    decoded = withContext(Dispatchers.Default) {
      AttachmentWire.decodeDownsampledBitmap(bytes, maxPixelSize)?.asImageBitmap()
    }
  }
  return decoded
}

package com.dotobokuri.fleet.nativeapp.openui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.BrokenImage
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.Flag
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.MenuBook
import androidx.compose.material.icons.outlined.PlayCircleOutline
import androidx.compose.material.icons.outlined.QuestionAnswer
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentWire
import com.dotobokuri.fleet.nativeapp.attachments.ImageExportActions
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val INLINE_IMAGE_MAX_PX = 1024
private const val LIGHTBOX_IMAGE_MAX_PX = 2048

private sealed interface LoadedImageState {
  data object Loading : LoadedImageState
  data class Ready(val bitmap: ImageBitmap, val bytes: ByteArray) : LoadedImageState
  data object Failed : LoadedImageState
}

/**
 * 마크다운 이미지(`![alt](src)`, `![alt][ref]`) 네이티브 렌더러.
 * - 페어링된 콘솔 출처: 고정 HTTPS 클라이언트로 자동 로드, 래스터 매직바이트 검증, 누르면 확대 라이트박스.
 * - 로컬 래스터 `data:image/(png|jpeg|webp|gif);base64,...`: 네트워크 없이 메모리 디코딩 + 확대 라이트박스.
 * - 제3자 외부 `https://`: PRIVACY.md 준수 — 자동 다운로드 금지, 명시적 "브라우저에서 열기" 카드.
 * - 위험 스킴/차단 경로: 비클릭 대체 글만 표시.
 */
@Composable
internal fun MarkdownImageBlock(
  alt: String,
  src: String,
  ports: OpenUiPorts,
  modifier: Modifier = Modifier,
) {
  val ko = isAppKorean()
  val source = remember(src, ports.imageLoader?.consoleOrigin) {
    MarkdownImagePolicy.classify(src, ports.imageLoader?.consoleOrigin)
  }

  when (source) {
    is MarkdownImageSource.ConsoleRelative -> {
      var retryNonce by remember(src) { mutableIntStateOf(0) }
      var state by remember(src) { mutableStateOf<LoadedImageState>(LoadedImageState.Loading) }
      LaunchedEffect(src, retryNonce, ports.imageLoader) {
        val loader = ports.imageLoader
        if (loader == null) {
          state = LoadedImageState.Failed
          return@LaunchedEffect
        }
        state = LoadedImageState.Loading
        val loaded = withContext(Dispatchers.IO) {
          val bytes = runCatching { loader.fetchConsoleImage(source.pathAndQuery) }.getOrNull() ?: return@withContext null
          if (AttachmentWire.sniffImageFormat(bytes) == null) return@withContext null
          val bmp = AttachmentWire.decodeDownsampledBitmap(bytes, INLINE_IMAGE_MAX_PX)?.asImageBitmap() ?: return@withContext null
          LoadedImageState.Ready(bmp, bytes)
        }
        state = loaded ?: LoadedImageState.Failed
      }
      LoadedImageCard(
        state = state,
        alt = alt,
        ko = ko,
        onRetry = { retryNonce++ },
        modifier = modifier,
      )
    }

    is MarkdownImageSource.InlineData -> {
      var state by remember(src) { mutableStateOf<LoadedImageState>(LoadedImageState.Loading) }
      LaunchedEffect(src) {
        val loaded = withContext(Dispatchers.Default) {
          val bytes = MarkdownImagePolicy.decodeInlineData(source) ?: return@withContext null
          val bmp = AttachmentWire.decodeDownsampledBitmap(bytes, INLINE_IMAGE_MAX_PX)?.asImageBitmap() ?: return@withContext null
          LoadedImageState.Ready(bmp, bytes)
        }
        state = loaded ?: LoadedImageState.Failed
      }
      LoadedImageCard(
        state = state,
        alt = alt,
        ko = ko,
        onRetry = null,
        modifier = modifier,
      )
    }

    is MarkdownImageSource.ExternalHttps -> {
      val uriHandler = LocalUriHandler.current
      val title = alt.trim().ifEmpty {
        source.url.substringAfterLast('/').substringBefore('?').ifBlank { source.host }
      }
      Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
      ) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 10.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Icon(
            imageVector = Icons.Outlined.Image,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
          )
          Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = title,
              style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
              color = MaterialTheme.colorScheme.onSurface,
              maxLines = 2,
              overflow = TextOverflow.Ellipsis,
            )
            Text(
              text = source.host,
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
          Text(
            text = if (ko) "브라우저에서 열기" else "Open in browser",
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier
              .clickable(role = Role.Button) { runCatching { uriHandler.openUri(source.url) } }
              .padding(horizontal = 4.dp, vertical = 4.dp),
          )
        }
      }
    }

    MarkdownImageSource.Unsafe -> {
      if (alt.isNotBlank()) {
        Text(
          text = alt,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = modifier,
        )
      }
    }
  }
}

@Composable
private fun LoadedImageCard(
  state: LoadedImageState,
  alt: String,
  ko: Boolean,
  onRetry: (() -> Unit)?,
  modifier: Modifier = Modifier,
) {
  var showLightbox by remember { mutableStateOf(false) }

  when (state) {
    LoadedImageState.Loading -> {
      Surface(
        modifier = modifier.fillMaxWidth().heightIn(min = 72.dp),
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
      ) {
        Box(Modifier.fillMaxWidth().padding(18.dp), contentAlignment = Alignment.Center) {
          CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
        }
      }
    }

    is LoadedImageState.Ready -> {
      Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Image(
          bitmap = state.bitmap,
          contentDescription = alt.ifBlank { if (ko) "이미지" else "Image" },
          contentScale = ContentScale.Fit,
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 260.dp)
            .clip(RoundedCornerShape(10.dp))
            .clickable(role = Role.Button) { showLightbox = true },
        )
        if (alt.isNotBlank()) {
          Text(
            text = alt,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      MarkdownLightboxPortal(
        visible = showLightbox,
        onDismiss = { showLightbox = false },
      ) { dismiss ->
        MarkdownImageLightboxContent(
          bytes = state.bytes,
          alt = alt,
          ko = ko,
          onDismiss = dismiss,
        )
      }
    }

    LoadedImageState.Failed -> {
      Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Icon(
            imageVector = Icons.Outlined.BrokenImage,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
          )
          Text(
            text = alt.ifBlank { if (ko) "이미지를 불러올 수 없습니다" else "Could not load image" },
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          if (onRetry != null) {
            Text(
              text = if (ko) "다시 시도" else "Retry",
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
              color = MaterialTheme.colorScheme.primary,
              modifier = Modifier
                .clickable(role = Role.Button, onClick = onRetry)
                .padding(horizontal = 4.dp, vertical = 4.dp),
            )
          }
        }
      }
    }
  }
}

@Composable
private fun MarkdownImageLightboxContent(
  bytes: ByteArray,
  alt: String,
  ko: Boolean,
  onDismiss: () -> Unit,
) {
  var hiResBitmap by remember(bytes) { mutableStateOf<ImageBitmap?>(null) }
  var scale by remember { mutableFloatStateOf(1f) }
  var offsetX by remember { mutableFloatStateOf(0f) }
  var offsetY by remember { mutableFloatStateOf(0f) }

  LaunchedEffect(bytes) {
    hiResBitmap = withContext(Dispatchers.Default) {
      AttachmentWire.decodeDownsampledBitmap(bytes, LIGHTBOX_IMAGE_MAX_PX)?.asImageBitmap()
    }
  }

  Surface(
    modifier = Modifier.fillMaxSize(),
    color = Color.Black.copy(alpha = 0.94f),
  ) {
    Column(
      modifier = Modifier
        .fillMaxSize()
        .statusBarsPadding()
        .navigationBarsPadding(),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Text(
          text = alt.ifBlank { if (ko) "이미지 보기" else "Image preview" },
          style = MaterialTheme.typography.titleSmall,
          color = Color.White,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        ImageExportActions(bytes)
        IconButton(onClick = onDismiss) {
          Icon(
            imageVector = Icons.Outlined.Close,
            contentDescription = if (ko) "닫기" else "Close",
            tint = Color.White,
          )
        }
      }
      Box(
        modifier = Modifier
          .fillMaxSize()
          .clipToBounds()
          .pointerInput(Unit) {
            detectTapGestures(
              onDoubleTap = {
                if (scale > 1.05f) {
                  scale = 1f
                  offsetX = 0f
                  offsetY = 0f
                } else {
                  scale = 2.4f
                }
              },
            )
          }
          .pointerInput(Unit) {
            detectTransformGestures { _, pan, zoom, _ ->
              val nextScale = (scale * zoom).coerceIn(1f, 4f)
              scale = nextScale
              if (nextScale <= 1.01f) {
                offsetX = 0f
                offsetY = 0f
              } else {
                offsetX += pan.x
                offsetY += pan.y
              }
            }
          },
        contentAlignment = Alignment.Center,
      ) {
        val bmp = hiResBitmap
        if (bmp == null) {
          CircularProgressIndicator(color = Color.White)
        } else {
          Image(
            bitmap = bmp,
            contentDescription = alt.ifBlank { if (ko) "이미지" else "Image" },
            contentScale = ContentScale.Fit,
            modifier = Modifier
              .fillMaxSize()
              .graphicsLayer(
                scaleX = scale,
                scaleY = scale,
                translationX = offsetX,
                translationY = offsetY,
              ),
          )
        }
      }
    }
  }
}

// ---- 링크 목적지 미리보기 카드 스트립 (무네트워크)

@Composable
internal fun LinkDestinationPreviewStrip(
  items: List<LinkPreviewItem>,
  ports: OpenUiPorts,
  modifier: Modifier = Modifier,
) {
  if (items.isEmpty()) return
  val ko = isAppKorean()
  val uriHandler = LocalUriHandler.current

  Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
    items.forEach { item ->
      when (item) {
        is LinkPreviewItem.Objective -> {
          val title = item.preview?.title?.takeIf { it.isNotBlank() }
            ?: if (ko) "목표 상세 · ${item.objectiveId.take(8)}" else "Objective · ${item.objectiveId.take(8)}"
          val subtitle = item.preview?.subtitle?.takeIf { it.isNotBlank() }
            ?: item.label.takeIf { it != title && !it.startsWith("objective:", ignoreCase = true) }
          val badge = item.preview?.badge?.takeIf { it.isNotBlank() }
          Surface(
            shape = RoundedCornerShape(10.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier
              .fillMaxWidth()
              .clickable(role = Role.Button) { ports.open(item.rawTarget) },
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              Icon(
                imageVector = Icons.Outlined.Flag,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(16.dp),
              )
              Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                val isSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
                  objectiveId = item.objectiveId,
                  explicitMode = item.preview?.executionMode,
                )
                com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
                  title = title,
                  isSwarm = isSwarm,
                  style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                  color = MaterialTheme.colorScheme.onSurface,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  korean = ko,
                )
                if (subtitle != null) {
                  Text(
                    text = subtitle,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                }
              }
              if (badge != null) {
                Surface(
                  shape = RoundedCornerShape(6.dp),
                  color = MaterialTheme.colorScheme.surfaceVariant,
                ) {
                  Text(
                    text = badge,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                  )
                }
              }
              Icon(
                imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(16.dp),
              )
            }
          }
        }

        is LinkPreviewItem.External -> {
          Surface(
            shape = RoundedCornerShape(10.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier
              .fillMaxWidth()
              .clickable(role = Role.Button) { runCatching { uriHandler.openUri(item.url) } },
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              Icon(
                imageVector = siteIconVector(item.icon),
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(16.dp),
              )
              Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text(
                  text = item.label,
                  style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
                  color = MaterialTheme.colorScheme.onSurface,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
                Text(
                  text = item.destination,
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
              Icon(
                imageVector = Icons.AutoMirrored.Outlined.OpenInNew,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(15.dp),
              )
            }
          }
        }
      }
    }
  }
}

private fun siteIconVector(kind: SiteIconKind): ImageVector = when (kind) {
  SiteIconKind.GITHUB -> Icons.Outlined.Code
  SiteIconKind.GOOGLE -> Icons.Outlined.Search
  SiteIconKind.YOUTUBE -> Icons.Outlined.PlayCircleOutline
  SiteIconKind.WIKIPEDIA -> Icons.Outlined.MenuBook
  SiteIconKind.NPM -> Icons.Outlined.Inventory2
  SiteIconKind.STACKOVERFLOW -> Icons.Outlined.QuestionAnswer
  SiteIconKind.GLOBE -> Icons.Outlined.Language
}

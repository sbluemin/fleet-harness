package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.ui.FleetDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.InsertDriveFile
import androidx.compose.material.icons.outlined.ChevronLeft
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.DataObject
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.OpenInBrowser
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentWire
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.openui.MarkdownBody
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal sealed interface SharedFolderUiState {
  data object Loading : SharedFolderUiState
  data class Loaded(val list: SharedFolderList) : SharedFolderUiState
  data class Failed(val message: String) : SharedFolderUiState
}

internal sealed interface ObjectiveViewerTarget {
  data class BriefImage(val image: ObjectiveAttachment) : ObjectiveViewerTarget
  data class Result(val item: ObjectiveResultItem) : ObjectiveViewerTarget
  data class SharedFile(val entry: SharedFolderEntry) : ObjectiveViewerTarget
  data class Video(val video: ObjectiveSealVideo) : ObjectiveViewerTarget
}

@Composable
internal fun DetailSharedFolderSection(
  state: SharedFolderUiState,
  strings: ObjectivesStrings,
  onRetry: () -> Unit,
  onOpenEntry: (SharedFolderEntry) -> Unit,
  showHeader: Boolean = true,
) {
  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    if (showHeader) {
      HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
      Spacer(modifier = Modifier.height(6.dp))
      val trailing = when (state) {
        is SharedFolderUiState.Loaded ->
          if (state.list.entries.isEmpty()) (if (strings.isKorean) "없음" else "None") else state.list.entries.size.toString()
        else -> null
      }
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(top = 6.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        Text(
          text = strings.sectionSharedFolder,
          style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.semantics { heading() },
        )
        if (!trailing.isNullOrBlank()) {
          Text(
            text = trailing,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }

    when (state) {
      SharedFolderUiState.Loading -> {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 12.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
          Text(
            text = strings.sharedFolderLoading,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
      is SharedFolderUiState.Failed -> {
        Surface(
          shape = RoundedCornerShape(12.dp),
          color = MaterialTheme.colorScheme.surfaceVariant,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Icon(
              imageVector = Icons.Outlined.ErrorOutline,
              contentDescription = null,
              tint = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.size(18.dp),
            )
            Text(
              text = state.message,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurface,
              modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onRetry, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
              Text(strings.retry)
            }
          }
        }
      }
      is SharedFolderUiState.Loaded -> {
        if (state.list.entries.isEmpty()) {
          if (!showHeader) Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            Icon(
              imageVector = Icons.Outlined.Folder,
              contentDescription = null,
              tint = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.size(18.dp),
            )
            Text(
              text = strings.sharedFolderEmpty,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        } else {
          if (state.list.truncated) {
            Text(
              text = strings.sharedFolderTruncated,
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          val groups = remember(state.list.entries) {
            ObjectiveFilesContract.groupSharedFolderEntries(state.list.entries)
          }
          groups.forEachIndexed { groupIdx, group ->
            if (groupIdx > 0) {
              Spacer(modifier = Modifier.height(6.dp))
            }
            Text(
              text = strings.sharedGroupLabel(group.id),
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(top = 2.dp),
            )
            group.entries.forEachIndexed { index, entry ->
              if (index > 0) {
                HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
              }
              SharedFolderEntryRow(
                entry = entry,
                groupId = group.id,
                strings = strings,
                onClick = { onOpenEntry(entry) },
              )
            }
          }
        }
      }
    }
  }
}

@Composable
private fun SharedFolderEntryRow(
  entry: SharedFolderEntry,
  groupId: SharedFolderGroupId,
  strings: ObjectivesStrings,
  onClick: () -> Unit,
) {
  val icon: ImageVector = when (groupId) {
    SharedFolderGroupId.IMAGE -> Icons.Outlined.Image
    SharedFolderGroupId.DOC -> Icons.Outlined.Description
    SharedFolderGroupId.DATA -> Icons.Outlined.DataObject
    SharedFolderGroupId.CODE -> Icons.Outlined.Code
    SharedFolderGroupId.LOG -> Icons.Outlined.Description
    SharedFolderGroupId.OTHER -> Icons.AutoMirrored.Outlined.InsertDriveFile
  }
  val subtitle = listOfNotNull(
    entry.parentDir,
    strings.formatBytes(entry.bytes),
    strings.sharedNoPreview.takeIf { !ObjectiveFilesContract.isPreviewable(entry) },
  ).joinToString(strings.affiliationSeparator)

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(10.dp))
      .clickable(
        role = Role.Button,
        onClickLabel = strings.fileViewerOpenAria(entry.fileName),
        onClick = onClick,
      )
      .padding(vertical = 10.dp)
      .semantics(mergeDescendants = true) {},
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Box(
      modifier = Modifier
        .size(40.dp)
        .clip(RoundedCornerShape(10.dp))
        .background(MaterialTheme.colorScheme.surfaceVariant),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        imageVector = icon,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.size(18.dp),
      )
    }
    Spacer(modifier = Modifier.width(12.dp))
    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Text(
        text = entry.fileName,
        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
        color = MaterialTheme.colorScheme.onBackground,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
      if (subtitle.isNotBlank()) {
        Text(
          text = subtitle,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    Spacer(modifier = Modifier.width(8.dp))
    Icon(
      imageVector = Icons.Outlined.ChevronRight,
      contentDescription = null,
      tint = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.size(18.dp),
    )
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ObjectiveFileViewerDialog(
  objectiveId: String,
  target: ObjectiveViewerTarget,
  targets: List<ObjectiveViewerTarget>,
  transport: ObjectiveFileTransport?,
  strings: ObjectivesStrings,
  onDismiss: () -> Unit,
) {
  // Freeze the displayed order for this visit. Changing pages disposes the previous fetch and zoom state.
  val pages = remember(objectiveId, target) { targets.takeIf { target in it } ?: listOf(target) }
  var index by remember(objectiveId, target) { mutableIntStateOf(pages.indexOf(target)) }
  FleetDialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
      // The dialog has no Surface, so the strip would be black on the dark background.
      if (pages.size > 1) CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onBackground) {
        Row(
          Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.Center,
        ) {
          IconButton(enabled = index > 0, onClick = { index = (index - 1).coerceAtLeast(0) }) {
            Icon(Icons.Outlined.ChevronLeft, if (strings.isKorean) "이전 파일" else "Previous file")
          }
          Text("${index + 1} / ${pages.size}", style = MaterialTheme.typography.labelLarge)
          IconButton(enabled = index < pages.lastIndex, onClick = { index = (index + 1).coerceAtMost(pages.lastIndex) }) {
            Icon(Icons.Outlined.ChevronRight, if (strings.isKorean) "다음 파일" else "Next file")
          }
        }
      }
      key(index) { ObjectiveViewerPage(objectiveId, pages[index], transport, strings, onDismiss) }
    }
  }
}

@Composable
private fun ObjectiveViewerPage(
  objectiveId: String,
  target: ObjectiveViewerTarget,
  transport: ObjectiveFileTransport?,
  strings: ObjectivesStrings,
  onDismiss: () -> Unit,
) {
  if (target is ObjectiveViewerTarget.Video) {
    ObjectiveVideoViewer(objectiveId, target.video, transport, strings, onDismiss)
    return
  }
  val context = LocalContext.current
  val scope = rememberCoroutineScope()

  val title = when (target) {
    is ObjectiveViewerTarget.Video -> return
    is ObjectiveViewerTarget.Result -> when (val item = target.item) {
      is ObjectiveResultItem.Evidence -> item.label ?: item.name
      is ObjectiveResultItem.PullRequest -> item.label ?: item.observationTitle ?: "${item.owner}/${item.repo} #${item.number}"
      is ObjectiveResultItem.Artifact -> item.label ?: strings.resultUntitledArtifact
    }
    is ObjectiveViewerTarget.BriefImage -> "#${target.image.number} · ${target.image.name}"
    is ObjectiveViewerTarget.SharedFile -> target.entry.fileName
  }
  val subtitle = when (target) {
    is ObjectiveViewerTarget.Video -> return
    is ObjectiveViewerTarget.Result -> when (val item = target.item) {
      is ObjectiveResultItem.Evidence -> listOfNotNull(
        item.name.takeIf { item.label != null },
        strings.formatBytes(item.bytes),
        if (item.width != null && item.height != null) "${item.width}×${item.height}" else null,
      ).joinToString(strings.affiliationSeparator)
      is ObjectiveResultItem.PullRequest -> "${item.owner}/${item.repo} #${item.number}${strings.affiliationSeparator}${strings.prStateLabel(item.observationState)}"
      is ObjectiveResultItem.Artifact -> "Artifact"
    }
    is ObjectiveViewerTarget.BriefImage -> strings.sectionOverview
    is ObjectiveViewerTarget.SharedFile -> listOfNotNull(
      target.entry.path.takeIf { it != target.entry.fileName },
      strings.formatBytes(target.entry.bytes),
    ).joinToString(strings.affiliationSeparator)
  }

  val isImageViewer = when (target) {
    is ObjectiveViewerTarget.Video -> return
    is ObjectiveViewerTarget.Result -> target.item is ObjectiveResultItem.Evidence && target.item.isImage
    is ObjectiveViewerTarget.BriefImage -> true
    is ObjectiveViewerTarget.SharedFile ->
      ObjectiveFilesContract.isPreviewable(target.entry) && target.entry.kind == SharedFolderKind.IMAGE
  }

  var reloadTick by remember(objectiveId, target) { mutableIntStateOf(0) }
  var shareError by remember(objectiveId, target) { mutableStateOf<String?>(null) }
  var isSharing by remember(objectiveId, target) { mutableStateOf(false) }

  when (target) {
    is ObjectiveViewerTarget.Video -> Unit
    is ObjectiveViewerTarget.BriefImage -> {
      val image = target.image
      RemoteImageViewerScaffold(
        title = title, subtitle = subtitle, fileName = image.name, mimeType = image.type,
        route = ObjectiveFileRoute.BriefImage(objectiveId, image.id), transport = transport,
        reloadTick = reloadTick, strings = strings, onRetry = { reloadTick++ },
        onShare = { bytes ->
          if (!isSharing) {
            isSharing = true
            shareError = null
            scope.launch {
              if (!shareExportFile(context, image.name, image.type, bytes)) shareError = strings.fileViewerShareFailed
              isSharing = false
            }
          }
        },
        shareError = shareError, onDismiss = onDismiss,
      )
    }
    is ObjectiveViewerTarget.Result -> when (val item = target.item) {
      is ObjectiveResultItem.PullRequest -> {
        ExternalResultViewerScaffold(
          title = title,
          subtitle = subtitle,
          note = item.note,
          notice = null,
          rawUrl = item.url,
          pairedOrigin = transport?.consoleOrigin,
          openLabel = strings.fileViewerOpenPr,
          strings = strings,
          onDismiss = onDismiss,
        )
      }
      is ObjectiveResultItem.Artifact -> {
        ExternalResultViewerScaffold(
          title = title,
          subtitle = subtitle,
          note = item.note,
          notice = strings.fileViewerArtifactNotice,
          rawUrl = item.url,
          pairedOrigin = transport?.consoleOrigin,
          openLabel = strings.fileViewerOpenLink,
          strings = strings,
          onDismiss = onDismiss,
        )
      }
      is ObjectiveResultItem.Evidence -> {
        if (isImageViewer) {
          RemoteImageViewerScaffold(
            title = title,
            subtitle = subtitle,
            fileName = item.name,
            mimeType = item.mediaType,
            route = ObjectiveFileRoute.ResultFile(objectiveId, item.id, item.evidenceId),
            transport = transport,
            reloadTick = reloadTick,
            strings = strings,
            onRetry = { reloadTick += 1 },
            onShare = { bytes ->
              if (!isSharing) {
                isSharing = true
                shareError = null
                scope.launch {
                  val ok = shareExportFile(context, item.name, item.mediaType, bytes)
                  if (!ok) shareError = strings.fileViewerShareFailed
                  isSharing = false
                }
              }
            },
            shareError = shareError,
            onDismiss = onDismiss,
          )
        } else {
          RemoteTextViewerScaffold(
            title = title,
            subtitle = subtitle,
            fileName = item.name,
            plainOnly = false,
            mode = TextFetchMode.Evidence(ObjectiveFileRoute.ResultFile(objectiveId, item.id, item.evidenceId)),
            transport = transport,
            reloadTick = reloadTick,
            strings = strings,
            onReload = { reloadTick += 1 },
            onDismiss = onDismiss,
          )
        }
      }
    }
    is ObjectiveViewerTarget.SharedFile -> {
      val entry = target.entry
      if (!ObjectiveFilesContract.isPreviewable(entry)) {
        NonPreviewableSharedFileScaffold(
          title = title,
          subtitle = subtitle,
          entry = entry,
          objectiveId = objectiveId,
          transport = transport,
          strings = strings,
          onDismiss = onDismiss,
        )
      } else if (entry.kind == SharedFolderKind.IMAGE) {
        RemoteImageViewerScaffold(
          title = title,
          subtitle = subtitle,
          fileName = entry.fileName,
          mimeType = guessImageMimeType(entry.fileName),
          route = ObjectiveFileRoute.SharedFile(objectiveId, entry.path, download = false),
          transport = transport,
          reloadTick = reloadTick,
          strings = strings,
          onRetry = { reloadTick += 1 },
          onShare = { bytes ->
            if (!isSharing) {
              isSharing = true
              shareError = null
              scope.launch {
                val ok = shareExportFile(context, entry.fileName, guessImageMimeType(entry.fileName), bytes)
                if (!ok) shareError = strings.fileViewerShareFailed
                isSharing = false
              }
            }
          },
          shareError = shareError,
          onDismiss = onDismiss,
        )
      } else {
        val plainOnly = !entry.fileName.endsWith(".md", ignoreCase = true) &&
          !entry.fileName.endsWith(".markdown", ignoreCase = true) &&
          !entry.fileName.endsWith(".json", ignoreCase = true)
        RemoteTextViewerScaffold(
          title = title,
          subtitle = subtitle,
          fileName = entry.fileName,
          plainOnly = plainOnly,
          mode = TextFetchMode.Shared(objectiveId, entry),
          transport = transport,
          reloadTick = reloadTick,
          strings = strings,
          onReload = { reloadTick += 1 },
          onDismiss = onDismiss,
        )
      }
    }
  }
}

private sealed interface TextFetchMode {
  data class Evidence(val route: ObjectiveFileRoute.ResultFile) : TextFetchMode
  data class Shared(val objectiveId: String, val entry: SharedFolderEntry) : TextFetchMode
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ExternalResultViewerScaffold(
  title: String,
  subtitle: String,
  note: String?,
  notice: String?,
  rawUrl: String,
  pairedOrigin: String?,
  openLabel: String,
  strings: ObjectivesStrings,
  onDismiss: () -> Unit,
) {
  val context = LocalContext.current
  val safeUrl = remember(rawUrl, pairedOrigin) {
    ObjectiveFilesContract.safeExternalResultUrl(rawUrl, pairedOrigin)
  }
  var openError by remember(rawUrl) { mutableStateOf<String?>(null) }

  Scaffold(
    containerColor = MaterialTheme.colorScheme.background,
    topBar = {
      TopAppBar(
        colors = TopAppBarDefaults.topAppBarColors(
          containerColor = MaterialTheme.colorScheme.background,
          titleContentColor = MaterialTheme.colorScheme.onBackground,
        ),
        title = {
          Column {
            Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle.isNotBlank()) {
              Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
          }
        },
        actions = {
          IconButton(onClick = onDismiss) {
            Icon(Icons.Outlined.Close, contentDescription = strings.fileViewerCloseAria)
          }
        },
      )
    },
  ) { padding ->
    Column(
      modifier = Modifier
        .fillMaxSize()
        .padding(padding)
        .verticalScroll(rememberScrollState())
        .padding(horizontal = 20.dp, vertical = 16.dp),
      verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
      if (!note.isNullOrBlank()) {
        Text(
          text = note,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onBackground,
        )
      }
      if (!notice.isNullOrBlank()) {
        Surface(
          shape = RoundedCornerShape(12.dp),
          color = MaterialTheme.colorScheme.surfaceVariant,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Text(
            text = notice,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(14.dp),
          )
        }
      }
      Surface(
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
        modifier = Modifier.fillMaxWidth(),
      ) {
        SelectionContainer {
          Text(
            text = safeUrl ?: rawUrl,
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(12.dp),
          )
        }
      }
      if (safeUrl == null) {
        Text(
          text = strings.fileViewerUnsafeLink,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
        )
      } else {
        Button(
          onClick = {
            openError = null
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(safeUrl)).apply {
              addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val opened = runCatching { context.startActivity(intent) }.isSuccess
            if (!opened) openError = strings.fileViewerBrowserUnavailable
          },
          shape = RoundedCornerShape(12.dp),
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp),
        ) {
          Icon(Icons.Outlined.OpenInBrowser, contentDescription = null, modifier = Modifier.size(18.dp))
          Spacer(modifier = Modifier.width(8.dp))
          Text(openLabel)
        }
      }
      if (openError != null) {
        Text(
          text = openError!!,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
        )
      }
    }
  }
}

@Composable
private fun RemoteImageViewerScaffold(
  title: String,
  subtitle: String,
  fileName: String,
  mimeType: String,
  route: ObjectiveFileRoute,
  transport: ObjectiveFileTransport?,
  reloadTick: Int,
  strings: ObjectivesStrings,
  onRetry: () -> Unit,
  onShare: (ByteArray) -> Unit,
  shareError: String?,
  onDismiss: () -> Unit,
) {
  var isLoading by remember(route, transport?.sessionKey, reloadTick) { mutableStateOf(true) }
  var rawBytes by remember(route, transport?.sessionKey, reloadTick) { mutableStateOf<ByteArray?>(null) }
  var bitmap by remember(route, transport?.sessionKey, reloadTick) { mutableStateOf<ImageBitmap?>(null) }
  var errorMessage by remember(route, transport?.sessionKey, reloadTick) { mutableStateOf<String?>(null) }
  var scale by remember(route, reloadTick) { mutableFloatStateOf(1f) }
  var offset by remember(route, reloadTick) { mutableStateOf(Offset.Zero) }

  LaunchedEffect(route, transport, reloadTick) {
    isLoading = true
    rawBytes = null
    bitmap = null
    errorMessage = null
    if (transport == null || !transport.isValid) {
      isLoading = false
      errorMessage = strings.blockedSessionBody
      return@LaunchedEffect
    }
    try {
      val response = transport.objectiveFileRead(route)
      if (response.status !in 200..299) {
        val code = ObjectiveFilesContract.parseServerErrorCode(response.body)
        errorMessage = strings.describeFileLoadError(code, response.status)
      } else if (response.body.isEmpty() || AttachmentWire.sniffImageFormat(response.body) == null) {
        errorMessage = strings.fileViewerInvalidImage
      } else {
        val decoded = withContext(Dispatchers.Default) {
          AttachmentWire.decodeDownsampledBitmap(response.body, AttachmentWire.LIGHTBOX_MAX_PIXEL_SIZE)?.asImageBitmap()
        }
        if (decoded == null) {
          errorMessage = strings.fileViewerInvalidImage
        } else {
          rawBytes = response.body
          bitmap = decoded
        }
      }
    } catch (e: CancellationException) {
      throw e
    } catch (e: FleetException) {
      errorMessage = strings.describeError(e)
    } catch (_: Throwable) {
      errorMessage = strings.describeFileLoadError(null, null)
    } finally {
      isLoading = false
    }
  }

  Box(
    modifier = Modifier
      .fillMaxSize()
      .background(Color.Black),
  ) {
    when {
      isLoading -> {
        Column(
          modifier = Modifier.align(Alignment.Center),
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          CircularProgressIndicator(color = Color.White)
          Text(
            text = strings.fileViewerLoading,
            style = MaterialTheme.typography.bodySmall,
            color = Color.White.copy(alpha = 0.85f),
          )
        }
      }
      bitmap != null -> {
        Image(
          bitmap = bitmap!!,
          contentDescription = title,
          contentScale = ContentScale.Fit,
          modifier = Modifier
            .fillMaxSize()
            .pointerInput(route) {
              detectTransformGestures { _, pan, zoom, _ ->
                val updatedScale = (scale * zoom).coerceIn(1f, 4f)
                scale = updatedScale
                offset = if (updatedScale > 1.01f) offset + pan else Offset.Zero
              }
            }
            .pointerInput(route) {
              detectTapGestures(
                onDoubleTap = {
                  if (scale > 1.1f) {
                    scale = 1f
                    offset = Offset.Zero
                  } else {
                    scale = 2.5f
                  }
                },
              )
            }
            .graphicsLayer {
              scaleX = scale
              scaleY = scale
              translationX = offset.x
              translationY = offset.y
            },
        )
      }
      else -> {
        Column(
          modifier = Modifier
            .align(Alignment.Center)
            .padding(24.dp),
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Icon(
            imageVector = Icons.Outlined.ErrorOutline,
            contentDescription = null,
            tint = Color.White.copy(alpha = 0.8f),
            modifier = Modifier.size(32.dp),
          )
          Text(
            text = errorMessage ?: strings.fileViewerInvalidImage,
            style = MaterialTheme.typography.bodyMedium,
            color = Color.White.copy(alpha = 0.9f),
          )
          OutlinedButton(onClick = onRetry) {
            Text(strings.retry, color = Color.White)
          }
        }
      }
    }

    Row(
      modifier = Modifier
        .fillMaxWidth()
        .background(Color.Black.copy(alpha = 0.65f))
        .padding(horizontal = 16.dp, vertical = 12.dp)
        .align(Alignment.TopCenter),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Column(modifier = Modifier.weight(1f)) {
        Text(
          text = title,
          style = MaterialTheme.typography.titleSmall,
          color = Color.White,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        if (subtitle.isNotBlank()) {
          Text(
            text = subtitle,
            style = MaterialTheme.typography.bodySmall,
            color = Color.White.copy(alpha = 0.72f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      if (rawBytes != null) {
        IconButton(onClick = { onShare(rawBytes!!) }) {
          Icon(Icons.Outlined.Share, contentDescription = strings.fileViewerShare, tint = Color.White)
        }
      }
      IconButton(onClick = onDismiss) {
        Icon(Icons.Outlined.Close, contentDescription = strings.fileViewerCloseAria, tint = Color.White)
      }
    }

    if (shareError != null) {
      Surface(
        color = MaterialTheme.colorScheme.errorContainer,
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier
          .align(Alignment.BottomCenter)
          .padding(16.dp),
      ) {
        Text(
          text = shareError,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onErrorContainer,
          modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
        )
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RemoteTextViewerScaffold(
  title: String,
  subtitle: String,
  fileName: String,
  plainOnly: Boolean,
  mode: TextFetchMode,
  transport: ObjectiveFileTransport?,
  reloadTick: Int,
  strings: ObjectivesStrings,
  onReload: () -> Unit,
  onDismiss: () -> Unit,
) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  var isLoading by remember(mode, transport?.sessionKey, reloadTick) { mutableStateOf(true) }
  var isLoadingMore by remember(mode, transport?.sessionKey, reloadTick) { mutableStateOf(false) }
  var textContent by remember(mode, transport?.sessionKey, reloadTick) { mutableStateOf<String?>(null) }
  var rawAccumulator by remember(mode, transport?.sessionKey, reloadTick) { mutableStateOf(ByteArray(0)) }
  var nextOffset by remember(mode, transport?.sessionKey, reloadTick) { mutableStateOf<Long?>(null) }
  var totalSize by remember(mode, transport?.sessionKey, reloadTick) { mutableStateOf<Long?>(null) }
  var chunkVersion by remember(mode, transport?.sessionKey, reloadTick) { mutableStateOf<String?>(null) }
  var errorMessage by remember(mode, transport?.sessionKey, reloadTick) { mutableStateOf<String?>(null) }
  var fileChanged by remember(mode, transport?.sessionKey, reloadTick) { mutableStateOf(false) }
  var copied by remember(mode, reloadTick) { mutableStateOf(false) }
  var shareError by remember(mode, reloadTick) { mutableStateOf<String?>(null) }

  LaunchedEffect(mode, transport, reloadTick) {
    isLoading = true
    isLoadingMore = false
    textContent = null
    rawAccumulator = ByteArray(0)
    nextOffset = null
    totalSize = null
    chunkVersion = null
    errorMessage = null
    fileChanged = false

    if (transport == null || !transport.isValid) {
      isLoading = false
      errorMessage = strings.blockedSessionBody
      return@LaunchedEffect
    }

    suspend fun loadChunkAtZero(objectiveId: String, relativePath: String) {
      val chunkResp = transport.objectiveFileRead(ObjectiveFileRoute.SharedChunk(objectiveId, relativePath, 0L, null))
      if (chunkResp.status !in 200..299) {
        val code = ObjectiveFilesContract.parseServerErrorCode(chunkResp.body)
        fileChanged = chunkResp.status == 409 || code == "shared_file_changed"
        errorMessage = strings.describeFileLoadError(code, chunkResp.status)
        return
      }
      val parsed = withContext(Dispatchers.Default) {
        ObjectiveFilesContract.parseSharedChunk(chunkResp.body)
      }
      rawAccumulator = parsed.data
      textContent = withContext(Dispatchers.Default) { parsed.data.decodeToString(throwOnInvalidSequence = false) }
      nextOffset = parsed.next
      totalSize = parsed.size
      chunkVersion = parsed.version
    }

    try {
      when (mode) {
        is TextFetchMode.Evidence -> {
          val resp = transport.objectiveFileRead(mode.route)
          if (resp.status !in 200..299) {
            val code = ObjectiveFilesContract.parseServerErrorCode(resp.body)
            errorMessage = strings.describeFileLoadError(code, resp.status)
          } else {
            rawAccumulator = resp.body
            textContent = withContext(Dispatchers.Default) { resp.body.decodeToString(throwOnInvalidSequence = false) }
          }
        }
        is TextFetchMode.Shared -> {
          if (mode.entry.bytes > ObjectiveFilesContract.SHARED_CHUNK_THRESHOLD_BYTES) {
            loadChunkAtZero(mode.objectiveId, mode.entry.path)
          } else {
            val resp = transport.objectiveFileRead(
              ObjectiveFileRoute.SharedFile(mode.objectiveId, mode.entry.path, download = false),
            )
            if (resp.status == 413) {
              loadChunkAtZero(mode.objectiveId, mode.entry.path)
            } else if (resp.status !in 200..299) {
              val code = ObjectiveFilesContract.parseServerErrorCode(resp.body)
              errorMessage = strings.describeFileLoadError(code, resp.status)
            } else {
              rawAccumulator = resp.body
              textContent = withContext(Dispatchers.Default) { resp.body.decodeToString(throwOnInvalidSequence = false) }
            }
          }
        }
      }
    } catch (e: CancellationException) {
      throw e
    } catch (e: FleetException) {
      errorMessage = strings.describeError(e)
    } catch (_: Throwable) {
      errorMessage = strings.describeFileLoadError(null, null)
    } finally {
      isLoading = false
    }
  }

  fun loadMore() {
    val shared = mode as? TextFetchMode.Shared ?: return
    val offset = nextOffset ?: return
    if (isLoadingMore || transport == null || !transport.isValid) return
    isLoadingMore = true
    errorMessage = null
    fileChanged = false
    scope.launch {
      try {
        val resp = transport.objectiveFileRead(
          ObjectiveFileRoute.SharedChunk(shared.objectiveId, shared.entry.path, offset, chunkVersion),
        )
        if (resp.status !in 200..299) {
          val code = ObjectiveFilesContract.parseServerErrorCode(resp.body)
          fileChanged = resp.status == 409 || code == "shared_file_changed"
          errorMessage = strings.describeFileLoadError(code, resp.status)
        } else {
          val parsed = withContext(Dispatchers.Default) {
            ObjectiveFilesContract.parseSharedChunk(resp.body)
          }
          val combined = withContext(Dispatchers.Default) {
            val out = ByteArrayOutputStream(rawAccumulator.size + parsed.data.size)
            out.write(rawAccumulator)
            out.write(parsed.data)
            out.toByteArray()
          }
          rawAccumulator = combined
          textContent = withContext(Dispatchers.Default) { combined.decodeToString(throwOnInvalidSequence = false) }
          nextOffset = parsed.next
          totalSize = parsed.size
          chunkVersion = parsed.version
        }
      } catch (e: CancellationException) {
        throw e
      } catch (e: FleetException) {
        errorMessage = strings.describeError(e)
      } catch (_: Throwable) {
        errorMessage = strings.describeFileLoadError(null, null)
      } finally {
        isLoadingMore = false
      }
    }
  }

  val renderMode = remember(fileName, plainOnly) {
    ObjectiveFilesContract.textRenderMode(fileName, plainOnly = plainOnly)
  }

  Scaffold(
    containerColor = MaterialTheme.colorScheme.background,
    topBar = {
      TopAppBar(
        colors = TopAppBarDefaults.topAppBarColors(
          containerColor = MaterialTheme.colorScheme.background,
          titleContentColor = MaterialTheme.colorScheme.onBackground,
        ),
        title = {
          Column {
            Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle.isNotBlank()) {
              Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
          }
        },
        actions = {
          if (textContent != null) {
            IconButton(
              onClick = {
                val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                cm?.setPrimaryClip(ClipData.newPlainText(fileName, textContent))
                copied = true
                scope.launch {
                  delay(1200)
                  copied = false
                }
              },
            ) {
              Icon(
                Icons.Outlined.ContentCopy,
                contentDescription = if (copied) strings.fileViewerCopied else strings.fileViewerCopy,
              )
            }
            IconButton(
              onClick = {
                shareError = null
                scope.launch {
                  val bytes = if (rawAccumulator.isNotEmpty()) {
                    rawAccumulator
                  } else {
                    textContent.orEmpty().toByteArray(Charsets.UTF_8)
                  }
                  val ok = shareExportFile(context, fileName, "text/plain", bytes)
                  if (!ok) shareError = strings.fileViewerShareFailed
                }
              },
            ) {
              Icon(Icons.Outlined.Share, contentDescription = strings.fileViewerShare)
            }
          }
          IconButton(onClick = onDismiss) {
            Icon(Icons.Outlined.Close, contentDescription = strings.fileViewerCloseAria)
          }
        },
      )
    },
  ) { padding ->
    when {
      isLoading -> {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .padding(padding),
          contentAlignment = Alignment.Center,
        ) {
          Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            CircularProgressIndicator()
            Text(strings.fileViewerLoading, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }
      }
      textContent == null -> {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .padding(padding)
            .padding(24.dp),
          contentAlignment = Alignment.Center,
        ) {
          Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Icon(Icons.Outlined.ErrorOutline, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(30.dp))
            Text(errorMessage ?: strings.describeFileLoadError(null, null), style = MaterialTheme.typography.bodyMedium)
            OutlinedButton(onClick = onReload) {
              Text(if (fileChanged) strings.fileViewerReload else strings.retry)
            }
          }
        }
      }
      else -> {
        Column(
          modifier = Modifier
            .fillMaxSize()
            .padding(padding),
        ) {
          if (copied || shareError != null || errorMessage != null || nextOffset != null) {
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f))
                .padding(horizontal = 16.dp, vertical = 8.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              val statusText = when {
                errorMessage != null -> errorMessage!!
                shareError != null -> shareError!!
                copied -> strings.fileViewerCopied
                nextOffset != null && totalSize != null ->
                  strings.fileViewerLoadedBytesLabel(rawAccumulator.size.toLong(), totalSize!!)
                else -> ""
              }
              Text(
                text = statusText,
                style = MaterialTheme.typography.labelSmall,
                color = if (errorMessage != null || shareError != null) MaterialTheme.colorScheme.error
                else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f),
              )
              if (fileChanged) {
                TextButton(onClick = onReload, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp)) {
                  Icon(Icons.Outlined.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                  Spacer(modifier = Modifier.width(4.dp))
                  Text(strings.fileViewerReload)
                }
              } else if (nextOffset != null) {
                OutlinedButton(
                  onClick = ::loadMore,
                  enabled = !isLoadingMore,
                  contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                  shape = RoundedCornerShape(10.dp),
                ) {
                  Text(if (isLoadingMore) strings.fileViewerLoading else strings.fileViewerLoadMore)
                }
              }
            }
          }

          if (renderMode != ObjectiveTextRenderMode.MARKDOWN && rawAccumulator.size > ObjectiveFilesContract.LAZY_TEXT_BYTES) {
            LargeTextContent(textContent!!, Modifier.weight(1f).fillMaxWidth())
          } else Column(
            modifier = Modifier
              .weight(1f)
              .fillMaxWidth()
              .verticalScroll(rememberScrollState())
              .padding(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
          ) {
            when (renderMode) {
              ObjectiveTextRenderMode.MARKDOWN -> {
                SelectionContainer {
                  MarkdownBody(
                    text = textContent!!,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onBackground,
                    modifier = Modifier.fillMaxWidth(),
                  )
                }
              }
              ObjectiveTextRenderMode.JSON -> {
                SelectionContainer {
                  MarkdownBody(
                    text = fencedJsonBlock(textContent!!),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onBackground,
                    modifier = Modifier.fillMaxWidth(),
                  )
                }
              }
              ObjectiveTextRenderMode.PLAIN -> {
                SelectionContainer {
                  Box(
                    modifier = Modifier
                      .fillMaxWidth()
                      .horizontalScroll(rememberScrollState()),
                  ) {
                    Text(
                      text = textContent!!,
                      style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                      color = MaterialTheme.colorScheme.onBackground,
                    )
                  }
                }
              }
            }

            if (nextOffset != null) {
              OutlinedButton(
                onClick = ::loadMore,
                enabled = !isLoadingMore,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier
                  .fillMaxWidth()
                  .heightIn(min = 48.dp),
              ) {
                Text(if (isLoadingMore) strings.fileViewerLoading else strings.fileViewerLoadMore)
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun LargeTextContent(text: String, modifier: Modifier) {
  var chunks by remember { mutableStateOf(emptyList<String>()) }
  LaunchedEffect(text) {
    chunks = withContext(Dispatchers.Default) { ObjectiveFilesContract.textChunks(text) }
  }
  LazyColumn(modifier = modifier, contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp)) {
    items(chunks) { chunk ->
      SelectionContainer {
        Text(
          chunk.removeSuffix("\n").removeSuffix("\r"),
          Modifier.fillMaxWidth(),
          style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
        )
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NonPreviewableSharedFileScaffold(
  title: String,
  subtitle: String,
  entry: SharedFolderEntry,
  objectiveId: String,
  transport: ObjectiveFileTransport?,
  strings: ObjectivesStrings,
  onDismiss: () -> Unit,
) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  var isDownloading by remember(objectiveId, entry.path) { mutableStateOf(false) }
  var errorMessage by remember(objectiveId, entry.path) { mutableStateOf<String?>(null) }

  Scaffold(
    containerColor = MaterialTheme.colorScheme.background,
    topBar = {
      TopAppBar(
        colors = TopAppBarDefaults.topAppBarColors(
          containerColor = MaterialTheme.colorScheme.background,
          titleContentColor = MaterialTheme.colorScheme.onBackground,
        ),
        title = {
          Column {
            Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle.isNotBlank()) {
              Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
          }
        },
        actions = {
          IconButton(onClick = onDismiss) {
            Icon(Icons.Outlined.Close, contentDescription = strings.fileViewerCloseAria)
          }
        },
      )
    },
  ) { padding ->
    Column(
      modifier = Modifier
        .fillMaxSize()
        .padding(padding)
        .padding(24.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.Center,
    ) {
      Icon(
        imageVector = Icons.AutoMirrored.Outlined.InsertDriveFile,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.size(44.dp),
      )
      Spacer(modifier = Modifier.height(12.dp))
      Text(
        text = strings.sharedNoPreview,
        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onBackground,
      )
      Spacer(modifier = Modifier.height(6.dp))
      Text(
        text = strings.sharedNoPreviewDetail,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Spacer(modifier = Modifier.height(18.dp))
      Button(
        enabled = !isDownloading && transport != null && transport.isValid,
        onClick = {
          if (transport == null || !transport.isValid) {
            errorMessage = strings.blockedSessionBody
            return@Button
          }
          if (entry.bytes > ObjectiveFilesContract.MAX_FILE_BYTES) {
            errorMessage = strings.fileViewerTooLarge
            return@Button
          }
          isDownloading = true
          errorMessage = null
          scope.launch {
            try {
              val resp = transport.objectiveFileRead(
                ObjectiveFileRoute.SharedFile(objectiveId, entry.path, download = true),
              )
              if (resp.status !in 200..299) {
                val code = ObjectiveFilesContract.parseServerErrorCode(resp.body)
                errorMessage = strings.describeFileLoadError(code, resp.status)
              } else {
                val ok = shareExportFile(context, entry.fileName, "application/octet-stream", resp.body)
                if (!ok) errorMessage = strings.fileViewerShareFailed
              }
            } catch (e: CancellationException) {
              throw e
            } catch (e: FleetException) {
              errorMessage = strings.describeError(e)
            } catch (_: Throwable) {
              errorMessage = strings.describeFileLoadError(null, null)
            } finally {
              isDownloading = false
            }
          }
        },
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.heightIn(min = 48.dp),
      ) {
        Icon(Icons.Outlined.Download, contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(modifier = Modifier.width(8.dp))
        Text(if (isDownloading) strings.fileViewerDownloading else strings.fileViewerDownload)
      }
      if (errorMessage != null) {
        Spacer(modifier = Modifier.height(12.dp))
        Text(
          text = errorMessage!!,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
        )
      }
    }
  }
}

private fun fencedJsonBlock(text: String): String {
  var longest = 2
  var run = 0
  for (ch in text) {
    if (ch == '`') {
      run += 1
      if (run > longest) longest = run
    } else {
      run = 0
    }
  }
  val fence = "`".repeat(longest + 1)
  return "$fence" + "json\n$text\n$fence"
}

private fun guessImageMimeType(fileName: String): String = when (fileName.substringAfterLast('.', "").lowercase()) {
  "png" -> "image/png"
  "jpg", "jpeg" -> "image/jpeg"
  "webp" -> "image/webp"
  "gif" -> "image/gif"
  else -> "image/*"
}

private suspend fun shareExportFile(
  context: Context,
  fileName: String,
  mimeType: String,
  bytes: ByteArray,
): Boolean = try {
  shareExportFile(context, fileName, mimeType) { it.writeBytes(bytes) }
} catch (_: IOException) {
  false
}

/** [write] fills the export file; what it throws reaches the caller. False when no app could take the file. */
internal suspend fun shareExportFile(
  context: Context,
  fileName: String,
  mimeType: String,
  write: suspend (File) -> Unit,
): Boolean {
  val uri = withContext(Dispatchers.IO) {
    val exportDir = File(context.cacheDir, "exports").apply { mkdirs() }
    // Keep export cache bounded by removing files older than 30 minutes.
    val cutoff = System.currentTimeMillis() - 30L * 60L * 1000L
    exportDir.listFiles()?.forEach { existing ->
      if (existing.lastModified() < cutoff) existing.delete()
    }
    val safeName = ObjectiveFilesContract.sanitizeExportFileName(fileName)
    val file = File(exportDir, safeName)
    try {
      write(file)
    } catch (e: Throwable) {
      // A partial video could be what filled the storage.
      file.delete()
      throw e
    }
    FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
  }
  val shareIntent = Intent(Intent.ACTION_SEND).apply {
    type = mimeType
    putExtra(Intent.EXTRA_STREAM, uri)
    putExtra(Intent.EXTRA_TITLE, fileName)
    clipData = ClipData.newUri(context.contentResolver, fileName, uri)
    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
  }
  val chooser = Intent.createChooser(shareIntent, fileName).apply {
    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
  }
  return runCatching { context.startActivity(chooser) }.isSuccess
}

package com.dotobokuri.fleet.nativeapp.archivesearch

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Menu
import androidx.compose.material.icons.rounded.Restore
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Archive Screen (mirrors `mobile-archive-screen.tsx`).
 *
 * - Displays all archived objectives (including incomplete archived objectives).
 * - Mobile provides ONLY restore (permanent deletion is desktop-only, noted in footer copy).
 * - Distinguishes Loading / Empty / Error (with Retry) / Blocked / Ready states.
 * - Uses the shared single restore lock from [sharedState].
 * - Hardware back and top bar back return to [returnTarget] (or [SearchReturnTarget.HOME]).
 * - In split mode (`embedded = true`), shows menu leading icon instead of back and preserves left pane.
 */
@Composable
internal fun ArchiveScreen(
  policy: ArchiveRetention?,
  onRestoreBatch: (List<ArchivedRecordItem>, Long) -> Unit,
  onOpenObjective: (String, String) -> Unit,
  sharedState: ArchiveSearchSharedState,
  callbacks: ArchiveSearchNavigationCallbacks,
  onRestoreArchived: (ArchivedRecordItem) -> Unit,
  onRetryArchive: () -> Unit,
  onUndoArchive: (ArchiveUndoReceipt) -> Unit,
  onOpenDrawerMenu: (() -> Unit)? = null,
  returnTarget: SearchReturnTarget = SearchReturnTarget.HOME,
  embedded: Boolean = false,
  strings: ArchiveSearchStrings = ArchiveSearchStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()),
  avatarSlots: ArchiveSearchAvatarSlots = ArchiveSearchAvatarSlots.Default,
  reducedMotionOverride: Boolean? = null,
  modifier: Modifier = Modifier,
) {
  val palette = rememberArchiveSearchPalette()
  val reducedMotion = rememberArchiveReducedMotion(reducedMotionOverride)
  val canShowArchived = sharedState.authority?.canReadSensitiveData == true

  val canMutate = sharedState.authority?.canMutate == true
  val ready = sharedState.archiveState as? ArchiveSnapshotState.Ready
  val entries = remember(sharedState.archiveState, sharedState.hiddenIds, sharedState.restoredRows, canShowArchived) {
    if (ready == null && canShowArchived && sharedState.archiveState !is ArchiveSnapshotState.Blocked) {
      ArchiveSearchEngine.sortArchiveEntries(sharedState.restoredRows)
    } else {
      ArchiveSearchEngine.visibleArchiveEntries(sharedState.displaySnapshot(), sharedState.hiddenIds, canShowArchived)
    }
  }
  val owners = remember(entries) { entries.associate { it.commodoreId to (it.ownerDisplayName ?: it.commodoreId) } }
  var owner by remember { mutableStateOf<String?>(null) }
  var age by remember { mutableStateOf(ArchiveAge.ALL) }
  var now by remember { mutableStateOf(System.currentTimeMillis()) }
  LaunchedEffect(age) {
    while (age != ArchiveAge.ALL) {
      now = System.currentTimeMillis()
      delay(60_000)
    }
  }
  val activeOwner = owner?.takeIf { it in owners }
  val grouped = remember(entries, activeOwner, age, now, policy) {
    entries.filter { (activeOwner == null || it.commodoreId == activeOwner) && age.matches(it.archivedAt, now, policy?.days) }
      .groupBy { it.commodoreId }
  }
  val selectable = remember(grouped, sharedState.restoredRows) {
    grouped.values.flatten().filterNot { it in sharedState.restoredRows }
  }
  var selecting by remember(canMutate, ready?.revision) { mutableStateOf(false) }
  var selection by remember(selecting, activeOwner, age, ready?.revision) { mutableStateOf(emptySet<String>()) }
  val selected = selectable.filter { it.targetId in selection }
  val ko = strings.isKorean

  if (!embedded) {
    BackHandler {
      callbacks.onClose(returnTarget)
    }
  }

  Box(
    modifier = modifier
      .fillMaxSize()
      .background(palette.canvas)
      .then(if (embedded) Modifier else Modifier.statusBarsPadding()),
  ) {
    Column(modifier = Modifier.fillMaxSize()) {
      // Top navigation bar
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Surface(
          modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .clickable(role = Role.Button) {
              if (embedded) onOpenDrawerMenu?.invoke() else callbacks.onClose(returnTarget)
            }
            .semantics {
              contentDescription = if (embedded) strings.menuAria else strings.backAria
            },
          shape = CircleShape,
          color = palette.surface,
          border = BorderStroke(1.dp, palette.hairlineStrong),
        ) {
          Box(contentAlignment = Alignment.Center) {
            Icon(
              imageVector = if (embedded) Icons.Rounded.Menu else Icons.AutoMirrored.Rounded.ArrowBack,
              contentDescription = null,
              tint = palette.primaryText,
              modifier = Modifier.size(20.dp),
            )
          }
        }

        Text(
          text = if (ready != null && canShowArchived) "${strings.archiveTitle} · ${sharedState.archiveBadgeCount}" else strings.archiveTitle,
          color = palette.primaryText,
          fontSize = 17.sp,
          fontWeight = FontWeight.SemiBold,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier
            .weight(1f)
            .padding(horizontal = 12.dp)
            .semantics { heading() },
        )

        if (canMutate && (selecting || selectable.isNotEmpty())) {
          TextButton(onClick = { selecting = !selecting }, enabled = !sharedState.isRestoreBusy) {
            Text(if (selecting) (if (ko) "취소" else "Cancel") else (if (ko) "선택" else "Select"))
          }
        }

        Surface(
          modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .clickable(role = Role.Button, enabled = canShowArchived) {
              callbacks.onOpenArchiveSearch()
            }
            .alpha(if (canShowArchived) 1f else 0.45f)
            .semantics { contentDescription = strings.archiveSearchAria },
          shape = CircleShape,
          color = palette.surface,
          border = BorderStroke(1.dp, palette.hairlineStrong),
        ) {
          Box(contentAlignment = Alignment.Center) {
            Icon(
              imageVector = Icons.Rounded.Search,
              contentDescription = null,
              tint = palette.primaryText,
              modifier = Modifier.size(20.dp),
            )
          }
        }
      }

      if (selecting && canMutate && ready != null) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), horizontalArrangement = Arrangement.SpaceBetween) {
          val allSelected = selected.size == selectable.size
          TextButton(onClick = {
            selection = if (allSelected) emptySet() else selectable.mapTo(mutableSetOf()) { it.targetId }
          }, enabled = !sharedState.isRestoreBusy) {
            Text(if (allSelected) (if (ko) "선택 해제" else "Deselect all") else (if (ko) "전체 선택" else "Select all"))
          }
          TextButton(onClick = { onRestoreBatch(selected, ready.revision) },
            enabled = selected.isNotEmpty() && !sharedState.isRestoreBusy) {
            Text(if (ko) "${selected.size}개 복원" else "Restore ${selected.size}")
          }
        }
      }

      LazyColumn(
        modifier = Modifier.weight(1f),
        contentPadding = PaddingValues(top = 6.dp, bottom = 36.dp),
      ) {
        when (val archiveState = sharedState.archiveState) {
          is ArchiveSnapshotState.Blocked -> {
            item(key = "archive-blocked") {
              ArchiveBlockedCard(
                reason = archiveState.reason,
                strings = strings,
                palette = palette,
              )
            }
          }
          is ArchiveSnapshotState.Error -> {
            item(key = "archive-error") {
              ArchiveErrorCard(
                message = archiveState.message ?: strings.archiveLoadError,
                strings = strings,
                palette = palette,
                onRetry = onRetryArchive,
              )
            }
          }
          ArchiveSnapshotState.Loading -> {
            item(key = "archive-loading") {
              Box(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(vertical = 36.dp),
                contentAlignment = Alignment.Center,
              ) {
                Row(
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                  CircularProgressIndicator(
                    modifier = Modifier.size(18.dp),
                    strokeWidth = 2.dp,
                    color = palette.secondaryText,
                  )
                  Text(
                    text = strings.loading,
                    color = palette.mutedText,
                    fontSize = 14.sp,
                  )
                }
              }
            }
          }
          is ArchiveSnapshotState.Ready -> {
            item(key = "archive-filters") {
              ArchiveFilters(owners, activeOwner, age, policy, strings, palette, { owner = it }, { age = it })
            }
            if (grouped.isEmpty()) {
              item(key = "archive-empty") {
                ArchiveEmptyNote(text = if (entries.isEmpty()) strings.archiveEmpty else strings.archiveSearchEmpty, palette = palette)
              }
            }
          }
        }
        grouped.forEach { (id, rows) ->
          item(key = "archive-owner:$id") {
            val count = rows.count { it !in sharedState.restoredRows }
            SearchSectionHeading(title = "${owners[id]} · $count", palette = palette)
          }
          items(items = rows, key = { "archive-row:${it.targetId}" }) { entry ->
            ArchiveRecordRow(
              entry = entry,
              restoringTargetId = sharedState.restoringTargetId,
              canRestore = canMutate,
              strings = strings,
              palette = palette,
              avatarSlots = avatarSlots,
              onRestore = { onRestoreArchived(entry) },
              onOpenRestored = if (entry in sharedState.restoredRows) {
                { onOpenObjective(entry.commodoreId, entry.rootObjectiveId) }
              } else null,
              selected = if (selecting) entry.targetId in selection else null,
              onToggle = {
                selection = if (entry.targetId in selection) selection - entry.targetId else selection + entry.targetId
              },
            )
          }
        }

        // Desktop-only permanent deletion footer note
        item(key = "archive-note") {
          Text(
            text = strings.archiveNote,
            color = palette.mutedText,
            fontSize = 12.sp,
            lineHeight = 17.sp,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 14.dp),
          )
        }
      }
    }

    // 8-second receipt-bound undo toast bar (shown only for root-record archive receipts)
    val receipt = sharedState.activeUndoReceipt
    AnimatedVisibility(
      visible = receipt != null && sharedState.authority?.canMutate == true,
      enter = fadeIn(tween(if (reducedMotion) 0 else 160)),
      exit = fadeOut(tween(if (reducedMotion) 0 else 140)),
      modifier = Modifier
        .align(Alignment.BottomCenter)
        .navigationBarsPadding()
        .padding(horizontal = 16.dp, vertical = 12.dp),
    ) {
      if (receipt != null) {
        ArchiveUndoToastBar(
          receipt = receipt,
          strings = strings,
          palette = palette,
          onUndo = { onUndoArchive(receipt) },
          onOpenArchive = { callbacks.onOpenArchiveScreen() },
        )
      }
    }
  }
}

/**
 * Shared archived record row used identically across Archive screen, Unified Search,
 * and Archive-scoped Search.
 *
 * When [restoringTargetId] is non-null, ALL restore buttons across all three screens are disabled
 * to enforce the single shared restore lock.
 */
@Composable
internal fun ArchiveRecordRow(
  entry: ArchivedRecordItem,
  restoringTargetId: String?,
  canRestore: Boolean,
  strings: ArchiveSearchStrings,
  palette: ArchiveSearchPalette,
  avatarSlots: ArchiveSearchAvatarSlots,
  onRestore: () -> Unit,
  matcher: PaletteQuery? = null,
  onOpenRestored: (() -> Unit)? = null,
  selected: Boolean? = null,
  onToggle: () -> Unit = {},
  modifier: Modifier = Modifier,
) {
  val isAnyBusy = restoringTargetId != null
  val isThisRestoring = restoringTargetId == entry.targetId
  val enabled = canRestore && !isAnyBusy
  val borderColor = if (palette.isDark) palette.hairline else palette.hairlineStrong

  val archivedTime = remember(entry.archivedAt, strings.languageCode) {
    if (entry.archivedAt > 0L) strings.archiveWhen(
      DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm", Locale.ROOT).withZone(ZoneId.systemDefault())
        .format(Instant.ofEpochMilli(entry.archivedAt)),
    ) else ""
  }

  Surface(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 16.dp, vertical = 4.dp),
    shape = RoundedCornerShape(18.dp),
    color = palette.surface,
    border = BorderStroke(1.dp, borderColor),
  ) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp)) {
      val isSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
        objectiveId = entry.rootObjectiveId,
        explicitMode = entry.executionMode,
      )
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        avatarSlots.ArchivedAvatar(targetId = entry.targetId, size = 32.dp)
        com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
          title = matcher?.highlight(entry.title, palette) ?: AnnotatedString(entry.title),
          isSwarm = isSwarm,
          modifier = Modifier.weight(1f),
          color = palette.primaryText,
          style = androidx.compose.ui.text.TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium),
          maxLines = 3,
          overflow = TextOverflow.Ellipsis,
          korean = strings.isKorean,
        )
        if (onOpenRestored == null && selected != null && canRestore) {
          Checkbox(checked = selected, onCheckedChange = { onToggle() }, enabled = enabled,
            modifier = Modifier.semantics { contentDescription = entry.title })
        }
      }
      Spacer(Modifier.height(6.dp))
      val owner = entry.ownerDisplayName?.takeIf(String::isNotBlank) ?: entry.commodoreId
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        avatarSlots.CommodoreAvatar(entry.commodoreId, owner, 16.dp)
        Text(
          text = matcher?.highlight(owner, palette) ?: AnnotatedString(owner),
          color = palette.mutedText, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
      }
      if (archivedTime.isNotEmpty()) {
        Text(text = archivedTime, color = palette.mutedText, fontSize = 12.sp, lineHeight = 17.sp)
      }
      if (onOpenRestored != null) {
        TextButton(onClick = onOpenRestored, modifier = Modifier.align(Alignment.End)) {
          Text(if (strings.isKorean) "복원됨 · 열기" else "Restored · Open", color = palette.primaryText)
        }
      } else if (canRestore && selected == null) {
        Surface(
          modifier = Modifier.align(Alignment.End).heightIn(min = 40.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onRestore)
            .alpha(if (enabled || isThisRestoring) 1f else 0.45f),
          shape = CircleShape,
          color = palette.chipBg,
          border = BorderStroke(1.dp, palette.hairlineStrong),
        ) {
          Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (isThisRestoring) {
              CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = palette.primaryText)
            } else {
              Icon(Icons.Rounded.Restore, contentDescription = null, tint = palette.primaryText, modifier = Modifier.size(16.dp))
            }
            Text(if (isThisRestoring) strings.archiveRestoring else strings.archiveRestore,
              color = palette.primaryText, fontSize = 13.sp, fontWeight = FontWeight.Medium)
          }
        }
      }
    }
  }
}

/**
 * 8-second receipt-bound undo toast bar shown after a root-record archive.
 * Offers "Undo" (bound to `targetId + archiveId`) and "Archive" shortcut.
 */
@Composable
fun ArchiveUndoToastBar(
  receipt: ArchiveUndoReceipt,
  strings: ArchiveSearchStrings = ArchiveSearchStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()),
  onUndo: () -> Unit,
  onOpenArchive: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = rememberArchiveSearchPalette()
  ArchiveUndoToastBar(
    receipt = receipt,
    strings = strings,
    palette = palette,
    onUndo = onUndo,
    onOpenArchive = onOpenArchive,
    modifier = modifier,
  )
}

@Composable
internal fun ArchiveUndoToastBar(
  receipt: ArchiveUndoReceipt,
  strings: ArchiveSearchStrings,
  palette: ArchiveSearchPalette,
  onUndo: () -> Unit,
  onOpenArchive: () -> Unit,
  modifier: Modifier = Modifier,
) {
  Surface(
    modifier = modifier.fillMaxWidth(),
    shape = RoundedCornerShape(18.dp),
    color = if (palette.isDark) Color(0xFF23232C) else Color(0xFF1C1C1E),
    shadowElevation = 6.dp,
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        text = strings.toastArchived(receipt.title),
        color = Color(0xFFF4F4F6),
        fontSize = 13.sp,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )
      TextButton(onClick = onUndo) {
        Text(
          text = strings.toastUndo,
          color = Color(0xFF93C5FD),
          fontSize = 13.sp,
          fontWeight = FontWeight.SemiBold,
        )
      }
      TextButton(onClick = onOpenArchive) {
        Text(
          text = strings.toastOpenArchive,
          color = Color(0xFFD4D4DF),
          fontSize = 13.sp,
          fontWeight = FontWeight.Medium,
        )
      }
    }
  }
}

/**
 * Collapsible per-commodore "보관한 완료 N" / "Archived completed N" section
 * (mirrors `mobile-archived-finished.tsx`).
 *
 * - Hidden when empty, loading, error, or blocked.
 * - Clicking an item opens verified read-only detail WITHOUT restoring or starting any session.
 */
@Composable
fun ArchivedFinishedSection(
  commodoreId: String,
  finishedState: ArchivedFinishedState?,
  onOpenReadOnly: (commodoreId: String, objectiveId: String) -> Unit,
  strings: ArchiveSearchStrings = ArchiveSearchStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()),
  avatarSlots: ArchiveSearchAvatarSlots = ArchiveSearchAvatarSlots.Default,
  reducedMotionOverride: Boolean? = null,
  modifier: Modifier = Modifier,
) {
  val ready = finishedState as? ArchivedFinishedState.Ready ?: return
  if (ready.items.isEmpty()) return

  val palette = rememberArchiveSearchPalette()
  val reducedMotion = rememberArchiveReducedMotion(reducedMotionOverride)
  var expanded by rememberSaveable(commodoreId) { mutableStateOf(false) }
  val borderColor = if (palette.isDark) palette.hairline else palette.hairlineStrong
  val animDuration = if (reducedMotion) 0 else ArchiveSearchMotion.TRANSITION_MS

  Surface(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 14.dp, vertical = 6.dp),
    shape = RoundedCornerShape(20.dp),
    color = palette.surface,
    border = BorderStroke(1.dp, borderColor),
  ) {
    Column(modifier = Modifier.fillMaxWidth()) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = 46.dp)
          .clickable(role = Role.Button) { expanded = !expanded }
          .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        Text(
          text = strings.archivedFinishedToggle(ready.items.size),
          color = palette.mutedText,
          fontSize = 13.sp,
          fontWeight = FontWeight.Medium,
        )
        Icon(
          imageVector = if (expanded) Icons.Rounded.KeyboardArrowDown else Icons.Rounded.ChevronRight,
          contentDescription = null,
          tint = palette.mutedText,
          modifier = Modifier.size(18.dp),
        )
      }

      AnimatedVisibility(
        visible = expanded,
        enter = expandVertically(tween(animDuration)) + fadeIn(tween(animDuration)),
        exit = shrinkVertically(tween(animDuration)) + fadeOut(tween(animDuration)),
      ) {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 180.dp)
            .verticalScroll(rememberScrollState()),
        ) {
          HorizontalDivider(color = palette.hairline, thickness = 1.dp)
          ready.items.forEachIndexed { index, item ->
            if (index > 0) {
              HorizontalDivider(color = palette.hairline, thickness = 1.dp)
            }
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 62.dp)
                .clickable(role = Role.Button) {
                  onOpenReadOnly(item.commodoreId, item.objectiveId)
                }
                .padding(horizontal = 14.dp, vertical = 9.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
              avatarSlots.ArchivedAvatar(
                targetId = item.avatarObjectiveId ?: item.objectiveId,
                size = 40.dp,
              )
              val isSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
                objectiveId = item.objectiveId,
                explicitMode = item.executionMode,
              )
              Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
              ) {
                com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
                  title = item.title,
                  isSwarm = isSwarm,
                  color = palette.primaryText,
                  style = androidx.compose.ui.text.TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  korean = strings.isKorean,
                )
                Row(
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                  Text(
                    text = strings.stateDone,
                    color = palette.statusDone,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                  )
                  if (!item.detail.isNullOrBlank()) {
                    Text(
                      text = "· ${item.detail}",
                      color = palette.mutedText,
                      fontSize = 12.sp,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}

/**
 * Badge pill for the More tab's Archive card (`mobile-tool-card-badge`).
 * Hidden when count <= 0.
 */
@Composable
fun ArchiveBadgePill(
  count: Int,
  modifier: Modifier = Modifier,
) {
  if (count <= 0) return
  val palette = rememberArchiveSearchPalette()
  Box(
    modifier = modifier
      .height(22.dp)
      .clip(RoundedCornerShape(999.dp))
      .background(palette.chipBg)
      .padding(horizontal = 7.dp),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = count.toString(),
      color = palette.mutedText,
      fontSize = 11.sp,
      fontWeight = FontWeight.Bold,
      maxLines = 1,
    )
  }
}

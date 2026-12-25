package com.dotobokuri.fleet.nativeapp.archivesearch

import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.rounded.Checklist
import androidx.compose.material3.MaterialTheme
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupNote
import com.dotobokuri.fleet.nativeapp.ui.FleetIconButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuItem
import com.dotobokuri.fleet.nativeapp.ui.FleetMotion
import com.dotobokuri.fleet.nativeapp.ui.FleetRow
import com.dotobokuri.fleet.nativeapp.ui.FleetShape
import com.dotobokuri.fleet.nativeapp.ui.FleetTitle
import com.dotobokuri.fleet.nativeapp.ui.FleetTopBar
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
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
      if (selecting) selecting = false else callbacks.onClose(returnTarget)
    }
  }

  Box(
    modifier = modifier
      .fillMaxSize()
      .background(palette.canvas)
      .then(if (embedded) Modifier else Modifier.statusBarsPadding()),
  ) {
    Column(modifier = Modifier.fillMaxSize()) {
      FleetTopBar(
        leading = {
          if (embedded) FleetIconButton(Icons.Rounded.Menu, strings.menuAria, { onOpenDrawerMenu?.invoke() })
          else FleetIconButton(Icons.AutoMirrored.Rounded.ArrowBack, strings.backAria, { callbacks.onClose(returnTarget) })
        },
        trailing = {
          if (selecting) {
            TextButton(onClick = { selecting = false }, enabled = !sharedState.isRestoreBusy) { Text(if (ko) "취소" else "Cancel") }
          } else {
            FleetIconButton(Icons.Rounded.Search, strings.archiveSearchAria, callbacks::onOpenArchiveSearch, enabled = canShowArchived)
            if (canMutate && selectable.isNotEmpty()) {
              FleetMenuButton(if (ko) "보관함 메뉴" else "Archive actions") { dismiss ->
                FleetMenuItem(Icons.Rounded.Checklist, if (ko) "여러 개 선택" else "Select several", enabled = !sharedState.isRestoreBusy) {
                  dismiss()
                  selecting = true
                }
              }
            }
          }
        },
      ) { FleetTitle(strings.archiveTitle, Modifier.semantics { heading() }) }

      if (selecting && canMutate && ready != null) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), horizontalArrangement = Arrangement.SpaceBetween) {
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
            SearchSectionHeading(title = owners[id].orEmpty(), palette = palette)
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

        item(key = "archive-note") {
          FleetGroupNote(archiveNote(policy, strings), Modifier.padding(horizontal = 4.dp, vertical = 16.dp))
        }
      }
    }

    // 8-second receipt-bound undo toast bar (shown only for root-record archive receipts)
    val receipt = sharedState.activeUndoReceipt
    AnimatedVisibility(
      visible = receipt != null && sharedState.authority?.canMutate == true,
      enter = fadeIn(tween(if (reducedMotion) 0 else FleetMotion.APPEAR_MS)),
      exit = fadeOut(tween(if (reducedMotion) 0 else FleetMotion.APPEAR_MS)),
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
  val isThisRestoring = restoringTargetId == entry.targetId
  val enabled = canRestore && restoringTargetId == null
  // The archive already groups by owner, so its rows say when. Search results say whose.
  val fact = remember(entry, strings.languageCode, matcher != null) {
    when {
      matcher != null -> entry.ownerDisplayName?.takeIf(String::isNotBlank) ?: entry.commodoreId
      entry.archivedAt > 0L -> strings.archiveWhen(
        DateTimeFormatter.ofPattern("yyyy-MM-dd", Locale.ROOT).withZone(ZoneId.systemDefault())
          .format(Instant.ofEpochMilli(entry.archivedAt)),
      )
      else -> ""
    }
  }
  val isPicking = onOpenRestored == null && selected != null && canRestore

  Row(
    modifier = modifier
      .fillMaxWidth()
      .then(if (isPicking) Modifier.toggleable(selected == true, enabled, Role.Checkbox) { onToggle() } else Modifier)
      .heightIn(min = 56.dp)
      .padding(start = 20.dp, end = 8.dp, top = 6.dp, bottom = 6.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    avatarSlots.ArchivedAvatar(targetId = entry.targetId, size = 36.dp)
    Column(Modifier.weight(1f)) {
      Text(
        matcher?.highlight(entry.title, palette) ?: AnnotatedString(entry.title),
        style = MaterialTheme.typography.bodyLarge, color = palette.primaryText, maxLines = 2, overflow = TextOverflow.Ellipsis,
      )
      if (fact.isNotEmpty()) {
        Text(
          matcher?.highlight(fact, palette) ?: AnnotatedString(fact),
          style = MaterialTheme.typography.bodySmall, color = palette.mutedText, maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
      }
    }
    when {
      onOpenRestored != null -> TextButton(onOpenRestored) { Text(if (strings.isKorean) "복원됨 · 열기" else "Restored · Open") }
      isPicking -> Checkbox(checked = selected == true, onCheckedChange = null, Modifier.padding(end = 12.dp), enabled = enabled)
      isThisRestoring -> CircularProgressIndicator(
        Modifier.padding(end = 12.dp).size(18.dp).semantics { contentDescription = strings.archiveRestoring }, strokeWidth = 2.dp,
      )
      canRestore -> TextButton(onRestore, enabled = enabled) { Text(strings.archiveRestore) }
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
  val ink = MaterialTheme.colorScheme.inverseOnSurface
  Surface(modifier.fillMaxWidth(), shape = FleetShape.Card, color = MaterialTheme.colorScheme.inverseSurface) {
    Row(
      Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        strings.toastArchived(receipt.title), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
        color = ink, maxLines = 2, overflow = TextOverflow.Ellipsis,
      )
      TextButton(onUndo) { Text(strings.toastUndo, color = ink, fontWeight = FontWeight.SemiBold) }
      TextButton(onOpenArchive) { Text(strings.toastOpenArchive, color = ink) }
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
  val animDuration = if (reducedMotion) 0 else FleetMotion.APPEAR_MS

  Column(modifier = modifier.fillMaxWidth()) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .clickable(role = Role.Button) { expanded = !expanded }
        .heightIn(min = 48.dp)
        .padding(horizontal = 20.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.SpaceBetween,
    ) {
      Text(
        strings.archivedFinishedToggle(ready.items.size), style = MaterialTheme.typography.bodySmall, color = palette.mutedText,
      )
      Icon(
        if (expanded) Icons.Rounded.KeyboardArrowDown else Icons.Rounded.ChevronRight, null,
        Modifier.size(20.dp), tint = palette.mutedText,
      )
    }
    AnimatedVisibility(
      visible = expanded,
      enter = expandVertically(tween(animDuration)) + fadeIn(tween(animDuration)),
      exit = shrinkVertically(tween(animDuration)) + fadeOut(tween(animDuration)),
    ) {
      Column(Modifier.fillMaxWidth().heightIn(max = 208.dp).verticalScroll(rememberScrollState())) {
        ready.items.forEach { item ->
          FleetRow(
            title = item.title,
            subtitle = item.detail,
            onClick = { onOpenReadOnly(item.commodoreId, item.objectiveId) },
            leading = { avatarSlots.ArchivedAvatar(item.avatarObjectiveId ?: item.objectiveId, 36.dp) },
          )
        }
      }
    }
  }
}

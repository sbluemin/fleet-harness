package com.dotobokuri.fleet.nativeapp.archivesearch

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.settings.SettingsCoordinator
import com.dotobokuri.fleet.nativeapp.ui.home.filterHomeCommodores

/**
 * Unified Search Screen (separate from Home's commodore roster search).
 *
 * Mirrors `mobile-search-screen.tsx` (`ConversationSearch`) and `mobile-tools-search.css`:
 * - Empty query + `ALL` filter displays the horizontal Recent rail (up to 8 mixed items)
 *   above the full results.
 * - 4 filter chips: All / Commodores (includes TaskForces) / Objectives / Archived.
 * - Floating bottom search dock: `[🔍 input (clear)] [✕ close]` (close omitted when `embedded`).
 * - Hardware back and close return to [returnTarget] (defaulting to [SearchReturnTarget.HOME]).
 * - Selecting a result clears the return reservation and opens the exact destination once.
 */
@Composable
internal fun ArchiveUnifiedSearchScreen(
  api: ArchiveRecordsApi,
  onShortcut: (SearchShortcut) -> Unit,
  onOpenObjective: (String, String) -> Unit,
  input: ArchiveSearchInput,
  sharedState: ArchiveSearchSharedState,
  callbacks: ArchiveSearchNavigationCallbacks,
  onSelectDestination: (ArchiveSearchDestination) -> Unit,
  onRestoreArchived: (ArchivedRecordItem) -> Unit,
  onRetryArchive: () -> Unit,
  returnTarget: SearchReturnTarget = SearchReturnTarget.HOME,
  embedded: Boolean = false,
  strings: ArchiveSearchStrings = ArchiveSearchStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()),
  avatarSlots: ArchiveSearchAvatarSlots = ArchiveSearchAvatarSlots.Default,
  reducedMotionOverride: Boolean? = null,
  modifier: Modifier = Modifier,
) {
  val palette = rememberArchiveSearchPalette()
  val reducedMotion = rememberArchiveReducedMotion(reducedMotionOverride)
  val canReadSensitive = sharedState.authority?.canReadSensitiveData == true
  val sessionScopeKey = sharedState.authority?.takeIf { it.canReadSensitiveData }?.identity
  var query by remember(sessionScopeKey) { mutableStateOf("") }
  var filter by remember(sessionScopeKey) { mutableStateOf(UnifiedSearchFilter.ALL) }
  val focusRequester = remember { FocusRequester() }

  val results = remember(input, query, filter, sharedState.hiddenIds, canReadSensitive) {
    ArchiveSearchEngine.searchUnified(
      input = input,
      query = query,
      filter = filter,
      locallyRestoredIds = sharedState.hiddenIds,
      canReadSensitiveData = canReadSensitive,
    )
  }

  val matcher = remember(query) { PaletteQuery(query.trim().removePrefix(">")) }
  val shortcuts = searchShortcuts(sharedState.authority?.hasFullAccess == true, strings.isKorean, callbacks::onOpenArchiveScreen)
  val actions = remember(shortcuts, query, filter, canReadSensitive) {
    if (!canReadSensitive || filter != UnifiedSearchFilter.ALL) emptyList()
    else shortcuts.matching(results.normalizedNeedle)
  }
  val additional = rememberAdditionalHits(api, input, query, strings.languageCode, filter, canReadSensitive)

  val commodoreNameById = remember(input.commodores) {
    input.commodores.associate { it.commodoreId to it.displayName }
  }

  if (!embedded) {
    BackHandler {
      callbacks.onClose(returnTarget)
    }
    LaunchedEffect(sessionScopeKey) {
      if (canReadSensitive) {
        runCatching { focusRequester.requestFocus() }
      }
    }
  }

  Box(
    modifier = modifier
      .fillMaxSize()
      .background(palette.canvas)
      .then(if (embedded) Modifier else Modifier.statusBarsPadding()),
  ) {
    if (!canReadSensitive) {
      val reason = (sharedState.archiveState as? ArchiveSnapshotState.Blocked)?.reason
        ?: when {
          sharedState.authority == null -> ArchiveBlockReason.SESSION_INVALIDATED
          !sharedState.authority.hasFullAccess -> ArchiveBlockReason.MONITORING_OR_NO_FULL_ACCESS
          !sharedState.authority.isConnected -> ArchiveBlockReason.DISCONNECTED
          else -> ArchiveBlockReason.INACTIVE_WINDOW
        }
      Box(
        modifier = Modifier
          .fillMaxSize()
          .padding(top = 24.dp),
        contentAlignment = Alignment.TopCenter,
      ) {
        ArchiveBlockedCard(
          reason = reason,
          strings = strings,
          palette = palette,
        )
      }
      return@Box
    }

    LazyColumn(
      modifier = Modifier
        .fillMaxSize()
        .imePadding(),
      contentPadding = PaddingValues(
        top = 12.dp,
        bottom = 96.dp,
      ),
    ) {
      // Recent horizontal rail — visible ONLY on empty query + ALL filter
      if (results.showRecentRail) {
        item(key = "recent-section") {
          Column(modifier = Modifier.padding(bottom = 10.dp)) {
            Text(
              text = strings.recentHeading,
              color = palette.primaryText,
              fontSize = 18.sp,
              fontWeight = FontWeight.Bold,
              modifier = Modifier
                .padding(horizontal = 18.dp, vertical = 4.dp)
                .semantics { heading() },
            )
            Spacer(modifier = Modifier.height(8.dp))
            LazyRow(
              contentPadding = PaddingValues(horizontal = 16.dp),
              horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
              items(items = results.recentItems, key = { it.key }) { recent ->
                RecentSearchCard(
                  item = recent,
                  strings = strings,
                  palette = palette,
                  avatarSlots = avatarSlots,
                  onClick = { onSelectDestination(recent.destination) },
                )
              }
            }
          }
        }
      }

      // 4 filter chips
      item(key = "filter-chips") {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 6.dp)
            .semantics { contentDescription = strings.kindGroupAria },
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          UnifiedSearchFilter.entries.forEach { chip ->
            val isSelected = filter == chip
            Surface(
              shape = RoundedCornerShape(999.dp),
              color = if (isSelected) palette.chipSelectedBg else palette.chipBg,
              modifier = Modifier
                .clip(RoundedCornerShape(999.dp))
                .semantics { selected = isSelected }
                .clickable(role = Role.Tab) { filter = chip },
            ) {
              Text(
                text = strings.filterLabel(chip),
                color = if (isSelected) palette.chipSelectedText else palette.secondaryText,
                fontSize = 13.sp,
                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
              )
            }
          }
        }
      }

      shortcutRows(actions, matcher, strings, palette, onShortcut)

      // Commodores + TaskForces section
      if (results.commodores.isNotEmpty() || results.taskForces.isNotEmpty()) {
        item(key = "section-commodores") {
          SearchSectionHeading(title = strings.kindCommodore, palette = palette)
        }
        items(
          items = results.commodores,
          key = { "cmd:${it.commodoreId}" },
        ) { commodore ->
          val subtitle = commodore.lastMessagePreview?.takeIf { query.isBlank() && it.isNotBlank() }
            ?: commodore.theaters.joinToString(" · ") { it.label }.ifBlank { strings.noMessage }
          UnifiedSearchRow(
            matcher = matcher,
            title = commodore.displayName.ifBlank { strings.fallbackCommodore },
            kindLabel = strings.labelCommodore,
            subtitle = subtitle,
            palette = palette,
            avatar = {
              avatarSlots.CommodoreAvatar(
                commodoreId = commodore.commodoreId,
                displayName = commodore.displayName,
                size = 48.dp,
              )
            },
            onClick = {
              onSelectDestination(
                ArchiveSearchDestination.Commodore(
                  commodoreId = commodore.commodoreId,
                  initialTheaterId = commodore.firstAvailableTheaterId,
                ),
              )
            },
          )
        }
        items(
          items = results.taskForces,
          key = { "tf:${it.id}" },
        ) { tf ->
          val subtitle = tf.previewText?.takeIf { query.isBlank() && it.isNotBlank() }
            ?: tf.topic?.takeIf(String::isNotBlank)
            ?: strings.noMessage
          UnifiedSearchRow(
            matcher = matcher,
            title = tf.name,
            kindLabel = strings.labelTaskForce,
            subtitle = subtitle,
            palette = palette,
            avatar = {
              avatarSlots.TaskForceAvatar(
                taskForceId = tf.id,
                name = tf.name,
                memberIds = tf.memberIds,
                size = 48.dp,
              )
            },
            onClick = {
              onSelectDestination(ArchiveSearchDestination.TaskForce(taskForceId = tf.id))
            },
          )
        }
      }

      // Active Objective Conversations + Fresh Clusters section
      if (results.activeObjectives.isNotEmpty() || results.freshClusters.isNotEmpty()) {
        item(key = "section-objectives") {
          SearchSectionHeading(title = strings.kindObjective, palette = palette)
        }
        items(
          items = results.activeObjectives,
          key = { "obj:${it.commodoreId}:${it.objectiveId}" },
        ) { conv ->
          val ownerLabel = commodoreNameById[conv.commodoreId]
            ?: conv.ownerDisplayName
            ?: conv.theaterLabel
          val subtitle = listOfNotNull(
            ownerLabel?.takeIf(String::isNotBlank),
            strings.faceLabel(conv.face),
          ).joinToString(" · ")
          val isSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
            objectiveId = conv.objectiveId,
            explicitMode = conv.executionMode,
          )
          UnifiedSearchRow(
            matcher = matcher,
            title = conv.title,
            kindLabel = if (conv.isCluster) strings.labelCluster else strings.labelConversation,
            subtitle = subtitle,
            palette = palette,
            isSwarm = isSwarm,
            korean = strings.isKorean,
            avatar = {
              avatarSlots.ObjectiveAvatar(
                objectiveId = conv.avatarObjectiveId ?: conv.objectiveId,
                face = conv.face,
                size = 48.dp,
              )
            },
            onClick = {
              onSelectDestination(
                ArchiveSearchDestination.ObjectiveConversation(
                  commodoreId = conv.commodoreId,
                  objectiveId = conv.objectiveId,
                ),
              )
            },
          )
        }
        items(
          items = results.freshClusters,
          key = { "fresh:${it.commodoreId}:${it.objectiveId}" },
        ) { cluster ->
          val ownerLabel = commodoreNameById[cluster.commodoreId] ?: cluster.ownerDisplayName
          val subtitle = listOfNotNull(
            ownerLabel?.takeIf(String::isNotBlank),
            strings.stateFresh,
          ).joinToString(" · ")
          val isSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
            objectiveId = cluster.objectiveId,
            explicitMode = cluster.executionMode,
          )
          UnifiedSearchRow(
            matcher = matcher,
            title = cluster.title,
            kindLabel = strings.labelFresh,
            subtitle = subtitle,
            palette = palette,
            isSwarm = isSwarm,
            korean = strings.isKorean,
            avatar = {
              avatarSlots.ObjectiveAvatar(
                objectiveId = cluster.avatarObjectiveId ?: cluster.objectiveId,
                face = ObjectiveSearchFace.FRESH,
                size = 48.dp,
              )
            },
            onClick = {
              onSelectDestination(
                ArchiveSearchDestination.FreshObjective(
                  commodoreId = cluster.commodoreId,
                  objectiveId = cluster.objectiveId,
                ),
              )
            },
          )
        }
      }

      // Archived section (or blocked/error notice when ARCHIVED filter is explicitly selected)
      if (results.archivedRecords.isNotEmpty()) {
        item(key = "section-archived") {
          SearchSectionHeading(title = strings.kindArchived, palette = palette)
        }
        items(
          items = results.archivedRecords,
          key = { "arch:${it.targetId}" },
        ) { entry ->
          ArchiveRecordRow(
            entry = entry,
            restoringTargetId = sharedState.restoringTargetId,
            canRestore = sharedState.authority?.canMutate == true,
            strings = strings,
            palette = palette,
            avatarSlots = avatarSlots,
            onRestore = { onRestoreArchived(entry) },
            matcher = matcher,
            onOpenRestored = if (entry in sharedState.restoredRows) {
              { onOpenObjective(entry.commodoreId, entry.rootObjectiveId) }
            } else null,
          )
        }
      } else if (filter == UnifiedSearchFilter.ARCHIVED) {
        when (val archiveState = sharedState.archiveState) {
          is ArchiveSnapshotState.Blocked -> item(key = "archived-blocked") {
            ArchiveBlockedCard(
              reason = archiveState.reason,
              strings = strings,
              palette = palette,
            )
          }
          is ArchiveSnapshotState.Error -> item(key = "archived-error") {
            ArchiveErrorCard(
              message = archiveState.message ?: strings.archiveLoadError,
              strings = strings,
              palette = palette,
              onRetry = onRetryArchive,
            )
          }
          ArchiveSnapshotState.Loading -> item(key = "archived-loading") {
            ArchiveEmptyNote(text = strings.loading, palette = palette)
          }
          is ArchiveSnapshotState.Ready -> Unit
        }
      }

      if (additional.isNotEmpty()) {
        item(key = "section-additional") {
          SearchSectionHeading(title = if (strings.isKorean) "추가 목표" else "More objectives", palette = palette)
        }
        items(additional, key = { "remote:${it.owner}:${it.id}" }) { hit ->
          val face = if (hit.done) ObjectiveSearchFace.DONE else ObjectiveSearchFace.IDLE
          val isSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
            objectiveId = hit.id,
            explicitMode = hit.executionMode,
          )
          UnifiedSearchRow(
            matcher = matcher,
            title = hit.title,
            kindLabel = if (hit.archived) strings.kindArchived else strings.kindObjective,
            subtitle = listOfNotNull(commodoreNameById[hit.owner], strings.stateDone.takeIf { hit.done }).joinToString(" · "),
            palette = palette,
            isSwarm = isSwarm,
            korean = strings.isKorean,
            avatar = {
              if (hit.archived) avatarSlots.ArchivedAvatar(hit.id, 48.dp)
              else avatarSlots.ObjectiveAvatar(hit.id, face, 48.dp)
            },
            onClick = { onOpenObjective(hit.owner, hit.id) },
          )
        }
      }

      // Empty state when no matching items exist
      if (!results.hasAnyResult && actions.isEmpty() && additional.isEmpty() &&
        !(filter == UnifiedSearchFilter.ARCHIVED && sharedState.archiveState !is ArchiveSnapshotState.Ready)
      ) {
        item(key = "search-empty") {
          ArchiveEmptyNote(text = strings.searchEmpty, palette = palette)
        }
      }
    }

    // Bottom floating search dock
    BottomSearchDock(
      query = query,
      placeholder = strings.searchPlaceholder,
      fieldAria = strings.searchAria,
      showCloseButton = !embedded,
      focusRequester = focusRequester,
      strings = strings,
      palette = palette,
      reducedMotion = reducedMotion,
      onQueryChange = { query = it },
      onClear = {
        query = ""
        runCatching { focusRequester.requestFocus() }
      },
      onClose = { callbacks.onClose(returnTarget) },
      modifier = Modifier
        .align(Alignment.BottomCenter)
        .imePadding()
        .navigationBarsPadding(),
    )
  }
}

/**
 * Archive-Scoped Search Screen (opened from Archive screen's magnifying glass).
 *
 * Mirrors `mobile-search-screen.tsx` (`ArchiveSearch`):
 * - Searches archived titles ONLY.
 * - NO recent rail and NO 4 filter chips.
 * - Uses the shared single restore lock from [sharedState].
 * - Hardware back and close always return to [SearchReturnTarget.ARCHIVE].
 */
@Composable
fun ArchiveScopedSearchScreen(
  onOpenObjective: (String, String) -> Unit,
  sharedState: ArchiveSearchSharedState,
  callbacks: ArchiveSearchNavigationCallbacks,
  onRestoreArchived: (ArchivedRecordItem) -> Unit,
  onRetryArchive: () -> Unit,
  embedded: Boolean = false,
  strings: ArchiveSearchStrings = ArchiveSearchStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()),
  avatarSlots: ArchiveSearchAvatarSlots = ArchiveSearchAvatarSlots.Default,
  reducedMotionOverride: Boolean? = null,
  modifier: Modifier = Modifier,
) {
  val palette = rememberArchiveSearchPalette()
  val reducedMotion = rememberArchiveReducedMotion(reducedMotionOverride)
  val canShowArchived = sharedState.authority?.canReadSensitiveData == true
  val sessionScopeKey = sharedState.authority?.takeIf { it.canReadSensitiveData }?.identity
  var query by remember(sessionScopeKey) { mutableStateOf("") }
  val focusRequester = remember { FocusRequester() }

  val matcher = remember(query) { PaletteQuery(query) }
  val results = remember(sharedState.archiveState, sharedState.restoredRows, query, sharedState.hiddenIds, canShowArchived) {
    ArchiveSearchEngine.searchArchive(
      archiveState = sharedState.displaySnapshot(),
      query = query,
      locallyRestoredIds = sharedState.hiddenIds,
      canShowArchived = canShowArchived,
    )
  }

  BackHandler {
    callbacks.onClose(SearchReturnTarget.ARCHIVE)
  }

  LaunchedEffect(sessionScopeKey) {
    if (canShowArchived) {
      runCatching { focusRequester.requestFocus() }
    }
  }

  Box(
    modifier = modifier
      .fillMaxSize()
      .background(palette.canvas)
      .then(if (embedded) Modifier else Modifier.statusBarsPadding()),
  ) {
    LazyColumn(
      modifier = Modifier
        .fillMaxSize()
        .imePadding(),
      contentPadding = PaddingValues(top = 12.dp, bottom = 96.dp),
    ) {
      item(key = "archive-search-heading") {
        Text(
          text = strings.archiveTitle,
          color = palette.primaryText,
          fontSize = 18.sp,
          fontWeight = FontWeight.Bold,
          modifier = Modifier
            .padding(horizontal = 18.dp, vertical = 6.dp)
            .semantics { heading() },
        )
      }

      when (val archiveState = sharedState.archiveState) {
        is ArchiveSnapshotState.Blocked -> {
          item(key = "archive-search-blocked") {
            ArchiveBlockedCard(
              reason = archiveState.reason,
              strings = strings,
              palette = palette,
            )
          }
        }
        is ArchiveSnapshotState.Error -> {
          item(key = "archive-search-error") {
            ArchiveErrorCard(
              message = archiveState.message ?: strings.archiveLoadError,
              strings = strings,
              palette = palette,
              onRetry = onRetryArchive,
            )
          }
        }
        ArchiveSnapshotState.Loading -> {
          item(key = "archive-search-loading") {
            ArchiveEmptyNote(text = strings.loading, palette = palette)
          }
        }
        is ArchiveSnapshotState.Ready -> {
          if (results.archivedRecords.isEmpty()) {
            item(key = "archive-search-empty") {
              ArchiveEmptyNote(text = strings.archiveSearchEmpty, palette = palette)
            }
          } else {
            items(
              items = results.archivedRecords,
              key = { "arch-scoped:${it.targetId}" },
            ) { entry ->
              ArchiveRecordRow(
                entry = entry,
                restoringTargetId = sharedState.restoringTargetId,
                canRestore = sharedState.authority?.canMutate == true,
                strings = strings,
                palette = palette,
                avatarSlots = avatarSlots,
                onRestore = { onRestoreArchived(entry) },
                matcher = matcher,
                onOpenRestored = if (entry in sharedState.restoredRows) {
                  { onOpenObjective(entry.commodoreId, entry.rootObjectiveId) }
                } else null,
              )
            }
          }
        }
      }
    }

    if (canShowArchived) {
      BottomSearchDock(
        query = query,
        placeholder = strings.archiveSearchPlaceholder,
        fieldAria = strings.archiveSearchAria,
        showCloseButton = true,
        focusRequester = focusRequester,
        strings = strings,
        palette = palette,
        reducedMotion = reducedMotion,
        onQueryChange = { query = it },
        onClear = {
          query = ""
          runCatching { focusRequester.requestFocus() }
        },
        onClose = { callbacks.onClose(SearchReturnTarget.ARCHIVE) },
        modifier = Modifier
          .align(Alignment.BottomCenter)
          .imePadding()
          .navigationBarsPadding(),
      )
    }
  }
}

@Composable
private fun RecentSearchCard(
  item: RecentSearchItem,
  strings: ArchiveSearchStrings,
  palette: ArchiveSearchPalette,
  avatarSlots: ArchiveSearchAvatarSlots,
  onClick: () -> Unit,
) {
  val borderColor = if (palette.isDark) palette.hairline else palette.hairlineStrong
  Surface(
    modifier = Modifier
      .width(124.dp)
      .heightIn(min = 124.dp)
      .clip(RoundedCornerShape(22.dp))
      .clickable(role = Role.Button, onClick = onClick),
    shape = RoundedCornerShape(22.dp),
    color = palette.surface,
    border = BorderStroke(1.dp, borderColor),
  ) {
    val isSwarm = if (item is RecentSearchItem.Objective) {
      com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
        objectiveId = item.objectiveId,
        explicitMode = item.executionMode,
      )
    } else false
    Column(
      modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = 14.dp, bottom = 12.dp),
      verticalArrangement = Arrangement.SpaceBetween,
    ) {
      com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
        title = item.title,
        isSwarm = isSwarm,
        color = palette.primaryText,
        style = androidx.compose.ui.text.TextStyle(
          fontSize = 13.sp,
          fontWeight = FontWeight.SemiBold,
          lineHeight = 17.sp,
        ),
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
        korean = strings.isKorean,
      )
      Spacer(modifier = Modifier.height(10.dp))
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        when (item) {
          is RecentSearchItem.Objective -> {
            avatarSlots.ObjectiveAvatar(
              objectiveId = item.avatarObjectiveId ?: item.objectiveId,
              face = item.face,
              size = 34.dp,
            )
            Text(
              text = strings.faceLabel(item.face),
              color = palette.mutedText,
              fontSize = 11.sp,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
          is RecentSearchItem.Commodore -> {
            avatarSlots.CommodoreAvatar(
              commodoreId = item.commodoreId,
              displayName = item.title,
              size = 34.dp,
            )
            Text(
              text = strings.labelCommodore,
              color = palette.mutedText,
              fontSize = 11.sp,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
    }
  }
}

private fun LazyListScope.shortcutRows(
  actions: List<SearchShortcut>,
  matcher: PaletteQuery,
  strings: ArchiveSearchStrings,
  palette: ArchiveSearchPalette,
  onShortcut: (SearchShortcut) -> Unit,
) {
  if (actions.isNotEmpty()) {
    item(key = "section-shortcuts") {
      SearchSectionHeading(title = if (strings.isKorean) "바로가기" else "Shortcuts", palette = palette)
    }
    items(actions, key = { "shortcut:${it.id}" }) { action ->
      val (icon, kind) = when (action.kind) {
        ShortcutKind.ADMIRAL -> Icons.Rounded.Star to if (strings.isKorean) "제독" else "Admiral"
        ShortcutKind.SETTING -> Icons.Rounded.Settings to if (strings.isKorean) "설정" else "Settings"
        ShortcutKind.COMMAND -> Icons.Rounded.Bolt to if (strings.isKorean) "명령" else "Command"
      }
      UnifiedSearchRow(
        matcher = matcher,
        title = action.label,
        kindLabel = kind,
        subtitle = "",
        palette = palette,
        avatar = {
          Box(Modifier.size(48.dp).background(palette.avatarBg, CircleShape), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = null, tint = palette.avatarTint)
          }
        },
        onClick = { onShortcut(action) },
      )
    }
  }
}

/** The monitoring path only receives the already visible roster and device Settings. */
@Composable
internal fun MonitoringSearchScreen(
  settings: SettingsCoordinator,
  query: String,
  commodores: List<CommodoreItem>,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onQueryChange: (String) -> Unit,
  onSelectCommodore: (CommodoreItem) -> Unit,
  onClose: () -> Unit,
  isCurrent: () -> Boolean,
  modifier: Modifier = Modifier,
) {
  val palette = rememberArchiveSearchPalette()
  val strings = ArchiveSearchStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale())
  val focus = remember { FocusRequester() }
  val state by settings.state.collectAsState()
  val shortcuts = remember(settings, state, strings) {
    buildShortcuts(SearchRoutes(settings, null, null, null), state, full = false, korean = strings.isKorean, openArchive = null)
  }
  val needle = ArchiveSearchEngine.normalizeQuery(query)
  val actions = remember(shortcuts, needle) { shortcuts.matching(needle) }
  val matcher = remember(needle) { PaletteQuery(needle.removePrefix(">")) }
  val rows = remember(query, commodores, strings) {
    if (needle.startsWith('>')) emptyList() else filterHomeCommodores(commodores, query, strings.isKorean)
  }
  var picked by remember { mutableStateOf(false) }
  LaunchedEffect(Unit) { focus.requestFocus() }
  Box(modifier.fillMaxSize().background(palette.canvas).statusBarsPadding()) {
    LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = PaddingValues(top = 12.dp, bottom = 96.dp)) {
      shortcutRows(actions, matcher, strings, palette) { action ->
        if (!picked && isCurrent()) {
          picked = true
          onClose()
          action.run()
        }
      }
      if (rows.isNotEmpty()) {
        item { SearchSectionHeading(strings.kindCommodore, palette) }
        items(rows, key = { "cmd:${it.id}" }) { owner ->
          UnifiedSearchRow(
            matcher, owner.name, strings.labelCommodore, owner.preview.orEmpty(), palette,
            avatar = { commodoreAvatar(owner) },
            onClick = {
              if (!picked && isCurrent()) {
                picked = true
                onSelectCommodore(owner)
              }
            },
          )
        }
      } else if (actions.isEmpty()) item { ArchiveEmptyNote(strings.searchEmpty, palette) }
    }
    BottomSearchDock(
      query = query,
      placeholder = strings.searchPlaceholder,
      fieldAria = strings.searchAria,
      showCloseButton = true,
      focusRequester = focus,
      strings = strings,
      palette = palette,
      reducedMotion = rememberArchiveReducedMotion(null),
      onQueryChange = onQueryChange,
      onClear = { onQueryChange("") },
      onClose = onClose,
      modifier = Modifier.align(Alignment.BottomCenter).imePadding().navigationBarsPadding(),
    )
  }
}

@Composable
private fun UnifiedSearchRow(
  matcher: PaletteQuery,
  title: String,
  kindLabel: String,
  subtitle: String,
  palette: ArchiveSearchPalette,
  avatar: @Composable () -> Unit,
  onClick: () -> Unit,
  isSwarm: Boolean = false,
  korean: Boolean = com.dotobokuri.fleet.nativeapp.objectives.isSwarmLocaleKorean(),
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 16.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    avatar()
    Column(
      modifier = Modifier.weight(1f),
      verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
          title = matcher.highlight(title, palette),
          isSwarm = isSwarm,
          color = palette.primaryText,
          style = androidx.compose.ui.text.TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium),
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          korean = korean,
          modifier = Modifier.weight(1f),
        )
        InlineMetaSpacer()
        SearchKindTag(label = kindLabel, palette = palette)
      }
      if (subtitle.isNotEmpty()) Text(
        text = matcher.highlight(subtitle, palette),
        color = palette.mutedText,
        fontSize = 13.sp,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }
  }
}

@Composable
private fun BottomSearchDock(
  query: String,
  placeholder: String,
  fieldAria: String,
  showCloseButton: Boolean,
  focusRequester: FocusRequester,
  strings: ArchiveSearchStrings,
  palette: ArchiveSearchPalette,
  reducedMotion: Boolean,
  onQueryChange: (String) -> Unit,
  onClear: () -> Unit,
  onClose: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val fadeDuration = if (reducedMotion) ArchiveSearchMotion.REDUCED_MS else 140
  Box(
    modifier = modifier
      .fillMaxWidth()
      .background(
        Brush.verticalGradient(
          colors = listOf(Color.Transparent, palette.canvas.copy(alpha = 0.94f), palette.canvas),
        ),
      )
      .padding(horizontal = 16.dp, vertical = 12.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Surface(
        modifier = Modifier
          .weight(1f)
          .heightIn(min = 50.dp),
        shape = RoundedCornerShape(999.dp),
        color = palette.surface,
        border = BorderStroke(1.dp, palette.hairlineStrong),
      ) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 10.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Icon(
            imageVector = Icons.Rounded.Search,
            contentDescription = null,
            tint = palette.secondaryText,
            modifier = Modifier.size(20.dp),
          )
          Box(
            modifier = Modifier.weight(1f),
            contentAlignment = Alignment.CenterStart,
          ) {
            if (query.isEmpty()) {
              Text(
                text = placeholder,
                color = palette.faintText,
                fontSize = 15.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
            BasicTextField(
              value = query,
              onValueChange = onQueryChange,
              singleLine = true,
              textStyle = TextStyle(
                color = palette.primaryText,
                fontSize = 15.sp,
              ),
              cursorBrush = SolidColor(palette.primaryText),
              modifier = Modifier
                .fillMaxWidth()
                .focusRequester(focusRequester)
                .semantics { contentDescription = fieldAria },
            )
          }
          AnimatedVisibility(
            visible = query.isNotEmpty(),
            enter = fadeIn(tween(fadeDuration)),
            exit = fadeOut(tween(fadeDuration)),
          ) {
            Box(
              modifier = Modifier
                .size(34.dp)
                .clip(CircleShape)
                .background(palette.chipBg)
                .clickable(role = Role.Button, onClick = onClear)
                .semantics { contentDescription = strings.clearAria },
              contentAlignment = Alignment.Center,
            ) {
              Icon(
                imageVector = Icons.Rounded.Close,
                contentDescription = null,
                tint = palette.mutedText,
                modifier = Modifier.size(16.dp),
              )
            }
          }
        }
      }

      if (showCloseButton) {
        Surface(
          modifier = Modifier
            .size(50.dp)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClose)
            .semantics { contentDescription = strings.closeAria },
          shape = CircleShape,
          color = palette.surface,
          border = BorderStroke(1.dp, palette.hairlineStrong),
        ) {
          Box(contentAlignment = Alignment.Center) {
            Icon(
              imageVector = Icons.Rounded.Close,
              contentDescription = null,
              tint = palette.primaryText,
              modifier = Modifier.size(20.dp),
            )
          }
        }
      }
    }
  }
}

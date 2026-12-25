package com.dotobokuri.fleet.nativeapp.archivesearch

import com.dotobokuri.fleet.nativeapp.ui.FleetFilterChip
import androidx.compose.material3.MaterialTheme
import com.dotobokuri.fleet.nativeapp.ui.FleetIconButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMark
import com.dotobokuri.fleet.nativeapp.ui.FleetMotion
import com.dotobokuri.fleet.nativeapp.ui.FleetRow
import com.dotobokuri.fleet.nativeapp.ui.FleetRowMark
import com.dotobokuri.fleet.nativeapp.ui.FleetSpace
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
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
      // 4 filter chips
      item(key = "filter-chips") {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 8.dp)
            .semantics { contentDescription = strings.kindGroupAria },
        ) {
          UnifiedSearchFilter.entries.forEach { chip ->
            FleetFilterChip(strings.filterLabel(chip), filter == chip) { filter = chip }
          }
        }
      }

      // Recent rows, only while nothing is typed and nothing is filtered
      if (results.showRecentRail) {
        item(key = "recent-heading") { SearchSectionHeading(strings.recentHeading, palette) }
        items(items = results.recentItems, key = { "recent:${it.key}" }) { recent ->
          UnifiedSearchRow(
            matcher = matcher,
            title = recent.title,
            palette = palette,
            avatar = {
              when (recent) {
                is RecentSearchItem.Objective ->
                  avatarSlots.ObjectiveAvatar(recent.avatarObjectiveId ?: recent.objectiveId, recent.face, 36.dp)
                is RecentSearchItem.Commodore -> avatarSlots.CommodoreAvatar(recent.commodoreId, recent.title, 36.dp)
              }
            },
            needsYou = strings.stateAwaiting.takeIf { (recent as? RecentSearchItem.Objective)?.face == ObjectiveSearchFace.AWAITING },
            onClick = { onSelectDestination(recent.destination) },
          )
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
          val subtitle = commodore.theaters.joinToString(" · ") { it.label }
          UnifiedSearchRow(
            matcher = matcher,
            title = commodore.displayName.ifBlank { strings.fallbackCommodore },
            subtitle = subtitle,
            palette = palette,
            avatar = {
              avatarSlots.CommodoreAvatar(
                commodoreId = commodore.commodoreId,
                displayName = commodore.displayName,
                size = 36.dp,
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
          val subtitle = tf.topic.orEmpty()
          UnifiedSearchRow(
            matcher = matcher,
            title = tf.name,
            subtitle = subtitle,
            palette = palette,
            avatar = {
              avatarSlots.TaskForceAvatar(
                taskForceId = tf.id,
                name = tf.name,
                memberIds = tf.memberIds,
                size = 36.dp,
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
          val subtitle = ownerLabel.orEmpty()
          UnifiedSearchRow(
            matcher = matcher,
            title = conv.title,
            subtitle = subtitle,
            needsYou = strings.stateAwaiting.takeIf { conv.face == ObjectiveSearchFace.AWAITING },
            palette = palette,
            avatar = {
              avatarSlots.ObjectiveAvatar(
                objectiveId = conv.avatarObjectiveId ?: conv.objectiveId,
                face = conv.face,
                size = 36.dp,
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
          val subtitle = ownerLabel.orEmpty()
          UnifiedSearchRow(
            matcher = matcher,
            title = cluster.title,
            subtitle = subtitle,
            palette = palette,
            avatar = {
              avatarSlots.ObjectiveAvatar(
                objectiveId = cluster.avatarObjectiveId ?: cluster.objectiveId,
                face = ObjectiveSearchFace.FRESH,
                size = 36.dp,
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
          UnifiedSearchRow(
            matcher = matcher,
            title = hit.title,
            subtitle = listOfNotNull(commodoreNameById[hit.owner], strings.kindArchived.takeIf { hit.archived }).joinToString(" · "),
            palette = palette,
            avatar = {
              if (hit.archived) avatarSlots.ArchivedAvatar(hit.id, 36.dp)
              else avatarSlots.ObjectiveAvatar(hit.id, face, 36.dp)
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
          strings.archiveTitle, Modifier.padding(horizontal = 20.dp, vertical = 8.dp).semantics { heading() },
          style = MaterialTheme.typography.titleLarge, color = palette.primaryText,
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
      val icon = when (action.kind) {
        ShortcutKind.ADMIRAL -> Icons.Rounded.Star
        ShortcutKind.SETTING -> Icons.Rounded.Settings
        ShortcutKind.COMMAND -> Icons.Rounded.Bolt
      }
      UnifiedSearchRow(
        matcher = matcher,
        title = action.label,
        palette = palette,
        avatar = {
          Box(Modifier.size(36.dp).background(palette.avatarBg, CircleShape), contentAlignment = Alignment.Center) {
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
            matcher, owner.name, palette,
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
  palette: ArchiveSearchPalette,
  avatar: @Composable () -> Unit,
  onClick: () -> Unit,
  subtitle: String = "",
  needsYou: String? = null,
) {
  FleetRow(
    title = title,
    onClick = onClick,
    leading = avatar,
    titleContent = {
      Column {
        Text(
          matcher.highlight(title, palette), style = MaterialTheme.typography.bodyLarge, color = palette.primaryText,
          maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
        if (subtitle.isNotBlank()) {
          Text(
            matcher.highlight(subtitle, palette), style = MaterialTheme.typography.bodySmall, color = palette.mutedText,
            maxLines = 1, overflow = TextOverflow.Ellipsis,
          )
        }
      }
    },
    trailing = needsYou?.let { label -> { FleetRowMark(FleetMark.NEEDS_YOU, label) } },
  )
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
  val fadeDuration = if (reducedMotion) ArchiveSearchMotion.REDUCED_MS else FleetMotion.POPOVER_MS
  Box(
    modifier = modifier
      .fillMaxWidth()
      .background(
        Brush.verticalGradient(
          colors = listOf(palette.canvas.copy(alpha = 0f), palette.canvas.copy(alpha = 0.94f), palette.canvas),
        ),
      )
      .padding(horizontal = FleetSpace.Page, vertical = 12.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Surface(
        modifier = Modifier
          .weight(1f)
          .heightIn(min = 52.dp),
        shape = RoundedCornerShape(999.dp),
        color = LocalFleetTokens.current.surfaceCapsule,
        border = BorderStroke(1.dp, LocalFleetTokens.current.surfaceCapsuleRim),
      ) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 4.dp),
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
                fontSize = 16.sp,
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
                fontSize = 16.sp,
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
            FleetIconButton(Icons.Rounded.Close, strings.clearAria, onClear)
          }
        }
      }

      if (showCloseButton) {
        Surface(
          modifier = Modifier
            .size(52.dp)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClose)
            .semantics { contentDescription = strings.closeAria },
          shape = CircleShape,
          color = LocalFleetTokens.current.surfaceCapsule,
          border = BorderStroke(1.dp, LocalFleetTokens.current.surfaceCapsuleRim),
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

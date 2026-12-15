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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
fun ArchiveUnifiedSearchScreen(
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

  val results = remember(input, query, filter, sharedState.locallyRestoredIds, canReadSensitive) {
    ArchiveSearchEngine.searchUnified(
      input = input,
      query = query,
      filter = filter,
      locallyRestoredIds = sharedState.locallyRestoredIds,
      canReadSensitiveData = canReadSensitive,
    )
  }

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

      // Commodores + TaskForces section
      if (results.commodores.isNotEmpty() || results.taskForces.isNotEmpty()) {
        item(key = "section-commodores") {
          SearchSectionHeading(title = strings.kindCommodore, palette = palette)
        }
        items(
          items = results.commodores,
          key = { "cmd:${it.commodoreId}" },
        ) { commodore ->
          val subtitle = commodore.lastMessagePreview?.takeIf(String::isNotBlank)
            ?: commodore.theaters.joinToString(" · ") { it.label }.ifBlank { strings.noMessage }
          UnifiedSearchRow(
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
          val subtitle = tf.previewText?.takeIf(String::isNotBlank)
            ?: tf.topic?.takeIf(String::isNotBlank)
            ?: strings.noMessage
          UnifiedSearchRow(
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
          UnifiedSearchRow(
            title = conv.title,
            kindLabel = if (conv.isCluster) strings.labelCluster else strings.labelConversation,
            subtitle = subtitle,
            palette = palette,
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
          UnifiedSearchRow(
            title = cluster.title,
            kindLabel = strings.labelFresh,
            subtitle = subtitle,
            palette = palette,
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

      // Empty state when no matching items exist
      if (!results.hasAnyResult &&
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

  val results = remember(sharedState.archiveState, query, sharedState.locallyRestoredIds, canShowArchived) {
    ArchiveSearchEngine.searchArchive(
      archiveState = sharedState.archiveState,
      query = query,
      locallyRestoredIds = sharedState.locallyRestoredIds,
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
    Column(
      modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = 14.dp, bottom = 12.dp),
      verticalArrangement = Arrangement.SpaceBetween,
    ) {
      Text(
        text = item.title,
        color = palette.primaryText,
        fontSize = 13.sp,
        fontWeight = FontWeight.SemiBold,
        lineHeight = 17.sp,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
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

@Composable
private fun UnifiedSearchRow(
  title: String,
  kindLabel: String,
  subtitle: String,
  palette: ArchiveSearchPalette,
  avatar: @Composable () -> Unit,
  onClick: () -> Unit,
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
        Text(
          text = title,
          color = palette.primaryText,
          fontSize = 15.sp,
          fontWeight = FontWeight.Medium,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        InlineMetaSpacer()
        SearchKindTag(label = kindLabel, palette = palette)
      }
      Text(
        text = subtitle,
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

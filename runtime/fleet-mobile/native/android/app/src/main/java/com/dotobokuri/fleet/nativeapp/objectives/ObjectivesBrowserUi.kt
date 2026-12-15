package com.dotobokuri.fleet.nativeapp.objectives

import android.content.Context
import android.provider.Settings
import androidx.activity.compose.BackHandler
import com.dotobokuri.fleet.nativeapp.attention.AttentionDestination
import com.dotobokuri.fleet.nativeapp.attention.ledgerFilter
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.commanderchat.ui.CommanderChatDestination
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import java.util.Locale

private object ObjectivesMotion {
  const val PUSH_MS = 260
  const val POP_MS = 230
  const val TAB_MS = 250
  const val REDUCED_FADE_MS = 60
  const val EXPAND_MS = 240
  val EaseOut = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)
}

@Composable
private fun rememberReducedMotion(override: Boolean?): Boolean {
  if (override != null) return override
  val context = LocalContext.current
  return remember(context) { isSystemReducedMotion(context) }
}

private fun isSystemReducedMotion(context: Context): Boolean = runCatching {
  Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
}.getOrDefault(false)

/**
 * Read-only native Objectives browser aligned with `MobileCommandBoard` (`command-board.tsx:2393`)
 * and `MobileObjectiveDetail` (`mobile.tsx`).
 *
 * Entry modes:
 * - **All Objectives board (`initialSelection == null`)**: queries all active objectives across
 *   [commodores] with bounded concurrency, displays Commodore filter chips (default: All) and
 *   4 status count tabs (Not started [default] · In progress · Review · Done).
 *   Tapping a row opens Detail by `(commodoreId, objectiveId)`; back returns to List preserving
 *   filter, active tab, and scroll position.
 * - **Direct detail (`initialSelection != null`)**: resolves `initialSelection` directly from
 *   the login-scoped [boardController] and opens Detail directly; back returns directly to the
 *   caller via [onBack].
 *
 * [boardController] is owned and bound at the login scope by `FleetViewModel.objectiveBoardFor`;
 * this screen never creates, re-binds, or clears it on close so sibling subscribers stay intact.
 */
@Composable
internal fun ObjectivesBrowserScreen(
  session: ConsoleSessionHandle,
  commodores: List<CommodoreItem>,
  boardController: ObjectivesBoardController,
  onBack: () -> Unit,
  modifier: Modifier = Modifier,
  initialSelection: ObjectiveSelectionKey? = null,
  attentionDestination: AttentionDestination? = null,
  initialCommodoreFilterId: String? = null,
  theaterNames: Map<String, String> = emptyMap(),
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  reduceMotion: Boolean? = null,
  onAuthBlocked: (ObjectivesBlockReason) -> Unit = {},
  onArchiveStandalone: ((ObjectiveItem) -> Unit)? = null,
  onArchiveRecord: ((ObjectiveItem) -> Unit)? = null,
) {
  val configuration = LocalConfiguration.current
  val locale = configuration.locales[0] ?: Locale.getDefault()
  val strings = remember(locale) { ObjectivesStrings.forLocale(locale) }
  val reducedMotion = rememberReducedMotion(reduceMotion)
  val controller = boardController

  val directSelection = remember(initialSelection) {
    initialSelection?.takeIf { it.commodoreId.isNotBlank() && it.objectiveId.isNotBlank() }
  }
  val directDetailMode = directSelection != null

  val targetCommodoreIds = remember(directSelection, commodores) {
    if (directSelection != null) {
      listOf(directSelection.commodoreId.trim())
    } else {
      commodores.map { it.id.trim() }.filter(String::isNotEmpty).distinct()
    }
  }
  val commodoreNames = remember(commodores) {
    commodores.associate { it.id to it.name }
  }

  LaunchedEffect(controller, strings.languageCode) {
    controller.updateLanguage(strings.languageCode)
  }

  val snapshot by controller.state.collectAsState()
  val currentOnAuthBlocked by rememberUpdatedState(onAuthBlocked)
  LaunchedEffect(controller, snapshot) {
    val blocked = snapshot as? ObjectivesBoardUiState.Blocked ?: return@LaunchedEffect
    if (blocked.sessionKey == null || blocked.sessionKey == session.sessionKey) {
      currentOnAuthBlocked(blocked.reason)
    }
  }
  val boardState = if (snapshot.sessionKey == session.sessionKey) snapshot
    else ObjectivesBoardUiState.Loading(session.sessionKey)

  // All navigation, filter, tab, and scroll state preserved across return, rotation, and fold recreation.
  var selectedCommodoreFilterId by rememberSaveable(session.sessionKey, initialCommodoreFilterId) {
    mutableStateOf(initialCommodoreFilterId?.trim()?.takeIf(String::isNotEmpty))
  }
  var activeColumnName by rememberSaveable(session.sessionKey) {
    mutableStateOf(ObjectiveBoardColumn.FRESH.name)
  }
  var selectedDetailCommodoreId by rememberSaveable(session.sessionKey, initialSelection?.commodoreId) {
    mutableStateOf(initialSelection?.commodoreId?.trim()?.takeIf(String::isNotEmpty))
  }
  var selectedDetailObjectiveId by rememberSaveable(session.sessionKey, initialSelection?.objectiveId) {
    mutableStateOf(initialSelection?.objectiveId?.trim()?.takeIf(String::isNotEmpty))
  }
  var lastFocusedCommodoreId by rememberSaveable(session.sessionKey) { mutableStateOf<String?>(null) }
  var lastFocusedObjectiveId by rememberSaveable(session.sessionKey) { mutableStateOf<String?>(null) }
  var pendingFocusRestore by rememberSaveable(session.sessionKey) { mutableStateOf(false) }

  // Clear filter if the filtered commodore disappears from the roster.
  LaunchedEffect(selectedCommodoreFilterId, targetCommodoreIds) {
    val current = selectedCommodoreFilterId
    if (current != null && !directDetailMode && current !in targetCommodoreIds) {
      selectedCommodoreFilterId = null
    }
  }

  val activeColumn = remember(activeColumnName) {
    ObjectiveBoardColumn.entries.firstOrNull { it.name == activeColumnName } ?: ObjectiveBoardColumn.FRESH
  }
  val activeSelection: ObjectiveSelectionKey? = if (directDetailMode) {
    initialSelection
  } else {
    val cId = selectedDetailCommodoreId
    val oId = selectedDetailObjectiveId
    if (!cId.isNullOrBlank() && !oId.isNullOrBlank()) ObjectiveSelectionKey(cId, oId) else null
  }

  val listStates = ObjectiveBoardColumn.entries.associateWith { column ->
    rememberSaveable(session.sessionKey, column.name, saver = LazyListState.Saver) {
      LazyListState()
    }
  }

  val handleBack: () -> Unit = {
    if (!directDetailMode && activeSelection != null) {
      lastFocusedCommodoreId = activeSelection.commodoreId
      lastFocusedObjectiveId = activeSelection.objectiveId
      pendingFocusRestore = true
      selectedDetailCommodoreId = null
      selectedDetailObjectiveId = null
    } else {
      onBack()
    }
  }

  BackHandler(onBack = handleBack)

  AnimatedContent(
    targetState = activeSelection,
    modifier = modifier.fillMaxSize(),
    transitionSpec = {
      objectivesTransitionSpec(
        isPush = targetState != null && initialState == null,
        reducedMotion = reducedMotion,
      )
    },
    label = "objectives_browser_nav",
  ) { selection ->
    if (selection == null) {
      val restoreFocusKey = if (pendingFocusRestore) {
        val cId = lastFocusedCommodoreId
        val oId = lastFocusedObjectiveId
        if (!cId.isNullOrBlank() && !oId.isNullOrBlank()) ObjectiveSelectionKey(cId, oId) else null
      } else {
        null
      }
      AllObjectivesListScreen(
        boardState = boardState,
        commodores = commodores,
        commodoreNames = commodoreNames,
        theaterNames = theaterNames,
        avatarLooks = avatarLooks,
        selectedCommodoreFilterId = selectedCommodoreFilterId,
        activeColumn = activeColumn,
        listStates = listStates,
        strings = strings,
        reducedMotion = reducedMotion,
        restoreFocusKey = restoreFocusKey,
        onFocusRestored = { pendingFocusRestore = false },
        onSelectCommodoreFilter = { selectedCommodoreFilterId = it },
        onSelectColumn = { activeColumnName = it.name },
        onBack = onBack,
        onRefresh = controller::refresh,
        onRetry = controller::retry,
        onSelectObjective = { key ->
          lastFocusedCommodoreId = key.commodoreId
          lastFocusedObjectiveId = key.objectiveId
          selectedDetailCommodoreId = key.commodoreId
          selectedDetailObjectiveId = key.objectiveId
        },
        onArchiveRecord = onArchiveRecord,
      )
    } else {
      val detailScrollState = rememberSaveable(
        session.sessionKey,
        selection.commodoreId,
        selection.objectiveId,
        saver = LazyListState.Saver,
      ) {
        LazyListState()
      }
      val resolution = ObjectivesBoardController.resolveDetailFromState(boardState, selection)
      val objective = (resolution as? ObjectiveDetailResolution.Found)?.objective
      val owner = commodoreNames[selection.commodoreId]
      val canOpen = objective != null && owner != null && selection == activeSelection &&
        session.isValid && session.conversationEvents?.isReady == true
      var showingChat by rememberSaveable(session.sessionKey, selection.commodoreId, selection.objectiveId) {
        mutableStateOf(false)
      }
      val entry = attentionDestination?.takeIf { directDetailMode && selection == directSelection }
      val filter = if (objective != null) entry?.ledgerFilter(objective) else null
      if (canOpen && entry != null && filter == null) {
        // A removed participant must never fall through to a different ledger.
        LaunchedEffect(selection, entry) { handleBack() }
      } else if ((showingChat || filter != null) && canOpen) {
        CommanderChatDestination(session, objective, owner, avatarLooks, strings.languageCode,
          onBack = { if (entry != null) handleBack() else showingChat = false }, initialFilter = filter,
          onArchiveRecord = onArchiveRecord) { id, close ->
          val inspectorState = androidx.compose.foundation.lazy.rememberLazyListState()
          ObjectiveDetailScreen(
            resolution, session.sessionKey, owner, theaterNames, strings, reducedMotion, inspectorState,
            (boardState as? ObjectivesBoardUiState.Content)?.isRefreshing == true, close, controller::refresh,
            controller::retry, focusMissionId = id,
          )
        }
      } else {
        ObjectiveDetailScreen(
          resolution, session.sessionKey, owner ?: strings.blockedCommodoreDeletedTitle, theaterNames,
          strings, reducedMotion, detailScrollState, (boardState as? ObjectivesBoardUiState.Content)?.isRefreshing == true,
          handleBack, controller::refresh, controller::retry,
          onOpenChat = if (canOpen) ({
            if (session.isValid && session.conversationEvents?.isReady == true &&
              controller.resolveDetail(selection) is ObjectiveDetailResolution.Found) showingChat = true
          }) else null,
          onArchiveStandalone = onArchiveStandalone,
        )
      }
    }
  }
}

private fun AnimatedContentTransitionScope<ObjectiveSelectionKey?>.objectivesTransitionSpec(
  isPush: Boolean,
  reducedMotion: Boolean,
): ContentTransform {
  if (reducedMotion) {
    return fadeIn(tween(ObjectivesMotion.REDUCED_FADE_MS)) togetherWith
      fadeOut(tween(ObjectivesMotion.REDUCED_FADE_MS))
  }
  val duration = if (isPush) ObjectivesMotion.PUSH_MS else ObjectivesMotion.POP_MS
  return if (isPush) {
    (slideInHorizontally(tween(duration, easing = ObjectivesMotion.EaseOut)) { it / 3 } +
      fadeIn(tween(duration, easing = ObjectivesMotion.EaseOut))) togetherWith
      (slideOutHorizontally(tween(duration, easing = ObjectivesMotion.EaseOut)) { -it / 6 } +
        fadeOut(tween(duration, easing = ObjectivesMotion.EaseOut)))
  } else {
    (slideInHorizontally(tween(duration, easing = ObjectivesMotion.EaseOut)) { -it / 6 } +
      fadeIn(tween(duration, easing = ObjectivesMotion.EaseOut))) togetherWith
      (slideOutHorizontally(tween(duration, easing = ObjectivesMotion.EaseOut)) { it / 3 } +
        fadeOut(tween(duration, easing = ObjectivesMotion.EaseOut)))
  }
}

// ── All Objectives List Screen (MobileCommandBoard) ─────────────────────────

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AllObjectivesListScreen(
  boardState: ObjectivesBoardUiState,
  commodores: List<CommodoreItem>,
  commodoreNames: Map<String, String>,
  theaterNames: Map<String, String>,
  avatarLooks: Map<String, AvatarLook>,
  selectedCommodoreFilterId: String?,
  activeColumn: ObjectiveBoardColumn,
  listStates: Map<ObjectiveBoardColumn, LazyListState>,
  strings: ObjectivesStrings,
  reducedMotion: Boolean,
  restoreFocusKey: ObjectiveSelectionKey?,
  onFocusRestored: () -> Unit,
  onSelectCommodoreFilter: (String?) -> Unit,
  onSelectColumn: (ObjectiveBoardColumn) -> Unit,
  onBack: () -> Unit,
  onRefresh: () -> Unit,
  onRetry: () -> Unit,
  onSelectObjective: (ObjectiveSelectionKey) -> Unit,
  onArchiveRecord: ((ObjectiveItem) -> Unit)? = null,
) {
  val isRefreshing = when (boardState) {
    is ObjectivesBoardUiState.Content -> boardState.isRefreshing
    is ObjectivesBoardUiState.Empty -> boardState.isRefreshing
    else -> false
  }
  val canRefresh = boardState is ObjectivesBoardUiState.Content || boardState is ObjectivesBoardUiState.Empty
  val commodoresById = remember(commodores) { commodores.associateBy { it.id } }

  Scaffold(
    containerColor = MaterialTheme.colorScheme.background,
    topBar = {
      CenterAlignedTopAppBar(
        expandedHeight = 56.dp * LocalDensity.current.fontScale.coerceAtLeast(1f),
        colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
          containerColor = MaterialTheme.colorScheme.background,
          titleContentColor = MaterialTheme.colorScheme.onBackground,
        ),
        navigationIcon = {
          IconButton(onClick = onBack) {
            Icon(
              imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
              contentDescription = strings.backAria,
            )
          }
        },
        title = {
          Text(
            text = strings.flowTitle,
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.semantics { heading() },
          )
        },
        actions = {
          if (canRefresh) {
            IconButton(
              onClick = onRefresh,
              enabled = !isRefreshing,
            ) {
              Icon(
                imageVector = Icons.Outlined.Refresh,
                contentDescription = strings.refreshAria,
              )
            }
          }
        },
      )
    },
  ) { innerPadding ->
    when (boardState) {
      is ObjectivesBoardUiState.Loading -> {
        CenteredStatusPane(
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
          loading = true,
          title = strings.loading,
          body = null,
          actionLabel = null,
          onAction = null,
        )
      }
      is ObjectivesBoardUiState.Blocked -> {
        val (title, body) = blockedCopy(boardState.reason, strings)
        CenteredStatusPane(
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
          loading = false,
          title = title,
          body = body,
          actionLabel = null,
          onAction = null,
          isBlocked = true,
        )
      }
      is ObjectivesBoardUiState.Error -> {
        CenteredStatusPane(
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
          loading = false,
          title = strings.genericLoadError,
          body = strings.describeError(boardState.cause),
          actionLabel = strings.retry,
          onAction = onRetry,
        )
      }
      is ObjectivesBoardUiState.Empty -> {
        PullToRefreshBox(
          isRefreshing = boardState.isRefreshing,
          onRefresh = onRefresh,
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
        ) {
          Column(
            modifier = Modifier
              .fillMaxSize()
              .padding(horizontal = 24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            if (boardState.inlineError != null) {
              InlineErrorBanner(
                message = strings.describeError(boardState.inlineError),
                retryLabel = strings.retry,
                onRetry = onRefresh,
              )
              Spacer(modifier = Modifier.height(16.dp))
            }
            Text(
              text = strings.emptyTitle,
              style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Medium),
              color = MaterialTheme.colorScheme.onSurface,
            )
            Spacer(modifier = Modifier.height(6.dp))
            Text(
              text = strings.emptyBody,
              style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(modifier = Modifier.height(16.dp))
            OutlinedButton(
              onClick = onRefresh,
              shape = RoundedCornerShape(12.dp),
              modifier = Modifier.heightIn(min = 48.dp),
            ) {
              Text(strings.refreshAria)
            }
          }
        }
      }
      is ObjectivesBoardUiState.Content -> {
        val totalCount = boardState.aggregate.allObjectives.size
        val filteredItems = remember(boardState.aggregate, selectedCommodoreFilterId) {
          boardState.aggregate.objectivesFor(selectedCommodoreFilterId)
        }
        val itemsByColumn = remember(filteredItems) {
          ObjectiveBoardColumn.entries.associateWith { col ->
            filteredItems.filter { it.boardColumn == col }
          }
        }

        Column(
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
        ) {
          // 1. Circular All(count) + Mongle avatar + bottom name filter strip
          if (commodores.isNotEmpty()) {
            CommodoreFilterBar(
              commodores = commodores,
              avatarLooks = avatarLooks,
              totalCount = totalCount,
              selectedCommodoreId = selectedCommodoreFilterId,
              strings = strings,
              onSelect = onSelectCommodoreFilter,
            )
          }

          // 2. 4 Neutral-ink underlined status count tabs (Not started [default] · In progress · Review · Done).
          // Uses natural-width scrollable row so English "Done 0" never clips at 1x font scale while
          // staying horizontally scrollable at larger font scales.
          Column(modifier = Modifier.fillMaxWidth()) {
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp)
                .semantics { contentDescription = strings.statusTabsAria },
              horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              ObjectiveBoardColumn.entries.forEach { column ->
                val count = itemsByColumn[column]?.size ?: 0
                val selected = column == activeColumn
                val label = strings.columnLabel(column)
                val tabTextColor = if (selected) {
                  MaterialTheme.colorScheme.onBackground
                } else {
                  MaterialTheme.colorScheme.onSurfaceVariant
                }
                Column(
                  modifier = Modifier
                    .width(IntrinsicSize.Max)
                    .heightIn(min = 48.dp)
                    .selectable(
                      selected = selected,
                      role = Role.Tab,
                      onClick = { onSelectColumn(column) },
                    )
                    .padding(horizontal = 8.dp)
                    .semantics(mergeDescendants = true) {},
                  horizontalAlignment = Alignment.CenterHorizontally,
                  verticalArrangement = Arrangement.SpaceBetween,
                ) {
                  Row(
                    modifier = Modifier.padding(top = 12.dp, bottom = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                  ) {
                    Text(
                      text = label,
                      style = MaterialTheme.typography.bodyMedium.copy(
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                      ),
                      color = tabTextColor,
                      maxLines = 1,
                      softWrap = false,
                    )
                    Text(
                      text = count.toString(),
                      style = MaterialTheme.typography.bodyMedium.copy(
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                      ),
                      color = tabTextColor,
                      maxLines = 1,
                      softWrap = false,
                    )
                  }
                  Box(
                    modifier = Modifier
                      .fillMaxWidth()
                      .height(2.dp)
                      .background(
                        if (selected) MaterialTheme.colorScheme.onBackground else Color.Transparent,
                      ),
                  )
                }
              }
            }
            HorizontalDivider(
              thickness = 0.5.dp,
              color = MaterialTheme.colorScheme.outlineVariant,
            )
          }

          // 3. Flat seamless list with hairline dividers + pull-to-refresh + partial failure banner
          PullToRefreshBox(
            isRefreshing = boardState.isRefreshing,
            onRefresh = onRefresh,
            modifier = Modifier
              .weight(1f)
              .fillMaxWidth(),
          ) {
            AnimatedContent(
              targetState = activeColumn,
              transitionSpec = {
                if (reducedMotion) {
                  fadeIn(tween(ObjectivesMotion.REDUCED_FADE_MS)) togetherWith
                    fadeOut(tween(ObjectivesMotion.REDUCED_FADE_MS))
                } else {
                  val forward = targetState.ordinal >= initialState.ordinal
                  val sign = if (forward) 1 else -1
                  (slideInHorizontally(tween(ObjectivesMotion.TAB_MS, easing = ObjectivesMotion.EaseOut)) { sign * it / 5 } +
                    fadeIn(tween(ObjectivesMotion.TAB_MS, easing = ObjectivesMotion.EaseOut))) togetherWith
                    (slideOutHorizontally(tween(ObjectivesMotion.TAB_MS, easing = ObjectivesMotion.EaseOut)) { -sign * it / 5 } +
                      fadeOut(tween(ObjectivesMotion.TAB_MS, easing = ObjectivesMotion.EaseOut)))
                }
              },
              label = "objectives_tab_content",
            ) { column ->
              val columnItems = itemsByColumn[column].orEmpty()
              val tabListState = listStates.getValue(column)
              val failedCount = boardState.aggregate.failedCommodoreIds.size

              LazyColumn(
                state = tabListState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(bottom = 24.dp),
              ) {
                if (failedCount > 0) {
                  item(key = "__partial_failure__") {
                    Box(modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
                      InlineErrorBanner(
                        message = strings.partialFailureBanner(failedCount),
                        retryLabel = strings.retry,
                        onRetry = onRetry,
                      )
                    }
                  }
                } else if (boardState.inlineError != null) {
                  item(key = "__inline_error__") {
                    Box(modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
                      InlineErrorBanner(
                        message = strings.describeError(boardState.inlineError),
                        retryLabel = strings.retry,
                        onRetry = onRefresh,
                      )
                    }
                  }
                }

                if (columnItems.isEmpty()) {
                  item(key = "__tab_empty__") {
                    Box(
                      modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 56.dp, horizontal = 20.dp),
                      contentAlignment = Alignment.Center,
                    ) {
                      Text(
                        text = strings.tabEmpty(column),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                      )
                    }
                  }
                } else {
                  items(
                    items = columnItems,
                    key = { "${boardState.sessionKey}:${it.commodoreId}:${it.id}" },
                  ) { objective ->
                    val shouldRestoreFocus = restoreFocusKey == objective.selectionKey
                    val rowFocusRequester = remember(objective.selectionKey) { FocusRequester() }
                    LaunchedEffect(shouldRestoreFocus) {
                      if (shouldRestoreFocus) {
                        runCatching { rowFocusRequester.requestFocus() }
                        onFocusRestored()
                      }
                    }
                    ObjectiveFlatRow(
                      objective = objective,
                      commodore = commodoresById[objective.commodoreId],
                      commodoreName = commodoreNames[objective.commodoreId] ?: strings.blockedCommodoreDeletedTitle,
                      theaterName = theaterNames[objective.theaterId],
                      avatarLooks = avatarLooks,
                      strings = strings,
                      onClick = { onSelectObjective(objective.selectionKey) },
                      onArchiveRecord = if (onArchiveRecord != null && !objective.archived && objective.hasSession) {
                        { onArchiveRecord(objective) }
                      } else null,
                      modifier = Modifier.focusRequester(rowFocusRequester),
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

@Composable
private fun CommodoreFilterBar(
  commodores: List<CommodoreItem>,
  avatarLooks: Map<String, AvatarLook>,
  totalCount: Int,
  selectedCommodoreId: String?,
  strings: ObjectivesStrings,
  onSelect: (String?) -> Unit,
) {
  LazyRow(
    modifier = Modifier
      .fillMaxWidth()
      .semantics { contentDescription = strings.commodoreFilterAria },
    contentPadding = PaddingValues(horizontal = 18.dp, vertical = 10.dp),
    horizontalArrangement = Arrangement.spacedBy(16.dp),
  ) {
    item(key = "__all__") {
      val selected = selectedCommodoreId == null
      Column(
        modifier = Modifier
          .widthIn(min = 48.dp, max = 72.dp)
          .clip(RoundedCornerShape(12.dp))
          .selectable(
            selected = selected,
            role = Role.Tab,
            onClick = { onSelect(null) },
          )
          .padding(vertical = 2.dp)
          .semantics(mergeDescendants = true) {
            contentDescription = "${strings.allCommodoresFilter} $totalCount"
          },
        horizontalAlignment = Alignment.CenterHorizontally,
      ) {
        Surface(
          modifier = Modifier.size(44.dp),
          shape = CircleShape,
          color = if (selected) MaterialTheme.colorScheme.onBackground else MaterialTheme.colorScheme.surfaceVariant,
        ) {
          Box(contentAlignment = Alignment.Center) {
            Text(
              text = totalCount.toString(),
              style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
              color = if (selected) MaterialTheme.colorScheme.background else MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
            )
          }
        }
        Spacer(modifier = Modifier.height(6.dp))
        Text(
          text = strings.allCommodoresFilter,
          style = MaterialTheme.typography.labelMedium.copy(
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
          ),
          color = if (selected) MaterialTheme.colorScheme.onBackground else MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          textAlign = TextAlign.Center,
        )
      }
    }
    items(
      items = commodores,
      key = { it.id },
    ) { commodore ->
      val selected = selectedCommodoreId == commodore.id
      val initial = commodore.name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F"
      Column(
        modifier = Modifier
          .widthIn(min = 48.dp, max = 76.dp)
          .clip(RoundedCornerShape(12.dp))
          .selectable(
            selected = selected,
            role = Role.Tab,
            onClick = { onSelect(if (selected) null else commodore.id) },
          )
          .padding(vertical = 2.dp)
          .semantics(mergeDescendants = true) {},
        horizontalAlignment = Alignment.CenterHorizontally,
      ) {
        Box(
          modifier = Modifier
            .size(44.dp)
            .clip(CircleShape)
            .then(
              if (selected) Modifier.border(2.dp, MaterialTheme.colorScheme.onBackground, CircleShape)
              else Modifier,
            ),
          contentAlignment = Alignment.Center,
        ) {
          MongleAvatarView(
            commodoreId = commodore.id,
            avatarLooks = avatarLooks,
            runPhase = commodore.runPhase,
            runStep = commodore.runStep,
            fallbackInitial = initial,
            size = 36.dp,
          )
        }
        Spacer(modifier = Modifier.height(6.dp))
        Text(
          text = commodore.name,
          style = MaterialTheme.typography.labelMedium.copy(
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
          ),
          color = if (selected) MaterialTheme.colorScheme.onBackground else MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          textAlign = TextAlign.Center,
        )
      }
    }
  }
}

@Composable
private fun ObjectiveFlatRow(
  objective: ObjectiveItem,
  commodore: CommodoreItem?,
  commodoreName: String,
  theaterName: String?,
  avatarLooks: Map<String, AvatarLook>,
  strings: ObjectivesStrings,
  onClick: () -> Unit,
  onArchiveRecord: (() -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  var rowMenuOpen by remember(objective.selectionKey) { mutableStateOf(false) }
  val relativeTime = remember(objective.lastActivityAt, strings.isKorean) {
    strings.formatRelativeTime(objective.lastActivityAt)
  }
  val affiliation = listOfNotNull(
    commodoreName.takeIf(String::isNotBlank),
    theaterName?.takeIf(String::isNotBlank),
  ).joinToString(strings.affiliationSeparator)
  val progressLabel = objective.progressLabel
  val progressFraction = objective.progressFraction
  val initial = commodoreName.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F"

  Column(
    modifier = modifier
      .fillMaxWidth()
      .clickable(role = Role.Button, onClick = onClick)
      .semantics(mergeDescendants = true) {
        stateDescription = buildList {
          add(strings.columnLabel(objective.boardColumn))
          if (objective.hasLivePersonHold) add(strings.personTurnBadge)
          if (progressLabel != null) add(strings.missionsSummary(objective.missionsDoneCount, objective.missionsTotalCount))
        }.joinToString(", ")
      },
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 20.dp, vertical = 16.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      // 1. Title (+ optional root-record archive menu on conversable rows)
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
      ) {
        Text(
          text = objective.title,
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onBackground,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        if (onArchiveRecord != null) {
          Box {
            IconButton(
              onClick = { rowMenuOpen = true },
              modifier = Modifier.size(32.dp),
            ) {
              Icon(
                imageVector = Icons.Outlined.MoreVert,
                contentDescription = if (strings.isKorean) "작업 메뉴" else "Objective menu",
                modifier = Modifier.size(18.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            DropdownMenu(
              expanded = rowMenuOpen,
              onDismissRequest = { rowMenuOpen = false },
            ) {
              DropdownMenuItem(
                text = { Text(if (strings.isKorean) "보관" else "Archive") },
                onClick = {
                  rowMenuOpen = false
                  onArchiveRecord()
                },
              )
            }
          }
        }
      }

      // 2. Relative time (and optional progress only when present)
      if (relativeTime.isNotEmpty() || progressLabel != null) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          if (relativeTime.isNotEmpty()) {
            Text(
              text = relativeTime,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
            )
          }
          if (progressFraction != null && progressLabel != null) {
            LinearProgressIndicator(
              progress = { progressFraction.coerceIn(0f, 1f) },
              modifier = Modifier
                .width(56.dp)
                .height(4.dp)
                .clip(RoundedCornerShape(999.dp)),
              color = MaterialTheme.colorScheme.onBackground,
              trackColor = MaterialTheme.colorScheme.surfaceVariant,
            )
            Text(
              text = progressLabel,
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
            )
          }
        }
      }

      // 3. Affiliation (Mongle icon + Commodore name)
      if (affiliation.isNotEmpty()) {
        Row(
          modifier = Modifier.padding(top = 2.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          MongleAvatarView(
            commodoreId = objective.commodoreId,
            avatarLooks = avatarLooks,
            runPhase = commodore?.runPhase,
            runStep = commodore?.runStep,
            fallbackInitial = initial,
            size = 20.dp,
          )
          Text(
            text = affiliation,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
    }

    HorizontalDivider(
      modifier = Modifier.padding(horizontal = 20.dp),
      thickness = 0.5.dp,
      color = MaterialTheme.colorScheme.outlineVariant,
    )
  }
}

// ── Detail Screen ───────────────────────────────────────────────────────────

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ObjectiveDetailScreen(
  resolution: ObjectiveDetailResolution,
  sessionKey: String,
  commodoreName: String,
  theaterNames: Map<String, String>,
  strings: ObjectivesStrings,
  reducedMotion: Boolean,
  listState: LazyListState,
  isRefreshing: Boolean,
  onBack: () -> Unit,
  onRefresh: () -> Unit,
  onRetry: () -> Unit,
  onOpenChat: (() -> Unit)? = null,
  focusMissionId: String? = null,
  onArchiveStandalone: ((ObjectiveItem) -> Unit)? = null,
) {
  val foundObjective = (resolution as? ObjectiveDetailResolution.Found)?.objective
  val canArchiveStandalone = foundObjective != null &&
    onArchiveStandalone != null &&
    !foundObjective.archived &&
    (foundObjective.isDone || !foundObjective.hasSession)
  var archiveMenuOpen by remember(sessionKey, foundObjective?.id) { mutableStateOf(false) }

  Scaffold(
    containerColor = MaterialTheme.colorScheme.background,
    topBar = {
      CenterAlignedTopAppBar(
        expandedHeight = 56.dp * LocalDensity.current.fontScale.coerceAtLeast(1f),
        colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
          containerColor = MaterialTheme.colorScheme.background,
          titleContentColor = MaterialTheme.colorScheme.onBackground,
        ),
        navigationIcon = {
          IconButton(onClick = onBack) {
            Icon(
              imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
              contentDescription = strings.backAria,
            )
          }
        },
        title = {
          Text(
            text = foundObjective?.let { strings.detailPanelStatus(it.boardColumn) } ?: strings.title,
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        },
        actions = {
          if (resolution is ObjectiveDetailResolution.Found) {
            IconButton(
              onClick = onRefresh,
              enabled = !isRefreshing,
            ) {
              Icon(
                imageVector = Icons.Outlined.Refresh,
                contentDescription = strings.refreshAria,
              )
            }
            if (canArchiveStandalone && foundObjective != null && onArchiveStandalone != null) {
              Box {
                IconButton(onClick = { archiveMenuOpen = true }) {
                  Icon(
                    imageVector = Icons.Outlined.MoreVert,
                    contentDescription = if (strings.isKorean) "작업 메뉴" else "Objective menu",
                  )
                }
                DropdownMenu(
                  expanded = archiveMenuOpen,
                  onDismissRequest = { archiveMenuOpen = false },
                ) {
                  DropdownMenuItem(
                    text = { Text(if (strings.isKorean) "보관" else "Archive") },
                    onClick = {
                      archiveMenuOpen = false
                      onArchiveStandalone(foundObjective)
                    },
                  )
                }
              }
            }
          }
        },
      )
    },
  ) { innerPadding ->
    when (resolution) {
      ObjectiveDetailResolution.None,
      ObjectiveDetailResolution.Loading,
      -> {
        CenteredStatusPane(
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
          loading = true,
          title = strings.loading,
          body = null,
          actionLabel = null,
          onAction = null,
        )
      }
      is ObjectiveDetailResolution.Blocked -> {
        val (title, body) = blockedCopy(resolution.reason, strings)
        CenteredStatusPane(
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
          loading = false,
          title = title,
          body = body,
          actionLabel = null,
          onAction = null,
          isBlocked = true,
        )
      }
      ObjectiveDetailResolution.Missing -> {
        CenteredStatusPane(
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
          loading = false,
          title = strings.detailMissingTitle,
          body = strings.detailMissingBody,
          actionLabel = strings.backAria,
          onAction = onBack,
        )
      }
      is ObjectiveDetailResolution.Error -> {
        CenteredStatusPane(
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
          loading = false,
          title = strings.genericLoadError,
          body = strings.describeError(resolution.cause),
          actionLabel = strings.retry,
          onAction = onRetry,
        )
      }
      is ObjectiveDetailResolution.Found -> {
        val objective = resolution.objective
        LaunchedEffect(focusMissionId, objective.id) {
          if (focusMissionId == null) return@LaunchedEffect
          val position = objective.missions.indexOfFirst { it.id == focusMissionId }
          if (position < 0) return@LaunchedEffect
          val sections = listOf(objective.note.isNotBlank() || objective.criteriaTotalCount > 0,
            objective.criteria.isNotEmpty(), objective.criteriaProposals.isNotEmpty()).count { it }
          listState.scrollToItem(2 + sections + position)
        }
        var briefExpanded by rememberSaveable(sessionKey, objective.commodoreId, objective.id) {
          mutableStateOf(false)
        }
        var retroExpanded by rememberSaveable(sessionKey, objective.commodoreId, objective.id) {
          mutableStateOf(false)
        }

        PullToRefreshBox(
          isRefreshing = isRefreshing,
          onRefresh = onRefresh,
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
        ) {
          LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
          ) {
            item(key = "hero") {
              if (onOpenChat != null) TextButton(onClick = onOpenChat) {
                Text(if (strings.isKorean) "지휘관 대화" else "Commander chat")
              }
              DetailHeroHeader(
                objective = objective,
                commodoreName = commodoreName,
                theaterName = theaterNames[objective.theaterId],
                strings = strings,
              )
            }

            if (objective.note.isNotBlank() || objective.criteriaTotalCount > 0) {
              item(key = "overview") {
                DetailOverviewSection(
                  objective = objective,
                  strings = strings,
                  expanded = briefExpanded,
                  reducedMotion = reducedMotion,
                  onToggleExpanded = { briefExpanded = !briefExpanded },
                )
              }
            }

            if (objective.criteria.isNotEmpty()) {
              item(key = "criteria_section") {
                DetailCriteriaSection(
                  criteria = objective.criteria,
                  metCount = objective.criteriaMetCount,
                  strings = strings,
                )
              }
            }

            if (objective.criteriaProposals.isNotEmpty()) {
              item(key = "proposals_section") {
                DetailProposalsSection(
                  objective = objective,
                  strings = strings,
                )
              }
            }

            if (objective.missions.isNotEmpty()) {
              item(key = "missions_header") {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                  HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
                  SectionHeader(
                    title = strings.sectionMissions,
                    trailing = strings.missionsSummary(objective.missionsDoneCount, objective.missionsTotalCount),
                  )
                }
              }
              itemsIndexed(
                items = objective.missions,
                key = { _, mission -> "mission:${mission.id}" },
              ) { index, mission ->
                DetailMissionRow(
                  focused = focusMissionId == mission.id,
                  index = index + 1,
                  mission = mission,
                  assigneeRole = objective.memberRole(mission.memberId) ?: strings.commanderRole,
                  strings = strings,
                  showDivider = index < objective.missions.lastIndex,
                )
              }
            }

            if (objective.decisions.isNotEmpty()) {
              item(key = "decisions_section") {
                DetailDecisionsSection(
                  decisions = objective.decisions.asReversed(),
                  strings = strings,
                )
              }
            }

            if (objective.results.isNotEmpty()) {
              item(key = "results_section") {
                DetailResultsSection(
                  results = objective.results,
                  strings = strings,
                )
              }
            }

            if (objective.handoff != null) {
              item(key = "retro") {
                DetailRetroSection(
                  handoff = objective.handoff,
                  strings = strings,
                  expanded = retroExpanded,
                  reducedMotion = reducedMotion,
                  onToggleExpanded = { retroExpanded = !retroExpanded },
                )
              }
            }

            item(key = "bottom_spacer") {
              Spacer(modifier = Modifier.height(20.dp))
            }
          }
        }
      }
    }
  }
}

@Composable
private fun DetailHeroHeader(
  objective: ObjectiveItem,
  commodoreName: String,
  theaterName: String?,
  strings: ObjectivesStrings,
) {
  val affiliation = listOfNotNull(
    commodoreName.takeIf(String::isNotBlank),
    theaterName?.takeIf(String::isNotBlank),
  ).joinToString(strings.affiliationSeparator)

  val metaParts = buildList {
    if (affiliation.isNotEmpty()) add(affiliation)
    // Headcount always includes the Commander (`members.size + 1`), accurate even when `members` is empty.
    add(strings.membersCount(objective.members.size + 1))
    if (objective.hasLivePersonHold) add(strings.personTurnBadge)
    if (objective.today) add(strings.todayBadge)
    if (objective.dueDate != null) add(strings.dueDateLabel(objective.dueDate))
    add(strings.readOnlyBadge)
  }

  val progressParts = buildList {
    if (objective.missionsTotalCount > 0) {
      add(strings.missionsSummary(objective.missionsDoneCount, objective.missionsTotalCount))
    }
    if (objective.criteriaTotalCount > 0) {
      add(strings.criteriaProgress(objective.criteriaMetCount, objective.criteriaTotalCount))
    }
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    // Full non-truncated title (never duplicated in TopAppBar) so long titles remain completely accessible.
    Text(
      text = objective.title,
      style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onBackground,
      modifier = Modifier.semantics { heading() },
    )

    Text(
      text = metaParts.joinToString(strings.affiliationSeparator),
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )

    if (progressParts.isNotEmpty()) {
      Text(
        text = progressParts.joinToString(strings.affiliationSeparator),
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

@Composable
private fun DetailOverviewSection(
  objective: ObjectiveItem,
  strings: ObjectivesStrings,
  expanded: Boolean,
  reducedMotion: Boolean,
  onToggleExpanded: () -> Unit,
) {
  val brief = objective.note.trim()
  var overflows by remember(objective.id, brief) { mutableStateOf(false) }

  Column(
    modifier = Modifier
      .fillMaxWidth()
      .then(
        if (reducedMotion) Modifier
        else Modifier.animateContentSize(tween(ObjectivesMotion.EXPAND_MS, easing = ObjectivesMotion.EaseOut)),
      ),
    verticalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)

    if (brief.isNotEmpty()) {
      SectionHeader(title = strings.sectionOverview, trailing = null)
      Text(
        text = brief,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onBackground,
        maxLines = if (expanded) Int.MAX_VALUE else 3,
        overflow = TextOverflow.Ellipsis,
        onTextLayout = { layout ->
          if (!expanded && layout.hasVisualOverflow) {
            overflows = true
          }
        },
      )
      if (overflows || expanded) {
        TextButton(
          onClick = onToggleExpanded,
          contentPadding = PaddingValues(horizontal = 0.dp, vertical = 4.dp),
          modifier = Modifier
            .heightIn(min = 48.dp)
            .semantics {
              stateDescription = if (expanded) strings.briefLess else strings.briefMore
            },
        ) {
          Text(
            text = if (expanded) strings.briefLess else strings.briefMore,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Spacer(modifier = Modifier.width(4.dp))
          Icon(
            imageVector = if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
          )
        }
      }
    }

    if (objective.criteriaTotalCount > 0) {
      val met = objective.criteriaMetCount
      val total = objective.criteriaTotalCount
      val ratio = met.toFloat() / total.toFloat()
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .semantics(mergeDescendants = true) {
            stateDescription = strings.criteriaProgress(met, total)
          },
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Text(
          text = strings.criteriaProgress(met, total),
          style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        LinearProgressIndicator(
          progress = { ratio.coerceIn(0f, 1f) },
          modifier = Modifier
            .fillMaxWidth()
            .height(2.dp)
            .clip(RoundedCornerShape(999.dp)),
          color = MaterialTheme.colorScheme.onBackground,
          trackColor = MaterialTheme.colorScheme.outlineVariant,
        )
      }
    }
  }
}

@Composable
private fun DetailCriteriaSection(
  criteria: List<ObjectiveCriterionItem>,
  metCount: Int,
  strings: ObjectivesStrings,
) {
  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
    Spacer(modifier = Modifier.height(6.dp))
    SectionHeader(
      title = strings.sectionCriteria,
      trailing = strings.criteriaCountMeta(metCount, criteria.size),
    )
    criteria.forEachIndexed { index, criterion ->
      if (index > 0) {
        HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
      }
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(vertical = 12.dp)
          .semantics(mergeDescendants = true) {
            stateDescription = if (criterion.isMet) strings.criterionMetAria else strings.criterionUnmetAria
          },
        verticalAlignment = Alignment.Top,
      ) {
        if (criterion.isMet) {
          Icon(
            imageVector = Icons.Outlined.Check,
            contentDescription = strings.criterionMetAria,
            tint = successAccentColor(),
            modifier = Modifier
              .padding(top = 2.dp)
              .size(18.dp),
          )
        } else {
          Box(
            modifier = Modifier
              .padding(top = 3.dp)
              .size(16.dp)
              .clip(CircleShape)
              .border(1.5.dp, MaterialTheme.colorScheme.outline, CircleShape),
          )
        }
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
          Text(
            text = criterion.text,
            style = MaterialTheme.typography.bodyMedium,
            color = if (criterion.isMet) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onBackground,
          )
          val evidence = criterion.metEvidence?.trim()
          if (!evidence.isNullOrEmpty()) {
            Text(
              text = strings.criterionEvidence(evidence),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun DetailProposalsSection(
  objective: ObjectiveItem,
  strings: ObjectivesStrings,
) {
  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
    Spacer(modifier = Modifier.height(6.dp))
    SectionHeader(
      title = strings.sectionCriteriaProposals(objective.criteriaProposals.size),
      trailing = null,
    )
    objective.criteriaProposals.forEachIndexed { index, proposal ->
      if (index > 0) {
        HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
      }
      val targetText = proposal.targetId?.let { targetId ->
        objective.criteria.firstOrNull { it.id == targetId }?.text
      }
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Text(
          text = strings.proposalKindLabel(proposal.kind),
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        val bodyText = proposal.text ?: targetText
        if (!bodyText.isNullOrBlank()) {
          Text(
            text = bodyText,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onBackground,
          )
        }
        if (!proposal.reason.isNullOrBlank()) {
          Text(
            text = proposal.reason,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }
  }
}

@Composable
private fun DetailMissionRow(
  index: Int,
  mission: ObjectiveMissionItem,
  assigneeRole: String,
  strings: ObjectivesStrings,
  showDivider: Boolean,
  focused: Boolean = false,
) {
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .background(if (focused) MaterialTheme.colorScheme.primary.copy(alpha = 0.08f) else Color.Transparent)
      .semantics(mergeDescendants = true) {
        stateDescription = if (mission.done) strings.missionDoneAria else strings.missionOpenAria
      },
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(vertical = 10.dp),
      verticalAlignment = Alignment.Top,
    ) {
      Text(
        text = index.toString(),
        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier
          .width(22.dp)
          .padding(top = 2.dp),
      )

      Spacer(modifier = Modifier.width(8.dp))

      Column(
        modifier = Modifier.weight(1f),
        verticalArrangement = Arrangement.spacedBy(3.dp),
      ) {
        Text(
          text = mission.title?.takeIf(String::isNotBlank) ?: mission.text,
          style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onBackground,
        )
        if (!mission.title.isNullOrBlank() && mission.text.isNotBlank() && mission.text != mission.title) {
          Text(
            text = mission.text,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        Text(
          text = assigneeRole,
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        val latest = mission.latestSummaryLine
        if (latest != null) {
          Text(
            text = latest,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }

      if (mission.done) {
        Spacer(modifier = Modifier.width(8.dp))
        Icon(
          imageVector = Icons.Outlined.Check,
          contentDescription = strings.missionDoneAria,
          tint = successAccentColor(),
          modifier = Modifier
            .padding(top = 2.dp)
            .size(18.dp),
        )
      }
    }
    if (showDivider) {
      HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
    }
  }
}

@Composable
private fun DetailDecisionsSection(
  decisions: List<ObjectiveDecisionItem>,
  strings: ObjectivesStrings,
) {
  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
    Spacer(modifier = Modifier.height(6.dp))
    SectionHeader(
      title = strings.sectionDecisions,
      trailing = decisions.size.toString(),
    )
    decisions.forEachIndexed { index, decision ->
      if (index > 0) {
        HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
      }
      val answer = decision.formattedAnswer(strings.decisionDeclined)
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(vertical = 10.dp)
          .semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(3.dp),
      ) {
        if (!decision.header.isNullOrBlank()) {
          Text(
            text = decision.header,
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        Text(
          text = decision.questionText,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onBackground,
        )
        if (answer.isNotEmpty()) {
          Text(
            text = "→ $answer",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }
  }
}

@Composable
private fun DetailResultsSection(
  results: List<ObjectiveResultItem>,
  strings: ObjectivesStrings,
) {
  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
    Spacer(modifier = Modifier.height(6.dp))
    SectionHeader(
      title = strings.sectionResults,
      trailing = results.size.toString(),
    )
    results.forEachIndexed { index, entry ->
      if (index > 0) {
        HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
      }
      val title = when (entry) {
        is ObjectiveResultItem.PullRequest ->
          entry.label ?: entry.observationTitle ?: "${entry.owner}/${entry.repo} #${entry.number}"
        is ObjectiveResultItem.Evidence ->
          entry.label ?: entry.name
        is ObjectiveResultItem.Artifact ->
          entry.label ?: strings.resultUntitledArtifact
      }
      val subtitle = when (entry) {
        is ObjectiveResultItem.PullRequest ->
          "${entry.owner}/${entry.repo} #${entry.number}${strings.affiliationSeparator}${strings.prStateLabel(entry.observationState)}"
        is ObjectiveResultItem.Evidence -> listOfNotNull(
          entry.name.takeIf { entry.label != null },
          strings.formatBytes(entry.bytes),
        ).joinToString(strings.affiliationSeparator)
        is ObjectiveResultItem.Artifact ->
          entry.note ?: entry.url
      }
      val icon = when (entry) {
        is ObjectiveResultItem.PullRequest,
        is ObjectiveResultItem.Artifact,
        -> Icons.Outlined.Link
        is ObjectiveResultItem.Evidence -> Icons.Outlined.Description
      }

      Row(
        modifier = Modifier
          .fillMaxWidth()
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
            text = title,
            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
            color = MaterialTheme.colorScheme.onBackground,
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
      }
    }
  }
}

@Composable
private fun DetailRetroSection(
  handoff: ObjectiveHandoffItem,
  strings: ObjectivesStrings,
  expanded: Boolean,
  reducedMotion: Boolean,
  onToggleExpanded: () -> Unit,
) {
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .then(
        if (reducedMotion) Modifier
        else Modifier.animateContentSize(tween(ObjectivesMotion.EXPAND_MS, easing = ObjectivesMotion.EaseOut)),
      ),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
    SectionHeader(
      title = strings.sectionRetrospective,
      trailing = if (handoff.byCommander) strings.retroByCommander else strings.retroByReviewer,
    )
    if (expanded) {
      if (handoff.wentWell.isEmpty() && handoff.fellShort.isEmpty()) {
        Text(
          text = strings.retroEmpty,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      } else {
        if (handoff.wentWell.isNotEmpty()) {
          RetroPairBlock(
            heading = strings.retroWentWell,
            pairs = handoff.wentWell,
          )
        }
        if (handoff.fellShort.isNotEmpty()) {
          RetroPairBlock(
            heading = strings.retroFellShort,
            pairs = handoff.fellShort,
          )
        }
      }
    }
    TextButton(
      onClick = onToggleExpanded,
      contentPadding = PaddingValues(horizontal = 0.dp, vertical = 4.dp),
      modifier = Modifier
        .heightIn(min = 48.dp)
        .semantics {
          stateDescription = if (expanded) strings.briefLess else strings.briefMore
        },
    ) {
      Text(
        text = if (expanded) strings.briefLess else strings.briefMore,
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Spacer(modifier = Modifier.width(4.dp))
      Icon(
        imageVector = if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.size(18.dp),
      )
    }
  }
}

@Composable
private fun RetroPairBlock(
  heading: String,
  pairs: List<ObjectiveRetroPair>,
) {
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(
      text = heading,
      style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    pairs.forEach { pair ->
      Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = pair.point,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurface,
        )
        if (pair.aside.isNotBlank()) {
          Text(
            text = pair.aside,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }
  }
}

// ── Shared Primitives ───────────────────────────────────────────────────────

@Composable
private fun SectionHeader(
  title: String,
  trailing: String?,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .semantics(mergeDescendants = true) { heading() },
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(
      text = title,
      style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Medium),
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.weight(1f),
    )
    if (trailing != null) {
      Text(
        text = trailing,
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

@Composable
private fun CenteredStatusPane(
  modifier: Modifier,
  loading: Boolean,
  title: String,
  body: String?,
  actionLabel: String?,
  onAction: (() -> Unit)?,
  isBlocked: Boolean = false,
) {
  Column(
    modifier = modifier
      .padding(horizontal = 24.dp)
      .semantics { liveRegion = LiveRegionMode.Polite },
    verticalArrangement = Arrangement.Center,
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    if (loading) {
      CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 2.5.dp)
      Spacer(modifier = Modifier.height(14.dp))
    } else if (isBlocked) {
      Icon(
        imageVector = Icons.Outlined.Lock,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.size(28.dp),
      )
      Spacer(modifier = Modifier.height(12.dp))
    }
    Text(
      text = title,
      style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Medium),
      color = MaterialTheme.colorScheme.onSurface,
    )
    if (!body.isNullOrBlank()) {
      Spacer(modifier = Modifier.height(6.dp))
      Text(
        text = body,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
    if (actionLabel != null && onAction != null) {
      Spacer(modifier = Modifier.height(16.dp))
      OutlinedButton(
        onClick = onAction,
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.heightIn(min = 48.dp),
      ) {
        Text(actionLabel)
      }
    }
  }
}

@Composable
private fun InlineErrorBanner(
  message: String,
  retryLabel: String,
  onRetry: () -> Unit,
) {
  Surface(
    modifier = Modifier
      .fillMaxWidth()
      .semantics { liveRegion = LiveRegionMode.Polite },
    color = MaterialTheme.colorScheme.errorContainer,
    shape = RoundedCornerShape(14.dp),
  ) {
    Row(
      modifier = Modifier.padding(start = 14.dp, top = 8.dp, bottom = 8.dp, end = 6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Icon(
        imageVector = Icons.Outlined.ErrorOutline,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier.size(18.dp),
      )
      Spacer(modifier = Modifier.width(10.dp))
      Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier.weight(1f),
      )
      TextButton(
        onClick = onRetry,
        modifier = Modifier.heightIn(min = 48.dp),
      ) {
        Text(
          text = retryLabel,
          color = MaterialTheme.colorScheme.onErrorContainer,
          fontWeight = FontWeight.SemiBold,
        )
      }
    }
  }
}

@Composable
private fun successAccentColor(): Color =
  if (isSystemInDarkTheme()) Color(0xFF4ADE80) else Color(0xFF15803D)

private fun blockedCopy(
  reason: ObjectivesBlockReason,
  strings: ObjectivesStrings,
): Pair<String, String> = when (reason) {
  ObjectivesBlockReason.UNAUTHORIZED,
  ObjectivesBlockReason.SESSION_ENDED,
  ObjectivesBlockReason.SESSION_INVALIDATED,
  -> strings.blockedSessionTitle to strings.blockedSessionBody
  ObjectivesBlockReason.ACCESS_DENIED ->
    strings.blockedAccessTitle to strings.blockedAccessBody
  ObjectivesBlockReason.COMMODORE_DELETED ->
    strings.blockedCommodoreDeletedTitle to strings.blockedCommodoreDeletedBody
}

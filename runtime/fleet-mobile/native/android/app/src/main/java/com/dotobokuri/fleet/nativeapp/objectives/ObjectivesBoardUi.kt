package com.dotobokuri.fleet.nativeapp.objectives

import android.content.Context
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.ContentTransform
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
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
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView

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
  initialObjective: ObjectiveItem? = null,
  initialCommodoreFilterId: String? = null,
  theaterNames: Map<String, String> = emptyMap(),
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  reduceMotion: Boolean? = null,
  onAuthBlocked: (ObjectivesBlockReason) -> Unit = {},
  onArchiveStandalone: ((ObjectiveItem) -> Unit)? = null,
  onArchiveRecord: ((ObjectiveItem) -> Unit)? = null,
  onTalkToCommodore: ((commodoreId: String) -> Unit)? = null,
) {
  val locale = com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()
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
  val isMutating by controller.isMutating.collectAsState()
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
  var userPickedColumn by rememberSaveable(session.sessionKey) {
    mutableStateOf(false)
  }
  // Prefer Review -> In Progress -> Not Started -> Done on initial board load until the user picks a tab.
  LaunchedEffect(boardState, selectedCommodoreFilterId, userPickedColumn) {
    if (userPickedColumn) return@LaunchedEffect
    val content = boardState as? ObjectivesBoardUiState.Content ?: return@LaunchedEffect
    val filtered = content.aggregate.objectivesFor(selectedCommodoreFilterId)
    val preferred = when {
      filtered.any { it.boardColumn == ObjectiveBoardColumn.REVIEW } -> ObjectiveBoardColumn.REVIEW
      filtered.any { it.boardColumn == ObjectiveBoardColumn.ACTIVE } -> ObjectiveBoardColumn.ACTIVE
      filtered.any { it.boardColumn == ObjectiveBoardColumn.FRESH } -> ObjectiveBoardColumn.FRESH
      filtered.any { it.boardColumn == ObjectiveBoardColumn.DONE } -> ObjectiveBoardColumn.DONE
      else -> ObjectiveBoardColumn.FRESH
    }
    activeColumnName = preferred.name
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
        onSelectColumn = {
          userPickedColumn = true
          activeColumnName = it.name
        },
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
        canCreate = controller.canWrite(session),
        isMutating = isMutating,
        onCreateObjective = { commodoreId, theaterId, title, note, createdId ->
          controller.createObjective(
            session = session,
            commodoreId = commodoreId,
            theaterId = theaterId,
            existingObjectiveId = createdId,
            title = title,
            note = note,
          )
          activeColumnName = ObjectiveBoardColumn.FRESH.name
          userPickedColumn = true
        },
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
      val owner = commodoreNames[selection.commodoreId]
      // An archived tap response outranks a stale active board row. It never grants write access.
      val verified = initialObjective?.takeIf { it.selectionKey == selection }
      val preferVerified = verified != null && (verified.archived || resolution !is ObjectiveDetailResolution.Found)
      val needsDirectFallback = directDetailMode && resolution !is ObjectiveDetailResolution.Blocked &&
        (resolution == ObjectiveDetailResolution.Missing || preferVerified) &&
        owner != null &&
        session.isValid &&
        session.accessGrade == ConsoleEntry.ACCESS_FULL
      var directFallbackReloadTick by remember(session.sessionKey, selection, verified) {
        mutableIntStateOf(0)
      }
      var directFallback by remember(session.sessionKey, selection, verified) {
        mutableStateOf<DirectObjectiveFallbackResult>(when {
          verified == null -> DirectObjectiveFallbackResult.Loading
          verified.archived -> DirectObjectiveFallbackResult.Archived(verified)
          else -> DirectObjectiveFallbackResult.Unarchived(verified)
        })
      }
      LaunchedEffect(
        session.sessionKey,
        selection.commodoreId,
        selection.objectiveId,
        needsDirectFallback,
        verified,
        directFallbackReloadTick,
      ) {
        if (!needsDirectFallback) {
          directFallback = DirectObjectiveFallbackResult.Loading
          return@LaunchedEffect
        }
        if (verified != null && directFallbackReloadTick == 0 && directFallback !is DirectObjectiveFallbackResult.Loading) {
          if (!verified.archived) controller.refresh()
          return@LaunchedEffect
        }
        directFallback = DirectObjectiveFallbackResult.Loading
        val result = fetchDirectObjectiveFallback(session, selection)
        if (!session.isValid) {
          directFallback = DirectObjectiveFallbackResult.Blocked(ObjectivesBlockReason.SESSION_INVALIDATED)
          return@LaunchedEffect
        }
        directFallback = result
        if (result is DirectObjectiveFallbackResult.Unarchived) {
          controller.refresh()
        }
      }
      val effectiveResolution = if (needsDirectFallback) {
        when (val fb = directFallback) {
          DirectObjectiveFallbackResult.Loading -> ObjectiveDetailResolution.Loading
          is DirectObjectiveFallbackResult.Archived -> ObjectiveDetailResolution.Found(fb.objective)
          is DirectObjectiveFallbackResult.Unarchived -> ObjectiveDetailResolution.Found(fb.objective)
          DirectObjectiveFallbackResult.Missing -> ObjectiveDetailResolution.Missing
          is DirectObjectiveFallbackResult.Blocked -> ObjectiveDetailResolution.Blocked(fb.reason)
          is DirectObjectiveFallbackResult.Error -> ObjectiveDetailResolution.Error(fb.cause)
        }
      } else {
        resolution
      }
      val isFallbackReadOnly = needsDirectFallback &&
        (directFallback is DirectObjectiveFallbackResult.Archived || directFallback is DirectObjectiveFallbackResult.Unarchived)
      // Every objective, from Home, sessions, search or attention, opens here: the objective details.
      ObjectiveDetailScreen(
        resolution = effectiveResolution,
        sessionKey = session.sessionKey,
        commodoreName = owner ?: strings.blockedCommodoreDeletedTitle,
        theaterNames = theaterNames,
        strings = strings,
        reducedMotion = reducedMotion,
        listState = detailScrollState,
        isRefreshing = if (needsDirectFallback) {
          directFallback is DirectObjectiveFallbackResult.Loading
        } else {
          (boardState as? ObjectivesBoardUiState.Content)?.isRefreshing == true
        },
        onBack = handleBack,
        onRefresh = if (needsDirectFallback) ({ directFallbackReloadTick += 1 }) else controller::refresh,
        onRetry = if (needsDirectFallback) ({ directFallbackReloadTick += 1 }) else controller::retry,
        onArchiveStandalone = if (isFallbackReadOnly) null else onArchiveStandalone,
        session = if (isFallbackReadOnly) null else session,
        readSession = session,
        boardController = if (isFallbackReadOnly) null else controller,
        isMutating = if (isFallbackReadOnly) false else isMutating,
        waitingSession = if (isFallbackReadOnly) null else session,
        onTalkToCommodore = if (!isFallbackReadOnly && owner != null) onTalkToCommodore?.let { talk -> { talk(selection.commodoreId) } } else null,
      )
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
  canCreate: Boolean = false,
  isMutating: Boolean = false,
  onCreateObjective: (suspend (commodoreId: String, theaterId: String, title: String, note: String, createdId: String?) -> Unit)? = null,
) {
  val isRefreshing = when (boardState) {
    is ObjectivesBoardUiState.Content -> boardState.isRefreshing
    is ObjectivesBoardUiState.Empty -> boardState.isRefreshing
    else -> false
  }
  val canRefresh = boardState is ObjectivesBoardUiState.Content || boardState is ObjectivesBoardUiState.Empty
  val commodoresById = remember(commodores) { commodores.associateBy { it.id } }
  val creatableCommodores = remember(commodores) { commodores.filter { it.theaters.isNotEmpty() } }
  var showCreateDialog by remember { mutableStateOf(false) }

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
          if (canCreate && onCreateObjective != null && creatableCommodores.isNotEmpty() && canRefresh) {
            IconButton(
              onClick = { showCreateDialog = true },
              enabled = !isMutating,
            ) {
              Icon(
                imageVector = Icons.Outlined.Add,
                contentDescription = strings.createObjectiveAction,
              )
            }
          }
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

          // 2. 4 status count tabs with Console semantic dots (Not started · In progress · Review · Done).
          val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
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
                val statusAccent = when (column) {
                  ObjectiveBoardColumn.ACTIVE -> tokens.aurora
                  ObjectiveBoardColumn.REVIEW -> tokens.apex
                  ObjectiveBoardColumn.DONE -> tokens.positive
                  ObjectiveBoardColumn.FRESH -> tokens.textTertiary
                }
                val tabTextColor = if (selected) {
                  tokens.textPrimary
                } else {
                  tokens.textSecondary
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
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                  ) {
                    Box(
                      modifier = Modifier
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(statusAccent),
                    )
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
                        if (selected) {
                          if (column == ObjectiveBoardColumn.FRESH) tokens.textPrimary else statusAccent
                        } else {
                          Color.Transparent
                        },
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
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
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
  if (showCreateDialog && onCreateObjective != null && creatableCommodores.isNotEmpty()) {
    CreateObjectiveDialog(
      commodores = creatableCommodores,
      initialCommodoreId = selectedCommodoreFilterId,
      strings = strings,
      onDismiss = { showCreateDialog = false },
      onSubmit = { commodoreId, theaterId, title, note, createdId ->
        onCreateObjective(commodoreId, theaterId, title, note, createdId)
        showCreateDialog = false
      },
    )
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

  val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
  val progressColor = when (objective.boardColumn) {
    ObjectiveBoardColumn.ACTIVE -> tokens.aurora
    ObjectiveBoardColumn.REVIEW -> tokens.apex
    ObjectiveBoardColumn.DONE -> tokens.positive
    ObjectiveBoardColumn.FRESH -> tokens.textTertiary
  }
  val reviewKind = if (objective.boardColumn == ObjectiveBoardColumn.REVIEW) objective.primaryReviewKind else null
  val reviewKindLabel = when (reviewKind) {
    "followup" -> if (strings.isKorean) "후속 선택" else "Pick follow-up"
    "criteria" -> if (strings.isKorean) "기준 승인" else "Approve criteria"
    "review" -> if (strings.isKorean) "완료 검토" else "Review completion"
    else -> null
  }
  val reviewReason = if (reviewKind != null) objective.primaryReviewReason else null

  Surface(
    modifier = modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(14.dp))
      .clickable(role = Role.Button, onClick = onClick)
      .semantics(mergeDescendants = true) {
        stateDescription = buildList {
          add(strings.columnLabel(objective.boardColumn))
          if (objective.hasLivePersonHold) add(strings.personTurnBadge)
          if (progressLabel != null) add(strings.missionsSummary(objective.missionsDoneCount, objective.missionsTotalCount))
        }.joinToString(", ")
      },
    shape = RoundedCornerShape(14.dp),
    color = tokens.surfacePanel,
    border = androidx.compose.foundation.BorderStroke(1.dp, tokens.hairline),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 16.dp, vertical = 14.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      // 1. Title (+ optional root-record archive menu on conversable rows)
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
      ) {
        Text(
          text = objective.title,
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
          color = tokens.textPrimary,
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
                tint = tokens.textSecondary,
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

      // 2. Review turn callout matching Console's left-bar --apex callout
      if (reviewKindLabel != null) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min)
            .clip(RoundedCornerShape(8.dp))
            .background(tokens.apexGlow)
            .padding(end = 10.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Box(
            modifier = Modifier
              .width(3.dp)
              .fillMaxSize()
              .background(tokens.apex),
          )
          Column(
            modifier = Modifier
              .weight(1f)
              .padding(horizontal = 10.dp, vertical = 7.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
          ) {
            Text(
              text = "${strings.personTurnBadge} · $reviewKindLabel",
              style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
              color = tokens.apexInk,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            if (!reviewReason.isNullOrBlank()) {
              Text(
                text = reviewReason,
                style = MaterialTheme.typography.bodySmall,
                color = tokens.textSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
        }
      }

      // 3. Relative time (and optional progress only when present)
      if (relativeTime.isNotEmpty() || progressLabel != null) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          if (relativeTime.isNotEmpty()) {
            Text(
              text = relativeTime,
              style = MaterialTheme.typography.bodySmall,
              color = tokens.textSecondary,
              maxLines = 1,
            )
          }
          if (progressFraction != null && progressLabel != null) {
            LinearProgressIndicator(
              progress = { progressFraction.coerceIn(0f, 1f) },
              modifier = Modifier
                .width(64.dp)
                .height(4.dp)
                .clip(RoundedCornerShape(999.dp)),
              color = progressColor,
              trackColor = tokens.surfaceRaised,
            )
            Text(
              text = progressLabel,
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
              color = tokens.textSecondary,
              maxLines = 1,
            )
          }
        }
      }

      // 4. Affiliation (Mongle icon + Commodore name)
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
            color = tokens.textSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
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
private fun CreateObjectiveDialog(
  commodores: List<CommodoreItem>,
  initialCommodoreId: String?,
  strings: ObjectivesStrings,
  onDismiss: () -> Unit,
  onSubmit: suspend (commodoreId: String, theaterId: String, title: String, note: String, createdId: String?) -> Unit,
) {
  val initialCommodore = remember(commodores, initialCommodoreId) {
    commodores.firstOrNull { it.id == initialCommodoreId } ?: commodores.first()
  }
  var selectedCommodoreId by remember { mutableStateOf(initialCommodore.id) }
  val selectedCommodore = commodores.firstOrNull { it.id == selectedCommodoreId } ?: commodores.first()
  val theaters = selectedCommodore.theaters
  var selectedTheaterId by remember(selectedCommodore.id) {
    mutableStateOf(theaters.firstOrNull()?.id ?: "")
  }
  var title by remember { mutableStateOf("") }
  var note by remember { mutableStateOf("") }
  var submitting by remember { mutableStateOf(false) }
  var errorText by remember { mutableStateOf<String?>(null) }
  var createdId by remember { mutableStateOf<String?>(null) }
  var commodoreMenuOpen by remember { mutableStateOf(false) }
  var theaterMenuOpen by remember { mutableStateOf(false) }
  val scope = rememberCoroutineScope()

  val canSubmit = !submitting &&
    title.trim().isNotEmpty() &&
    selectedCommodoreId.isNotBlank() &&
    selectedTheaterId.isNotBlank()

  AlertDialog(
    onDismissRequest = { if (!submitting) onDismiss() },
    title = { Text(strings.createObjectiveTitle) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (commodores.size > 1) {
          Box {
            OutlinedButton(
              onClick = { commodoreMenuOpen = true },
              enabled = !submitting && createdId == null,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Text("${strings.commodoreFieldLabel}: ${selectedCommodore.name}")
            }
            DropdownMenu(
              expanded = commodoreMenuOpen,
              onDismissRequest = { commodoreMenuOpen = false },
            ) {
              commodores.forEach { owner ->
                DropdownMenuItem(
                  text = { Text(owner.name) },
                  onClick = {
                    selectedCommodoreId = owner.id
                    selectedTheaterId = owner.theaters.firstOrNull()?.id ?: ""
                    commodoreMenuOpen = false
                    errorText = null
                  },
                )
              }
            }
          }
        }
        if (theaters.size > 1) {
          val selectedTheater = theaters.firstOrNull { it.id == selectedTheaterId } ?: theaters.first()
          Box {
            OutlinedButton(
              onClick = { theaterMenuOpen = true },
              enabled = !submitting && createdId == null,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Text("${strings.theaterFieldLabel}: ${selectedTheater.label.ifBlank { selectedTheater.id }}")
            }
            DropdownMenu(
              expanded = theaterMenuOpen,
              onDismissRequest = { theaterMenuOpen = false },
            ) {
              theaters.forEach { theater ->
                DropdownMenuItem(
                  text = { Text(theater.label.ifBlank { theater.id }) },
                  onClick = {
                    selectedTheaterId = theater.id
                    theaterMenuOpen = false
                    errorText = null
                  },
                )
              }
            }
          }
        } else if (theaters.isEmpty()) {
          Text(
            text = strings.noTheaterAvailable,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        OutlinedTextField(
          value = title,
          onValueChange = {
            title = it
            errorText = null
          },
          label = { Text(strings.titleFieldLabel) },
          placeholder = { Text(strings.titlePlaceholder) },
          singleLine = true,
          enabled = !submitting,
          modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
          value = note,
          onValueChange = { note = it },
          label = { Text(strings.briefFieldLabel) },
          placeholder = { Text(strings.briefPlaceholder) },
          minLines = 3,
          maxLines = 5,
          enabled = !submitting,
          modifier = Modifier.fillMaxWidth(),
        )
        if (errorText != null) {
          Text(
            text = errorText!!,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
          )
        }
      }
    },
    confirmButton = {
      TextButton(
        enabled = canSubmit,
        onClick = {
          submitting = true
          errorText = null
          scope.launch {
            try {
              onSubmit(selectedCommodoreId, selectedTheaterId, title, note, createdId)
            } catch (error: PartialObjectiveCreate) {
              createdId = error.id
              errorText = strings.partialCreate + " " + strings.describeActionError(error.cause)
            } catch (e: CancellationException) {
              throw e
            } catch (e: Throwable) {
              errorText = strings.describeActionError(e)
            } finally {
              submitting = false
            }
          }
        },
      ) {
        Text(if (submitting) strings.workingStatus else if (createdId == null) strings.createButton else strings.saveButton)
      }
    },
    dismissButton = {
      TextButton(enabled = !submitting, onClick = onDismiss) {
        Text(strings.cancelButton)
      }
    },
  )
}

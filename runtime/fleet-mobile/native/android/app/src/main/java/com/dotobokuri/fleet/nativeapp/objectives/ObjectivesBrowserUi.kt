package com.dotobokuri.fleet.nativeapp.objectives

import android.content.Context
import android.provider.Settings
import androidx.activity.compose.BackHandler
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
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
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
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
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

// ── Detail Screen ───────────────────────────────────────────────────────────

private enum class DetailConfirmKind {
  COMMENCE,
  STOP,
  HAND_OFF,
  COMPLETE,
  REOPEN,
  ARCHIVE,
  RETURN_HOLD,
  DISCARD_FOLLOWUP,
}

private enum class DetailInputKind {
  EDIT,
  PLAN,
  STEER,
  EXTEND,
}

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
  focusMissionId: String? = null,
  onArchiveStandalone: ((ObjectiveItem) -> Unit)? = null,
  session: ConsoleSessionHandle? = null,
  // Read-only session for evidence files and shared folder; works on archived details too.
  readSession: ConsoleSessionHandle? = session,
  boardController: ObjectivesBoardController? = null,
  isMutating: Boolean = false,
  // Reads who is waiting and what they asked; separate from [session] so a read-only detail can show it.
  waitingSession: ConsoleSessionHandle? = session,
  onTalkToCommodore: (() -> Unit)? = null,
) {
  val foundObjective = (resolution as? ObjectiveDetailResolution.Found)?.objective
  val fileTransport = readSession ?: session ?: waitingSession
  val canMutate = foundObjective != null &&
    session != null &&
    boardController != null &&
    boardController.canWrite(session) &&
    !foundObjective.archived
  val canArchive = foundObjective != null &&
    !foundObjective.archived &&
    (foundObjective.isDone || !foundObjective.hasSession) &&
    (onArchiveStandalone != null || canMutate)
  var overflowMenuOpen by remember(sessionKey, foundObjective?.id) { mutableStateOf(false) }
  var actionError by remember(sessionKey, foundObjective?.id) { mutableStateOf<String?>(null) }
  var actionNotice by remember(sessionKey, foundObjective?.id) { mutableStateOf<String?>(null) }
  var pendingConfirm by remember(sessionKey, foundObjective?.id) { mutableStateOf<DetailConfirmKind?>(null) }
  var pendingReturnHoldTarget by remember(sessionKey, foundObjective?.id) { mutableStateOf<String?>(null) }
  var pendingDiscardFollowup by remember(sessionKey, foundObjective?.id) { mutableStateOf<ObjectiveFollowupCandidate?>(null) }
  var activeInputDialog by remember(sessionKey, foundObjective?.id) { mutableStateOf<DetailInputKind?>(null) }
  var activeViewerTarget by remember(sessionKey, foundObjective?.id) { mutableStateOf<ObjectiveViewerTarget?>(null) }
  var sharedReloadTick by remember(sessionKey, foundObjective?.id) { mutableIntStateOf(0) }
  var sharedFolderState by remember(sessionKey, foundObjective?.id) { mutableStateOf<SharedFolderUiState>(SharedFolderUiState.Loading) }
  val coroutineScope = rememberCoroutineScope()

  LaunchedEffect(foundObjective?.id, foundObjective?.boardUpdatedAt, sessionKey, fileTransport, sharedReloadTick) {
    val obj = foundObjective
    val transport = fileTransport
    if (obj == null || transport == null) {
      sharedFolderState = SharedFolderUiState.Loading
      return@LaunchedEffect
    }
    if (!transport.isValid) {
      sharedFolderState = SharedFolderUiState.Failed(strings.blockedSessionBody)
      return@LaunchedEffect
    }
    if (sharedFolderState !is SharedFolderUiState.Loaded) {
      sharedFolderState = SharedFolderUiState.Loading
    }
    try {
      val resp = transport.objectiveFileRead(ObjectiveFileRoute.SharedList(obj.id))
      if (!transport.isValid) {
        sharedFolderState = SharedFolderUiState.Failed(strings.blockedSessionBody)
        return@LaunchedEffect
      }
      sharedFolderState = if (resp.status in 200..299) {
        val parsed = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
          ObjectiveFilesContract.parseSharedList(resp.body)
        }
        SharedFolderUiState.Loaded(parsed)
      } else {
        val code = ObjectiveFilesContract.parseServerErrorCode(resp.body)
        SharedFolderUiState.Failed(strings.describeFileLoadError(code, resp.status))
      }
    } catch (e: CancellationException) {
      throw e
    } catch (e: com.dotobokuri.fleet.nativeapp.data.FleetException) {
      sharedFolderState = SharedFolderUiState.Failed(strings.describeError(e))
    } catch (_: Throwable) {
      sharedFolderState = SharedFolderUiState.Failed(strings.sharedFolderFailed)
    }
  }

  LaunchedEffect(foundObjective?.id, foundObjective?.archived, foundObjective?.followups, canMutate) {
    if (pendingConfirm == DetailConfirmKind.DISCARD_FOLLOWUP) {
      val target = pendingDiscardFollowup
      val stillOpen = canMutate &&
        target != null &&
        foundObjective?.followups?.any { it.id == target.id && it.state == "open" } == true
      if (!stillOpen) {
        pendingConfirm = null
        pendingDiscardFollowup = null
      }
    }
  }

  fun runMutation(block: suspend () -> Unit) {
    if (isMutating || session == null || boardController == null) return
    actionError = null
    actionNotice = null
    coroutineScope.launch {
      try {
        block()
      } catch (e: CancellationException) {
        throw e
      } catch (e: Throwable) {
        actionError = strings.describeActionError(e)
      }
    }
  }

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
              onClick = {
                sharedReloadTick += 1
                onRefresh()
              },
              enabled = !isRefreshing,
            ) {
              Icon(
                imageVector = Icons.Outlined.Refresh,
                contentDescription = strings.refreshAria,
              )
            }
            if ((canMutate || canArchive) && foundObjective != null) {
              Box {
                IconButton(
                  onClick = { overflowMenuOpen = true },
                  enabled = !isMutating,
                ) {
                  Icon(
                    imageVector = Icons.Outlined.MoreVert,
                    contentDescription = if (strings.isKorean) "작업 메뉴" else "Objective menu",
                  )
                }
                DropdownMenu(
                  expanded = overflowMenuOpen,
                  onDismissRequest = { overflowMenuOpen = false },
                ) {
                  if (canMutate) {
                    if (!foundObjective.isDone) {
                      DropdownMenuItem(
                        text = { Text(strings.editObjectiveAction) },
                        onClick = {
                          overflowMenuOpen = false
                          activeInputDialog = DetailInputKind.EDIT
                        },
                      )
                      DropdownMenuItem(
                        text = { Text(if (foundObjective.commanderStarted) strings.replanAction else strings.planAction) },
                        onClick = {
                          overflowMenuOpen = false
                          activeInputDialog = DetailInputKind.PLAN
                        },
                      )
                      if (foundObjective.commanderStarted) {
                        DropdownMenuItem(
                          text = { Text(strings.steerAction) },
                          onClick = {
                            overflowMenuOpen = false
                            activeInputDialog = DetailInputKind.STEER
                          },
                        )
                      }
                      if (foundObjective.awaitingHandoff) {
                        DropdownMenuItem(
                          text = { Text(strings.handOffAction) },
                          onClick = {
                            overflowMenuOpen = false
                            pendingConfirm = DetailConfirmKind.HAND_OFF
                          },
                        )
                      }
                      if (foundObjective.awaitingReview && foundObjective.criteriaProposals.isEmpty() && !foundObjective.hasPendingEdits) {
                        DropdownMenuItem(
                          text = { Text(strings.completeAction) },
                          onClick = {
                            overflowMenuOpen = false
                            pendingConfirm = DetailConfirmKind.COMPLETE
                          },
                        )
                      }
                    }
                    if (foundObjective.awaitingReview || foundObjective.isDone) {
                      DropdownMenuItem(
                        text = { Text(strings.extendAction) },
                        onClick = {
                          overflowMenuOpen = false
                          activeInputDialog = DetailInputKind.EXTEND
                        },
                      )
                    }
                    if (foundObjective.isDone) {
                      DropdownMenuItem(
                        text = { Text(strings.reopenAction) },
                        onClick = {
                          overflowMenuOpen = false
                          pendingConfirm = DetailConfirmKind.REOPEN
                        },
                      )
                    }
                    if (!foundObjective.isDone && foundObjective.commanderStarted) {
                      DropdownMenuItem(
                        text = { Text(strings.stopAction, color = MaterialTheme.colorScheme.error) },
                        onClick = {
                          overflowMenuOpen = false
                          pendingConfirm = DetailConfirmKind.STOP
                        },
                      )
                    }
                  }
                  if (canArchive) {
                    DropdownMenuItem(
                      text = { Text(strings.archiveAction) },
                      onClick = {
                        overflowMenuOpen = false
                        pendingConfirm = DetailConfirmKind.ARCHIVE
                      },
                    )
                  }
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
          onRefresh = {
            sharedReloadTick += 1
            onRefresh()
          },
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
              // Who is waiting and what they asked, read-only; talking goes to the owning commodore.
              if (waitingSession != null && !objective.archived) {
                ObjectiveWaitingInfo(waitingSession, objective, strings.isKorean, onTalkToCommodore)
              }
              DetailHeroHeader(
                objective = objective,
                commodoreName = commodoreName,
                theaterName = theaterNames[objective.theaterId],
                strings = strings,
                showReadOnlyBadge = !canMutate,
              )
            }

            if (actionError != null) {
              item(key = "action_error") {
                ActionFeedbackBanner(
                  message = actionError!!,
                  isError = true,
                  onDismiss = { actionError = null },
                )
              }
            } else if (actionNotice != null) {
              item(key = "action_notice") {
                ActionFeedbackBanner(
                  message = actionNotice!!,
                  isError = false,
                  onDismiss = { actionNotice = null },
                )
              }
            }

            if (canMutate && boardController != null && objective.livePersonHoldTargets.isNotEmpty()) {
              item(key = "person_hold_banner") {
                DetailPersonHoldSection(
                  targets = objective.livePersonHoldTargets,
                  reasons = objective.livePersonHoldReasons,
                  isMutating = isMutating,
                  strings = strings,
                  onReturn = { holdTarget ->
                    pendingReturnHoldTarget = holdTarget
                    pendingConfirm = DetailConfirmKind.RETURN_HOLD
                  },
                )
              }
            }

            if (objective.criteriaProposals.isNotEmpty()) {
              item(key = "proposals_section") {
                DetailProposalsSection(
                  objective = objective,
                  strings = strings,
                  canMutate = canMutate && !objective.isDone,
                  isMutating = isMutating,
                  onApprove = { proposalId ->
                    runMutation {
                      boardController!!.approveCriterionProposal(session!!, objective.selectionKey, proposalId)
                    }
                  },
                  onReject = { proposalId ->
                    runMutation {
                      boardController!!.rejectCriterionProposal(session!!, objective.selectionKey, proposalId)
                    }
                  },
                  onApproveAll = {
                    runMutation {
                      boardController!!.approveAllCriterionProposals(session!!, objective.selectionKey)
                    }
                  },
                )
              }
            }

            if (objective.followups.isNotEmpty() || objective.followupBatchItems.isNotEmpty()) {
              item(key = "followups_section") {
                DetailFollowupsSection(
                  objective = objective,
                  canMutate = canMutate,
                  isMutating = isMutating,
                  strings = strings,
                  onAdopt = { candidate ->
                    runMutation {
                      val batchId = java.util.UUID.randomUUID().toString()
                      boardController!!.adoptFollowups(
                        session!!,
                        objective.selectionKey,
                        batchId = batchId,
                        followups = listOf(candidate.id to candidate.rev),
                      )
                    }
                  },
                  onDiscard = { candidate ->
                    if (canMutate && !isMutating && candidate.state == "open") {
                      pendingDiscardFollowup = candidate
                      pendingConfirm = DetailConfirmKind.DISCARD_FOLLOWUP
                    }
                  },
                  onRetry = { batchItem ->
                    runMutation {
                      boardController!!.retryFollowup(
                        session!!,
                        objective.selectionKey,
                        batchId = batchItem.batchId,
                        candidateId = batchItem.candidateId,
                      )
                    }
                  },
                )
              }
            }

            if (canMutate && boardController != null) {
              item(key = "action_bar") {
                DetailActionBar(
                  objective = objective,
                  launchAvailable = boardController.isLaunchAvailable(objective.commodoreId),
                  isMutating = isMutating,
                  strings = strings,
                  onCommence = { pendingConfirm = DetailConfirmKind.COMMENCE },
                  onSteer = { activeInputDialog = DetailInputKind.STEER },
                  onPlan = { activeInputDialog = DetailInputKind.PLAN },
                  onHandOff = { pendingConfirm = DetailConfirmKind.HAND_OFF },
                  onComplete = { pendingConfirm = DetailConfirmKind.COMPLETE },
                  onStop = { pendingConfirm = DetailConfirmKind.STOP },
                  onExtend = { activeInputDialog = DetailInputKind.EXTEND },
                )
              }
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
                  onOpenResult = { entry ->
                    activeViewerTarget = ObjectiveViewerTarget.Result(entry)
                  },
                )
              }
            }

            if (fileTransport != null) {
              item(key = "shared_folder_section") {
                DetailSharedFolderSection(
                  state = sharedFolderState,
                  strings = strings,
                  onRetry = { sharedReloadTick += 1 },
                  onOpenEntry = { entry ->
                    activeViewerTarget = ObjectiveViewerTarget.SharedFile(entry)
                  },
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

  if (foundObjective != null && activeViewerTarget != null) {
    ObjectiveFileViewerDialog(
      objectiveId = foundObjective.id,
      target = activeViewerTarget!!,
      transport = fileTransport,
      strings = strings,
      onDismiss = { activeViewerTarget = null },
    )
  }

  if (foundObjective != null && pendingConfirm != null) {
    val isResume = foundObjective.commanderStarted && !foundObjective.planning
    val (dialogTitle, dialogBody, confirmLabel, isDestructive) = when (pendingConfirm!!) {
      DetailConfirmKind.COMMENCE -> Quad(
        strings.commenceConfirmTitle(isResume),
        strings.commenceConfirmMessage(foundObjective.members.size, isResume),
        if (isResume) strings.resumeAction else strings.commenceAction,
        false,
      )
      DetailConfirmKind.STOP -> Quad(
        strings.stopConfirmTitle,
        strings.stopConfirmMessage,
        strings.stopAction,
        true,
      )
      DetailConfirmKind.HAND_OFF -> Quad(
        strings.handOffConfirmTitle,
        strings.handOffConfirmMessage,
        strings.handOffAction,
        false,
      )
      DetailConfirmKind.COMPLETE -> Quad(
        strings.completeConfirmTitle,
        strings.completeConfirmMessage,
        strings.completeAction,
        false,
      )
      DetailConfirmKind.REOPEN -> Quad(
        strings.reopenConfirmTitle,
        strings.reopenConfirmMessage,
        strings.reopenAction,
        false,
      )
      DetailConfirmKind.ARCHIVE -> Quad(
        strings.archiveConfirmTitle,
        strings.archiveConfirmMessage,
        strings.archiveAction,
        true,
      )
      DetailConfirmKind.RETURN_HOLD -> Quad(
        strings.returnHoldConfirmTitle,
        strings.returnHoldConfirmMessage,
        strings.returnToCommodoreAction,
        false,
      )
      DetailConfirmKind.DISCARD_FOLLOWUP -> Quad(
        strings.discardFollowupConfirmTitle,
        strings.discardFollowupConfirmMessage(pendingDiscardFollowup?.title.orEmpty()),
        strings.followupDiscardAction,
        true,
      )
    }
    val openFollowups = remember(foundObjective.id, foundObjective.followups) {
      foundObjective.followups.filter { it.state == "open" }
    }
    var selectedFollowupIds by remember(pendingConfirm, foundObjective.id) {
      mutableStateOf(emptySet<String>())
    }
    AlertDialog(
      onDismissRequest = {
        pendingConfirm = null
        pendingDiscardFollowup = null
      },
      title = { Text(dialogTitle) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text(dialogBody)
          if (pendingConfirm == DetailConfirmKind.COMPLETE && openFollowups.isNotEmpty()) {
            Spacer(modifier = Modifier.height(4.dp))
            Text(
              text = strings.completeFollowupsLabel,
              style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            openFollowups.forEach { candidate ->
              val checked = selectedFollowupIds.contains(candidate.id)
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable {
                    selectedFollowupIds = if (checked) {
                      selectedFollowupIds - candidate.id
                    } else {
                      selectedFollowupIds + candidate.id
                    }
                  }
                  .padding(vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                androidx.compose.material3.Checkbox(
                  checked = checked,
                  onCheckedChange = { isChecked ->
                    selectedFollowupIds = if (isChecked) {
                      selectedFollowupIds + candidate.id
                    } else {
                      selectedFollowupIds - candidate.id
                    }
                  },
                )
                Text(
                  text = candidate.title,
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurface,
                  modifier = Modifier.weight(1f),
                )
              }
            }
          }
        }
      },
      confirmButton = {
        TextButton(
          onClick = {
            val kind = pendingConfirm
            val chosenFollowups = if (kind == DetailConfirmKind.COMPLETE) {
              openFollowups
                .filter { selectedFollowupIds.contains(it.id) }
                .map { it.id to it.rev }
            } else {
              emptyList()
            }
            pendingConfirm = null
            when (kind) {
              DetailConfirmKind.COMMENCE -> runMutation {
                val failed = boardController!!.commenceObjective(session!!, foundObjective.selectionKey)
                if (failed.isNotEmpty()) {
                  actionNotice = strings.startFailedMembersNotice(failed)
                }
              }
              DetailConfirmKind.STOP -> runMutation {
                boardController!!.stopObjective(session!!, foundObjective.selectionKey)
              }
              DetailConfirmKind.HAND_OFF -> runMutation {
                boardController!!.handOffObjective(session!!, foundObjective.selectionKey)
              }
              DetailConfirmKind.COMPLETE -> runMutation {
                val batchId = if (chosenFollowups.isNotEmpty()) java.util.UUID.randomUUID().toString() else null
                boardController!!.completeObjective(
                  session!!,
                  foundObjective.selectionKey,
                  batchId = batchId,
                  followups = chosenFollowups,
                )
              }
              DetailConfirmKind.REOPEN -> runMutation {
                boardController!!.completeObjective(session!!, foundObjective.selectionKey, undone = true)
              }
              DetailConfirmKind.ARCHIVE -> {
                if (onArchiveStandalone != null) {
                  onArchiveStandalone(foundObjective)
                } else {
                  runMutation {
                    boardController!!.archiveObjective(session!!, foundObjective.selectionKey)
                    onBack()
                  }
                }
              }
              DetailConfirmKind.RETURN_HOLD -> {
                val holdTarget = pendingReturnHoldTarget
                pendingReturnHoldTarget = null
                if (holdTarget != null) {
                  runMutation {
                    boardController!!.returnPersonHold(session!!, foundObjective.selectionKey, holdTarget)
                  }
                }
              }
              DetailConfirmKind.DISCARD_FOLLOWUP -> {
                val candidate = pendingDiscardFollowup
                pendingDiscardFollowup = null
                val stillOpen = canMutate &&
                  candidate != null &&
                  session != null &&
                  boardController != null &&
                  boardController.canWrite(session) &&
                  !foundObjective.archived &&
                  foundObjective.followups.any { it.id == candidate.id && it.state == "open" }
                if (stillOpen && candidate != null) {
                  runMutation {
                    boardController!!.discardFollowup(
                      session!!,
                      foundObjective.selectionKey,
                      candidateId = candidate.id,
                    )
                  }
                }
              }
              null -> Unit
            }
          },
        ) {
          Text(
            text = confirmLabel,
            color = if (isDestructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
          )
        }
      },
      dismissButton = {
        TextButton(
          onClick = {
            pendingConfirm = null
            pendingDiscardFollowup = null
          },
        ) {
          Text(strings.cancelButton)
        }
      },
    )
  }

  if (foundObjective != null && activeInputDialog != null && session != null && boardController != null) {
    when (activeInputDialog!!) {
      DetailInputKind.EDIT -> ObjectiveEditDialog(
        initialTitle = foundObjective.title,
        initialNote = foundObjective.note,
        initialToday = foundObjective.today,
        strings = strings,
        onDismiss = { activeInputDialog = null },
        onSave = { title, note, today ->
          boardController.patchObjective(session, foundObjective.selectionKey, title = title, note = note, today = today)
          activeInputDialog = null
          actionError = null
          actionNotice = strings.actionCompletedNotice
        },
      )
      DetailInputKind.PLAN -> ObjectiveContextDialog(
        title = strings.planDialogTitle,
        actionLabel = if (foundObjective.commanderStarted) strings.replanAction else strings.planAction,
        placeholder = strings.planContextPlaceholder,
        initialText = foundObjective.planRequest.orEmpty(),
        required = false,
        strings = strings,
        onDismiss = { activeInputDialog = null },
        onSubmit = { context ->
          boardController.requestPlan(session, foundObjective.selectionKey, context = context)
          activeInputDialog = null
          actionError = null
          actionNotice = strings.actionCompletedNotice
        },
      )
      DetailInputKind.STEER -> ObjectiveContextDialog(
        title = strings.steerDialogTitle,
        actionLabel = strings.steerAction,
        placeholder = strings.steerContextPlaceholder,
        initialText = "",
        required = false,
        strings = strings,
        onDismiss = { activeInputDialog = null },
        onSubmit = { context ->
          boardController.steerObjective(session, foundObjective.selectionKey, context = context)
          activeInputDialog = null
          actionError = null
          actionNotice = strings.actionCompletedNotice
        },
      )
      DetailInputKind.EXTEND -> ObjectiveContextDialog(
        title = strings.extendDialogTitle,
        actionLabel = strings.extendAction,
        placeholder = strings.extendContextPlaceholder,
        initialText = "",
        required = true,
        strings = strings,
        onDismiss = { activeInputDialog = null },
        onSubmit = { context ->
          boardController.extendObjective(session, foundObjective.selectionKey, context = context)
          activeInputDialog = null
          actionError = null
          actionNotice = strings.actionCompletedNotice
        },
      )
    }
  }
}

private data class Quad<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

@Composable
private fun DetailHeroHeader(
  objective: ObjectiveItem,
  commodoreName: String,
  theaterName: String?,
  strings: ObjectivesStrings,
  showReadOnlyBadge: Boolean = true,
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
    if (showReadOnlyBadge) add(strings.readOnlyBadge)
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
  canMutate: Boolean = false,
  isMutating: Boolean = false,
  onApprove: ((String) -> Unit)? = null,
  onReject: ((String) -> Unit)? = null,
  onApproveAll: (() -> Unit)? = null,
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
        if (proposal.kind == "revise" && !targetText.isNullOrBlank()) {
          Text(
            text = targetText,
            style = MaterialTheme.typography.bodySmall,
            textDecoration = TextDecoration.LineThrough,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        val bodyText = if (proposal.kind == "retire" || proposal.kind == "recheck") {
          targetText ?: proposal.text
        } else {
          proposal.text ?: targetText
        }
        if (!bodyText.isNullOrBlank()) {
          Text(
            text = bodyText,
            style = MaterialTheme.typography.bodyMedium,
            textDecoration = if (proposal.kind == "retire") TextDecoration.LineThrough else null,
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
        if (canMutate && onApprove != null && onReject != null) {
          Row(
            modifier = Modifier.padding(top = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            OutlinedButton(
              onClick = { onReject(proposal.id) },
              enabled = !isMutating,
            ) {
              Text(strings.rejectProposal)
            }
            Button(
              onClick = { onApprove(proposal.id) },
              enabled = !isMutating,
            ) {
              Text(strings.approveProposal)
            }
          }
        }
      }
    }
    if (canMutate && onApproveAll != null && objective.criteriaProposals.size > 1) {
      Button(
        onClick = onApproveAll,
        enabled = !isMutating,
        modifier = Modifier
          .fillMaxWidth()
          .padding(top = 6.dp),
      ) {
        Text(strings.approveAllProposals)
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
  onOpenResult: (ObjectiveResultItem) -> Unit,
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
        is ObjectiveResultItem.Evidence ->
          if (entry.isImage) Icons.Outlined.Image else Icons.Outlined.Description
      }

      Row(
        modifier = Modifier
          .fillMaxWidth()
          .clip(RoundedCornerShape(10.dp))
          .clickable(
            role = Role.Button,
            onClickLabel = strings.fileViewerOpenAria(title),
            onClick = { onOpenResult(entry) },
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
        Spacer(modifier = Modifier.width(8.dp))
        Icon(
          imageVector = Icons.Outlined.ChevronRight,
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(18.dp),
        )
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
  com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current.positive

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

// ── Objective Action Bar, Banners & Dialogs ────────────────────────────────

@Composable
private fun ActionFeedbackBanner(
  message: String,
  isError: Boolean,
  onDismiss: () -> Unit,
) {
  Surface(
    color = if (isError) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.secondaryContainer,
    shape = RoundedCornerShape(10.dp),
    modifier = Modifier.fillMaxWidth(),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = if (isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSecondaryContainer,
        modifier = Modifier.weight(1f),
      )
      IconButton(onClick = onDismiss, modifier = Modifier.size(32.dp)) {
        Icon(
          imageVector = Icons.Outlined.Close,
          contentDescription = null,
          tint = if (isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSecondaryContainer,
          modifier = Modifier.size(16.dp),
        )
      }
    }
  }
}

@Composable
private fun DetailActionBar(
  objective: ObjectiveItem,
  launchAvailable: Boolean,
  isMutating: Boolean,
  strings: ObjectivesStrings,
  onCommence: () -> Unit,
  onSteer: () -> Unit,
  onPlan: () -> Unit,
  onHandOff: () -> Unit,
  onComplete: () -> Unit,
  onStop: () -> Unit,
  onExtend: () -> Unit,
) {
  val hasProposals = objective.criteriaProposals.isNotEmpty()
  val isResume = objective.commanderStarted && !objective.planning
  val commenceBlockedReason = when {
    hasProposals -> strings.criteriaPendingReason
    !launchAvailable -> strings.launchUnavailableReason
    else -> null
  }
  val completeBlockedReason = when {
    hasProposals -> strings.criteriaPendingReason
    objective.hasPendingEdits -> strings.steerRequiredReason
    else -> null
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .horizontalScroll(rememberScrollState()),
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      if (!objective.isDone) {
        if (!objective.awaitingReview) {
          Button(
            onClick = onCommence,
            enabled = !isMutating && commenceBlockedReason == null,
          ) {
            Text(if (isResume) strings.resumeAction else strings.commenceAction)
          }
        }
        if (objective.hasPendingEdits) {
          Button(
            onClick = onSteer,
            enabled = !isMutating && !hasProposals && launchAvailable,
          ) {
            Text(strings.steerAction)
          }
        }
        OutlinedButton(
          onClick = onPlan,
          enabled = !isMutating && launchAvailable,
        ) {
          Text(if (objective.commanderStarted) strings.replanAction else strings.planAction)
        }
        if (objective.awaitingHandoff) {
          OutlinedButton(
            onClick = onHandOff,
            enabled = !isMutating,
          ) {
            Text(strings.handOffAction)
          }
        }
        if (objective.awaitingReview) {
          Button(
            onClick = onComplete,
            enabled = !isMutating && completeBlockedReason == null,
          ) {
            Text(strings.completeAction)
          }
        }
        if (objective.commanderStarted) {
          TextButton(
            onClick = onStop,
            enabled = !isMutating,
          ) {
            Text(
              strings.stopAction,
              color = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current.coral,
            )
          }
        }
      }
      if (objective.awaitingReview || objective.isDone) {
        OutlinedButton(
          onClick = onExtend,
          enabled = !isMutating && launchAvailable,
        ) {
          Text(strings.extendAction)
        }
      }
    }

    if (!objective.isDone) {
      val reason = if (objective.awaitingReview) completeBlockedReason else commenceBlockedReason
      if (reason != null) {
        Text(
          text = reason,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
  }
}

@Composable
private fun DetailFollowupsSection(
  objective: ObjectiveItem,
  canMutate: Boolean,
  isMutating: Boolean,
  strings: ObjectivesStrings,
  onAdopt: (ObjectiveFollowupCandidate) -> Unit,
  onDiscard: (ObjectiveFollowupCandidate) -> Unit,
  onRetry: (ObjectiveFollowupBatchItem) -> Unit,
) {
  val canAdoptState = objective.awaitingReview || objective.isDone
  Surface(
    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.42f),
    shape = RoundedCornerShape(10.dp),
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 10.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      if (objective.followups.isNotEmpty()) {
        Text(
          text = "${strings.followupsSectionTitle} (${objective.followups.size})",
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        objective.followups.forEach { candidate ->
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .clip(RoundedCornerShape(8.dp))
              .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.75f))
              .padding(horizontal = 10.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            Row(
              modifier = Modifier.fillMaxWidth(),
              horizontalArrangement = Arrangement.SpaceBetween,
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = candidate.title,
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
              )
              Spacer(modifier = Modifier.width(8.dp))
              Text(
                text = strings.followupStateLabel(candidate.state),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            candidate.summary?.let { summary ->
              Text(
                text = summary,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            if (canMutate && candidate.state == "open") {
              Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                if (canAdoptState) {
                  OutlinedButton(
                    onClick = { onAdopt(candidate) },
                    enabled = !isMutating,
                  ) {
                    Text(strings.followupAdoptAction)
                  }
                }
                TextButton(
                  onClick = { onDiscard(candidate) },
                  enabled = !isMutating,
                ) {
                  Text(strings.followupDiscardAction)
                }
              }
            }
          }
        }
      }

      if (objective.followupBatchItems.isNotEmpty()) {
        Text(
          text = strings.followupBatchesSectionTitle,
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        objective.followupBatchItems.forEach { item ->
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .clip(RoundedCornerShape(8.dp))
              .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.75f))
              .padding(horizontal = 10.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
              Text(
                text = item.title,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
              )
              val batchErrorText = strings.followupBatchErrorLabel(item.error)
              Text(
                text = batchErrorText?.let { "${strings.followupStateLabel(item.state)} · $it" }
                  ?: strings.followupStateLabel(item.state),
                style = MaterialTheme.typography.bodySmall,
                color = if (item.state == "failed") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            if (canMutate && (item.state == "failed" || item.state == "confirming")) {
              OutlinedButton(
                onClick = { onRetry(item) },
                enabled = !isMutating,
              ) {
                Text(strings.followupRetryAction)
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun DetailPersonHoldSection(
  targets: List<String>,
  reasons: Map<String, String>,
  isMutating: Boolean,
  strings: ObjectivesStrings,
  onReturn: (String) -> Unit,
) {
  val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
  Surface(
    color = tokens.apexGlow,
    shape = RoundedCornerShape(12.dp),
    border = androidx.compose.foundation.BorderStroke(1.dp, tokens.apex.copy(alpha = 0.35f)),
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 14.dp, vertical = 12.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        text = strings.personHoldBannerTitle,
        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
        color = tokens.apexInk,
      )
      targets.forEach { target ->
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.SpaceBetween,
        ) {
          Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = strings.personHoldTargetLabel(target),
              style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
              color = tokens.textPrimary,
            )
            reasons[target]?.takeIf { it.isNotBlank() }?.let { reason ->
              Text(
                text = reason,
                style = MaterialTheme.typography.bodySmall,
                color = tokens.textSecondary,
              )
            }
          }
          Spacer(modifier = Modifier.width(8.dp))
          OutlinedButton(
            onClick = { onReturn(target) },
            enabled = !isMutating,
          ) {
            Text(strings.returnToCommodoreAction)
          }
        }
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

@Composable
private fun ObjectiveEditDialog(
  initialTitle: String,
  initialNote: String,
  initialToday: Boolean,
  strings: ObjectivesStrings,
  onDismiss: () -> Unit,
  onSave: suspend (title: String, note: String, today: Boolean) -> Unit,
) {
  var title by remember { mutableStateOf(initialTitle) }
  var note by remember { mutableStateOf(initialNote) }
  var today by remember { mutableStateOf(initialToday) }
  var submitting by remember { mutableStateOf(false) }
  var errorText by remember { mutableStateOf<String?>(null) }
  val scope = rememberCoroutineScope()
  val canSave = !submitting && title.trim().isNotEmpty()

  AlertDialog(
    onDismissRequest = { if (!submitting) onDismiss() },
    title = { Text(strings.editObjectiveTitle) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedTextField(
          value = title,
          onValueChange = {
            title = it
            errorText = null
          },
          label = { Text(strings.titleFieldLabel) },
          singleLine = true,
          enabled = !submitting,
          modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
          value = note,
          onValueChange = { note = it },
          label = { Text(strings.briefFieldLabel) },
          minLines = 3,
          maxLines = 6,
          enabled = !submitting,
          modifier = Modifier.fillMaxWidth(),
        )
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.SpaceBetween,
        ) {
          Text(strings.todayToggleLabel, style = MaterialTheme.typography.bodyMedium)
          Switch(
            checked = today,
            onCheckedChange = { today = it },
            enabled = !submitting,
          )
        }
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
        enabled = canSave,
        onClick = {
          submitting = true
          errorText = null
          scope.launch {
            try {
              onSave(title, note, today)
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
        Text(if (submitting) strings.workingStatus else strings.saveButton)
      }
    },
    dismissButton = {
      TextButton(enabled = !submitting, onClick = onDismiss) {
        Text(strings.cancelButton)
      }
    },
  )
}

@Composable
private fun ObjectiveContextDialog(
  title: String,
  actionLabel: String,
  placeholder: String,
  initialText: String,
  required: Boolean,
  strings: ObjectivesStrings,
  onDismiss: () -> Unit,
  onSubmit: suspend (context: String) -> Unit,
) {
  var text by remember { mutableStateOf(initialText) }
  var submitting by remember { mutableStateOf(false) }
  var errorText by remember { mutableStateOf<String?>(null) }
  val scope = rememberCoroutineScope()
  val canSubmit = !submitting && (!required || text.trim().isNotEmpty())

  AlertDialog(
    onDismissRequest = { if (!submitting) onDismiss() },
    title = { Text(title) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedTextField(
          value = text,
          onValueChange = {
            text = it
            errorText = null
          },
          placeholder = { Text(placeholder) },
          minLines = 3,
          maxLines = 6,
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
              onSubmit(text)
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
        Text(if (submitting) strings.workingStatus else actionLabel)
      }
    },
    dismissButton = {
      TextButton(enabled = !submitting, onClick = onDismiss) {
        Text(strings.cancelButton)
      }
    },
  )
}

package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.ui.FleetDropdownMenu
import com.dotobokuri.fleet.nativeapp.ui.FleetAlertDialog
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Tune
import com.dotobokuri.fleet.nativeapp.ui.FleetIconButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMark
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuItem
import com.dotobokuri.fleet.nativeapp.ui.FleetPopover
import com.dotobokuri.fleet.nativeapp.ui.FleetRow
import com.dotobokuri.fleet.nativeapp.ui.FleetRowMark
import com.dotobokuri.fleet.nativeapp.ui.FleetTitle
import com.dotobokuri.fleet.nativeapp.ui.FleetTopBar
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import com.dotobokuri.fleet.nativeapp.ui.label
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.CenterAlignedTopAppBar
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeObjectiveTone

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
 * Native Objectives browser aligned with `MobileCommandBoard` (`command-board.tsx:2393`)
 * and `MobileObjectiveDetail` (`mobile.tsx`).
 *
 * Entry modes:
 * - **All Objectives board (`initialSelection == null`)**: queries all active objectives across
 *   [commodores] with bounded concurrency, displays search, filters, a review inbox and
 *   4 status count tabs (Not started · In progress · Review · Done).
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
  val returning = remember(session.sessionKey, initialCommodoreFilterId, directDetailMode) {
    if (!directDetailMode && initialCommodoreFilterId == null) controller.takeReview(session.sessionKey) else null
  }
  var filters by rememberSaveable(session.sessionKey, initialCommodoreFilterId, stateSaver = BoardFilterSaver) {
    val initial = initialCommodoreFilterId?.trim()?.takeIf { it.isNotEmpty() }
    mutableStateOf(returning?.filters ?: BoardFilters(owners = setOfNotNull(initial)))
  }
  var inbox by rememberSaveable(session.sessionKey) { mutableStateOf(returning != null) }
  var cursor by rememberSaveable(session.sessionKey, stateSaver = ReviewCursorSaver) {
    mutableStateOf(returning?.cursor)
  }
  val inboxState = rememberSaveable(session.sessionKey, saver = LazyListState.Saver) { LazyListState() }
  var reload by remember(session) { mutableIntStateOf(0) }
  val refresh = {
    reload++
    controller.refresh()
  }
  val content = boardState as? ObjectivesBoardUiState.Content
  val loaded = content != null || boardState is ObjectivesBoardUiState.Empty
  val items = content?.aggregate?.allObjectives.orEmpty()
  val questions = rememberBoardQuestions(session, if (directDetailMode || !loaded) emptyList() else targetCommodoreIds, reload)
  val activity = rememberBoardActivity(session, items, reload)
  val today = rememberBoardDate()
  val projection = remember(items, questions, commodoreNames, filters, today, activity) {
    projectBoard(
      items, questions.byOwner.values.flatten(), commodoreNames, filters, today,
      activity.values.filter { it.live && it.attentionPending }.mapTo(mutableSetOf()) { it.sessionId },
    )
  }
  var activeColumnName by rememberSaveable(session.sessionKey) {
    mutableStateOf(ObjectiveBoardColumn.FRESH.name)
  }
  var userPickedColumn by rememberSaveable(session.sessionKey) {
    mutableStateOf(false)
  }
  // Prefer Review -> In Progress -> Not Started -> Done on initial board load until the user picks a tab.
  LaunchedEffect(projection.columns, userPickedColumn) {
    if (userPickedColumn || !loaded) return@LaunchedEffect
    activeColumnName = listOf(
      ObjectiveBoardColumn.REVIEW, ObjectiveBoardColumn.ACTIVE, ObjectiveBoardColumn.FRESH, ObjectiveBoardColumn.DONE,
    ).firstOrNull { it in projection.columns }?.name ?: ObjectiveBoardColumn.FRESH.name
  }
  var selectedDetailCommodoreId by rememberSaveable(session.sessionKey, initialSelection?.commodoreId) {
    mutableStateOf(initialSelection?.commodoreId?.trim()?.takeIf(String::isNotEmpty))
  }
  var selectedDetailObjectiveId by rememberSaveable(session.sessionKey, initialSelection?.objectiveId) {
    mutableStateOf(initialSelection?.objectiveId?.trim()?.takeIf(String::isNotEmpty))
  }
  var fromArchive by rememberSaveable(session.sessionKey) { mutableStateOf(false) }
  var lastFocusedCommodoreId by rememberSaveable(session.sessionKey) { mutableStateOf<String?>(null) }
  var lastFocusedObjectiveId by rememberSaveable(session.sessionKey) { mutableStateOf<String?>(null) }
  var pendingFocusRestore by rememberSaveable(session.sessionKey) { mutableStateOf(false) }

  LaunchedEffect(targetCommodoreIds, loaded) {
    if (!directDetailMode && loaded) filters = filters.copy(owners = filters.owners.intersect(targetCommodoreIds.toSet()))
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
    if (cursor != null && !directDetailMode) {
      cursor = null
    } else if (!directDetailMode && activeSelection != null) {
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

  var startNotice by remember(session.sessionKey) { mutableStateOf<String?>(null) }
  startNotice?.let { notice ->
    FleetAlertDialog(
      onDismissRequest = { startNotice = null },
      text = { Text(notice) },
      confirmButton = { TextButton(onClick = { startNotice = null }) { Text(strings.fileViewerCloseAria) } },
    )
  }

  val review = cursor
  if (review != null && loaded && !directDetailMode) {
    BoardReviewScreen(
      cursor = review,
      reviews = projection.reviews,
      ready = questions.loaded && !isMutating,
      failedOwners = if (review.key.startsWith("ask:")) questions.failures
        else content?.aggregate?.failedCommodoreIds.orEmpty(),
      names = commodoreNames,
      theaterNames = theaterNames,
      strings = strings,
      session = session,
      controller = controller,
      reducedMotion = reducedMotion,
      isMutating = isMutating,
      activity = activity,
      refresh = refresh,
      onSelect = { cursor = it },
      onTalk = onTalkToCommodore?.let { talk ->
        { owner ->
          controller.rememberReview(session.sessionKey, ReviewReturn(filters, review))
          talk(owner)
        }
      },
      modifier = modifier,
    )
    return
  }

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
      val loadFinished = loaded && !inbox && activeColumn == ObjectiveBoardColumn.DONE &&
        !filters.onlyDue && !filters.onlyOverdue
      val finished = rememberFinished(
        session, if (loadFinished) filters.owners.intersect(commodoreNames.keys) else emptySet(), strings.languageCode, reload,
      )
      AllObjectivesListScreen(
        finished = finished,
        boardState = boardState,
        commodores = commodores,
        commodoreNames = commodoreNames,
        theaterNames = theaterNames,
        avatarLooks = avatarLooks,
        filters = filters,
        projection = projection,
        questions = questions,
        today = today,
        inbox = inbox,
        inboxState = inboxState,
        onInbox = { inbox = !inbox },
        onReview = { index -> cursor = ReviewCursor(projection.reviews.map { it.key }, index) },
        activeColumn = activeColumn,
        listStates = listStates,
        strings = strings,
        reducedMotion = reducedMotion,
        restoreFocusKey = restoreFocusKey,
        onFocusRestored = { pendingFocusRestore = false },
        onFilters = {
          filters = it
          userPickedColumn = activeColumn == ObjectiveBoardColumn.DONE && it.owners.isNotEmpty() && !it.onlyDue && !it.onlyOverdue
          listStates.values.forEach { list -> list.requestScrollToItem(0) }
          inboxState.requestScrollToItem(0)
        },
        onSelectColumn = {
          inbox = false
          userPickedColumn = true
          activeColumnName = it.name
        },
        onBack = handleBack,
        onRefresh = refresh,
        onRetry = controller::retry,
        onSelectObjective = { objective ->
          val key = objective.selectionKey
          fromArchive = objective.archived
          lastFocusedCommodoreId = key.commodoreId
          lastFocusedObjectiveId = key.objectiveId
          selectedDetailCommodoreId = key.commodoreId
          selectedDetailObjectiveId = key.objectiveId
        },
        onArchiveRecord = onArchiveRecord?.takeIf { controller.canWrite(session) },
        canCreate = controller.canWrite(session),
        isMutating = isMutating,
        onCreateObjective = { draft, saved, onProgress ->
          var createdObjectiveId = saved?.id
          val failed = controller.createObjective(session, draft, saved) {
            createdObjectiveId = it.id
            onProgress(it)
          }
          val column = if (draft.mode == ObjectiveStartMode.REGISTER) ObjectiveBoardColumn.FRESH else ObjectiveBoardColumn.ACTIVE
          activeColumnName = column.name
          inbox = false
          if (failed.isNotEmpty()) {
            startNotice = strings.startFailedMembersNotice(failed)
            fromArchive = false
            selectedDetailCommodoreId = draft.commodoreId
            selectedDetailObjectiveId = createdObjectiveId
          }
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
      val archivedTap = fromArchive && !directDetailMode
      val needsDirectFallback = (directDetailMode || archivedTap) && resolution !is ObjectiveDetailResolution.Blocked &&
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
      val isFallbackReadOnly = archivedTap || needsDirectFallback &&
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
        onRefresh = if (needsDirectFallback) ({ directFallbackReloadTick += 1 }) else refresh,
        onRetry = if (needsDirectFallback) ({ directFallbackReloadTick += 1 }) else controller::retry,
        onArchiveStandalone = if (isFallbackReadOnly || !controller.canWrite(session)) null else onArchiveStandalone,
        session = if (isFallbackReadOnly) null else session,
        readSession = session,
        boardController = if (isFallbackReadOnly) null else controller,
        isMutating = if (isFallbackReadOnly) false else isMutating,
        activity = activity,
        waitingSession = if (isFallbackReadOnly) null else session,
        onTalkToCommodore = if (!isFallbackReadOnly && owner != null) onTalkToCommodore?.let { talk -> { talk(selection.commodoreId) } } else null,
        avatarLooks = avatarLooks,
        commodores = commodores,
        activeObjectives = remember(items, commodoreNames) {
          items.filterNot { it.isDone || it.archived }.map { obj ->
            HomeActiveObjectiveItem(
              id = obj.id,
              commodoreId = obj.commodoreId,
              commodoreName = commodoreNames[obj.commodoreId].orEmpty(),
              title = obj.title,
              tone = when (obj.boardColumn) {
                ObjectiveBoardColumn.REVIEW -> HomeObjectiveTone.AWAITING
                ObjectiveBoardColumn.ACTIVE -> HomeObjectiveTone.RUNNING
                else -> HomeObjectiveTone.IDLE
              },
              progressLabel = obj.progressLabel,
              activityAt = obj.lastActivityAt,
              executionMode = obj.executionMode,
            )
          }
        },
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
  finished: FinishedRows,
  boardState: ObjectivesBoardUiState,
  commodores: List<CommodoreItem>,
  commodoreNames: Map<String, String>,
  theaterNames: Map<String, String>,
  avatarLooks: Map<String, AvatarLook>,
  filters: BoardFilters,
  projection: BoardProjection,
  questions: BoardQuestions,
  today: String,
  inbox: Boolean,
  inboxState: LazyListState,
  onInbox: () -> Unit,
  onReview: (Int) -> Unit,
  activeColumn: ObjectiveBoardColumn,
  listStates: Map<ObjectiveBoardColumn, LazyListState>,
  strings: ObjectivesStrings,
  reducedMotion: Boolean,
  restoreFocusKey: ObjectiveSelectionKey?,
  onFocusRestored: () -> Unit,
  onFilters: (BoardFilters) -> Unit,
  onSelectColumn: (ObjectiveBoardColumn) -> Unit,
  onBack: () -> Unit,
  onRefresh: () -> Unit,
  onRetry: () -> Unit,
  onSelectObjective: (ObjectiveItem) -> Unit,
  onArchiveRecord: ((ObjectiveItem) -> Unit)? = null,
  canCreate: Boolean = false,
  isMutating: Boolean = false,
  onCreateObjective: CreateObjective? = null,
) {
  val isRefreshing = when (boardState) {
    is ObjectivesBoardUiState.Content -> boardState.isRefreshing
    is ObjectivesBoardUiState.Empty -> boardState.isRefreshing
    else -> false
  }
  val canRefresh = boardState is ObjectivesBoardUiState.Content || boardState is ObjectivesBoardUiState.Empty
  val commodoresById = remember(commodores) { commodores.associateBy { it.id } }
  val creatableCommodores = remember(commodores) { commodores.filter { it.theaters.isNotEmpty() } }
  var archivedOpen by rememberSaveable(boardState.sessionKey, filters.owners) { mutableStateOf(false) }
  val archived = remember(finished.items, filters, boardState, commodoreNames) {
    val activeIds = (boardState as? ObjectivesBoardUiState.Content)?.aggregate?.allObjectives.orEmpty().mapTo(mutableSetOf()) { it.id }
    finished.items.filter { item ->
      item.id !in activeIds && filters.includes(item.commodoreId) && (!filters.onlyAttention || item.hasLivePersonHold) &&
        "${item.title} ${item.note.trim()} ${commodoreNames[item.commodoreId].orEmpty()}".lowercase().contains(filters.search.lowercase())
    }
  }
  var showCreateDialog by rememberSaveable(boardState.sessionKey) { mutableStateOf(false) }
  var searchOpen by rememberSaveable(boardState.sessionKey) { mutableStateOf(filters.query.isNotEmpty()) }
  var filterSheet by rememberSaveable(boardState.sessionKey) { mutableStateOf(false) }

  Scaffold(
    containerColor = MaterialTheme.colorScheme.background,
    topBar = {
      FleetTopBar(
        modifier = Modifier.statusBarsPadding(),
        leading = { FleetIconButton(Icons.AutoMirrored.Outlined.ArrowBack, strings.backAria, onBack) },
        trailing = {
          if (canCreate && onCreateObjective != null && creatableCommodores.isNotEmpty() && canRefresh) {
            FleetIconButton(Icons.Outlined.Add, strings.createObjectiveAction, { showCreateDialog = true }, enabled = !isMutating)
          }
          FleetMenuButton(if (strings.isKorean) "플로우 메뉴" else "Flow menu", enabled = canRefresh) { dismiss ->
            FleetMenuItem(Icons.Outlined.Search, if (strings.isKorean) "검색" else "Search") { dismiss(); searchOpen = true }
            FleetMenuItem(Icons.Outlined.Tune, if (strings.isKorean) "거르기" else "Filter") { dismiss(); filterSheet = true }
            FleetMenuItem(Icons.Outlined.Refresh, strings.refreshAria, enabled = !isRefreshing) { dismiss(); onRefresh() }
          }
        },
      ) { FleetTitle(strings.flowTitle, Modifier.semantics { heading() }) }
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
      is ObjectivesBoardUiState.Empty, is ObjectivesBoardUiState.Content -> {
        val itemsByColumn = projection.columns
        // Everything waiting for the person, questions included, is one list.
        val needsYou = inbox || activeColumn == ObjectiveBoardColumn.REVIEW
        val content = boardState as? ObjectivesBoardUiState.Content
        val inlineError = content?.inlineError ?: (boardState as? ObjectivesBoardUiState.Empty)?.inlineError
        Column(modifier = Modifier.fillMaxSize().padding(innerPadding)) {
          BoardFilterBar(
            filters = filters, owners = commodores, counts = if (needsYou) projection.reviewCounts else projection.ownerCounts,
            avatarLooks = avatarLooks, strings = strings, searchOpen = searchOpen, onSearchOpen = { searchOpen = it },
            sheetOpen = filterSheet, onSheetOpen = { filterSheet = it }, onChange = onFilters,
          )
          BoardStatusTabs(
            needsYou = needsYou, needsYouCount = projection.reviews.size, activeColumn = activeColumn,
            counts = itemsByColumn.mapValues { it.value.size }, strings = strings,
            onNeedsYou = { if (!needsYou) onInbox() }, onSelectColumn = onSelectColumn,
          )
          if (questions.failures.isNotEmpty()) {
            InlineErrorBanner(strings.askLoadError, strings.retry, onRefresh)
          }
          if (needsYou) {
            ReviewInbox(
              projection.reviews, filters.search, today, commodoreNames, strings, inboxState,
              questions.loaded, isRefreshing, onRefresh, onReview,
              content?.aggregate?.failedCommodoreIds.orEmpty().size, inlineError,
            )
            return@Column
          }
          // 3. Flat seamless list with hairline dividers + pull-to-refresh + partial failure banner
          PullToRefreshBox(
            isRefreshing = isRefreshing,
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
              val failedCount = content?.aggregate?.failedCommodoreIds.orEmpty().size

              LazyColumn(
                state = tabListState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(top = 8.dp, bottom = 24.dp),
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
                } else if (inlineError != null) {
                  item(key = "__inline_error__") {
                    Box(modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
                      InlineErrorBanner(
                        message = strings.describeError(inlineError),
                        retryLabel = strings.retry,
                        onRetry = onRefresh,
                      )
                    }
                  }
                }

                if (columnItems.isEmpty() && (column != ObjectiveBoardColumn.DONE || (archived.isEmpty() && !finished.loading))) {
                  item(key = "__tab_empty__") {
                    Box(
                      modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 56.dp, horizontal = 20.dp),
                      contentAlignment = Alignment.Center,
                    ) {
                      Text(
                        text = when {
                          filters != BoardFilters() -> strings.noMatches
                          boardState is ObjectivesBoardUiState.Empty -> strings.emptyTitle
                          else -> strings.tabEmpty(column)
                        },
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
                      search = filters.search,
                      today = today,
                      objective = objective,
                      commodoreName = commodoreNames[objective.commodoreId] ?: strings.blockedCommodoreDeletedTitle,
                      strings = strings,
                      onClick = { onSelectObjective(objective) },
                      onArchiveRecord = if (onArchiveRecord != null && !objective.archived && objective.hasSession) {
                        { onArchiveRecord(objective) }
                      } else null,
                      modifier = Modifier.focusRequester(rowFocusRequester),
                    )
                  }
                }
                if (column == ObjectiveBoardColumn.DONE) {
                  if (finished.loading) item { Text(strings.loading, Modifier.padding(12.dp)) }
                  if (finished.failures > 0) item {
                    InlineErrorBanner(strings.partialFailureBanner(finished.failures), strings.retry, onRefresh)
                  }
                  if (archived.isNotEmpty()) {
                    item(key = "finished_header") {
                      DetailFoldHeader(
                        if (strings.isKorean) "보관된 완료 목표" else "Archived completions",
                        strings, archivedOpen, archived.size.toString(),
                      ) { archivedOpen = !archivedOpen }
                    }
                    if (archivedOpen) items(archived, key = { "archived:${it.id}" }) { objective ->
                      ObjectiveFlatRow(
                        search = filters.search, today = today, objective = objective,
                          commodoreName = commodoreNames[objective.commodoreId].orEmpty(),
                        strings = strings, onClick = { onSelectObjective(objective) },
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
  if (showCreateDialog && onCreateObjective != null && creatableCommodores.isNotEmpty()) {
    CreateObjectiveDialog(
      commodores = creatableCommodores,
      initialCommodoreId = filters.owners.singleOrNull(),
      strings = strings,
      onDismiss = { showCreateDialog = false },
      onSubmit = { draft, saved, onProgress ->
        onCreateObjective(draft, saved, onProgress)
        showCreateDialog = false
      },
    )
  }
}

/** One quiet line of states. Only the chosen one carries its count. */
@Composable
private fun BoardStatusTabs(
  needsYou: Boolean,
  needsYouCount: Int,
  activeColumn: ObjectiveBoardColumn,
  counts: Map<ObjectiveBoardColumn, Int>,
  strings: ObjectivesStrings,
  onNeedsYou: () -> Unit,
  onSelectColumn: (ObjectiveBoardColumn) -> Unit,
) {
  Row(
    Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp)
      .semantics { contentDescription = strings.statusTabsAria },
  ) {
    BoardTab(if (strings.isKorean) "답 필요" else "Needs you", needsYouCount, needsYou, emphasize = needsYouCount > 0, onNeedsYou)
    for (column in listOf(ObjectiveBoardColumn.ACTIVE, ObjectiveBoardColumn.FRESH, ObjectiveBoardColumn.DONE)) {
      BoardTab(strings.columnLabel(column), counts[column] ?: 0, !needsYou && column == activeColumn, emphasize = false) { onSelectColumn(column) }
    }
  }
}

@Composable
private fun BoardTab(label: String, count: Int, selected: Boolean, emphasize: Boolean, onClick: () -> Unit) {
  val tokens = LocalFleetTokens.current
  Text(
    text = if (selected && count > 0) "$label $count" else label,
    modifier = Modifier.selectable(selected, role = Role.Tab, onClick = onClick).heightIn(min = 48.dp)
      .wrapContentHeight().padding(horizontal = 8.dp),
    style = MaterialTheme.typography.bodyLarge.copy(fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal),
    color = if (selected) tokens.textPrimary else if (emphasize) tokens.warnInk else tokens.textSecondary,
    maxLines = 1, softWrap = false,
  )
}

@Composable
private fun ObjectiveFlatRow(
  search: String,
  today: String,
  objective: ObjectiveItem,
  commodoreName: String,
  strings: ObjectivesStrings,
  onClick: () -> Unit,
  onArchiveRecord: (() -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  var menuOpen by remember(objective.selectionKey) { mutableStateOf(false) }
  val tokens = LocalFleetTokens.current
  val overdue = objective.overdue(today)
  Box(modifier) {
    FleetRow(
      title = objective.title,
      titleContent = {
        Text(
          highlightBoardText(objective.title, search), maxLines = 1, overflow = TextOverflow.Ellipsis,
          style = MaterialTheme.typography.bodyLarge, color = tokens.textPrimary,
        )
      },
      subtitle = commodoreName,
      onClick = onClick,
      onLongClick = onArchiveRecord?.let { { menuOpen = true } },
      onLongClickLabel = if (strings.isKorean) "작업 메뉴" else "Objective menu",
      modifier = Modifier.semantics { stateDescription = strings.statusLabel(objective) },
      trailing = when {
        objective.hasLivePersonHold -> ({ FleetRowMark(FleetMark.NEEDS_YOU, FleetMark.NEEDS_YOU.label(strings.isKorean)) })
        overdue -> ({
          Text(if (strings.isKorean) "기한 지남" else "Overdue", style = MaterialTheme.typography.bodySmall, color = tokens.coralInk, maxLines = 1)
        })
        objective.isStopped -> ({
          Text(strings.stoppedLabel, style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary, maxLines = 1)
        })
        else -> null
      },
    )
    // The same action sits in the objective's own menu.
    if (onArchiveRecord != null) FleetPopover(menuOpen, { menuOpen = false }) {
      FleetMenuItem(Icons.Outlined.Archive, strings.archiveAction) { menuOpen = false; onArchiveRecord() }
    }
  }
}

@Composable
internal fun InlineErrorBanner(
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
  onSubmit: CreateObjective,
) {
  val initialCommodore = remember(commodores, initialCommodoreId) {
    commodores.firstOrNull { it.id == initialCommodoreId } ?: commodores.first()
  }
  var selectedCommodoreId by rememberSaveable { mutableStateOf(initialCommodore.id) }
  val selectedCommodore = commodores.firstOrNull { it.id == selectedCommodoreId } ?: commodores.first()
  val theaters = selectedCommodore.theaters
  var selectedTheaterId by rememberSaveable(selectedCommodore.id) {
    mutableStateOf(theaters.firstOrNull()?.id ?: "")
  }
  var title by rememberSaveable { mutableStateOf("") }
  var note by rememberSaveable { mutableStateOf("") }
  var submitting by remember { mutableStateOf(false) }
  var errorText by remember { mutableStateOf<String?>(null) }
  var progress by rememberSaveable(stateSaver = CreationSaver) { mutableStateOf<CreationProgress?>(null) }
  var dueDate by rememberSaveable { mutableStateOf<String?>(null) }
  var mode by rememberSaveable { mutableStateOf(ObjectiveStartMode.REGISTER) }
  var commodoreMenuOpen by remember { mutableStateOf(false) }
  var theaterMenuOpen by remember { mutableStateOf(false) }
  val scope = rememberCoroutineScope()

  val canSubmit = !submitting &&
    title.trim().isNotEmpty() &&
    selectedCommodoreId.isNotBlank() &&
    selectedCommodoreId == selectedCommodore.id && theaters.any { it.id == selectedTheaterId }

  FleetAlertDialog(
    onDismissRequest = { if (!submitting) onDismiss() },
    title = { Text(strings.createObjectiveTitle) },
    text = {
      Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (commodores.size > 1) {
          Box {
            OutlinedButton(
              onClick = { commodoreMenuOpen = true },
              enabled = !submitting && progress == null,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Text("${strings.commodoreFieldLabel}: ${selectedCommodore.name}")
            }
            FleetDropdownMenu(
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
              enabled = !submitting && progress == null,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Text("${strings.theaterFieldLabel}: ${selectedTheater.label.ifBlank { selectedTheater.id }}")
            }
            FleetDropdownMenu(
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
        DueDateField(dueDate, strings, !submitting) { dueDate = it }
        ObjectiveStartOptions(mode, strings.isKorean, !submitting) { mode = it }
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
              val draft = ObjectiveCreation(selectedCommodoreId, selectedTheaterId, title.trim(), note.trim(), dueDate, mode)
              onSubmit(draft, progress) { progress = it }
            } catch (e: CancellationException) {
              throw e
            } catch (e: Throwable) {
              errorText = (if (progress != null) strings.partialCreate + " " else "") + strings.describeActionError(e)
            } finally {
              submitting = false
            }
          }
        },
      ) {
        Text(if (submitting) strings.workingStatus else if (progress == null) strings.createButton else strings.saveButton)
      }
    },
    dismissButton = {
      TextButton(enabled = !submitting, onClick = onDismiss) {
        Text(strings.cancelButton)
      }
    },
  )
}

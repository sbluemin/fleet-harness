package com.dotobokuri.fleet.nativeapp.ui.home

import com.dotobokuri.fleet.nativeapp.conversation.HomeConversationHeader
import com.dotobokuri.fleet.nativeapp.attachments.ImageSource
import androidx.activity.compose.PredictiveBackHandler
import com.dotobokuri.fleet.nativeapp.admiral.*
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.systemGestures
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.IconButton
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import com.dotobokuri.fleet.nativeapp.admiral.LocalAdmiralReducedMotion
import com.dotobokuri.fleet.nativeapp.archivesearch.LocalSearchRoutes
import com.dotobokuri.fleet.nativeapp.archivesearch.MonitoringSearchScreen
import com.dotobokuri.fleet.nativeapp.archivesearch.SearchRoutes
import com.dotobokuri.fleet.nativeapp.ui.FleetViewModel
import com.dotobokuri.fleet.nativeapp.remote.ComputerStatus
import com.dotobokuri.fleet.nativeapp.remote.ConversationComputer
import com.dotobokuri.fleet.nativeapp.remote.LocalPreviewVisible
import com.dotobokuri.fleet.nativeapp.attention.AttentionCountBadge
import com.dotobokuri.fleet.nativeapp.attention.AttentionFullScreen
import com.dotobokuri.fleet.nativeapp.attention.AttentionPhoneSummarySection
import com.dotobokuri.fleet.nativeapp.attention.AttentionPorts
import com.dotobokuri.fleet.nativeapp.attention.AttentionReturnOrigin
import com.dotobokuri.fleet.nativeapp.attention.LocalAttentionPorts
import com.dotobokuri.fleet.nativeapp.attention.LocalAttentionUiBridge
import com.dotobokuri.fleet.nativeapp.objectives.ConsoleAgentSessions
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.HubSignal
import com.dotobokuri.fleet.nativeapp.conversation.LocalComposerOverlaySlot
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.mongle.MongleVisibilityGroup
import com.dotobokuri.fleet.nativeapp.more.MoreAccessLevel
import com.dotobokuri.fleet.nativeapp.more.MoreAttentionEntry
import com.dotobokuri.fleet.nativeapp.more.MoreDrawerFooterActions
import com.dotobokuri.fleet.nativeapp.more.MoreDrawerShortcutFragment
import com.dotobokuri.fleet.nativeapp.more.MoreHomePorts
import com.dotobokuri.fleet.nativeapp.more.MoreHomePortsBridge
import com.dotobokuri.fleet.nativeapp.more.MoreKeys
import com.dotobokuri.fleet.nativeapp.more.MoreLiveCounts
import com.dotobokuri.fleet.nativeapp.more.MoreNavigationController
import com.dotobokuri.fleet.nativeapp.more.MorePhoneScreen
import com.dotobokuri.fleet.nativeapp.more.MoreRegistrations
import com.dotobokuri.fleet.nativeapp.more.MoreSessionSnapshot
import com.dotobokuri.fleet.nativeapp.more.MoreSplitScreen
import com.dotobokuri.fleet.nativeapp.more.MoreStrings
import com.dotobokuri.fleet.nativeapp.presence.PresenceDevicesSheet
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceDirectoryState
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceHomeRow
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceMemberInfo
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceRoomScreen
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceRoomStore
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceStrings
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceSummary
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceVisit
import com.dotobokuri.fleet.nativeapp.taskforce.taskForceRowTimestamp
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Phone and split Home share one snapshot. Chat previews and typing activity are not board revisions. */
@Composable
private fun homeObjectives(
  session: ConsoleSessionHandle,
  model: HomeUiModel,
  retry: Int,
): HomeActiveObjectivesState {
  val hub = session.conversationEvents ?: return HomeActiveObjectivesState.Unavailable
  val owners = remember(model.commodores) { model.commodores.map { it.id to it.name } }
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  val scope = rememberCoroutineScope()
  var epoch by remember(session) { mutableIntStateOf(0) }
  val loader = remember(session, owners, epoch) { HomeActiveObjectivesLoader() }
  val current by key(loader) { loader.state.collectAsState() }
  var previous by remember(loader) { mutableStateOf<HomeActiveObjectivesState.Ready?>(null) }
  var hidden by remember(loader) { mutableStateOf(emptySet<Pair<String, String>>()) }
  var ready by remember(loader) { mutableStateOf(hub.isReady) }
  var revision by remember(loader) { mutableIntStateOf(0) }

  DisposableEffect(loader, lifecycle) {
    var pending: Job? = null
    val stops = owners.map { (id, _) ->
      hub.subscribe(id) { signal ->
        when (signal) {
          is HubSignal.Objective -> {
            if (signal.hidden) hidden = hidden + (id to signal.objectiveId)
            if (pending?.isActive != true) pending = scope.launch {
              delay(150)
              revision++
            }
          }
          HubSignal.Gap -> if (ready) {
            ready = false
            epoch++
            previous = null
            pending?.cancel()
            loader.cancel()
          }
          HubSignal.Ready -> if (!ready) {
            ready = true
            revision++
          }
          is HubSignal.Event -> Unit
        }
      }
    }
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_RESUME) revision++
    }
    lifecycle.addObserver(observer)
    onDispose {
      lifecycle.removeObserver(observer)
      stops.forEach { it() }
      pending?.cancel()
      loader.cancel()
    }
  }
  // A new loader after a gap prevents a retained StateFlow value from surfacing on reconnect.
  if (!ready) return HomeActiveObjectivesState.Loading
  LaunchedEffect(loader, revision, retry, model.isRefreshing, model.isLoading, model.errorMessage) {
    loader.load(scope, session, model.commodores, model.isLoading || model.isRefreshing, model.errorMessage)
  }
  LaunchedEffect(current) {
    when (val loaded = current) {
      is HomeActiveObjectivesState.Ready -> {
        previous = loaded
        val present = (loaded.items.map { it.commodoreId to it.id } +
          loaded.remoteControlBoards.map { it.commodoreId to it.id }).toSet()
        hidden = hidden.intersect(present)
      }
      HomeActiveObjectivesState.Loading -> Unit
      else -> previous = null
    }
  }
  val display = if (current == HomeActiveObjectivesState.Loading) previous ?: current else current
  if (display !is HomeActiveObjectivesState.Ready || !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) return display
  val boards = display.items.filterNot { (it.commodoreId to it.id) in hidden }
  val visibleRemoteBoards = display.remoteControlBoards.filterNot { (it.commodoreId to it.id) in hidden }
  val ids = remember(boards) { boards.flatMap { it.memberRoles.keys + it.id }.toSet() }
  var waiting by remember(loader, ids) { mutableStateOf<Set<String>?>(null) }
  var activityRevision by remember(loader, ids) { mutableIntStateOf(0) }
  DisposableEffect(hub, loader, ids) {
    val release = hub.watchAgents(ids) { activityRevision++ }
    onDispose { release() }
  }
  LaunchedEffect(loader, ids, activityRevision, revision) {
    if (ids.isEmpty()) return@LaunchedEffect
    if (activityRevision > 0) delay(180)
    if (!session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL || !hub.isReady) return@LaunchedEffect
    val sessions = try {
      ConsoleAgentSessions(session).getSessions()
    } catch (cancelled: kotlinx.coroutines.CancellationException) {
      throw cancelled
    } catch (_: Exception) { return@LaunchedEffect }
    if (session.isValid && hub.isReady && session.accessGrade == ConsoleEntry.ACCESS_FULL &&
      kotlinx.coroutines.currentCoroutineContext()[Job]?.isActive == true) {
      waiting = sessions.filter { it.chatActive && it.attentionPending && it.sessionId in ids }.map { it.sessionId }.toSet()
    }
  }
  return remember(display, boards, visibleRemoteBoards, waiting) {
    display.copy(
      items = HomeActiveObjectivesCodec.sort(boards.map { it.withWaitingSessions(waiting.orEmpty()) }),
      sessionsReady = waiting != null || ids.isEmpty(),
      remoteControlBoards = visibleRemoteBoards,
    )
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun FleetHomeScreen(
  profileEnabled: Boolean,
  model: HomeUiModel,
  session: ConsoleSessionHandle,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onOpenConsoleManager: () -> Unit,
  onRefresh: () -> Unit,
  conversationContent: @Composable (String, String, () -> Unit, MutableState<OwnerConversationRequest?>) -> Unit,
  modifier: Modifier = Modifier,
  onRetry: () -> Unit = onRefresh,
  navigationStore: HomeNavigationStore = rememberHomeNavigationStore(),
  archiveBadgeCount: Int = 0,
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  taskForceState: TaskForceDirectoryState? = null,
  taskForceRoom: TaskForceRoomStore? = null,
  taskForcePickCoordinator: com.dotobokuri.fleet.nativeapp.taskforce.TaskForceAttachmentPickCoordinator? = null,
  onLaunchTaskForcePicker: ((roomId: String, remainingSlots: Int, source: ImageSource) -> Boolean)? = null,
  onOpenTaskForceById: ((taskForceId: String, generation: UUID) -> Boolean)? = null,
  onCloseTaskForce: ((TaskForceVisit) -> Boolean)? = null,
  onRetryTaskForce: (() -> Unit)? = null,
  onDismissTaskForceUnavailable: (() -> Unit)? = null,
  onOpenObjectives: (() -> Unit)? = null,
  onOpenObjective: ((commodoreId: String, objectiveId: String) -> Boolean)? = null,
  onActiveObjectivesChanged: ((HomeActiveObjectivesState.Ready?) -> Unit)? = null,
  pendingOpenCommodoreId: String? = null,
  onConsumedPendingCommodore: (() -> Unit)? = null,
  previewEnabled: Boolean = false,
  isCoveredByOverlay: Boolean = false,
  isOverlaySettled: Boolean = isCoveredByOverlay,
  onDismissOverlay: (() -> Unit)? = null,
  drawerOverArchive: Boolean = false,
  objectiveOverlay: (@Composable (Modifier, TaskForceDirectoryState?, (String, UUID) -> Boolean, () -> Unit) -> Unit)? = null,
  moreController: MoreNavigationController = remember { MoreNavigationController() },
  morePorts: MoreHomePorts? = null,
  systemReducedMotion: Boolean = rememberReducedMotionEnabled(),
  onBindOpenDrawer: (((() -> Unit)?) -> Unit)? = null,
  onApplySidebarSnapshot: ((HomeSidebarMutationSnapshot) -> Unit)? = null,
) {
  // Isolate transient motion, drawer, search, and transition state per (activeConsoleId, accountKey).
  // Session refreshes with the same scopeKey preserve all state.
  key(model.scopeKey) {
    val scopeState = remember(navigationStore, model.scopeKey) {
      navigationStore.scopeFor(model.scopeKey)
    }
    val admiral = LocalAdmiral.current
    LaunchedEffect(admiral, admiral?.enabled) {
      if (admiral == null || admiral.enabled == false) scopeState.disableAdmiral()
    }
    val reducedMotion = systemReducedMotion || (morePorts?.display?.lightMotion == true)
    val haptic = LocalHapticFeedback.current
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    val palette = rememberHomePalette()
    val coroutineScope = rememberCoroutineScope()
    val drawerController = rememberHomeDrawerController()

    val attentionBridge = LocalAttentionUiBridge.current
    val providedAttentionPorts: AttentionPorts? = remember(attentionBridge) {
      val bridge = attentionBridge ?: return@remember null
      AttentionPorts(
        rows = bridge.rows,
        counts = bridge.counts,
        openList = { bridge.openFullList(AttentionReturnOrigin.MORE) },
        openRow = { row ->
          if (row in bridge.rows) bridge.openRow(row)
        },
        decide = bridge.submitDecision,
      )
    }

    CompositionLocalProvider(
      LocalAttentionPorts provides providedAttentionPorts,
      LocalAdmiralReducedMotion provides reducedMotion,
    ) {
    val currentAttentionPorts = LocalAttentionPorts.current
    val boundAttention = remember(currentAttentionPorts) {
      currentAttentionPorts?.let { ports ->
        MoreAttentionEntry(
          count = ports.counts.total,
          openList = ports.openList,
          badgeContent = { count -> AttentionCountBadge(count = count) },
          splitContent = { open -> HomeSplitAttentionRightPane(onOpenDrawer = open) },
        )
      }
    }
    val effectiveMorePorts = remember(morePorts, boundAttention) {
      morePorts?.copy(attention = boundAttention)
    }

    val moreStrings = remember(effectiveMorePorts?.display?.locale) {
      val locale = effectiveMorePorts?.display?.locale
      if (locale != null) MoreStrings.forLocale(locale) else MoreStrings.forLocale()
    }
    val moreSession = remember(
      model.activeConsoleId,
      model.accountKey,
      model.connectionStatus,
      scopeState.selectedCommodoreId,
      session.isValid,
      session.accessGrade,
      effectiveMorePorts?.sessionGeneration,
      effectiveMorePorts?.isForeground,
      effectiveMorePorts?.hasWindowFocus,
      effectiveMorePorts?.theaterId,
      effectiveMorePorts?.grantedPermissions,
      effectiveMorePorts != null,
    ) {
      MoreHomePortsBridge.buildSessionSnapshot(
        activeConsoleId = model.activeConsoleId,
        accountKey = model.accountKey,
        sessionValid = session.isValid,
        accessGrade = session.accessGrade,
        isLiveConnection = model.connectionStatus == HomeConnectionStatus.LIVE,
        selectedCommodoreId = scopeState.selectedCommodoreId,
        ports = effectiveMorePorts,
      )
    }
    val moreRegistrations = remember(effectiveMorePorts, moreController) {
      MoreHomePortsBridge.buildRegistrations(effectiveMorePorts, moreController)
    }
    val moreCounts = remember(
      effectiveMorePorts?.attention?.count,
      effectiveMorePorts?.archiveSearch != null,
      archiveBadgeCount,
    ) {
      MoreHomePortsBridge.buildLiveCounts(effectiveMorePorts, archiveBadgeCount)
    }
    val liveMoreSession by rememberUpdatedState(moreSession)
    val liveMoreRegistrations by rememberUpdatedState(moreRegistrations)
    val liveMoreCounts by rememberUpdatedState(moreCounts)
    val liveMoreStrings by rememberUpdatedState(moreStrings)

    LaunchedEffect(moreSession, moreRegistrations) {
      moreController.reconcile(moreSession, moreRegistrations)
    }

    val searchVisibility = remember { Animatable(if (scopeState.isSearchOpen) 1f else 0f) }
    val conversationBackAnimatable = remember { Animatable(0f) }
    var skipNextConversationPopAnim by remember { mutableStateOf(false) }
    var showDrawerConversationHint by remember { mutableStateOf(false) }
    val isSearchVisible by remember(scopeState) {
      derivedStateOf { scopeState.isSearchOpen || searchVisibility.value > 0.001f }
    }
    val isSearchSettledOpen by remember(scopeState) {
      derivedStateOf { scopeState.isSearchOpen && searchVisibility.value >= 1f }
    }

    LaunchedEffect(model.commodores, model.isLoading, model.errorMessage) {
      scopeState.reconcileCommodores(
        commodores = model.commodores,
        isLoading = model.isLoading,
        errorMessage = model.errorMessage,
      )
    }

    LaunchedEffect(scopeState.activeTab) {
      if (skipNextConversationPopAnim && scopeState.activeTab != HomeTab.CONVERSATION) {
        skipNextConversationPopAnim = false
      }
    }

    var wasDrawerVisible by remember { mutableStateOf(false) }
    LaunchedEffect(drawerController.isVisible) {
      if (!drawerController.isVisible && showDrawerConversationHint) {
        showDrawerConversationHint = false
      }
      if (wasDrawerVisible && !drawerController.isVisible) {
        moreController.onDrawerClosed(
          liveSession = liveMoreSession,
          liveRegistrations = liveMoreRegistrations,
          liveCounts = liveMoreCounts,
          strings = liveMoreStrings,
          beforeNavigate = {
            if (isCoveredByOverlay) onDismissOverlay?.invoke()
            if (attentionBridge?.isFullListOpen == true) attentionBridge.closeFullList()
          },
        )
      }
      wasDrawerVisible = drawerController.isVisible
    }

    val clearFocusAndKeyboard: () -> Unit = {
      keyboardController?.hide()
      focusManager.clearFocus(force = true)
    }

    val openSearchAnimated: () -> Unit = {
      if (isCoveredByOverlay) onDismissOverlay?.invoke()
      scopeState.openSearch()
      coroutineScope.launch {
        val remaining = 1f - searchVisibility.value
        searchVisibility.animateTo(
          targetValue = 1f,
          animationSpec = tween(
            durationMillis = scaledMotionDurationMs(HomeMotionSpecs.PUSH_MS, remaining, reducedMotion),
            easing = HomeMotionSpecs.EaseOut,
          ),
        )
      }
    }

    val searchStamp = moreController.snapshotStamp(moreSession, MoreKeys.CORE_SEARCH)
    val canUseSearch = {
      session.isValid && liveMoreSession.hasValidSession &&
        searchStamp.sessionIdentity == liveMoreSession.identity && searchStamp.stateEpoch == moreController.currentStateEpoch
    }
    val openUnifiedOrRosterSearch: () -> Unit = open@{
      if (!canUseSearch()) return@open
      val openGlobal = liveMoreRegistrations.search?.onOpenGlobal
      if (openGlobal == null) {
        openSearchAnimated()
      } else {
        if (isCoveredByOverlay) onDismissOverlay?.invoke()
        if (scopeState.activeTab == HomeTab.MORE) {
          moreController.executePhoneCardTap(searchStamp, liveMoreSession, liveMoreRegistrations, liveMoreCounts, liveMoreStrings)
        } else {
          moreController.clearReturnTargetOnResultNavigation()
          openGlobal()
        }
      }
    }

    val closeSearchAnimated: () -> Unit = {
      clearFocusAndKeyboard()
      coroutineScope.launch {
        val remaining = searchVisibility.value
        if (remaining > 0.001f) {
          searchVisibility.animateTo(
            targetValue = 0f,
            animationSpec = tween(
              durationMillis = scaledMotionDurationMs(HomeMotionSpecs.POP_MS, remaining, reducedMotion),
              easing = HomeMotionSpecs.EaseOut,
            ),
          )
        } else {
          searchVisibility.snapTo(0f)
        }
        scopeState.closeSearch()
      }
    }

    val selectedCommodore = remember(model.commodores, scopeState.selectedCommodoreId) {
      val id = scopeState.selectedCommodoreId ?: return@remember null
      model.commodores.firstOrNull { it.id == id }
    }
    val appLocale = com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()
    val tfStrings = remember(appLocale) { TaskForceStrings.forLocale(appLocale) }
    val readyTaskForces = remember(taskForceState) {
      if (taskForceState?.phase == TaskForceDirectoryState.Phase.READY) taskForceState.rows else emptyList()
    }
    val tfGeneration = taskForceState?.generation
    val activeTaskForceVisit = taskForceState?.visit?.takeIf {
      taskForceState.phase == TaskForceDirectoryState.Phase.READY && taskForceRoom?.roomId == it.id
    }
    val tfMembersById = remember(model.commodores) {
      model.commodores.associate { it.id to TaskForceMemberInfo(it.id, it.name, it.runPhase, it.runStep) }
    }
    val tfMemberName: (String) -> String = { id -> tfMembersById[id]?.name ?: tfStrings.commodoreFallback }

    val density = LocalDensity.current
    val layoutDirection = LocalLayoutDirection.current
    val safePreKeyboardInsets = WindowInsets.systemBars.union(WindowInsets.displayCutout)
    val systemGestureLeftPx = WindowInsets.systemGestures.getLeft(density, layoutDirection)
    val systemGestureRightPx = WindowInsets.systemGestures.getRight(density, layoutDirection)
    val osBackGuardLeftPx = remember(systemGestureLeftPx, density) {
      resolveOsBackGuardPx(systemGestureEdgePx = systemGestureLeftPx, density = density)
    }
    val osBackGuardRightPx = remember(systemGestureRightPx, density) {
      resolveOsBackGuardPx(systemGestureEdgePx = systemGestureRightPx, density = density)
    }

    BoxWithConstraints(
      modifier = modifier
        .fillMaxSize()
        .background(palette.canvas),
    ) {
      val safeWidthDp = with(density) {
        val insetHorizontal =
          safePreKeyboardInsets.getLeft(density, layoutDirection) +
            safePreKeyboardInsets.getRight(density, layoutDirection)
        (constraints.maxWidth - insetHorizontal).coerceAtLeast(0).toDp().value
      }
      val safeHeightDp = with(density) {
        val insetVertical =
          safePreKeyboardInsets.getTop(density) +
            safePreKeyboardInsets.getBottom(density)
        (constraints.maxHeight - insetVertical).coerceAtLeast(0).toDp().value
      }

      val splitListWidthDp = resolveHomeSplitListWidthDp(
        safeWidthDp = safeWidthDp,
        safeHeightDp = safeHeightDp,
      )
      val isSplit = splitListWidthDp != null

      val drawerWidthDp = resolveHomeDrawerWidthDp(maxWidth)
      val drawerWidthPx = with(density) { drawerWidthDp.toPx() }
      // Predictive back priority (single-pane & split-pane): Overlay -> Search -> Drawer -> Conversation -> More
      PredictiveBackHandler(enabled = !isCoveredByOverlay && isSearchVisible) { progress ->
        try {
          progress.collect { event ->
            searchVisibility.snapTo(1f - event.progress.coerceIn(0f, 1f))
          }
          clearFocusAndKeyboard()
          val remaining = searchVisibility.value
          if (remaining > 0.001f) {
            searchVisibility.animateTo(
              targetValue = 0f,
              animationSpec = tween(
                durationMillis = scaledMotionDurationMs(HomeMotionSpecs.POP_MS, remaining, reducedMotion),
                easing = HomeMotionSpecs.EaseOut,
              ),
            )
          } else {
            searchVisibility.snapTo(0f)
          }
          scopeState.closeSearch()
        } catch (_: CancellationException) {
          val remaining = 1f - searchVisibility.value
          searchVisibility.animateTo(
            targetValue = 1f,
            animationSpec = tween(
              durationMillis = scaledMotionDurationMs(180, remaining, reducedMotion),
              easing = HomeMotionSpecs.EaseOut,
            ),
          )
        }
      }

      PredictiveBackHandler(
        enabled = !isCoveredByOverlay &&
          !isSearchVisible &&
          !drawerController.isVisible &&
          (isSplit || activeTaskForceVisit == null) &&
          scopeState.activeTab == HomeTab.CONVERSATION,
      ) { progress ->
        try {
          progress.collect { event ->
            conversationBackAnimatable.snapTo(event.progress.coerceIn(0f, 1f))
          }
          clearFocusAndKeyboard()
          val remaining = 1f - conversationBackAnimatable.value
          if (remaining > 0.001f) {
            conversationBackAnimatable.animateTo(
              targetValue = 1f,
              animationSpec = tween(
                durationMillis = scaledMotionDurationMs(HomeMotionSpecs.POP_MS, remaining, reducedMotion),
                easing = HomeMotionSpecs.EaseOut,
              ),
            )
          }
          skipNextConversationPopAnim = true
          scopeState.leaveConversation()
          conversationBackAnimatable.snapTo(0f)
        } catch (_: CancellationException) {
          val current = conversationBackAnimatable.value
          conversationBackAnimatable.animateTo(
            targetValue = 0f,
            animationSpec = tween(
              durationMillis = scaledMotionDurationMs(180, current, reducedMotion),
              easing = HomeMotionSpecs.EaseOut,
            ),
          )
        }
      }

      PredictiveBackHandler(
        enabled = !isCoveredByOverlay &&
          !isSearchVisible &&
          !drawerController.isVisible &&
          (isSplit || activeTaskForceVisit == null) &&
          scopeState.activeTab == HomeTab.MORE,
      ) { progress ->
        try {
          progress.collect { /* await commit */ }
          scopeState.returnToHome()
        } catch (_: CancellationException) {
          // Cancelled back stays on More.
        }
      }

      val handleOpenConsoleManager: () -> Unit = {
        if (isCoveredByOverlay) onDismissOverlay?.invoke()
        onOpenConsoleManager()
      }

      val handleOpenDrawer: () -> Unit = {
        clearFocusAndKeyboard()
        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        drawerController.open(reducedMotion = reducedMotion)
      }
      DisposableEffect(onBindOpenDrawer, drawerController, reducedMotion) {
        onBindOpenDrawer?.invoke(handleOpenDrawer)
        onDispose { onBindOpenDrawer?.invoke(null) }
      }

      val handleOpenTaskForce: (String, UUID) -> Boolean = { taskForceId, generation ->
        val opened = onOpenTaskForceById?.invoke(taskForceId, generation) == true
        if (opened) {
          clearFocusAndKeyboard()
          scopeState.closeSearch()
          // Never expose the previous DM or the More pane if the room is removed.
          scopeState.returnToHome()
          showDrawerConversationHint = false
          haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
          if (searchVisibility.value > 0f) {
            coroutineScope.launch { searchVisibility.snapTo(0f) }
          }
          if (drawerController.isVisible) {
            drawerController.close(reducedMotion = reducedMotion)
          }
        }
        opened
      }

      val handleCloseTaskForce: (TaskForceVisit) -> Unit = { visit ->
        if (onCloseTaskForce?.invoke(visit) == true) {
          clearFocusAndKeyboard()
          scopeState.leaveConversation()
        }
      }

      val handleSelectCommodore: (CommodoreItem) -> Unit = select@{ commodore ->
        if (activeTaskForceVisit != null && onCloseTaskForce?.invoke(activeTaskForceVisit) != true) return@select
        if (isCoveredByOverlay) onDismissOverlay?.invoke()
        clearFocusAndKeyboard()
        showDrawerConversationHint = false
        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        scopeState.openCommodoreConversation(commodore.id)
        if (searchVisibility.value > 0f) {
          coroutineScope.launch { searchVisibility.snapTo(0f) }
        }
        if (drawerController.isVisible) {
          drawerController.close(reducedMotion = reducedMotion)
        }
      }

      // Panels that open on top keep the plan in view; only moving to another screen returns Admiral to chat.
      val admiralOnScreen = scopeState.activeTab == HomeTab.CONVERSATION && scopeState.admiralSelected &&
        activeTaskForceVisit == null && attentionBridge?.isFullListOpen != true
      LaunchedEffect(admiral, admiralOnScreen) { if (!admiralOnScreen) admiral?.leavePlanStage() }

      val admiralNav = if (admiral?.enabled == true) AdmiralNavigation(
        store = admiral,
        open = open@{
          if (activeTaskForceVisit != null && onCloseTaskForce?.invoke(activeTaskForceVisit) != true) return@open
          if (isCoveredByOverlay) onDismissOverlay?.invoke()
          if (attentionBridge?.isFullListOpen == true) attentionBridge.closeFullList()
          moreController.cancelPendingDrawerAction()
          clearFocusAndKeyboard()
          scopeState.openAdmiral()
          if (drawerController.isVisible) drawerController.close(reducedMotion = reducedMotion)
        },
        commodore = { id ->
          val owner = model.commodores.firstOrNull { it.id == id }
          if (owner != null && session.isValid) {
            handleSelectCommodore(owner)
            scopeState.rememberAdmiralOrigin()
          } else admiral.error = "unavailable"
        },
        taskforce = { id ->
          if (tfGeneration != null && handleOpenTaskForce(id, tfGeneration)) {
            scopeState.rememberAdmiralOrigin()
          } else admiral.error = "unavailable"
        },
        objective = { cid, oid ->
          clearFocusAndKeyboard()
          if (onOpenObjective?.invoke(cid, oid) != true) admiral.error = "unavailable"
        },
        looks = avatarLooks,
        crew = model.commodores,
      ) else null

      val handleOpenCommodoreFromTaskForce: (TaskForceVisit, String) -> Unit = { visit, commodoreId ->
        model.commodores.firstOrNull { it.id == commodoreId }?.let { owner ->
          if (visit == activeTaskForceVisit) handleSelectCommodore(owner)
        }
      }

      var isCreateSheetOpen by remember { mutableStateOf(false) }
      var createSheetInitialKind by remember { mutableStateOf(HomeCreateKind.COMMODORE) }
      var createSheetInitialMembers by remember { mutableStateOf<List<String>>(emptyList()) }
      var isPresenceSheetOpen by remember { mutableStateOf(false) }
      var pendingCreatedCommodoreId by remember { mutableStateOf<String?>(null) }
      var pendingCreatedTaskForceId by remember { mutableStateOf<String?>(null) }
      val presenceFlow = remember(session) { session.conversationEvents?.presenceDevices }
      val presenceDevices = presenceFlow?.collectAsState()?.value?.takeIf { session.isValid }
      val canCreateHomeEntity = session.isValid &&
        session.accessGrade == ConsoleEntry.ACCESS_FULL &&
        model.connectionStatus == HomeConnectionStatus.LIVE
      val latestModel by rememberUpdatedState(model)
      val latestKorean by rememberUpdatedState(tfStrings.isKorean)
      val sidebarController = remember(session, canCreateHomeEntity, onApplySidebarSnapshot) {
        HomeSidebarInteractionController(
          canManage = canCreateHomeEntity,
          session = session,
          scope = coroutineScope,
          readSnapshot = {
            HomeSidebarMutationSnapshot(
              commodores = latestModel.commodores,
              order = latestModel.commodores.map { it.id },
              sidebarLayout = latestModel.sidebarLayout,
            )
          },
          applySnapshot = { snapshot -> onApplySidebarSnapshot?.invoke(snapshot) },
          onRefreshAfterChange = onRefresh,
          onOpenCreateTaskForce = { memberId ->
            clearFocusAndKeyboard()
            if (drawerController.isVisible) {
              moreController.cancelPendingDrawerAction()
              drawerController.close(reducedMotion = reducedMotion)
            }
            createSheetInitialKind = HomeCreateKind.TASK_FORCE
            createSheetInitialMembers = listOf(memberId)
            isCreateSheetOpen = true
          },
          isKorean = { latestKorean },
        )
      }

      LaunchedEffect(session.sessionKey) {
        isCreateSheetOpen = false
        createSheetInitialKind = HomeCreateKind.COMMODORE
        createSheetInitialMembers = emptyList()
        isPresenceSheetOpen = false
        pendingCreatedCommodoreId = null
        pendingCreatedTaskForceId = null
      }

      LaunchedEffect(presenceDevices == null) {
        if (presenceDevices == null) isPresenceSheetOpen = false
      }

      LaunchedEffect(model.commodores, pendingCreatedCommodoreId) {
        val targetId = pendingCreatedCommodoreId ?: return@LaunchedEffect
        val created = model.commodores.firstOrNull { it.id == targetId } ?: return@LaunchedEffect
        pendingCreatedCommodoreId = null
        handleSelectCommodore(created)
        // A1: When a newly created commodore has no Theaters yet, guide smoothly into Theater setup.
        if (created.theaters.isEmpty() && (created.theaterCount ?: 0) == 0) {
          sidebarController.openPostCreateTheaters(created)
        }
      }

      LaunchedEffect(readyTaskForces, tfGeneration, pendingCreatedTaskForceId) {
        val targetId = pendingCreatedTaskForceId ?: return@LaunchedEffect
        val generation = tfGeneration ?: return@LaunchedEffect
        if (readyTaskForces.any { it.id == targetId }) {
          pendingCreatedTaskForceId = null
          handleOpenTaskForce(targetId, generation)
        }
      }

      val handleOpenCreate: (() -> Unit)? = if (canCreateHomeEntity) {
        {
          clearFocusAndKeyboard()
          if (drawerController.isVisible) {
            moreController.cancelPendingDrawerAction()
            drawerController.close(reducedMotion = reducedMotion)
          }
          createSheetInitialKind = HomeCreateKind.COMMODORE
          createSheetInitialMembers = emptyList()
          isCreateSheetOpen = true
        }
      } else null

      val handleOpenObjectivesFromHome: (() -> Unit)? = onOpenObjectives?.takeIf {
        session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL
      }?.let { open ->
        {
          clearFocusAndKeyboard()
          haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
          if (drawerController.isVisible) {
            drawerController.close(reducedMotion = reducedMotion)
          }
          open()
        }
      }

      val handleOpenObjectiveFromHome: ((commodoreId: String, objectiveId: String) -> Unit)? = onOpenObjective?.takeIf {
        session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL
      }?.let { open ->
        { commodoreId, objectiveId ->
          // Only select the owner's conversation if root live-session verification accepts opening detail.
          if (open(commodoreId, objectiveId)) {
            clearFocusAndKeyboard()
            showDrawerConversationHint = false
            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            scopeState.openCommodoreConversation(commodoreId)
            if (searchVisibility.value > 0f) {
              coroutineScope.launch { searchVisibility.snapTo(0f) }
            }
            if (drawerController.isVisible) {
              drawerController.close(reducedMotion = reducedMotion)
            }
          }
        }
      }

      var objectivesRefreshNonce by remember(session) { mutableIntStateOf(0) }
      // Keep activeObjectivesState alive across Home, More, and Full attention list for AttentionProjection.
      val allObjectives = homeObjectives(session, model, objectivesRefreshNonce)
      val activeObjectivesState = remember(allObjectives) {
        if (allObjectives is HomeActiveObjectivesState.Ready)
          allObjectives.copy(items = allObjectives.items.filterNot { it.flowOnly })
        else allObjectives
      }
      LaunchedEffect(allObjectives) {
        onActiveObjectivesChanged?.invoke(allObjectives as? HomeActiveObjectivesState.Ready)
      }

      LaunchedEffect(pendingOpenCommodoreId) {
        val targetCommodoreId = pendingOpenCommodoreId ?: return@LaunchedEffect
        clearFocusAndKeyboard()
        scopeState.openCommodoreConversation(targetCommodoreId)
        onConsumedPendingCommodore?.invoke()
      }

      val handleSelectTab: (HomeTab) -> Unit = { tab ->
        if (isCoveredByOverlay) onDismissOverlay?.invoke()
        if (attentionBridge?.isFullListOpen == true) attentionBridge.closeFullList()
        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        when (tab) {
          HomeTab.HOME -> {
            activeTaskForceVisit?.let { onCloseTaskForce?.invoke(it) }
            clearFocusAndKeyboard()
            scopeState.selectTab(HomeTab.HOME)
          }
          HomeTab.CONVERSATION -> {
            if (activeTaskForceVisit != null) {
              // Keep active TaskForce room visible when tapping Conversation tab.
            } else if (selectedCommodore != null || scopeState.admiralSelected) {
              scopeState.selectTab(HomeTab.CONVERSATION)
            } else {
              clearFocusAndKeyboard()
              showDrawerConversationHint = true
              drawerController.open(reducedMotion = reducedMotion)
            }
          }
          HomeTab.MORE -> {
            activeTaskForceVisit?.let { onCloseTaskForce?.invoke(it) }
            clearFocusAndKeyboard()
            scopeState.selectTab(HomeTab.MORE)
          }
        }
      }

      val composerOverlaySlot = remember { mutableStateOf<(@Composable () -> Unit)?>(null) }
      val baseHiddenFromA11y = isSearchVisible || drawerController.isVisible || composerOverlaySlot.value != null
      // Common ancestor owns drawer swipe gesture so both interior open and
      // dragging/catching/closing directly on top of the open drawer panel work seamlessly.
      CompositionLocalProvider(
        LocalComposerOverlaySlot provides composerOverlaySlot,
        LocalPreviewVisible provides (previewEnabled && scopeState.activeTab == HomeTab.CONVERSATION &&
          !baseHiddenFromA11y && !isCoveredByOverlay && activeTaskForceVisit == null &&
          !isCreateSheetOpen && !isPresenceSheetOpen && attentionBridge?.isFullListOpen != true),
      ) {
      Box(
        modifier = Modifier
          .fillMaxSize()
          .homeDrawerSwipeGesture(
            enabled = !isSearchVisible && !isCoveredByOverlay && composerOverlaySlot.value == null,
            allowInteriorOpen = !isSplit && activeTaskForceVisit == null,
            controller = drawerController,
            drawerWidthPx = drawerWidthPx,
            osBackGuardLeftPx = osBackGuardLeftPx,
            osBackGuardRightPx = osBackGuardRightPx,
            reducedMotion = reducedMotion,
            onThresholdHaptic = {
              haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            },
            onDragStarted = clearFocusAndKeyboard,
          ),
      ) {
        // A translucent drawer is not an occluder. Only a fully opaque search
        // page can suspend the underlying slots. Reverse swipes unpause them.
        val narrowTaskForceActive = !isSplit && activeTaskForceVisit != null && taskForceRoom != null
        MongleVisibilityGroup(covered = isSearchSettledOpen || narrowTaskForceActive || (!isSplit && isOverlaySettled)) {
          Box(
            modifier = Modifier
              .fillMaxSize()
              .graphicsLayer {
                // Skip drawing hidden base RenderNode while fully covered by opaque Search overlay.
                alpha = if (isSearchSettledOpen) 0f else 1f
              }
              .coveredByObjectives(!isSplit && (isCoveredByOverlay || narrowTaskForceActive))
              .let { m -> if (baseHiddenFromA11y) m.semantics { hideFromAccessibility() } else m },
          ) {
            if (splitListWidthDp != null) {
              if (scopeState.activeTab == HomeTab.MORE) {
                MoreSplitScreen(
                  session = moreSession,
                  registrations = moreRegistrations,
                  counts = moreCounts,
                  controller = moreController,
                  onOpenDrawer = handleOpenDrawer,
                  railWidthDp = splitListWidthDp,
                  railHeader = {
                    MoreHomeHeader(model, moreStrings, handleOpenConsoleManager, openUnifiedOrRosterSearch, onRefresh)
                  },
                  railFooter = {
                    HomeBottomTabBar(
                      activeTab = scopeState.activeTab,
                      reducedMotion = reducedMotion,
                      onSelectTab = handleSelectTab,
                      applyNavigationBarPadding = true,
                      moreBadgeCount = attentionBridge?.counts?.moreTab(attentionBridge.isFullListOpen) ?: 0,
                      moreBadgeUrgent = attentionBridge?.counts?.hasUrgent == true,
                    )
                  },
                  rightPaneModifier = Modifier.coveredByObjectives(isCoveredByOverlay),
                  rightPaneOverride = if (attentionBridge?.isFullListOpen == true) {
                    {
                      MongleVisibilityGroup(covered = isOverlaySettled) {
                        HomeSplitAttentionRightPane(onOpenDrawer = handleOpenDrawer)
                      }
                    }
                  } else {
                    null
                  },
                  searchVisitVisible = drawerOverArchive,
                  onSplitItemSelected = { _, _ ->
                    if (isCoveredByOverlay) onDismissOverlay?.invoke()
                    if (attentionBridge?.isFullListOpen == true) attentionBridge.closeFullList()
                  },
                  strings = moreStrings,
                )
              } else {
                SplitHomeLayout(
                  admiralNav = admiralNav,
                  model = model,
                  scopeState = scopeState,
                  selectedCommodore = selectedCommodore,
                  leftPaneWidthDp = splitListWidthDp,
                  reducedMotion = reducedMotion,
                  conversationBackProgress = { conversationBackAnimatable.value },
                  activeObjectivesState = activeObjectivesState,
                  rightPaneCoveredByOverlay = isCoveredByOverlay,
                  rightPaneOverlaySettled = isOverlaySettled,
                  roomHandlesBack = !baseHiddenFromA11y && !isCoveredByOverlay,
                  commodoreAvatar = commodoreAvatar,
                  profileSession = session.takeIf { profileEnabled && it.isValid && it.accessGrade == ConsoleEntry.ACCESS_FULL },
                  attachmentSession = session.takeIf { it.isValid && it.accessGrade == ConsoleEntry.ACCESS_FULL },
                  profileKorean = moreStrings.isKorean,
                  conversationContent = conversationContent,
                  taskForces = readyTaskForces,
                  activeTaskForceVisit = activeTaskForceVisit,
                  taskForceRoom = taskForceRoom,
                  taskForcePickCoordinator = taskForcePickCoordinator,
                  onLaunchTaskForcePicker = onLaunchTaskForcePicker,
                  taskForceUnavailable = taskForceState?.unavailable == true,
                  taskForceFailed = taskForceState?.phase == TaskForceDirectoryState.Phase.FAILED,
                  avatarLooks = avatarLooks,
                  tfMembersById = tfMembersById,
                  tfMemberName = tfMemberName,
                  tfStrings = tfStrings,
                  onSelectTaskForce = if (onOpenTaskForceById != null && tfGeneration != null) {
                    { tf -> handleOpenTaskForce(tf.id, tfGeneration) }
                  } else null,
                  onCloseTaskForce = handleCloseTaskForce,
                  onRetryTaskForce = onRetryTaskForce,
                  onDismissTaskForceUnavailable = onDismissTaskForceUnavailable,
                  onOpenCommodoreFromTaskForce = handleOpenCommodoreFromTaskForce,
                  onOpenObjectiveFromTaskForce = onOpenObjective,
                  onOpenDrawer = handleOpenDrawer,
                  onOpenConsoleManager = handleOpenConsoleManager,
                  onOpenSearch = openSearchAnimated,
                  onOpenCreate = handleOpenCreate,
                  onRefresh = onRefresh,
                  onRetry = onRetry,
                  onRetryObjectives = if (model.errorMessage != null) onRetry else ({ objectivesRefreshNonce += 1 }),
                  onSelectCommodore = handleSelectCommodore,
                  onSelectTab = handleSelectTab,
                  onOpenObjectives = handleOpenObjectivesFromHome,
                  onOpenObjective = handleOpenObjectiveFromHome,
                  onReturnToHome = {
                    clearFocusAndKeyboard()
                    scopeState.leaveConversation()
                  },
                  sidebarController = sidebarController,
                )
              }
            } else {
              SinglePaneHomeLayout(
                admiralNav = admiralNav,
                model = model,
                scopeState = scopeState,
                selectedCommodore = selectedCommodore,
                reducedMotion = reducedMotion,
                moreLightMotion = effectiveMorePorts?.display?.lightMotion,
                moreSession = moreSession,
                moreRegistrations = moreRegistrations,
                moreCounts = moreCounts,
                moreController = moreController,
                moreStrings = moreStrings,
                conversationBackProgress = { conversationBackAnimatable.value },
                skipNextConversationPopAnim = skipNextConversationPopAnim,
                activeObjectivesState = activeObjectivesState,
                commodoreAvatar = commodoreAvatar,
                profileSession = session.takeIf { profileEnabled && it.isValid && it.accessGrade == ConsoleEntry.ACCESS_FULL },
                profileKorean = moreStrings.isKorean,
                conversationContent = conversationContent,
                taskForces = readyTaskForces,
                selectedTaskForceId = activeTaskForceVisit?.id,
                taskForceUnavailable = taskForceState?.unavailable == true,
                taskForceFailed = taskForceState?.phase == TaskForceDirectoryState.Phase.FAILED,
                avatarLooks = avatarLooks,
                tfMemberName = tfMemberName,
                tfStrings = tfStrings,
                onSelectTaskForce = if (onOpenTaskForceById != null && tfGeneration != null) {
                  { tf -> handleOpenTaskForce(tf.id, tfGeneration) }
                } else null,
                onRetryTaskForce = onRetryTaskForce,
                onDismissTaskForceUnavailable = onDismissTaskForceUnavailable,
                onOpenDrawer = handleOpenDrawer,
                onOpenConsoleManager = onOpenConsoleManager,
                onOpenSearch = openUnifiedOrRosterSearch,
                onOpenCreate = handleOpenCreate,
                onRefresh = onRefresh,
                onRetry = onRetry,
                onSelectCommodore = handleSelectCommodore,
                onSelectTab = handleSelectTab,
                onOpenObjectives = handleOpenObjectivesFromHome,
                onOpenObjective = handleOpenObjectiveFromHome,
                onReturnToHome = {
                  clearFocusAndKeyboard()
                  scopeState.leaveConversation()
                },
                sidebarController = sidebarController,
              )
            }
          }
        }

        if (narrowTaskForceActive) {
          MongleVisibilityGroup(covered = isSearchSettledOpen || isOverlaySettled) {
            Box(
              modifier = Modifier
                .fillMaxSize()
                .coveredByObjectives(isCoveredByOverlay)
                .let { m -> if (baseHiddenFromA11y) m.semantics { hideFromAccessibility() } else m },
            ) {
              key(activeTaskForceVisit.token) {
                TaskForceRoomScreen(
                  store = taskForceRoom,
                  admiralState = admiralNav?.store?.state,
                  membersById = tfMembersById,
                  avatarLooks = avatarLooks,
                  isSplitLayout = false,
                  onCloseToHome = { handleCloseTaskForce(activeTaskForceVisit) },
                  onOpenMenu = handleOpenDrawer,
                  onOpenCommodore = { id -> handleOpenCommodoreFromTaskForce(activeTaskForceVisit, id) },
                  handlesBack = !baseHiddenFromA11y && !isCoveredByOverlay,
                  onOpenObjectiveDetail = { cid, oid ->
                    if (taskForceRoom.enforceCurrent()) onOpenObjective?.invoke(cid, oid)
                  },
                  formatTime = ::formatHomeTaskForceTime,
                  strings = tfStrings,
                  reducedMotionOverride = reducedMotion,
                  enableTransition = true,
                  attachmentTransport = session.takeIf { it.isValid && it.accessGrade == ConsoleEntry.ACCESS_FULL },
                  previewSessionKey = session.sessionKey,
                  sessionConsoleId = session.activeConsoleId,
                  sessionAccountKey = session.accountKey,
                  pickCoordinator = taskForcePickCoordinator,
                  onLaunchHoistedPicker = onLaunchTaskForcePicker,
                )
              }
            }
          }
        }

        // Keep a single destination below the drawer across split-width changes.
        val leading = splitListWidthDp?.plus(1.dp) ?: 0.dp
        CompositionLocalProvider(
          LocalSearchRoutes provides SearchRoutes(
            settings = viewModel<FleetViewModel>().settingsCoordinator,
            openFlow = handleOpenObjectivesFromHome,
            openAdmiral = admiralNav?.open,
            openAttention = boundAttention?.openList,
          ),
        ) {
          objectiveOverlay?.invoke(
            Modifier.fillMaxSize().padding(start = leading)
              .let { m -> if (baseHiddenFromA11y) m.semantics { hideFromAccessibility() } else m },
            taskForceState, handleOpenTaskForce, handleOpenDrawer,
          )
        }

        PredictiveBackHandler(
          enabled = (!isCoveredByOverlay || drawerOverArchive) && !isSearchVisible && drawerController.isVisible,
        ) { progress ->
          try {
            progress.collect { event ->
              drawerController.updatePredictiveBack(event.progress)
            }
            moreController.cancelPendingDrawerAction()
            drawerController.close(reducedMotion = reducedMotion)
          } catch (_: CancellationException) {
            drawerController.cancelPredictiveBack(reducedMotion = reducedMotion)
          }
        }

        // Building the roster and its TextureViews on the first pointer event stalls
        // both the swipe and the return. Keep the measured panel in this scope, but
        // move the entire hit region offscreen and suspend its slots while closed.
        val drawerVisible = drawerController.isVisible && !isSearchSettledOpen
        val leftInset = safePreKeyboardInsets.getLeft(density, layoutDirection)
        val avatarEdgePx = with(density) { 72.dp.toPx() } + leftInset
        val avatarsOffscreen by remember(drawerController, drawerWidthPx, avatarEdgePx, reducedMotion, layoutDirection) {
          derivedStateOf {
            // The 32dp avatar ends 56dp from the leading edge. Resume one
            // margin early; never pause a visible avatar, a fade or an RTL row.
            !reducedMotion && layoutDirection == androidx.compose.ui.unit.LayoutDirection.Ltr &&
              drawerWidthPx * (1f - drawerController.progress) > avatarEdgePx
          }
        }
        MongleVisibilityGroup(covered = !drawerVisible || avatarsOffscreen) {
          HomeGlassDrawerOverlay(
            admiralNav = admiralNav,
            modifier = Modifier
              .graphicsLayer {
                translationX = if (drawerVisible) 0f else -size.width
                alpha = if (drawerVisible) 1f else 0f
              }
              .focusProperties { canFocus = drawerVisible }
              .semantics { if (!drawerVisible) hideFromAccessibility() },
            progress = { drawerController.progress },
            drawerWidthDp = drawerWidthDp,
            reducedMotion = reducedMotion,
            activeTab = scopeState.activeTab,
            selectedCommodoreId = scopeState.selectedCommodoreId,
            showConversationPickHint = showDrawerConversationHint,
            commodores = model.commodores,
            drawerListState = scopeState.drawerListState,
            commodoreAvatar = commodoreAvatar,
            onClose = {
              moreController.cancelPendingDrawerAction()
              drawerController.close(reducedMotion = reducedMotion)
            },
            onSelectHome = {
              moreController.cancelPendingDrawerAction()
              handleSelectTab(HomeTab.HOME)
              drawerController.close(reducedMotion = reducedMotion)
            },
            onSelectConversation = {
              if (activeTaskForceVisit != null || selectedCommodore != null || scopeState.admiralSelected) {
                moreController.cancelPendingDrawerAction()
                handleSelectTab(HomeTab.CONVERSATION)
                drawerController.close(reducedMotion = reducedMotion)
              } else {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                showDrawerConversationHint = true
                coroutineScope.launch {
                  scopeState.drawerListState.animateScrollToItem(0)
                }
              }
            },
            onSelectMore = {
              moreController.cancelPendingDrawerAction()
              handleSelectTab(HomeTab.MORE)
              drawerController.close(reducedMotion = reducedMotion)
            },
            onSelectCommodore = { commodore ->
              moreController.cancelPendingDrawerAction()
              handleSelectCommodore(commodore)
            },
            onOpenSearch = {
              moreController.cancelPendingDrawerAction()
              drawerController.close(reducedMotion = reducedMotion)
              openSearchAnimated()
            },
            onOpenConsoleManager = {
              moreController.cancelPendingDrawerAction()
              drawerController.close(reducedMotion = reducedMotion)
              onOpenConsoleManager()
            },
            moreShortcutsContent = {
              MoreDrawerShortcutFragment(
                session = moreSession,
                registrations = moreRegistrations,
                counts = moreCounts,
                controller = moreController,
                onRequestCloseDrawer = { drawerController.close(reducedMotion = reducedMotion) },
                strings = moreStrings,
              )
            },
            moreFooterActions = {
              MoreDrawerFooterActions(
                session = moreSession,
                registrations = moreRegistrations,
                counts = moreCounts,
                controller = moreController,
                onRequestCloseDrawer = { drawerController.close(reducedMotion = reducedMotion) },
                strings = moreStrings,
              )
            },
            showRosterSearchInFooter = moreRegistrations.search?.onOpenGlobal == null,
            taskForces = readyTaskForces,
            selectedTaskForceId = activeTaskForceVisit?.id,
            avatarLooks = avatarLooks,
            onSelectTaskForce = if (onOpenTaskForceById != null && tfGeneration != null) {
              { tf ->
                moreController.cancelPendingDrawerAction()
                if (handleOpenTaskForce(tf.id, tfGeneration) && isCoveredByOverlay) onDismissOverlay?.invoke()
              }
            } else null,
            onOpenCreate = handleOpenCreate,
            connectedDeviceCount = presenceDevices?.devices?.size,
            onOpenConnectedDevices = if (presenceDevices != null) {
              {
                clearFocusAndKeyboard()
                moreController.cancelPendingDrawerAction()
                drawerController.close(reducedMotion = reducedMotion)
                isPresenceSheetOpen = true
              }
            } else null,
            onOpenFlow = handleOpenObjectivesFromHome?.let { open ->
              {
                moreController.cancelPendingDrawerAction()
                if (drawerOverArchive) onDismissOverlay?.invoke()
                open()
              }
            },
            sidebarLayout = model.sidebarLayout,
            canManageSidebar = sidebarController.canManage,
            onLongPressCommodore = if (sidebarController.canManage) sidebarController::openContextMenu else null,
            onToggleSectionCollapse = if (sidebarController.canManage) sidebarController::toggleCollapse else null,
            onManageSection = if (sidebarController.canManage) sidebarController::openSectionActions else null,
          )
        }
      }

      if (isSearchVisible) {
        val searchModifier = Modifier.graphicsLayer {
          val searchProgress = searchVisibility.value.coerceIn(0f, 1f)
          alpha = searchProgress
          if (!reducedMotion) translationX = size.width * 0.18f * (1f - searchProgress)
        }
        if (session.accessGrade == ConsoleEntry.ACCESS_MONITORING) {
          if (!moreSession.hasValidSession) {
            LaunchedEffect(session) {
              scopeState.closeSearch()
              searchVisibility.snapTo(0f)
            }
          } else MonitoringSearchScreen(
            settings = viewModel<FleetViewModel>().settingsCoordinator,
            query = scopeState.searchQuery,
            commodores = model.commodores,
            commodoreAvatar = commodoreAvatar,
            onQueryChange = scopeState::updateSearchQuery,
            onSelectCommodore = handleSelectCommodore,
            onClose = closeSearchAnimated,
            isCurrent = { scopeState.isSearchOpen && canUseSearch() },
            modifier = searchModifier,
          )
        } else HomeSearchOverlay(
          query = scopeState.searchQuery,
          commodores = model.commodores,
          selectedCommodoreId = scopeState.selectedCommodoreId,
          commodoreAvatar = commodoreAvatar,
          onQueryChange = scopeState::updateSearchQuery,
          onSelectCommodore = handleSelectCommodore,
          onClose = closeSearchAnimated,
          modifier = searchModifier,
        )
      }

      if (isCreateSheetOpen && canCreateHomeEntity) {
        HomeCreateSheet(
          session = session,
          commodores = model.commodores,
          commodoreAvatar = commodoreAvatar,
          initialKind = createSheetInitialKind,
          initialMemberIds = createSheetInitialMembers,
          onCreatedCommodore = { createdId ->
            isCreateSheetOpen = false
            pendingCreatedCommodoreId = createdId
            pendingCreatedTaskForceId = null
            onRefresh()
          },
          onCreatedTaskForce = { createdId ->
            isCreateSheetOpen = false
            pendingCreatedTaskForceId = createdId
            pendingCreatedCommodoreId = null
            if (taskForceState?.phase != TaskForceDirectoryState.Phase.READY) {
              onRetryTaskForce?.invoke()
            }
          },
          onDismiss = { isCreateSheetOpen = false },
        )
      }

      HomeSidebarInteractionOverlays(
        controller = sidebarController,
        session = session,
        commodores = model.commodores,
        sidebarLayout = model.sidebarLayout,
        avatarLooks = avatarLooks,
        commodoreAvatar = commodoreAvatar,
        onAfterDelete = onRefresh,
      )

      val activePresence = presenceDevices
      if (isPresenceSheetOpen && activePresence != null && session.isValid) {
        PresenceDevicesSheet(
          consoleLabel = model.consoleLabel,
          payload = activePresence,
          reducedMotion = reducedMotion,
          onDismiss = { isPresenceSheetOpen = false },
        )
      }

      composerOverlaySlot.value?.invoke()
      }
      }
    }
  }
}

@Composable
private fun MoreHomeHeader(
  model: HomeUiModel,
  strings: MoreStrings,
  openConsoleManager: () -> Unit,
  openRosterSearch: () -> Unit,
  refresh: () -> Unit,
) {
  val palette = rememberHomePalette()
  Row(verticalAlignment = Alignment.CenterVertically) {
    HomeConsolePill(
      consoleLabel = model.consoleLabel,
      connectionStatus = model.connectionStatus,
      onClick = openConsoleManager,
      modifier = Modifier.weight(1f),
    )
    IconButton(onClick = openRosterSearch) {
      Icon(
        Icons.Rounded.Search,
        strings.searchAria,
        tint = palette.primaryText,
      )
    }
    IconButton(enabled = !model.isRefreshing, onClick = refresh) {
      Icon(
        Icons.Rounded.Refresh,
        if (strings.isKorean) "목록 새로고침" else "Refresh list",
        tint = palette.primaryText,
      )
    }
  }
}

@Composable
private fun HomeSplitAttentionRightPane(
  onOpenDrawer: () -> Unit,
) {
  val attention = LocalAttentionUiBridge.current ?: return
  AttentionFullScreen(
    rows = attention.rows,
    counts = attention.counts,
    embedded = true,
    onOpenRow = attention.openListRow,
    onBack = { attention.closeFullList() },
    onOpenMenu = onOpenDrawer,
    clock = attention.clock,
  )
}

private fun Modifier.coveredByObjectives(covered: Boolean): Modifier =
  if (!covered) this else clearAndSetSemantics { hideFromAccessibility() }
    .focusProperties { canFocus = false }
    .onPreviewKeyEvent { true }

private fun LazyListScope.homeCommodoreListItems(
  model: HomeUiModel,
  selectedCommodoreId: String?,
  sectionTitle: String,
  compact: Boolean,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onSelectCommodore: (CommodoreItem) -> Unit,
  onRefresh: () -> Unit,
  onRetry: () -> Unit,
  chipsByCommodore: Map<String, List<HomeActiveObjectiveItem>> = emptyMap(),
  onOpenObjective: ((commodoreId: String, objectiveId: String) -> Unit)? = null,
  taskForces: List<TaskForceSummary> = emptyList(),
  selectedTaskForceId: String? = null,
  taskForceUnavailable: Boolean = false,
  taskForceFailed: Boolean = false,
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  tfMemberName: (String) -> String = { it },
  tfStrings: TaskForceStrings = TaskForceStrings.forLocale(),
  onSelectTaskForce: ((TaskForceSummary) -> Unit)? = null,
  onRetryTaskForce: (() -> Unit)? = null,
  onDismissTaskForceUnavailable: (() -> Unit)? = null,
  onCreateCommodore: (() -> Unit)? = null,
  sidebarController: HomeSidebarInteractionController? = null,
) {
  val sidebarLabels = HomeSidebarLabels(tfStrings.isKorean)
  val sidebarError = sidebarController?.sidebarError
  when {
    model.isLoading && model.commodores.isEmpty() && taskForces.isEmpty() -> {
      item(key = "__list_loading__") {
        HomeLoadingState()
      }
    }
    model.errorMessage != null && model.commodores.isEmpty() && taskForces.isEmpty() -> {
      item(key = "__list_error_only__") {
        HomeErrorBanner(
          message = model.errorMessage,
          onRetry = onRetry,
        )
      }
    }
    model.commodores.isEmpty() && taskForces.isEmpty() -> {
      item(key = "__list_empty__") {
        HomeEmptyState(onRefresh = onRefresh, onCreateCommodore = onCreateCommodore)
      }
    }
    else -> {
      if (model.errorMessage != null) {
        item(key = "__list_error__") {
          HomeErrorBanner(
            message = model.errorMessage,
            onRetry = onRetry,
          )
        }
      }
      if (sidebarError != null) {
        item(key = "__sidebar_error__") {
          HomeErrorBanner(
            message = sidebarError,
            onRetry = {
              sidebarController.sidebarError = null
              onRefresh()
            },
          )
        }
      }
      if (taskForceUnavailable && onDismissTaskForceUnavailable != null) {
        item(key = "__tf_unavailable__") {
          HomeErrorBanner(
            message = tfStrings.roomUnavailableTitle,
            onRetry = onDismissTaskForceUnavailable,
          )
        }
      }
      if (taskForceFailed && onRetryTaskForce != null) {
        item(key = "__tf_failed__") {
          HomeErrorBanner(
            message = tfStrings.loadFailed,
            onRetry = onRetryTaskForce,
          )
        }
      }

      item(key = "__list_section__") {
        HomeSectionHeader(title = sectionTitle)
      }

      val buckets = HomeSidebarLayoutLogic.buildBuckets(model.sidebarLayout, model.commodores)
      val canManage = sidebarController?.canManage == true
      buckets.forEach { bucket ->
        if (bucket.showHeader) {
          val secId = bucket.section?.id
          item(key = "__sec_header_${secId ?: "__none__"}__") {
            SidebarSectionHeaderRow(
              section = bucket.section,
              itemCount = bucket.items.size,
              collapsed = bucket.collapsed,
              compact = compact,
              canManage = canManage,
              labels = sidebarLabels,
              onToggleCollapse = {
                if (canManage) sidebarController?.toggleCollapse(secId, !bucket.collapsed)
              },
              onManageSection = if (canManage) { sec -> sidebarController?.openSectionActions(sec) } else null,
            )
          }
        }
        if (!bucket.collapsed) {
          items(
            items = bucket.items,
            key = { it.id },
          ) { commodore ->
            HomeCommodoreRow(
              commodore = commodore,
              isSelected = selectedTaskForceId == null && commodore.id == selectedCommodoreId,
              commodoreAvatar = commodoreAvatar,
              onClick = { onSelectCommodore(commodore) },
              compact = compact,
              objectiveChips = if (compact) emptyList() else chipsByCommodore[commodore.id].orEmpty(),
              onOpenObjective = if (compact) null else onOpenObjective,
              onLongClick = if (canManage) ({ sidebarController?.openContextMenu(commodore) }) else null,
            )
          }
        }
      }

      if (taskForces.isNotEmpty() && onSelectTaskForce != null) {
        items(
          items = taskForces,
          key = { "tf:${it.id}" },
        ) { tf ->
          TaskForceHomeRow(
            summary = tf,
            avatarLooks = avatarLooks,
            memberName = tfMemberName,
            timeLabel = formatHomeTaskForceTime(taskForceRowTimestamp(tf)),
            onClick = { onSelectTaskForce(tf) },
            selected = tf.id == selectedTaskForceId,
            showSelectedDot = compact,
            strings = tfStrings,
            modifier = Modifier.padding(horizontal = if (compact) 8.dp else 12.dp, vertical = 2.dp),
          )
        }
      }
    }
  }
}

@Composable
private fun HomeConversationPane(
  consoleId: String,
  commodore: CommodoreItem,
  showBackButton: Boolean,
  onBack: () -> Unit,
  onOpenDrawer: (() -> Unit)?,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  avatarLooks: Map<String, AvatarLook>,
  profileSession: ConsoleSessionHandle?,
  attachmentSession: ConsoleSessionHandle? = null,
  profileKorean: Boolean,
  conversationContent: @Composable (String, String, () -> Unit, MutableState<OwnerConversationRequest?>) -> Unit,
  modifier: Modifier = Modifier,
) {
  // The header floats over the transcript (6272638ac): the body runs behind it and up
  // through the status bar, and the list pads its first row clear by the header height.
  val pageColor = chatPageColor(LocalFleetDarkTheme.current)
  val density = LocalDensity.current
  var headerHeightPx by remember { mutableIntStateOf(0) }
  Box(modifier = modifier.fillMaxSize().background(pageColor)) {
    val ownerRequest = remember(profileSession, commodore.id) { mutableStateOf<OwnerConversationRequest?>(null) }
    CompositionLocalProvider(
      LocalChatChromeTop provides with(density) { headerHeightPx.toDp() },
    ) {
      Box(modifier = Modifier.fillMaxSize()) {
        key(consoleId, commodore.id) {
          conversationContent(consoleId, commodore.id, onBack, ownerRequest)
        }
      }
    }
    Column(Modifier.align(Alignment.TopCenter).onSizeChanged { headerHeightPx = it.height }.chatTopFade(pageColor)) {
      HomeConversationHeader(
        onRequest = { ownerRequest.value = it },
        profileSession = profileSession,
        profileKorean = profileKorean,
        commodore = commodore,
        commodoreAvatar = commodoreAvatar,
        avatarLooks = avatarLooks,
        showBackButton = showBackButton,
        onBack = onBack,
        onOpenDrawer = onOpenDrawer,
      )
      ConversationComputer(profileSession, commodore.id)
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SinglePaneHomeLayout(
  admiralNav: AdmiralNavigation?,
  model: HomeUiModel,
  scopeState: HomeScopeState,
  selectedCommodore: CommodoreItem?,
  reducedMotion: Boolean,
  moreLightMotion: Boolean?,
  moreSession: MoreSessionSnapshot,
  moreRegistrations: MoreRegistrations,
  moreCounts: MoreLiveCounts,
  moreController: MoreNavigationController,
  moreStrings: MoreStrings,
  conversationBackProgress: () -> Float,
  skipNextConversationPopAnim: Boolean,
  activeObjectivesState: HomeActiveObjectivesState,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  profileSession: ConsoleSessionHandle?,
  attachmentSession: ConsoleSessionHandle? = null,
  profileKorean: Boolean,
  conversationContent: @Composable (String, String, () -> Unit, MutableState<OwnerConversationRequest?>) -> Unit,
  taskForces: List<TaskForceSummary>,
  selectedTaskForceId: String?,
  taskForceUnavailable: Boolean,
  taskForceFailed: Boolean,
  avatarLooks: Map<String, AvatarLook>,
  tfMemberName: (String) -> String,
  tfStrings: TaskForceStrings,
  onSelectTaskForce: ((TaskForceSummary) -> Unit)?,
  onRetryTaskForce: (() -> Unit)?,
  onDismissTaskForceUnavailable: (() -> Unit)?,
  onOpenDrawer: () -> Unit,
  onOpenConsoleManager: () -> Unit,
  onOpenSearch: () -> Unit,
  onOpenCreate: (() -> Unit)? = null,
  onRefresh: () -> Unit,
  onRetry: () -> Unit,
  onSelectCommodore: (CommodoreItem) -> Unit,
  onSelectTab: (HomeTab) -> Unit,
  onOpenObjectives: (() -> Unit)?,
  onOpenObjective: ((commodoreId: String, objectiveId: String) -> Unit)?,
  onReturnToHome: () -> Unit,
  sidebarController: HomeSidebarInteractionController? = null,
) {
  val chipsByCommodore = remember(activeObjectivesState) {
    (activeObjectivesState as? HomeActiveObjectivesState.Ready)
      ?.items
      ?.groupBy { it.commodoreId }
      ?.mapValues { (_, chips) -> prioritizeHomeObjectiveChips(chips) }
      .orEmpty()
  }
  val attention = LocalAttentionUiBridge.current
  val attentionRows = attention?.rows.orEmpty()
  val counts = attention?.counts

  if (attention?.isFullListOpen == true) {
    AttentionFullScreen(
      rows = attentionRows,
      counts = attention.counts,
      embedded = false,
      onOpenRow = attention.openListRow,
      onBack = {
        val origin = attention.closeFullList()
        onSelectTab(if (origin == AttentionReturnOrigin.MORE) HomeTab.MORE else HomeTab.HOME)
      },
      clock = attention.clock,
    )
    return
  }

  Column(
    modifier = Modifier.fillMaxSize(),
  ) {
    Box(
      modifier = Modifier
        .weight(1f)
        .fillMaxWidth(),
    ) {
      AnimatedContent(
        targetState = scopeState.activeTab,
        transitionSpec = {
          singlePaneTabTransition(
            from = initialState,
            to = targetState,
            reducedMotion = reducedMotion,
            skipPopAnimation = skipNextConversationPopAnim,
          )
        },
        label = "singlePaneHomeTab",
      ) { tab ->
        when (tab) {
          HomeTab.HOME -> {
            // The bar owns the status inset and its measured height, including a scaled console pill.
            // Keep the scroll viewport below it even when a fold restores a nonzero list offset.
            Column(
              Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal)),
            ) {
              HomeFloatingTopBar(
                consoleLabel = model.consoleLabel,
                connectionStatus = model.connectionStatus,
                onOpenDrawer = onOpenDrawer,
                onOpenConsoleManager = onOpenConsoleManager,
                onOpenSearch = onOpenSearch.takeIf {
                  moreSession.hasValidSession && (moreSession.accessLevel == MoreAccessLevel.READ_ONLY ||
                    moreRegistrations.search?.onOpenGlobal != null || model.commodores.isNotEmpty())
                },
                onOpenCreate = onOpenCreate,
              )
              ComputerStatus()
              PullToRefreshBox(
                isRefreshing = model.isRefreshing,
                onRefresh = onRefresh,
                modifier = Modifier.weight(1f).fillMaxWidth().clipToBounds(),
              ) {
                LazyColumn(
                  state = scopeState.homeListState,
                  modifier = Modifier.fillMaxSize(),
                  contentPadding = PaddingValues(bottom = 24.dp),
                ) {
                  admiralEntry(admiralNav)
                  if (attention != null && attentionRows.isNotEmpty()) {
                    item(key = "__home_attention_summary__") {
                      AttentionPhoneSummarySection(
                        rows = attentionRows,
                        counts = attention.counts,
                        onOpenRow = attention.openRow,
                        onSeeAll = { attention.openFullList(AttentionReturnOrigin.HOME) },
                        clock = attention.clock,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                      )
                    }
                  }

                  item(key = "__home_hero__") {
                    HomeHeroHeader(
                      consoleLabel = model.consoleLabel,
                      commodoreCount = model.commodores.size,
                      isLoading = model.isLoading,
                      hasError = model.errorMessage != null,
                      selectedCommodore = selectedCommodore,
                      commodoreAvatar = commodoreAvatar,
                      onResumeSelected = onSelectCommodore,
                    )
                  }

                  if (onOpenObjectives != null && activeObjectivesState != HomeActiveObjectivesState.Unavailable) {
                    item(key = "__home_flow_objectives__") {
                      HomeFlowObjectivesCard(
                        activeObjectivesState = activeObjectivesState,
                        onOpenObjectives = onOpenObjectives,
                        onOpenObjective = onOpenObjective,
                      )
                    }
                  }

                  homeCommodoreListItems(
                    model = model,
                    selectedCommodoreId = selectedCommodore?.id,
                    sectionTitle = if (tfStrings.isKorean) "사령관" else "Commodores",
                    compact = false,
                    commodoreAvatar = commodoreAvatar,
                    onSelectCommodore = onSelectCommodore,
                    onRefresh = onRefresh,
                    onRetry = onRetry,
                    chipsByCommodore = chipsByCommodore,
                    onOpenObjective = onOpenObjective,
                    taskForces = taskForces,
                    selectedTaskForceId = selectedTaskForceId,
                    taskForceUnavailable = taskForceUnavailable,
                    taskForceFailed = taskForceFailed,
                    avatarLooks = avatarLooks,
                    tfMemberName = tfMemberName,
                    tfStrings = tfStrings,
                    onSelectTaskForce = onSelectTaskForce,
                    onRetryTaskForce = onRetryTaskForce,
                    onDismissTaskForceUnavailable = onDismissTaskForceUnavailable,
                    onCreateCommodore = onOpenCreate,
                    sidebarController = sidebarController,
                  )
                }
              }
            }
          }

          HomeTab.CONVERSATION -> {
            val active = selectedCommodore
            if (scopeState.admiralSelected) {
              admiralNav?.let { AdmiralConversation(it, reducedMotion, onReturnToHome, onOpenDrawer) }
            } else if (active != null) {
              HomeConversationPane(
                consoleId = model.activeConsoleId,
                commodore = active,
                showBackButton = true,
                onBack = onReturnToHome,
                onOpenDrawer = onOpenDrawer,
                commodoreAvatar = commodoreAvatar,
                avatarLooks = avatarLooks,
                profileSession = profileSession,
                profileKorean = profileKorean,
                conversationContent = conversationContent,
                modifier = Modifier.graphicsLayer {
                  val backProgress = conversationBackProgress()
                  if (backProgress > 0f) {
                    alpha = (1f - backProgress).coerceIn(0f, 1f)
                    if (!reducedMotion) {
                      translationX = size.width * 0.28f * backProgress
                    }
                  }
                },
              )
            } else {
              LaunchedEffect(Unit) {
                onReturnToHome()
              }
            }
          }

          HomeTab.MORE -> {
            MorePhoneScreen(
              session = moreSession,
              registrations = moreRegistrations,
              counts = moreCounts,
              controller = moreController,
              onOpenDrawer = onOpenDrawer,
              topBarCenter = {
                MoreHomeHeader(model, moreStrings, onOpenConsoleManager, onOpenSearch, onRefresh)
              },
              strings = moreStrings,
              reducedMotion = moreLightMotion,
              onOpenLocalSearch = onOpenSearch,
            )
          }
        }
      }
    }

    // Under a conversation the bar continues the chat page without a seam, as in 6272638ac.
    val underConversation = scopeState.activeTab == HomeTab.CONVERSATION && (selectedCommodore != null || scopeState.admiralSelected)
    HomeBottomTabBar(
      activeTab = scopeState.activeTab,
      reducedMotion = reducedMotion,
      onSelectTab = onSelectTab,
      applyNavigationBarPadding = true,
      moreBadgeCount = counts?.moreTab(summaryVisible = scopeState.activeTab == HomeTab.HOME) ?: 0,
      moreBadgeUrgent = counts?.hasUrgent == true,
      containerColor = if (underConversation) chatPageColor(LocalFleetDarkTheme.current) else null,
      showTopHairline = !underConversation,
    )
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SplitHomeLayout(
  admiralNav: AdmiralNavigation?,
  model: HomeUiModel,
  scopeState: HomeScopeState,
  selectedCommodore: CommodoreItem?,
  leftPaneWidthDp: Dp,
  reducedMotion: Boolean,
  conversationBackProgress: () -> Float,
  activeObjectivesState: HomeActiveObjectivesState,
  rightPaneCoveredByOverlay: Boolean,
  rightPaneOverlaySettled: Boolean,
  roomHandlesBack: Boolean,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  profileSession: ConsoleSessionHandle?,
  attachmentSession: ConsoleSessionHandle? = null,
  profileKorean: Boolean,
  conversationContent: @Composable (String, String, () -> Unit, MutableState<OwnerConversationRequest?>) -> Unit,
  taskForces: List<TaskForceSummary>,
  activeTaskForceVisit: TaskForceVisit?,
  taskForceRoom: TaskForceRoomStore?,
  taskForcePickCoordinator: com.dotobokuri.fleet.nativeapp.taskforce.TaskForceAttachmentPickCoordinator? = null,
  onLaunchTaskForcePicker: ((roomId: String, remainingSlots: Int, source: ImageSource) -> Boolean)? = null,
  taskForceUnavailable: Boolean,
  taskForceFailed: Boolean,
  avatarLooks: Map<String, AvatarLook>,
  tfMembersById: Map<String, TaskForceMemberInfo>,
  tfMemberName: (String) -> String,
  tfStrings: TaskForceStrings,
  onSelectTaskForce: ((TaskForceSummary) -> Unit)?,
  onCloseTaskForce: (TaskForceVisit) -> Unit,
  onRetryTaskForce: (() -> Unit)?,
  onDismissTaskForceUnavailable: (() -> Unit)?,
  onOpenCommodoreFromTaskForce: (TaskForceVisit, String) -> Unit,
  onOpenObjectiveFromTaskForce: ((commodoreId: String, objectiveId: String) -> Boolean)?,
  onOpenDrawer: () -> Unit,
  onOpenConsoleManager: () -> Unit,
  onOpenSearch: () -> Unit,
  onOpenCreate: (() -> Unit)? = null,
  onRefresh: () -> Unit,
  onRetry: () -> Unit,
  onRetryObjectives: () -> Unit,
  onSelectCommodore: (CommodoreItem) -> Unit,
  onSelectTab: (HomeTab) -> Unit,
  onOpenObjectives: (() -> Unit)?,
  onOpenObjective: ((commodoreId: String, objectiveId: String) -> Unit)?,
  onReturnToHome: () -> Unit,
  sidebarController: HomeSidebarInteractionController? = null,
) {
  val palette = rememberHomePalette()
  val attention = LocalAttentionUiBridge.current
  val counts = attention?.counts

  Row(
    modifier = Modifier.fillMaxSize(),
  ) {
    Column(
      modifier = Modifier
        .width(leftPaneWidthDp)
        .fillMaxHeight(),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .statusBarsPadding()
          .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        HomeConsolePill(
          consoleLabel = model.consoleLabel,
          connectionStatus = model.connectionStatus,
          onClick = onOpenConsoleManager,
          modifier = Modifier.weight(1f),
        )
        if (onOpenCreate != null) {
          Spacer(modifier = Modifier.width(8.dp))
          HomeCircularIconButton(
            onClick = onOpenCreate,
            contentDescriptionText = if (com.dotobokuri.fleet.nativeapp.settings.isAppKorean()) "새로 만들기" else "Create new",
          ) {
            Icon(
              imageVector = Icons.Rounded.Add,
              contentDescription = null,
              tint = palette.primaryText,
              modifier = Modifier.size(20.dp),
            )
          }
        }
        Spacer(modifier = Modifier.width(8.dp))
        HomeCircularIconButton(
          onClick = onOpenSearch,
          contentDescriptionText = if (com.dotobokuri.fleet.nativeapp.settings.isAppKorean()) "사령관 검색" else "Search Commodores",
        ) {
          Icon(
            imageVector = Icons.Rounded.Search,
            contentDescription = null,
            tint = palette.primaryText,
            modifier = Modifier.size(20.dp),
          )
        }
      }

      if (attention?.isFullListOpen != true) ComputerStatus()
      PullToRefreshBox(
        isRefreshing = model.isRefreshing,
        onRefresh = onRefresh,
        modifier = Modifier
          .weight(1f)
          .fillMaxWidth(),
      ) {
        LazyColumn(
          state = scopeState.homeListState,
          modifier = Modifier.fillMaxSize(),
          contentPadding = PaddingValues(top = 4.dp, bottom = 16.dp),
        ) {
          admiralEntry(admiralNav)
          homeCommodoreListItems(
            model = model,
            selectedCommodoreId = selectedCommodore?.id,
            sectionTitle = if (tfStrings.isKorean) "전체 사령관" else "All Commodores",
            compact = true,
            commodoreAvatar = commodoreAvatar,
            onSelectCommodore = onSelectCommodore,
            onRefresh = onRefresh,
            onRetry = onRetry,
            taskForces = taskForces,
            selectedTaskForceId = activeTaskForceVisit?.id,
            taskForceUnavailable = taskForceUnavailable,
            taskForceFailed = taskForceFailed,
            avatarLooks = avatarLooks,
            tfMemberName = tfMemberName,
            tfStrings = tfStrings,
            onSelectTaskForce = onSelectTaskForce,
            onRetryTaskForce = onRetryTaskForce,
            onDismissTaskForceUnavailable = onDismissTaskForceUnavailable,
            onCreateCommodore = onOpenCreate,
            sidebarController = sidebarController,
          )
        }
      }

      HomeBottomTabBar(
        activeTab = scopeState.activeTab,
        reducedMotion = reducedMotion,
        onSelectTab = onSelectTab,
        applyNavigationBarPadding = true,
        moreBadgeCount = counts?.moreTab(summaryVisible = attention.isFullListOpen ||
          (scopeState.activeTab == HomeTab.HOME && activeTaskForceVisit == null)) ?: 0,
        moreBadgeUrgent = counts?.hasUrgent == true,
      )
    }

    Box(
      modifier = Modifier
        .width(1.dp)
        .fillMaxHeight()
        .background(palette.hairline),
    )

    Box(Modifier.weight(1f).fillMaxHeight().coveredByObjectives(rightPaneCoveredByOverlay)) {
      MongleVisibilityGroup(covered = rightPaneOverlaySettled) {
        when {
          attention?.isFullListOpen == true -> {
            HomeSplitAttentionRightPane(onOpenDrawer = onOpenDrawer)
          }
          activeTaskForceVisit != null && taskForceRoom != null -> {
            key(activeTaskForceVisit.token) {
              TaskForceRoomScreen(
                store = taskForceRoom,
                admiralState = admiralNav?.store?.state,
                membersById = tfMembersById,
                avatarLooks = avatarLooks,
                isSplitLayout = true,
                onCloseToHome = { onCloseTaskForce(activeTaskForceVisit) },
                onOpenMenu = onOpenDrawer,
                onOpenCommodore = { id -> onOpenCommodoreFromTaskForce(activeTaskForceVisit, id) },
                handlesBack = roomHandlesBack,
                onOpenObjectiveDetail = { cid, oid ->
                  if (taskForceRoom.enforceCurrent()) onOpenObjectiveFromTaskForce?.invoke(cid, oid)
                },
                formatTime = ::formatHomeTaskForceTime,
                strings = tfStrings,
                reducedMotionOverride = reducedMotion,
                enableTransition = true,
                attachmentTransport = attachmentSession?.takeIf { it.isValid && it.accessGrade == ConsoleEntry.ACCESS_FULL },
                previewSessionKey = attachmentSession?.sessionKey.orEmpty(),
                sessionConsoleId = attachmentSession?.activeConsoleId.orEmpty(),
                sessionAccountKey = attachmentSession?.accountKey.orEmpty(),
                pickCoordinator = taskForcePickCoordinator,
                onLaunchHoistedPicker = onLaunchTaskForcePicker,
              )
            }
          }
          scopeState.activeTab == HomeTab.CONVERSATION && scopeState.admiralSelected -> {
            admiralNav?.let { AdmiralConversation(it, reducedMotion, onReturnToHome, onOpenDrawer) }
          }
          scopeState.activeTab == HomeTab.CONVERSATION && selectedCommodore != null -> {
            HomeConversationPane(
              consoleId = model.activeConsoleId,
              commodore = selectedCommodore,
              showBackButton = false,
              onBack = onReturnToHome,
              onOpenDrawer = onOpenDrawer,
              commodoreAvatar = commodoreAvatar,
              avatarLooks = avatarLooks,
              profileSession = profileSession,
              profileKorean = profileKorean,
              conversationContent = conversationContent,
              // The conversation reaches the bottom edge and keeps its dock above the navigation bar itself.
              modifier = Modifier
                .graphicsLayer {
                  val backProgress = conversationBackProgress()
                  if (backProgress > 0f) {
                    alpha = (1f - backProgress).coerceIn(0f, 1f)
                  }
                },
            )
          }
          else -> {
            HomeSplitOverviewPane(
              consoleLabel = model.consoleLabel,
              connectionStatus = model.connectionStatus,
              commodores = model.commodores,
              isLoading = model.isLoading,
              errorMessage = model.errorMessage,
              activeObjectivesState = activeObjectivesState,
              listState = scopeState.splitOverviewListState,
              commodoreAvatar = commodoreAvatar,
              onOpenDrawer = onOpenDrawer,
              onSelectCommodore = onSelectCommodore,
              onRetry = onRetry,
              onRetryObjectives = onRetryObjectives,
              onOpenObjectives = onOpenObjectives,
              onOpenObjective = onOpenObjective,
              onOpenCreate = onOpenCreate,
              taskForces = taskForces,
              selectedTaskForceId = activeTaskForceVisit?.id,
              avatarLooks = avatarLooks,
              onSelectTaskForce = onSelectTaskForce,
            )
          }
        }
      }
    }
  }
}

private fun singlePaneTabTransition(
  from: HomeTab,
  to: HomeTab,
  reducedMotion: Boolean,
  skipPopAnimation: Boolean,
): ContentTransform {
  val isPushToConversation = to == HomeTab.CONVERSATION && from != HomeTab.CONVERSATION
  val isPopFromConversation = from == HomeTab.CONVERSATION && to != HomeTab.CONVERSATION

  if (isPopFromConversation && skipPopAnimation) {
    return EnterTransition.None togetherWith ExitTransition.None
  }

  if (reducedMotion) {
    return fadeIn(tween(HomeMotionSpecs.REDUCED_FADE_MS)) togetherWith
      fadeOut(tween(HomeMotionSpecs.REDUCED_FADE_MS))
  }

  return when {
    isPushToConversation -> {
      slideInHorizontally(tween(HomeMotionSpecs.PUSH_MS, easing = HomeMotionSpecs.EaseOut)) { it } togetherWith
        slideOutHorizontally(tween(HomeMotionSpecs.PUSH_MS, easing = HomeMotionSpecs.EaseOut)) { -it / 6 }
    }
    isPopFromConversation -> {
      (slideInHorizontally(tween(HomeMotionSpecs.POP_MS, easing = HomeMotionSpecs.EaseOut)) { -it / 6 } togetherWith
        slideOutHorizontally(tween(HomeMotionSpecs.POP_MS, easing = HomeMotionSpecs.EaseOut)) { it })
        .apply { targetContentZIndex = -1f }
    }
    else -> {
      fadeIn(tween(HomeMotionSpecs.TAB_MS, easing = HomeMotionSpecs.EaseOut)) togetherWith
        fadeOut(tween(HomeMotionSpecs.TAB_MS, easing = HomeMotionSpecs.EaseOut))
    }
  }
}

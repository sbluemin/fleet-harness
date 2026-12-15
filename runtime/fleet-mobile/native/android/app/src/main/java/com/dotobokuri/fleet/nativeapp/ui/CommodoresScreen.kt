package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.dotobokuri.fleet.nativeapp.attention.AttentionAccessGrade
import com.dotobokuri.fleet.nativeapp.attention.AttentionApprovalPanel
import com.dotobokuri.fleet.nativeapp.attention.AttentionBannerState
import com.dotobokuri.fleet.nativeapp.attention.AttentionBannerUiModel
import com.dotobokuri.fleet.nativeapp.attention.AttentionDecision
import com.dotobokuri.fleet.nativeapp.attention.AttentionDestination
import com.dotobokuri.fleet.nativeapp.attention.AttentionPanelUiState
import com.dotobokuri.fleet.nativeapp.attention.AttentionProjection
import com.dotobokuri.fleet.nativeapp.attention.AttentionRequest
import com.dotobokuri.fleet.nativeapp.attention.AttentionRequestBanner
import com.dotobokuri.fleet.nativeapp.attention.AttentionReturnOrigin
import com.dotobokuri.fleet.nativeapp.attention.AttentionRow
import com.dotobokuri.fleet.nativeapp.attention.AttentionSelection
import com.dotobokuri.fleet.nativeapp.attention.AttentionStoreState
import com.dotobokuri.fleet.nativeapp.attention.AttentionUiBridge
import com.dotobokuri.fleet.nativeapp.attention.LocalAttentionUiBridge
import com.dotobokuri.fleet.nativeapp.attention.rememberAttentionClockMillis
import com.dotobokuri.fleet.nativeapp.attention.rememberAttentionStrings
import com.dotobokuri.fleet.nativeapp.connections.ConnectionsStrings
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreConversationScreen
import com.dotobokuri.fleet.nativeapp.conversation.RosterPrivacy
import com.dotobokuri.fleet.nativeapp.mongle.BindMongleRendererLifecycle
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleSharedRenderer
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveSelectionKey
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBrowserScreen
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceConnection
import com.dotobokuri.fleet.nativeapp.ui.home.FleetHomeScreen
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeConnectionStatus
import com.dotobokuri.fleet.nativeapp.ui.home.HomeMotionSpecs
import com.dotobokuri.fleet.nativeapp.ui.home.HomeUiModel
import com.dotobokuri.fleet.nativeapp.ui.home.rememberReducedMotionEnabled
import java.util.UUID
import kotlinx.coroutines.launch

// Save only the destination, never a board, login handle or message. Restoration must
// be synchronous so the first frame after a fold has the right target and opacity.
private data class ObjectivesRoute(
  val target: ObjectiveSelectionKey? = null,
  val attentionDestination: AttentionDestination? = null,
) {
  companion object {
    val Saver = listSaver<ObjectivesRoute?, String>(
      save = { route ->
        when {
          route == null -> emptyList()
          route.target == null -> listOf("all")
          route.attentionDestination is AttentionDestination.Commander ->
            listOf("cmd", route.target.commodoreId, route.target.objectiveId)
          route.attentionDestination is AttentionDestination.Ledger ->
            listOf("ledger", route.target.commodoreId, route.target.objectiveId, route.attentionDestination.participantId)
          else -> listOf("info", route.target.commodoreId, route.target.objectiveId)
        }
      },
      restore = { ids ->
        when {
          ids == listOf("all") -> ObjectivesRoute()
          ids.size == 3 && ids[0] == "cmd" && ids.drop(1).none { it.isBlank() } ->
            ObjectivesRoute(
              target = ObjectiveSelectionKey(ids[1], ids[2]),
              attentionDestination = AttentionDestination.Commander(ids[1], ids[2]),
            )
          ids.size == 4 && ids[0] == "ledger" && ids.drop(1).none { it.isBlank() } ->
            ObjectivesRoute(
              target = ObjectiveSelectionKey(ids[1], ids[2]),
              attentionDestination = AttentionDestination.Ledger(ids[1], ids[2], ids[3]),
            )
          ids.size == 3 && ids[0] == "info" && ids.drop(1).none { it.isBlank() } ->
            ObjectivesRoute(target = ObjectiveSelectionKey(ids[1], ids[2]), attentionDestination = null)
          ids.size == 2 && ids.none { it.isBlank() } ->
            ObjectivesRoute(target = ObjectiveSelectionKey(ids[0], ids[1]), attentionDestination = null)
          else -> null
        }
      },
    )
  }
}

@Composable
fun CommodoresScreen(state: FleetUiState.Connected, vm: FleetViewModel) {
  BindMongleRendererLifecycle()
  ConsoleManagerSheet(state, vm)
  if (!state.session.isValid) return
  RosterPrivacy(state, vm) { ConnectedHome(state, vm) }
}

@Composable
private fun ConnectedHome(state: FleetUiState.Connected, vm: FleetViewModel) {
  val label = state.console.label
  val session = state.session
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  val lifecycleState by lifecycle.currentStateAsState()
  val windowInfo = LocalWindowInfo.current
  val view = LocalView.current
  val focusManager = LocalFocusManager.current
  val reducedMotion = rememberReducedMotionEnabled()
  val coroutineScope = rememberCoroutineScope()
  val attentionStrings = rememberAttentionStrings()
  var route by key(session.sessionKey) {
    rememberSaveable(stateSaver = ObjectivesRoute.Saver) { mutableStateOf<ObjectivesRoute?>(null) }
  }
  var leaving by remember(session) { mutableStateOf(false) }
  val progress = remember(session) { Animatable(if (route == null) 0f else 1f) }
  val covered by remember(progress) { derivedStateOf { progress.value >= 0.99f } }

  // Attention state, projection, 6s banner, approval panel, and full list navigation.
  val attentionStore by vm.attentionStore.collectAsState()
  val currentStore = attentionStore
  val observed = key(currentStore) { currentStore?.state?.collectAsState()?.value }
  val login = com.dotobokuri.fleet.nativeapp.attention.AttentionScope(
    session.activeConsoleId, session.accountKey, session.sessionKey,
  )
  val attentionStoreState = observed?.takeIf {
    it.scope == login && it.isSessionValid && session.isValid && !state.managerVisible &&
      state.rosterValidation.phase == RosterValidationPhase.VERIFIED
  }
  val foreground = lifecycle.currentStateAsState().value == Lifecycle.State.RESUMED && LocalWindowInfo.current.isWindowFocused
  var activeObjectives by remember(session.sessionKey) { mutableStateOf<List<HomeActiveObjectiveItem>>(emptyList()) }
  var isApprovalPanelOpen by remember(session.sessionKey) { mutableStateOf(false) }
  var isAttentionFullListOpen by remember(session.sessionKey) { mutableStateOf(false) }
  var attentionReturnOrigin by remember(session.sessionKey) { mutableStateOf<AttentionReturnOrigin?>(null) }
  var pendingOpenCommodoreId by remember(session.sessionKey) { mutableStateOf<String?>(null) }
  var focusedAskId by remember(session.sessionKey) { mutableStateOf<String?>(null) }

  val indexed = activeObjectives.isNotEmpty()
  val bannerState = remember(login, currentStore, attentionStoreState?.approvalsReady, indexed) { AttentionBannerState() }
  var bannerModel by remember(session.sessionKey) { mutableStateOf<AttentionBannerUiModel?>(null) }
  val hasTimedAttention = remember(attentionStoreState, bannerModel) {
    bannerModel != null ||
      attentionStoreState?.activeRequests?.any { it.payload is AttentionRequest.Payload.Computer } == true
  }
  val attentionNow = rememberAttentionClockMillis(active = hasTimedAttention)

  val projection = remember(attentionStoreState, activeObjectives, state.commodores, attentionNow, attentionStrings.isKorean) {
    attentionStoreState?.let { storeState ->
      AttentionProjection(
        state = storeState,
        objectives = activeObjectives,
        commodores = state.commodores,
        now = attentionNow,
        english = !attentionStrings.isKorean,
      )
    }
  }

  // Feed AttentionBannerState only after the session & roster are verified (never treat pre-connect empty state as first snapshot).
  val sessionReadyForBanner = indexed && attentionStoreState?.approvalsReady == true && foreground &&
    attentionStoreState.accessGrade == AttentionAccessGrade.FULL && !state.isReadOnly
  LaunchedEffect(currentStore, login, attentionStoreState?.scope) {
    if (attentionStoreState == null) {
      isApprovalPanelOpen = false
      isAttentionFullListOpen = false
      attentionReturnOrigin = null
      pendingOpenCommodoreId = null
      focusedAskId = null
      bannerModel = null
    }
  }
  LaunchedEffect(currentStore, login, attentionStoreState?.scope, activeObjectives, state.commodores) {
    if (attentionStoreState != null && session.isValid && !state.isReadOnly) {
      val roster = state.commodores.map { it.id }.toSet()
      val index = activeObjectives.filter { it.commodoreId in roster }.associate { it.id to it.commodoreId }
      vm.updateAttentionObjectives(session, index)
    }
  }
  LaunchedEffect(sessionReadyForBanner, projection, route?.target?.objectiveId, attentionNow) {
    if (!sessionReadyForBanner || projection == null) {
      bannerModel = null
      return@LaunchedEffect
    }
    bannerState.update(
      uses = attentionStoreState?.activeRequests.orEmpty().filter { it.payload is AttentionRequest.Payload.Computer },
      viewing = route?.target?.objectiveId,
      now = attentionNow,
    )
    val req = bannerState.request
    val comp = req?.payload as? AttentionRequest.Payload.Computer
    bannerModel = if (req != null && comp != null && req in projection.uses && projection.titleFor(req) != null) {
      AttentionBannerUiModel(
        id = req.id,
        title = projection.titleFor(req).orEmpty(),
        expiresAt = comp.expiresAt,
      )
    } else {
      null
    }
  }

  fun verified(owner: String?): Boolean {
    val live = vm.uiState.value as? FleetUiState.Connected ?: return false
    return live.session === session && live.sessionId == state.sessionId &&
      session.isValid && !live.isReadOnly && !live.managerVisible &&
      live.rosterValidation.phase == RosterValidationPhase.VERIFIED &&
      lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && view.hasWindowFocus() &&
      (owner == null || live.commodores.any { it.id == owner })
  }

  val taskForceConnection = remember(session) {
    TaskForceConnection(
      session = session,
      scope = coroutineScope,
      isAuthorized = { verified(null) },
    )
  }
  val taskForceState by key(taskForceConnection) { taskForceConnection.snapshot.collectAsState() }
  val taskForceRoom by key(taskForceConnection) { taskForceConnection.room.collectAsState() }

  val taskForceActive = lifecycleState.isAtLeast(Lifecycle.State.RESUMED) &&
    windowInfo.isWindowFocused &&
    !state.isReadOnly &&
    !state.managerVisible &&
    state.rosterValidation.phase == RosterValidationPhase.VERIFIED &&
    session.isValid &&
    verified(null)

  LaunchedEffect(taskForceConnection, taskForceActive) {
    taskForceConnection.setActive(taskForceActive)
  }

  fun open(
    target: ObjectiveSelectionKey? = null,
    attentionDestination: AttentionDestination? = null,
  ): Boolean {
    if (route != null || !verified(target?.commodoreId)) return false
    if (target != null && (target.commodoreId.isBlank() || target.objectiveId.isBlank())) return false
    focusManager.clearFocus(force = true)
    leaving = false
    route = ObjectivesRoute(target = target, attentionDestination = attentionDestination)
    return true
  }

  fun currentAttention(): Boolean = currentStore != null && vm.attentionStore.value === currentStore &&
    currentStore.state.value.scope == login && currentStore.state.value.isSessionValid &&
    currentStore.state.value.accessGrade == AttentionAccessGrade.FULL && session.conversationEvents?.isReady == true && verified(null)

  fun openAttentionRow(row: AttentionRow) {
    if (!currentAttention() || route != null || isApprovalPanelOpen) return
    val latest = AttentionProjection(currentStore!!.state.value, activeObjectives, state.commodores,
      System.currentTimeMillis(), !attentionStrings.isKorean)
    if (row !in latest.rows) return
    val moved = when (val dest = row.destination) {
      is AttentionDestination.Information -> open(ObjectiveSelectionKey(dest.ownerId, dest.objectiveId))
      is AttentionDestination.Commander -> open(ObjectiveSelectionKey(dest.ownerId, dest.objectiveId), dest)
      is AttentionDestination.Ledger -> open(ObjectiveSelectionKey(dest.ownerId, dest.objectiveId), dest)
      is AttentionDestination.Question -> {
        if (!verified(dest.ownerId)) return
        focusedAskId = dest.askId
        pendingOpenCommodoreId = dest.ownerId
        true
      }
      AttentionDestination.Approvals -> {
        focusManager.clearFocus(force = true)
        isApprovalPanelOpen = true
        false // Present above, not instead of, the current list.
      }
      is AttentionDestination.Entry -> false
    }
    if (moved) {
      taskForceConnection.snapshot.value.visit?.let { taskForceConnection.close(it) }
      attentionReturnOrigin = null
      isAttentionFullListOpen = false
    }
  }

  val submitAttentionDecision: (AttentionSelection, AttentionDecision) -> Unit = { selection, decision ->
    if (selection.scope == login && currentAttention() && verified(selection.request.ownerId)) {
      coroutineScope.launch {
        if (currentAttention() && verified(selection.request.ownerId)) currentStore?.submit(selection, decision)
      }
    }
  }

  val attentionBridge = remember(
    currentStore,
    projection,
    attentionStoreState,
    state.isReadOnly,
    isAttentionFullListOpen,
    focusedAskId,
    attentionNow,
  ) {
    val readOnly = state.isReadOnly || attentionStoreState?.accessGrade != AttentionAccessGrade.FULL
    AttentionUiBridge(
      rows = projection?.rows.orEmpty(),
      panelEntries = projection?.entries.orEmpty(),
      questions = projection?.questions.orEmpty(),
      readOnly = readOnly,
      isFullListOpen = isAttentionFullListOpen,
      focusedAskId = focusedAskId,
      clock = { attentionNow },
      openFullList = { origin ->
        if (currentAttention() && route == null && !isApprovalPanelOpen) {
          attentionReturnOrigin = origin
          isAttentionFullListOpen = true
        }
      },
      closeFullList = {
        val origin = attentionReturnOrigin ?: AttentionReturnOrigin.HOME
        attentionReturnOrigin = null
        isAttentionFullListOpen = false
        origin
      },
      openRow = ::openAttentionRow,
      openApprovalPanel = {
        focusManager.clearFocus(force = true)
        isApprovalPanelOpen = true
      },
      submitDecision = submitAttentionDecision,
      clearFocusedAsk = { focusedAskId = null },
    )
  }

  // Single ID-entry method shared by Home/Split/Drawer lists and subsequent Search injection.
  fun openTaskForceById(taskForceId: String, generation: UUID): Boolean {
    if (isApprovalPanelOpen || taskForceId.isBlank() || !verified(null)) return false
    val opened = taskForceConnection.onOpenTaskForce(taskForceId, generation)
    if (!opened) return false
    focusManager.clearFocus(force = true)
    attentionReturnOrigin = null
    isAttentionFullListOpen = false
    pendingOpenCommodoreId = null
    focusedAskId = null
    leaving = false
    route = null
    return true
  }

  val destination = route
  val owner = destination?.target?.commodoreId
  val ownerRemoved = owner != null && state.rosterValidation.phase == RosterValidationPhase.VERIFIED &&
    state.commodores.none { it.id == owner }
  val mounted = destination != null && !state.isReadOnly && session.isValid && !ownerRemoved
  DisposableEffect(session, taskForceConnection) {
    val detach = session.onInvalidate {
      view.post {
        route = null
        taskForceConnection.setActive(false)
        isApprovalPanelOpen = false
        isAttentionFullListOpen = false
        attentionReturnOrigin = null
        pendingOpenCommodoreId = null
        focusedAskId = null
        bannerModel = null
      }
    }
    onDispose {
      detach()
      taskForceConnection.setActive(false)
    }
  }
  LaunchedEffect(session, mounted, leaving, reducedMotion) {
    if (!mounted) {
      route = null
      progress.snapTo(0f)
      return@LaunchedEffect
    }
    val duration = when {
      reducedMotion -> HomeMotionSpecs.REDUCED_FADE_MS
      leaving -> HomeMotionSpecs.POP_MS
      else -> HomeMotionSpecs.PUSH_MS
    }
    progress.animateTo(if (leaving) 0f else 1f, tween(duration, easing = HomeMotionSpecs.EaseOut))
    if (leaving) route = null
  }

  CompositionLocalProvider(LocalAttentionUiBridge provides attentionBridge.takeIf { projection != null && !it.readOnly }) {
    Box(Modifier.fillMaxSize()) {
      FleetHomeScreen(
        model = HomeUiModel(
          activeConsoleId = state.activeConsoleId,
          accountKey = state.accountKey,
          consoleLabel = if (state.isReadOnly) "$label · ${ConnectionsStrings.forLocale().readOnly}" else label,
          connectionStatus = if (state.errorMessage == null) HomeConnectionStatus.LIVE else HomeConnectionStatus.FAILED,
          commodores = state.commodores,
          isLoading = state.isRefreshing && state.commodores.isEmpty(),
          isRefreshing = state.isRefreshing,
          errorMessage = state.errorMessage,
        ),
        onOpenConsoleManager = vm::openConsoleManager,
        onRefresh = {
          vm.refresh()
          taskForceConnection.retry()
        },
        session = session,
        avatarLooks = state.avatarLooks,
        taskForceState = if (taskForceActive) taskForceState else null,
        taskForceRoom = if (taskForceActive) taskForceRoom else null,
        onOpenTaskForceById = if (state.isReadOnly) null else ::openTaskForceById,
        onCloseTaskForce = taskForceConnection::close,
        onRetryTaskForce = taskForceConnection::retry,
        onDismissTaskForceUnavailable = taskForceConnection::dismissUnavailable,
        onOpenObjectives = if (state.isReadOnly) null else ({ open() }),
        onOpenObjective = if (state.isReadOnly) null else ({ id, goal -> open(ObjectiveSelectionKey(id, goal)) }),
        onActiveObjectivesChanged = { activeObjectives = it },
        pendingOpenCommodoreId = pendingOpenCommodoreId,
        onConsumedPendingCommodore = { pendingOpenCommodoreId = null },
        isCoveredByOverlay = mounted || isApprovalPanelOpen,
        isOverlaySettled = mounted && covered,
        onDismissOverlay = {
          leaving = false
          route = null
        },
        commodoreAvatar = { commodore ->
          key(state.sessionId, commodore.id) {
            MongleAvatarView(
              commodoreId = commodore.id,
              avatarLooks = state.avatarLooks,
              runPhase = commodore.runPhase,
              runStep = commodore.runStep,
              fallbackInitial = commodore.name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F",
              size = 44.dp,
            )
          }
        },
        conversationContent = { consoleId, commodoreId, _ ->
          val selected = state.commodores.firstOrNull { it.id == commodoreId }
          if (consoleId == session.activeConsoleId && selected != null && session.isValid) {
            val spec = MongleSharedRenderer.getInstance(LocalContext.current).spec
            val look = spec.resolveCommodoreLook(commodoreId, state.avatarLooks)
            CommodoreConversationScreen(
              consoleId = consoleId,
              commodoreId = commodoreId,
              session = session,
              commodoreName = selected.name,
              tone = look.tone ?: spec.preset(look.base).tone,
              onOpenObjective = if (state.isReadOnly) null else ({ objectiveId ->
                open(ObjectiveSelectionKey(commodoreId, objectiveId))
              }),
            )
          }
        },
        objectiveOverlay = { pane ->
          if (mounted) key(session.sessionKey) {
            val background = MaterialTheme.colorScheme.background
            val windowInfo = LocalWindowInfo.current
            val lifecycleState = lifecycle.currentStateAsState()
            val validation = rememberUpdatedState(state.rosterValidation)
            // The pane intercepts touches even while the animated content is moving.
            Box(pane.clipToBounds().pointerInput(Unit) {
              awaitPointerEventScope { while (true) awaitPointerEvent().changes.forEach { it.consume() } }
            }) {
              Box(
                Modifier.fillMaxSize()
                  .graphicsLayer {
                    alpha = progress.value
                    translationX = if (reducedMotion) 0f else size.width * (1f - progress.value)
                  }
                  .background(background)
                  .drawWithContent {
                    // Observe all three even while covered: focus can return after the last roster draw.
                    val focused = windowInfo.isWindowFocused
                    val resumed = lifecycleState.value == Lifecycle.State.RESUMED
                    val ready = validation.value.phase == RosterValidationPhase.VERIFIED
                    if (focused && resumed && ready && verified(owner)) drawContent() else drawRect(background)
                  },
              ) {
                ObjectivesBrowserScreen(
                  session = session,
                  commodores = state.commodores,
                  initialSelection = destination?.target,
                  attentionDestination = destination?.attentionDestination,
                  avatarLooks = state.avatarLooks,
                  reduceMotion = reducedMotion,
                  onBack = { if (verified(owner)) leaving = true else route = null },
                  onAuthBlocked = { route = null },
                )
              }
            }
          }
        },
      )

      AttentionRequestBanner(
        banner = bannerModel.takeIf { sessionReadyForBanner && !isApprovalPanelOpen },
        onOpen = {
          if (!currentAttention()) return@AttentionRequestBanner
          bannerModel?.let { bannerState.dismiss(it.id) }
          bannerModel = null
          focusManager.clearFocus(force = true)
          isApprovalPanelOpen = true
        },
        onDismiss = {
          bannerModel?.let { bannerState.dismiss(it.id) }
          bannerModel = null
        },
        modifier = Modifier.align(Alignment.TopCenter),
        clock = { attentionNow },
        reducedMotion = reducedMotion,
      )

      AttentionApprovalPanel(
        state = AttentionPanelUiState(
          isOpen = isApprovalPanelOpen && foreground && projection != null,
          entries = if (foreground) attentionBridge.panelEntries else emptyList(),
          readOnly = attentionBridge.readOnly,
        ),
        onClose = { isApprovalPanelOpen = false },
        onDecide = submitAttentionDecision,
        clock = { attentionNow },
        reducedMotion = reducedMotion,
      )
    }
  }
}

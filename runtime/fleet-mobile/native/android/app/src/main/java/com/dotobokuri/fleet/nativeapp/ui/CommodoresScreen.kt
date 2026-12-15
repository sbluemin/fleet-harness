package com.dotobokuri.fleet.nativeapp.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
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
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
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
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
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
import com.dotobokuri.fleet.nativeapp.settings.SettingsMoreProvider
import com.dotobokuri.fleet.nativeapp.settings.SettingsPhoneHost
import com.dotobokuri.fleet.nativeapp.settings.SettingsReturnOrigin
import com.dotobokuri.fleet.nativeapp.settings.resolveEffectiveReducedMotion
import com.dotobokuri.fleet.nativeapp.settings.toSettingsSessionBinding
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveAuthorityContext
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchDestinationHost
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchSharedState
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchStrings
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveToastKind
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveUndoToastBar
import com.dotobokuri.fleet.nativeapp.archivesearch.CommodoreArchivedFinishedSectionHost
import com.dotobokuri.fleet.nativeapp.archivesearch.SearchReturnTarget
import kotlinx.coroutines.delay
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchHomeEntry
import com.dotobokuri.fleet.nativeapp.archivesearch.SearchableTheater
import com.dotobokuri.fleet.nativeapp.archivesearch.rememberArchiveSearchHomeAssembly
import com.dotobokuri.fleet.nativeapp.more.MoreHomePorts
import com.dotobokuri.fleet.nativeapp.more.MoreNavigationController
import com.dotobokuri.fleet.nativeapp.more.MoreSearchEntry
import com.dotobokuri.fleet.nativeapp.ui.home.HomeTab
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchHomeCoordinator
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchHostRoute
import com.dotobokuri.fleet.nativeapp.archivesearch.SearchableCommodore
import com.dotobokuri.fleet.nativeapp.ui.home.HomeScopeKey
import com.dotobokuri.fleet.nativeapp.ui.home.rememberHomeNavigationStore
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceConnection
import com.dotobokuri.fleet.nativeapp.ui.home.FleetHomeScreen
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeConnectionStatus
import com.dotobokuri.fleet.nativeapp.ui.home.HomeMotionSpecs
import com.dotobokuri.fleet.nativeapp.ui.home.HomeUiModel
import com.dotobokuri.fleet.nativeapp.ui.home.rememberReducedMotionEnabled
import java.util.Locale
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

private class SettingsHomeActionBridge {
  var captureReturnOrigin: () -> SettingsReturnOrigin? = { null }
  var openDrawer: (() -> Unit)? = null
}

@Composable
fun CommodoresScreen(state: FleetUiState.Connected, vm: FleetViewModel) {
  BindMongleRendererLifecycle()
  ConsoleManagerSheet(state, vm)
  if (!state.session.isValid) return
  RosterPrivacy(state, vm) { ConnectedHome(state, vm) }
}

@Composable
private fun ConnectedHome(
  state: FleetUiState.Connected,
  vm: FleetViewModel,
) {
  val label = state.console.label
  val session = state.session
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  val lifecycleState by lifecycle.currentStateAsState()
  val windowInfo = LocalWindowInfo.current
  val view = LocalView.current
  val focusManager = LocalFocusManager.current
  val systemReducedMotion = rememberReducedMotionEnabled()
  val settingsState by vm.settingsCoordinator.state.collectAsState()
  val actionBridge = remember(session, state.sessionId) { SettingsHomeActionBridge() }
  val settingsProvider = remember(vm.settingsCoordinator, actionBridge) {
    SettingsMoreProvider(
      coordinator = vm.settingsCoordinator,
      captureReturnOrigin = { actionBridge.captureReturnOrigin() },
      onReturnToSplitMenu = { actionBridge.openDrawer?.invoke() },
    )
  }
  val activeSettingsBinding = remember(session, state.errorMessage, session.isValid) {
    session.toSettingsSessionBinding(isConnected = state.errorMessage == null && session.isValid)
  }
  val reducedMotion = resolveEffectiveReducedMotion(
    appLightMotionRequest = settingsState.appLightMotionRequest,
    systemReducedMotion = systemReducedMotion,
  )
  val deviceLocaleTag = Locale.getDefault().toLanguageTag()
  LaunchedEffect(deviceLocaleTag) {
    vm.settingsCoordinator.updateDeviceLocaleTag(deviceLocaleTag)
  }
  val homeNavigationStore = rememberHomeNavigationStore()
  val homeScopeKey = remember(state.activeConsoleId, state.accountKey) {
    HomeScopeKey(state.activeConsoleId, state.accountKey)
  }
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
  val tfPickCoordinator = remember {
    com.dotobokuri.fleet.nativeapp.taskforce.TaskForceAttachmentPickCoordinator()
  }
  val tfMultiPicker = androidx.activity.compose.rememberLauncherForActivityResult(
    contract = androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia(
      maxItems = com.dotobokuri.fleet.nativeapp.attachments.AttachmentLimits.MAX_COMMODORE_IMAGES,
    ),
  ) { uris ->
    tfPickCoordinator.onLauncherCallback(uris)
  }
  val tfSinglePicker = androidx.activity.compose.rememberLauncherForActivityResult(
    contract = androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia(),
  ) { uri ->
    tfPickCoordinator.onLauncherCallback(listOfNotNull(uri))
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
  LaunchedEffect(tfPickCoordinator, session.sessionKey, state.activeConsoleId, state.accountKey) {
    tfPickCoordinator.clear()
  }
  LaunchedEffect(tfPickCoordinator, state.isReadOnly, state.managerVisible, session.isValid) {
    if (state.isReadOnly || state.managerVisible || !session.isValid) {
      tfPickCoordinator.clear()
    }
  }
  LaunchedEffect(tfPickCoordinator, taskForceState.phase, taskForceState.visit?.id, taskForceState.unavailable) {
    val pending = tfPickCoordinator.pending.value ?: return@LaunchedEffect
    if (taskForceState.unavailable ||
      (taskForceState.phase == com.dotobokuri.fleet.nativeapp.taskforce.TaskForceDirectoryState.Phase.READY &&
        taskForceState.visit?.id != pending.roomId)
    ) {
      tfPickCoordinator.clear()
    }
  }

  val sharedBoardController = vm.objectiveBoardFor(state)
  val overlayStateHolder = rememberSaveableStateHolder()
  var sawBoardForeground by remember(sharedBoardController) { mutableStateOf(false) }
  var needsBoardResumeRefresh by remember(sharedBoardController) { mutableStateOf(false) }
  val boardInForeground = lifecycleState.isAtLeast(Lifecycle.State.RESUMED) && windowInfo.isWindowFocused
  LaunchedEffect(sharedBoardController, boardInForeground, state.rosterValidation.phase) {
    val controller = sharedBoardController ?: return@LaunchedEffect
    if (state.rosterValidation.phase != RosterValidationPhase.VERIFIED) return@LaunchedEffect
    if (!boardInForeground) {
      if (sawBoardForeground) needsBoardResumeRefresh = true
    } else if (needsBoardResumeRefresh) {
      needsBoardResumeRefresh = false
      val live = vm.uiState.value as? FleetUiState.Connected
      if (live != null && live.session === session && live.sessionId == state.sessionId &&
        live.rosterValidation.phase == RosterValidationPhase.VERIFIED &&
        session.isValid && !live.isReadOnly
      ) {
        controller.onResume()
      }
    } else {
      sawBoardForeground = true
    }
  }

  fun open(
    target: ObjectiveSelectionKey? = null,
    attentionDestination: AttentionDestination? = null,
  ): Boolean {
    if (route != null || !verified(target?.commodoreId) || vm.objectiveBoardFor(state) == null) return false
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
    if (tfPickCoordinator.pending.value?.roomId != taskForceId) {
      tfPickCoordinator.clear()
    }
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
  val inValidationCover = state.rosterValidation.phase != RosterValidationPhase.VERIFIED
  val mounted = destination != null && !state.isReadOnly && session.isValid && !ownerRemoved &&
    (sharedBoardController != null || inValidationCover)
  LaunchedEffect(session.sessionKey, route == null) {
    if (route == null) {
      overlayStateHolder.removeState(session.sessionKey)
    }
  }
  val moreController = remember(session, state.sessionId, sharedBoardController) { MoreNavigationController() }
  var archiveEntry by remember(session, state.sessionId, sharedBoardController) { mutableStateOf<ArchiveSearchHomeEntry?>(null) }
  val theaterDirectory = remember(state.commodores) {
    state.commodores.associate { owner ->
      owner.id to owner.theaters.map { SearchableTheater(it.id, it.label, it.available) }
    }
  }
  val matchedAssembly = rememberArchiveSearchHomeAssembly(
    state = state,
    boardController = sharedBoardController,
    onReturnToDeparture = { target ->
      moreController.consumeReturnTarget()
      focusManager.clearFocus(force = true)
      if (target == SearchReturnTarget.MORE && verified(null)) {
        homeNavigationStore.scopeFor(homeScopeKey).selectTab(HomeTab.MORE)
      }
    },
    onExitDestination = { focusManager.clearFocus(force = true) },
    onClearReturnTarget = {
      moreController.clearReturnTargetOnResultNavigation()
      focusManager.clearFocus(force = true)
    },
    onBindEntry = { archiveEntry = it },
    theatersByCommodore = theaterDirectory,
    theaterNames = remember(theaterDirectory) {
      theaterDirectory.values.flatten().associate { it.theaterId to it.label }
    },
  )?.takeIf { it.sessionKey == session.sessionKey && it.boardController === sharedBoardController }
  val archiveCoordinator = remember(session, matchedAssembly, homeNavigationStore, homeScopeKey, taskForceConnection) {
    matchedAssembly?.let { assembly ->
      ArchiveSearchHomeCoordinator(
        controller = assembly.controller,
        taskForceState = taskForceConnection.snapshot,
        login = ArchiveAuthorityContext.Identity(state.activeConsoleId, state.accountKey, state.sessionId),
        verified = { ownerId -> !isApprovalPanelOpen && !isAttentionFullListOpen && route == null && verified(ownerId) },
        onOpenCommodoreConversation = { commodoreId, _ ->
          if (!isApprovalPanelOpen && !isAttentionFullListOpen && verified(commodoreId)) {
            focusManager.clearFocus(force = true)
            taskForceConnection.snapshot.value.visit?.let { taskForceConnection.close(it) }
            homeNavigationStore.scopeFor(homeScopeKey).openCommodoreConversation(commodoreId)
          }
        },
        onReturnToDeparture = assembly.onReturnToDeparture,
        onExitDestination = assembly.onExitDestination,
        onClearReturnTarget = assembly.onClearReturnTarget,
      )
    }
  }
  var archiveSearchRoute by remember(archiveCoordinator) {
    mutableStateOf<ArchiveSearchHostRoute?>(archiveCoordinator?.route)
  }
  var archiveSharedState by remember(matchedAssembly) {
    mutableStateOf<ArchiveSearchSharedState?>(matchedAssembly?.controller?.state)
  }
  DisposableEffect(matchedAssembly) {
    val stop = matchedAssembly?.controller?.addListener { archiveSharedState = it }
    onDispose { stop?.invoke() }
  }
  val activeUndoReceipt = archiveSharedState?.activeUndoReceipt
  LaunchedEffect(matchedAssembly, activeUndoReceipt) {
    val receipt = activeUndoReceipt ?: return@LaunchedEffect
    val remainingMs = (receipt.expiresAtMs - System.currentTimeMillis()).coerceAtLeast(0L)
    if (remainingMs > 0L) delay(remainingMs)
    matchedAssembly?.controller?.expireUndoReceiptIfNeeded()
  }
  DisposableEffect(matchedAssembly, archiveCoordinator) {
    matchedAssembly?.onBindEntry?.invoke(archiveCoordinator)
    val stop = archiveCoordinator?.addRouteListener { archiveSearchRoute = it?.route }
    onDispose {
      stop?.invoke()
      archiveCoordinator?.dispose()
      matchedAssembly?.onBindEntry?.invoke(null)
    }
  }
  val currentArchiveCoordinator by rememberUpdatedState(archiveCoordinator)
  DisposableEffect(session, taskForceConnection) {
    val detach = session.onInvalidate {
      view.post {
        route = null
        currentArchiveCoordinator?.dismiss()
        taskForceConnection.setActive(false)
        tfPickCoordinator.clear()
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
      tfPickCoordinator.clear()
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

  val archiveOwner = when (val r = archiveSearchRoute) {
    is ArchiveSearchHostRoute.CommodoreArchivedFinished -> r.commodoreId
    is ArchiveSearchHostRoute.FreshObjectiveDetail -> r.commodoreId
    is ArchiveSearchHostRoute.ObjectiveConversationChat -> r.commodoreId
    is ArchiveSearchHostRoute.ArchivedFinishedDetail -> r.commodoreId
    else -> null
  }
  val archiveOwnerRemoved = archiveOwner != null &&
    state.rosterValidation.phase == RosterValidationPhase.VERIFIED &&
    state.commodores.none { it.id == archiveOwner }
  val archiveForeground = lifecycle.currentStateAsState().value == Lifecycle.State.RESUMED &&
    LocalWindowInfo.current.isWindowFocused && state.rosterValidation.phase == RosterValidationPhase.VERIFIED
  val moreSearch = remember(archiveCoordinator) {
    archiveCoordinator?.let { host ->
      MoreSearchEntry(
        controller = host.controller,
        canOpen = { verified(null) && !isApprovalPanelOpen && !isAttentionFullListOpen && route == null },
        hasRoute = { host.route != null },
      )
    }
  }
  // Only forward the provider's currently scoped entry. The Home coordinator owns visits.
  DisposableEffect(moreSearch, archiveEntry) {
    moreSearch?.onBindEntry(archiveEntry)
    onDispose { moreSearch?.onBindEntry(null) }
  }
  val archiveSearchMounted = matchedAssembly != null && archiveForeground &&
    archiveCoordinator != null &&
    archiveSearchRoute != null &&
    !state.isReadOnly &&
    !state.managerVisible &&
    session.isValid &&
    !archiveOwnerRemoved && !isApprovalPanelOpen && !isAttentionFullListOpen && route == null
  LaunchedEffect(session, archiveCoordinator, archiveSearchRoute, archiveSearchMounted) {
    if (!archiveSearchMounted && archiveSearchRoute != null) {
      archiveCoordinator?.dismiss()
    }
  }
  val theatersByCommodore = matchedAssembly?.theatersByCommodore?.invoke().orEmpty()
  val searchableCommodores = remember(state.commodores, theatersByCommodore) {
    state.commodores.map { item ->
      SearchableCommodore(
        commodoreId = item.id,
        displayName = item.name,
        theaters = theatersByCommodore[item.id].orEmpty(),
        lastMessagePreview = item.preview,
        lastMessageAt = item.lastAt ?: 0L,
      )
    }
  }

  val supplied = remember(settingsProvider, settingsState, session, state.sessionId, activeSettingsBinding) {
    settingsProvider.buildPortsForSession(
      expectedSessionKey = session.sessionKey,
      expectedSessionId = state.sessionId,
      requestedSessionKey = session.sessionKey,
      requestedSessionId = state.sessionId,
      activeSession = activeSettingsBinding,
      uiState = settingsState,
    )
  }?.takeIf { it.sessionGeneration == state.sessionId }

  val latestArchiveSearchMounted by rememberUpdatedState(archiveSearchMounted)
  val latestObjectivesMounted by rememberUpdatedState(mounted)
  val latestReadOnly by rememberUpdatedState(state.isReadOnly)
  val settingsOverlayVisible = settingsState.isPhoneOpen &&
    settingsState.registry.rootEnabled &&
    session.isValid &&
    !state.isReadOnly
  LaunchedEffect(settingsOverlayVisible) {
    if (settingsOverlayVisible) focusManager.clearFocus(force = true)
  }
  DisposableEffect(actionBridge, session, homeNavigationStore, homeScopeKey) {
    actionBridge.captureReturnOrigin = {
      val originId = when {
        latestArchiveSearchMounted -> "archive-search"
        latestObjectivesMounted -> "objectives"
        homeNavigationStore.scopeFor(homeScopeKey).activeTab == HomeTab.MORE -> "more"
        else -> "home"
      }
      SettingsReturnOrigin(
        originId = originId,
        consoleId = session.activeConsoleId,
        accountKey = session.accountKey,
        sessionGeneration = session.sessionKey,
        isStillValid = {
          session.isValid && !latestReadOnly && when (originId) {
            "archive-search" -> latestArchiveSearchMounted
            "objectives" -> latestObjectivesMounted
            else -> true
          }
        },
      )
    }
    onDispose {
      actionBridge.captureReturnOrigin = { null }
      actionBridge.openDrawer = null
    }
  }

  CompositionLocalProvider(LocalAttentionUiBridge provides attentionBridge.takeIf { projection != null && !it.readOnly }) {
    SettingsHost(vm, settingsOverlayVisible) {
      FleetHomeScreen(
        profileEnabled = !state.isReadOnly && !state.managerVisible && state.rosterValidation.phase == RosterValidationPhase.VERIFIED,
        model = HomeUiModel(
          activeConsoleId = state.activeConsoleId,
          accountKey = state.accountKey,
          consoleLabel = if (state.isReadOnly) "$label · ${ConnectionsStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()).readOnly}" else label,
          connectionStatus = if (state.errorMessage == null) HomeConnectionStatus.LIVE else HomeConnectionStatus.FAILED,
          commodores = state.commodores,
          isLoading = state.isRefreshing && state.commodores.isEmpty(),
          isRefreshing = state.isRefreshing,
          errorMessage = state.errorMessage,
        ),
        navigationStore = homeNavigationStore,
        moreController = moreController,
        onBindOpenDrawer = { actionBridge.openDrawer = it },
        morePorts = (supplied ?: MoreHomePorts(sessionGeneration = state.sessionId)).copy(
          isForeground = archiveForeground && !state.managerVisible,
          hasWindowFocus = windowInfo.isWindowFocused,
          archiveSearch = moreSearch?.port?.takeIf {
            archiveEntry != null && matchedAssembly != null && archiveForeground && !state.managerVisible &&
              !state.isReadOnly && !isApprovalPanelOpen && route == null
          },
        ),
        archiveBadgeCount = archiveSharedState?.archiveBadgeCount ?: 0,
        drawerOverArchive = archiveSearchMounted && !settingsOverlayVisible && !isApprovalPanelOpen,
        onOpenConsoleManager = vm::openConsoleManager,
        onRefresh = {
          vm.refresh()
          taskForceConnection.retry()
        },
        session = session,
        avatarLooks = state.avatarLooks,
        taskForceState = if (taskForceActive) taskForceState else null,
        taskForceRoom = if (taskForceActive) taskForceRoom else null,
        taskForcePickCoordinator = tfPickCoordinator,
        onLaunchTaskForcePicker = if (state.isReadOnly) null else launchPicker@{ roomId, remainingSlots, draftText, draftImages, recipientIds ->
          if (!(taskForceActive && session.isValid && !state.isReadOnly && !state.managerVisible &&
            taskForceState.visit?.id == roomId && remainingSlots > 0 && !tfPickCoordinator.isLaunchInFlight)
          ) {
            return@launchPicker true
          }
          val reqId = tfPickCoordinator.beginPick(
            sessionKey = session.sessionKey,
            consoleId = session.activeConsoleId,
            accountKey = session.accountKey,
            roomId = roomId,
            draftText = draftText,
            draftImages = draftImages,
            recipientIds = recipientIds,
          ) ?: return@launchPicker true
          val request = androidx.activity.result.PickVisualMediaRequest(
            androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly,
          )
          try {
            if (remainingSlots == 1) {
              tfSinglePicker.launch(request)
            } else {
              tfMultiPicker.launch(request)
            }
            true
          } catch (e: kotlinx.coroutines.CancellationException) {
            tfPickCoordinator.onLaunchFailed(reqId)
            throw e
          } catch (_: android.content.ActivityNotFoundException) {
            tfPickCoordinator.onLaunchFailed(reqId)
            false
          } catch (_: SecurityException) {
            tfPickCoordinator.onLaunchFailed(reqId)
            false
          } catch (_: IllegalStateException) {
            tfPickCoordinator.onLaunchFailed(reqId)
            false
          }
        },
        onOpenTaskForceById = if (state.isReadOnly) null else ::openTaskForceById,
        onCloseTaskForce = { visit ->
          tfPickCoordinator.clear()
          taskForceConnection.close(visit)
        },
        onRetryTaskForce = taskForceConnection::retry,
        onDismissTaskForceUnavailable = taskForceConnection::dismissUnavailable,
        onOpenObjectives = if (state.isReadOnly) null else ({ open() }),
        onOpenObjective = if (state.isReadOnly) null else ({ id, goal -> open(ObjectiveSelectionKey(id, goal)) }),
        onActiveObjectivesChanged = { activeObjectives = it },
        pendingOpenCommodoreId = pendingOpenCommodoreId,
        onConsumedPendingCommodore = { pendingOpenCommodoreId = null },
        isCoveredByOverlay = mounted || isApprovalPanelOpen || archiveSearchMounted || settingsOverlayVisible,
        isOverlaySettled = (mounted && covered) || archiveSearchMounted || settingsOverlayVisible,
        onDismissOverlay = {
          archiveCoordinator?.dismiss()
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
        conversationContent = { consoleId, commodoreId, _, request ->
          val selected = state.commodores.firstOrNull { it.id == commodoreId }
          if (consoleId == session.activeConsoleId && selected != null && session.isValid) {
            val spec = MongleSharedRenderer.getInstance(LocalContext.current).spec
            val look = spec.resolveCommodoreLook(commodoreId, state.avatarLooks)
            Column(Modifier.fillMaxSize()) {
              Box(Modifier.weight(1f)) {
                CommodoreConversationScreen(
                  consoleId = consoleId,
                  commodoreId = commodoreId,
                  session = session,
                  commodoreName = selected.name,
                  ownerRequest = request,
                  tone = look.tone ?: spec.preset(look.base).tone,
                  onOpenObjective = if (state.isReadOnly) null else ({ objectiveId ->
                    open(ObjectiveSelectionKey(commodoreId, objectiveId))
                  }),
                )
              }
              val shared = archiveSharedState
              if (matchedAssembly != null && archiveCoordinator != null && shared != null && !state.isReadOnly && verified(commodoreId)) {
                CommodoreArchivedFinishedSectionHost(
                  session = session,
                  commodoreId = commodoreId,
                  activeObjectiveIds = matchedAssembly.activeObjectiveIdsByCommodore()[commodoreId].orEmpty(),
                  sharedState = shared,
                  controller = matchedAssembly.controller,
                  api = matchedAssembly.api,
                  onOpenReadOnly = { ownerId, objectiveId, gen ->
                    verified(ownerId) && archiveCoordinator.openArchivedFinishedDetailDirect(ownerId, objectiveId, gen)
                  },
                  reducedMotionOverride = reducedMotion,
                  modifier = Modifier.heightIn(max = 220.dp),
                )
              }
            }
          }
        },
        objectiveOverlay = { pane, displayedTaskForces, handleOpenTaskForce, openDrawer ->
          if (archiveSearchMounted && matchedAssembly != null && archiveCoordinator != null) key(session.sessionKey) {
            val background = MaterialTheme.colorScheme.background
            val windowInfo = LocalWindowInfo.current
            val lifecycleState = lifecycle.currentStateAsState()
            val validation = rememberUpdatedState(state.rosterValidation)
            Box(pane.clipToBounds().pointerInput(Unit) {
              awaitPointerEventScope { while (true) awaitPointerEvent().changes.forEach { it.consume() } }
            }) {
              Box(
                Modifier.fillMaxSize()
                  .background(background)
                  .drawWithContent {
                    val focused = windowInfo.isWindowFocused
                    val resumed = lifecycleState.value == Lifecycle.State.RESUMED
                    val ready = validation.value.phase == RosterValidationPhase.VERIFIED
                    if (focused && resumed && ready && verified(archiveOwner)) drawContent() else drawRect(background)
                  },
              ) {
                // Embedded base screens omit Back. Capture this visit; nested search and results
                // provide their own Back handlers in the destination host.
                val embedded = moreSearch?.embedded == true
                val departure = when (val current = archiveSearchRoute) {
                  is ArchiveSearchHostRoute.Archive -> current.returnTarget
                  is ArchiveSearchHostRoute.UnifiedSearch -> current.returnTarget
                  else -> null
                }
                val visit = archiveCoordinator.activeVisit
                if (embedded && departure != null && visit != null) {
                  BackHandler { visit.boundCallbacks.onClose(departure) }
                }
                ArchiveSearchDestinationHost(
                  session = session,
                  coordinator = archiveCoordinator,
                  directoryState = displayedTaskForces,
                  openTaskForce = handleOpenTaskForce,
                  boardController = matchedAssembly.boardController,
                  api = matchedAssembly.api,
                  commodores = searchableCommodores,
                  activeObjectives = matchedAssembly.activeObjectives(),
                  freshClusters = matchedAssembly.freshClusters(),
                  activeObjectiveIdsByCommodore = matchedAssembly.activeObjectiveIdsByCommodore(),
                  theaterNames = matchedAssembly.theaterNames(),
                  avatarLooks = state.avatarLooks,
                  onRetryArchive = matchedAssembly.onRetryArchive,
                  embedded = embedded,
                  onOpenDrawerMenu = matchedAssembly.onOpenDrawerMenu ?: openDrawer,
                  reducedMotionOverride = reducedMotion,
                )
              }
            }
          } else if (mounted) key(session.sessionKey) {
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
                if (sharedBoardController != null) {
                  overlayStateHolder.SaveableStateProvider(session.sessionKey) {
                    ObjectivesBrowserScreen(
                      session = session,
                      commodores = state.commodores,
                      boardController = sharedBoardController,
                      initialSelection = destination?.target,
                      attentionDestination = destination?.attentionDestination,
                      avatarLooks = state.avatarLooks,
                      reduceMotion = reducedMotion,
                      onBack = { if (verified(owner)) leaving = true else route = null },
                      onAuthBlocked = { route = null },
                      onArchiveStandalone = matchedAssembly?.let { assembly ->
                        val targetDestination = destination
                        val gen = assembly.controller.captureGeneration()
                        val action: (ObjectiveItem) -> Unit = { obj ->
                          val auth = assembly.controller.state.authority
                          if (route === targetDestination && !isApprovalPanelOpen && !isAttentionFullListOpen && !settingsOverlayVisible &&
                            verified(obj.commodoreId) && auth != null && auth.canMutate && auth.ownsCommodore(obj.commodoreId)
                          ) {
                            coroutineScope.launch {
                              if (assembly.controller.isGenerationCurrent(gen) &&
                                assembly.controller.archiveStandaloneObjective(obj.commodoreId, obj.id, obj.title) &&
                                route === targetDestination &&
                                assembly.controller.isGenerationCurrent(gen)
                              ) {
                                route = null
                              }
                            }
                          }
                        }
                        action
                      },
                      onArchiveRecord = matchedAssembly?.let { assembly ->
                        val targetDestination = destination
                        val gen = assembly.controller.captureGeneration()
                        val action: (ObjectiveItem) -> Unit = { obj ->
                          val auth = assembly.controller.state.authority
                          if (route === targetDestination && !isApprovalPanelOpen && !isAttentionFullListOpen && !settingsOverlayVisible &&
                            verified(obj.commodoreId) && auth != null && auth.canMutate && auth.ownsCommodore(obj.commodoreId)
                          ) {
                            coroutineScope.launch {
                              if (assembly.controller.isGenerationCurrent(gen) &&
                                assembly.controller.archiveRootRecord(obj.commodoreId, obj.id, obj.title) != null &&
                                targetDestination?.target == obj.selectionKey &&
                                route === targetDestination &&
                                assembly.controller.isGenerationCurrent(gen)
                              ) {
                                route = null
                              }
                            }
                          }
                        }
                        action
                      },
                    )
                  }
                }
              }
            }
          }
        },
      )

      AttentionRequestBanner(
        banner = bannerModel.takeIf { sessionReadyForBanner && !isApprovalPanelOpen && !settingsOverlayVisible },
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
          isOpen = isApprovalPanelOpen && foreground && projection != null && !settingsOverlayVisible,
          entries = if (foreground) attentionBridge.panelEntries else emptyList(),
          readOnly = attentionBridge.readOnly,
        ),
        onClose = { isApprovalPanelOpen = false },
        onDecide = submitAttentionDecision,
        clock = { attentionNow },
        reducedMotion = reducedMotion,
      )
      val toast = archiveSharedState?.latestToast
      LaunchedEffect(matchedAssembly, toast?.id) {
        if (toast != null && toast.kind != ArchiveToastKind.ARCHIVED_WITH_UNDO) {
          delay(3_000)
          matchedAssembly?.controller?.dismissToast(toast.id)
        }
      }
      val undoReceipt = activeUndoReceipt?.takeIf { receipt ->
        matchedAssembly != null &&
          !archiveSearchMounted &&
          !isApprovalPanelOpen &&
          !isAttentionFullListOpen &&
          !settingsOverlayVisible &&
          archiveSharedState?.authority?.canMutate == true &&
          !state.isReadOnly &&
          !state.managerVisible &&
          verified(receipt.commodoreId)
      }
      if (undoReceipt != null && matchedAssembly != null) {
        ArchiveUndoToastBar(
          receipt = undoReceipt,
          onUndo = {
            coroutineScope.launch {
              if (verified(undoReceipt.commodoreId)) {
                matchedAssembly.controller.undoArchive(undoReceipt)
              }
            }
          },
          onOpenArchive = {
            val entry = archiveEntry
            if (entry != null && verified(undoReceipt.commodoreId) &&
              matchedAssembly.controller.state.activeUndoReceipt == undoReceipt
            ) {
              leaving = false
              route = null
              entry.openArchive(SearchReturnTarget.HOME)
            }
          },
          modifier = Modifier
            .align(Alignment.BottomCenter)
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 12.dp),
        )
      } else if (toast != null && verified(null) && !isApprovalPanelOpen && !isAttentionFullListOpen &&
        !settingsOverlayVisible && archiveSharedState?.authority?.canReadSensitiveData == true
      ) {
        val strings = ArchiveSearchStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale())
        val text = when (toast.kind) {
          ArchiveToastKind.RESTORED -> strings.toastRestored
          ArchiveToastKind.RESTORE_FAILED -> strings.archiveRestoreFailed
          ArchiveToastKind.ARCHIVED_STANDALONE -> strings.toastArchived(toast.title.orEmpty())
          ArchiveToastKind.ARCHIVE_FAILED -> strings.toastArchiveFailed
          ArchiveToastKind.UNDO_SUCCEEDED -> strings.toastUndoSucceeded
          ArchiveToastKind.UNDO_FAILED -> strings.toastUndoFailed
          ArchiveToastKind.ARCHIVED_WITH_UNDO -> null
        }
        if (text != null) {
          androidx.compose.material3.Snackbar(
            modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(16.dp),
          ) { androidx.compose.material3.Text(text) }
        }
      }
    }
  }
}

// Keep the actual search/board visit mounted, but hide its actions while Settings covers it.
@Composable
private fun SettingsHost(
  vm: FleetViewModel,
  visible: Boolean,
  home: @Composable BoxScope.() -> Unit,
) {
  Box(Modifier.fillMaxSize()) {
    Box(
      modifier = Modifier.fillMaxSize().semantics { if (visible) hideFromAccessibility() },
      content = home,
    )
    if (visible) {
      Box(
        modifier = Modifier.fillMaxSize().pointerInput(Unit) {
          awaitPointerEventScope { while (true) awaitPointerEvent().changes.forEach { it.consume() } }
        },
      ) {
        SettingsPhoneHost(coordinator = vm.settingsCoordinator, onLeaveSettings = { _ -> })
      }
    }
  }
}

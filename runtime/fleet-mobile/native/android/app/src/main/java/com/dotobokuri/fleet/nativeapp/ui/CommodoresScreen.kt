package com.dotobokuri.fleet.nativeapp.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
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
import com.dotobokuri.fleet.nativeapp.remote.ComputerDirectory
import com.dotobokuri.fleet.nativeapp.remote.LocalComputerDirectory
import com.dotobokuri.fleet.nativeapp.remote.LocalComputerUsers
import com.dotobokuri.fleet.nativeapp.remote.LocalRemoteActions
import com.dotobokuri.fleet.nativeapp.remote.RemoteActionsController
import com.dotobokuri.fleet.nativeapp.remote.RemoteState
import com.dotobokuri.fleet.nativeapp.attention.AttentionAccessGrade
import com.dotobokuri.fleet.nativeapp.attention.AttentionApprovalPanel
import com.dotobokuri.fleet.nativeapp.attention.AttentionBannerState
import com.dotobokuri.fleet.nativeapp.attention.AttentionBannerUiModel
import com.dotobokuri.fleet.nativeapp.attention.AttentionQueue
import com.dotobokuri.fleet.nativeapp.attention.AttentionResponses
import com.dotobokuri.fleet.nativeapp.attention.AttentionCountsSnapshot
import com.dotobokuri.fleet.nativeapp.attention.rememberTransitionGuard
import com.dotobokuri.fleet.nativeapp.attention.rowId
import com.dotobokuri.fleet.nativeapp.handoff.ObjectiveHandoffStack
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
import com.dotobokuri.fleet.nativeapp.handoff.ObjectiveHandoffBanner
import com.dotobokuri.fleet.nativeapp.admiral.BindAdmiralRendererLifecycle
import com.dotobokuri.fleet.nativeapp.mongle.BindMongleRendererLifecycle
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleObjectiveAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleSharedRenderer
import com.dotobokuri.fleet.nativeapp.mongle.MongleSpec
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveDetailResolution
import com.dotobokuri.fleet.nativeapp.openui.MarkdownLightboxHost
import com.dotobokuri.fleet.nativeapp.chatfile.ChatFileLinkHost
import com.dotobokuri.fleet.nativeapp.openui.ObjectiveLinkPreview
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveSelectionKey
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBrowserScreen
import com.dotobokuri.fleet.nativeapp.ui.home.CommodoreSessionEntries
import com.dotobokuri.fleet.nativeapp.ui.home.LocalCommodoreSessionEntries
import com.dotobokuri.fleet.nativeapp.settings.SettingsMoreProvider
import com.dotobokuri.fleet.nativeapp.settings.SettingsPhoneHost
import com.dotobokuri.fleet.nativeapp.settings.SettingsReturnOrigin
import com.dotobokuri.fleet.nativeapp.settings.resolveEffectiveReducedMotion
import com.dotobokuri.fleet.nativeapp.settings.toSettingsSessionBinding
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveAuthorityContext
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchAvatarSlots
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchDestinationHost
import com.dotobokuri.fleet.nativeapp.archivesearch.ObjectiveSearchFace
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchSharedState
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchStrings
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSnapshotState
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveToastKind
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchivedFinishedState
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveUndoToastBar
import com.dotobokuri.fleet.nativeapp.archivesearch.SearchReturnTarget
import kotlinx.coroutines.delay
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchHomeEntry
import com.dotobokuri.fleet.nativeapp.archivesearch.SearchableTheater
import com.dotobokuri.fleet.nativeapp.archivesearch.rememberArchiveSearchHomeAssembly
import com.dotobokuri.fleet.nativeapp.more.MoreHomePorts
import com.dotobokuri.fleet.nativeapp.more.MoreNavigationController
import com.dotobokuri.fleet.nativeapp.more.MoreSearchEntry
import com.dotobokuri.fleet.nativeapp.ui.home.HomeTab
import com.dotobokuri.fleet.nativeapp.ui.home.homeAvatarState
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchHomeCoordinator
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchHostRoute
import com.dotobokuri.fleet.nativeapp.archivesearch.SearchableCommodore
import com.dotobokuri.fleet.nativeapp.ui.home.HomeScopeKey
import com.dotobokuri.fleet.nativeapp.ui.home.rememberHomeNavigationStore
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceConnection
import com.dotobokuri.fleet.nativeapp.ui.home.FleetHomeScreen
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectivesState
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
  // The flow opened from one commodore's sessions: the whole board, filtered to that owner.
  val commodoreFilter: String? = null,
) {
  companion object {
    val Saver = listSaver<ObjectivesRoute?, String>(
      save = { route ->
        when {
          route == null -> emptyList()
          route.target == null && route.commodoreFilter != null -> listOf("owner", route.commodoreFilter)
          route.target == null -> listOf("all")
          else -> listOf("info", route.target.commodoreId, route.target.objectiveId)
        }
      },
      restore = { ids ->
        when {
          ids == listOf("all") -> ObjectivesRoute()
          ids.size == 2 && ids[0] == "owner" && ids[1].isNotBlank() -> ObjectivesRoute(commodoreFilter = ids[1])
          ids.size == 3 && ids[0] in setOf("info", "cmd") && ids.drop(1).none { it.isBlank() } ->
            ObjectivesRoute(target = ObjectiveSelectionKey(ids[1], ids[2]))
          ids.size == 2 && ids.none { it.isBlank() } ->
            ObjectivesRoute(target = ObjectiveSelectionKey(ids[0], ids[1]))
          else -> null
        }
      },
    )
  }
}

/**
 * A destination asked for from the commodore detail. The detail is its own window, so the home only
 * holds focus again after it closes; the request waits for that focus and then goes through the
 * home's usual guarded route. Kept in memory only, never saved.
 */
private sealed interface PendingSessionEntry {
  data class Board(val commodoreId: String) : PendingSessionEntry
  data class Attention(val row: AttentionRow) : PendingSessionEntry
  // A link from a conversation, map or memory opens after the detail window closes.
  data class Session(val key: ObjectiveSelectionKey) : PendingSessionEntry
}

private class SettingsHomeActionBridge {
  var captureReturnOrigin: () -> SettingsReturnOrigin? = { null }
  var openDrawer: (() -> Unit)? = null
}

@Composable
fun CommodoresScreen(state: FleetUiState.Connected, vm: FleetViewModel) {
  BindMongleRendererLifecycle()
  BindAdmiralRendererLifecycle()
  // The manager stays outside the roster boundary; only its QR photo picker borrows the window's trip.
  val pickerTrip = remember { com.dotobokuri.fleet.nativeapp.attachments.SystemPickerTripRelay() }
  androidx.compose.runtime.CompositionLocalProvider(
    com.dotobokuri.fleet.nativeapp.attachments.LocalSystemPickerTrip provides pickerTrip,
  ) {
    ConsoleManagerSheet(state, vm)
  }
  if (!state.session.isValid) return
  RosterPrivacy(state, vm, tripRelay = pickerTrip) { ConnectedHome(state, vm) }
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
  var boardSnapshot by remember(session.sessionKey) { mutableStateOf<HomeActiveObjectivesState.Ready?>(null) }
  val activeObjectives = boardSnapshot?.items.orEmpty()
  val remoteControlBoards = boardSnapshot?.remoteControlBoards.orEmpty().ifEmpty {
    activeObjectives.map { it.toBoard() }
  }
  DisposableEffect(session, foreground, state.managerVisible) {
    val release = if (state.isReadOnly && foreground && !state.managerVisible) session.monitorRemoteState() else null
    onDispose { release?.invoke() }
  }
  val remote = key(session) { session.remoteState.state.collectAsState().value }
    .takeIf { session.isValid && !state.managerVisible && state.errorMessage == null &&
      state.rosterValidation.phase == RosterValidationPhase.VERIFIED } ?: RemoteState()
  LaunchedEffect(session, remote.handoffs) {
    val deadline = remote.handoffs.mapNotNull { it.expiresAt }.minOrNull() ?: return@LaunchedEffect
    delay((deadline - System.currentTimeMillis()).coerceAtLeast(0))
    session.remoteState.expireHandoffs(System.currentTimeMillis())
  }
  val directory = remember(state.commodores, remoteControlBoards) {
    ComputerDirectory(state.commodores, remoteControlBoards)
  }
  val users = remember(remote, directory) { remote.users(directory) }
  val remoteActions = remember(session) { RemoteActionsController(session) }
  DisposableEffect(session, remoteActions) {
    val detach = session.onInvalidate { remoteActions.dispose() }
    onDispose {
      detach()
      remoteActions.dispose()
    }
  }
  val handoffStack = remember(session) { ObjectiveHandoffStack() }
  val handoff = handoffStack.top
  val responses = remember(login, currentStore) { AttentionResponses() }
  var queue by remember(login, currentStore) { mutableStateOf<AttentionQueue?>(null) }
  val visit = queue
  var isApprovalPanelOpen by remember(session.sessionKey) { mutableStateOf(false) }
  var isAttentionFullListOpen by remember(session.sessionKey) { mutableStateOf(false) }
  var attentionReturnOrigin by remember(session.sessionKey) { mutableStateOf<AttentionReturnOrigin?>(null) }
  var pendingOpenCommodoreId by remember(session.sessionKey) { mutableStateOf<String?>(null) }
  var pendingSessionEntry by remember(session.sessionKey) { mutableStateOf<PendingSessionEntry?>(null) }
  var focusedAskId by remember(session.sessionKey) { mutableStateOf<String?>(null) }

  val indexed = activeObjectives.isNotEmpty()
  val bannerState = remember(login, currentStore, attentionStoreState?.approvalsReady, indexed) { AttentionBannerState() }
  var bannerModel by remember(session.sessionKey) { mutableStateOf<AttentionBannerUiModel?>(null) }
  val hasTimedAttention = remember(attentionStoreState, bannerModel, remote.handoffs) {
    bannerModel != null || (!state.isReadOnly && remote.handoffs.any { it.expiresAt != null }) ||
      attentionStoreState?.activeRequests?.any { it.payload is AttentionRequest.Payload.Computer } == true
  }
  val attentionNow = rememberAttentionClockMillis(active = hasTimedAttention)

  val projection = remember(attentionStoreState, remote.handoffs, activeObjectives, state.commodores, attentionNow, attentionStrings.isKorean) {
    attentionStoreState?.let { storeState ->
      AttentionProjection(
        state = storeState,
        handoffs = remote.handoffs,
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
  LaunchedEffect(responses, attentionStoreState?.activeRequests) {
    responses.retain(attentionStoreState?.activeRequests.orEmpty())
  }
  LaunchedEffect(currentStore, login, attentionStoreState?.scope) {
    if (attentionStoreState == null) {
      queue = null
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
        executionMode = projection.executionModeFor(req),
        objectiveId = comp.objectiveId,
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
      memory = vm.taskForceMemory(session),
      scope = coroutineScope,
      isAuthorized = { verified(null) },
    )
  }
  val tfPickCoordinator = remember {
    com.dotobokuri.fleet.nativeapp.taskforce.TaskForceAttachmentPickCoordinator()
  }
  val pickerStrings = com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings(
    com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale())
  val launchRoomPicker = com.dotobokuri.fleet.nativeapp.attachments.rememberImageLauncher(pickerStrings) {
    tfPickCoordinator.onLauncherCallback(it)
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
    commodoreFilter: String? = null,
  ): Boolean {
    if (route != null) return false
    if (!verified(target?.commodoreId ?: commodoreFilter) || vm.objectiveBoardFor(state) == null) return false
    if (target != null && (target.commodoreId.isBlank() || target.objectiveId.isBlank())) return false
    if (commodoreFilter != null && commodoreFilter.isBlank()) return false
    focusManager.clearFocus(force = true)
    leaving = false
    route = ObjectivesRoute(target = target, commodoreFilter = commodoreFilter)
    return true
  }

  /**
   * Queue a destination until the home window has focus again. The commodore detail is its own window:
   * while it closes, [verified] refuses on focus alone. The queued request is replayed through the same
   * guarded route (see the effect below), so no check is skipped.
   */
  fun requestAfterFocus(entry: PendingSessionEntry): Boolean {
    if (!session.isValid || route != null || isApprovalPanelOpen || isAttentionFullListOpen) return false
    pendingSessionEntry = entry
    return true
  }

  /** An objective link from the conversation, its memory or map: open now, or once the detail has closed. */
  fun openObjectiveLink(key: ObjectiveSelectionKey): Boolean =
    open(key) || (!view.hasWindowFocus() && key.commodoreId.isNotBlank() && key.objectiveId.isNotBlank() &&
      requestAfterFocus(PendingSessionEntry.Session(key)))

  // Match the existing board's privacy cover while keeping visits mounted across focus changes.
  fun Modifier.visitCover(ownerId: String) = fillMaxSize().coverSiblingsBelow().drawWithContent {
    if (windowInfo.isWindowFocused && verified(ownerId)) drawContent()
  }

  fun currentAttention(): Boolean = currentStore != null && vm.attentionStore.value === currentStore &&
    currentStore.state.value.scope == login && currentStore.state.value.isSessionValid &&
    currentStore.state.value.accessGrade == AttentionAccessGrade.FULL && session.conversationEvents?.isReady == true && verified(null)

  fun openAttentionRow(row: AttentionRow, fromList: Boolean = false) {
    if (!currentAttention() || route != null || isApprovalPanelOpen) return
    if (currentStore!!.state.value != attentionStoreState || projection == null || row !in projection.rows ||
      (row.expiresAt != null && row.expiresAt <= System.currentTimeMillis())) return
    if (fromList || isAttentionFullListOpen) {
      if (!verified(row.ownerId) || visit != null) return
      focusManager.clearFocus(force = true)
      // More can show an embedded list without first calling openFullList.
      if (!isAttentionFullListOpen) {
        attentionReturnOrigin = AttentionReturnOrigin.MORE
        isAttentionFullListOpen = true
      }
      queue = AttentionQueue.start(projection.rows, row)
      return
    }
    val movedToChat = when (val dest = row.destination) {
      is AttentionDestination.Information -> {
        open(ObjectiveSelectionKey(dest.ownerId, dest.objectiveId))
        false
      }
      is AttentionDestination.Commander -> {
        open(ObjectiveSelectionKey(dest.ownerId, dest.objectiveId))
        false
      }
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
    if (movedToChat || route != null) {
      taskForceConnection.snapshot.value.visit?.let { taskForceConnection.close(it) }
    }
  }

  val submitAttentionDecision: (AttentionSelection, AttentionDecision) -> Unit = { selection, decision ->
    if (handoffStack.top == null && selection.scope == login && currentAttention() &&
      verified(selection.request.ownerId) && (queue == null || queue?.row?.id == selection.request.rowId)) {
      val card = projection?.cardsByRow?.get(selection.request.rowId)
      val store = currentStore
      if (store != null && card?.selection == selection &&
        store.state.value.canSubmit(selection, decision, System.currentTimeMillis()) && responses.begin(card)) {
        coroutineScope.launch {
          try {
            if (currentAttention() && verified(selection.request.ownerId)) {
              responses.finish(selection, store.submit(selection, decision))
            }
          } finally {
            responses.endSubmission(selection)
            responses.retain(store.state.value.activeRequests)
          }
        }
      }
    }
  }

  val panelEntries = projection?.entries.orEmpty().map { responses.display(it, attentionStrings.submitError) }
  val questions = projection?.questions.orEmpty().map { responses.display(it, attentionStrings.submitError) }
  val pending = visit?.let { responses.pending(it.row.id) }
  val queuedCard = pending ?: visit?.let { projection?.cardsByRow?.get(it.row.id) }
    ?.let { responses.display(it, attentionStrings.submitError) }
  val queuedBrowser = visit?.let { projection?.browserRows?.find { row -> row.id == it.row.id } }
  val boardReady = boardSnapshot?.let {
    !it.hasPartialFailure && (visit?.row?.destination !is AttentionDestination.Commander || it.sessionsReady)
  } == true
  val boardBusy = sharedBoardController?.isMutating?.collectAsState()?.value == true
  LaunchedEffect(visit, projection?.rows, pending, boardBusy, boardReady, foreground, handoff) {
    if (visit == null || projection == null || !foreground || handoff != null || !currentAttention()) return@LaunchedEffect
    val next = visit.resume(projection.rows, submitting = pending != null || boardBusy, boardReady = boardReady)
    if (next != visit && queue == visit) {
      focusManager.clearFocus(force = true)
      queue = next
    }
  }

  val attentionBridge = remember(
    visit, panelEntries, questions,
    currentStore,
    projection,
    attentionStoreState,
    state.isReadOnly,
    state.avatarLooks,
    isAttentionFullListOpen,
    focusedAskId,
    attentionNow,
  ) {
    val readOnly = state.isReadOnly || attentionStoreState?.accessGrade != AttentionAccessGrade.FULL
    AttentionUiBridge(
      rows = projection?.rows.orEmpty(),
      counts = projection?.counts ?: AttentionCountsSnapshot(0, 0, 0, emptyMap(), false),
      panelEntries = panelEntries,
      questions = questions,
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
        queue = null
        val origin = attentionReturnOrigin ?: AttentionReturnOrigin.HOME
        attentionReturnOrigin = null
        isAttentionFullListOpen = false
        origin
      },
      openRow = { openAttentionRow(it) },
      openListRow = { openAttentionRow(it, fromList = true) },
      responses = responses,
      openApprovalPanel = {
        focusManager.clearFocus(force = true)
        isApprovalPanelOpen = true
      },
      submitDecision = submitAttentionDecision,
      clearFocusedAsk = { focusedAskId = null },
      avatarLooks = state.avatarLooks,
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
  val owner = destination?.target?.commodoreId ?: destination?.commodoreFilter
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
        queue = null
        handoffStack.clear()
        taskForceConnection.setActive(false)
        tfPickCoordinator.clear()
        isApprovalPanelOpen = false
        isAttentionFullListOpen = false
        attentionReturnOrigin = null
        pendingOpenCommodoreId = null
        pendingSessionEntry = null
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
    is ArchiveSearchHostRoute.StartedObjectiveDetail -> r.commodoreId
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
  val settingsOverlayVisible = settingsState.isPhoneOpen &&
    settingsState.registry.rootEnabled &&
    session.isValid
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
          session.isValid && when (originId) {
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

  // The commodore detail's sessions entries: its flow and attention
  // rows, through the same guarded routes the home already uses once the detail window has closed.
  val windowFocused = windowInfo.isWindowFocused
  LaunchedEffect(pendingSessionEntry, windowFocused) {
    val pending = pendingSessionEntry ?: return@LaunchedEffect
    if (!windowFocused) {
      // The detail is still closing. A request that never gets the window back is dropped, not replayed later.
      delay(2_000)
      if (pendingSessionEntry === pending) pendingSessionEntry = null
      return@LaunchedEffect
    }
    pendingSessionEntry = null
    if (isApprovalPanelOpen || isAttentionFullListOpen) return@LaunchedEffect
    when (pending) {
      is PendingSessionEntry.Board -> open(commodoreFilter = pending.commodoreId)
      is PendingSessionEntry.Attention -> openAttentionRow(pending.row)
      is PendingSessionEntry.Session -> open(pending.key)
    }
  }
  // Remembered per login, so it must read the live state: the first `state` it saw can predate roster
  // verification, and a board lookup against it stays null for the whole login.
  val liveState by rememberUpdatedState(state)
  val liveArchiveState by rememberUpdatedState(archiveSharedState)
  fun findArchivedEntry(owner: String, goal: String) =
    (liveArchiveState?.archiveState as? ArchiveSnapshotState.Ready)?.entries?.firstOrNull {
      it.commodoreId == owner && it.rootObjectiveId == goal
    }
  fun findArchivedFinished(owner: String, goal: String) =
    (liveArchiveState?.archivedFinishedByCommodore?.get(owner) as? ArchivedFinishedState.Ready)?.items?.firstOrNull {
      it.commodoreId == owner && it.objectiveId == goal
    }
  fun ownsCommodoreObjective(owner: String, goal: String): Boolean =
    !liveState.isReadOnly && (
      vm.objectiveBoardFor(liveState)?.resolveDetail(ObjectiveSelectionKey(owner, goal)) is ObjectiveDetailResolution.Found ||
        findArchivedEntry(owner, goal) != null ||
        findArchivedFinished(owner, goal) != null
      )
  fun resolveCommodoreObjective(owner: String, goal: String): ObjectiveLinkPreview? {
    if (liveState.isReadOnly) return null
    val active = (vm.objectiveBoardFor(liveState)?.resolveDetail(ObjectiveSelectionKey(owner, goal)) as? ObjectiveDetailResolution.Found)
      ?.objective
    if (active != null) {
      return ObjectiveLinkPreview(
        title = active.title.ifBlank { goal.take(8) },
        subtitle = active.note.trim().takeIf { it.isNotEmpty() },
        badge = when {
          active.doneAt != null -> "Done"
          active.stoppedAt != null -> "Stopped"
          active.awaitingReview -> "Review"
          active.awaitingHandoff -> "Handoff"
          active.commenced -> "Active"
          else -> null
        },
        executionMode = active.executionMode,
      )
    }
    findArchivedFinished(owner, goal)?.let { finished ->
      return ObjectiveLinkPreview(
        title = finished.title.ifBlank { goal.take(8) },
        subtitle = null,
        badge = "Done",
        executionMode = finished.executionMode,
      )
    }
    findArchivedEntry(owner, goal)?.let { entry ->
      return ObjectiveLinkPreview(
        title = entry.title.ifBlank { goal.take(8) },
        subtitle = null,
        badge = null,
        executionMode = entry.executionMode,
      )
    }
    return null
  }
  val sessionEntries = remember(session, state.sessionId, matchedAssembly, sharedBoardController) {
    CommodoreSessionEntries(
      ownsObjective = ::ownsCommodoreObjective,
      openBoard = { commodoreId -> vm.objectiveBoardFor(liveState) != null && requestAfterFocus(PendingSessionEntry.Board(commodoreId)) },
      archive = matchedAssembly,
      board = sharedBoardController,
      openAttention = { row -> requestAfterFocus(PendingSessionEntry.Attention(row)) },
      resolveObjective = ::resolveCommodoreObjective,
    )
  }

  val handoffs = session.conversationEvents?.handoffs
  val handoffBanner = key(handoffs) { handoffs?.banner?.collectAsState()?.value }
  fun openHandoff(objective: ObjectiveItem): Boolean {
    if (!verified(objective.commodoreId) || vm.objectiveBoardFor(state) == null) return false
    focusManager.clearFocus(force = true)
    handoffStack.push(objective)
    return true
  }

  val fullRemoteActions = remoteActions.takeIf {
    session.isValid && session.accessGrade == com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry.ACCESS_FULL &&
      !state.isReadOnly && !state.managerVisible &&
      state.rosterValidation.phase == RosterValidationPhase.VERIFIED
  }

  CompositionLocalProvider(
    com.dotobokuri.fleet.nativeapp.objectives.LocalObjectiveReferenceModes provides session.objectiveReferenceModes,
    com.dotobokuri.fleet.nativeapp.admiral.LocalAdmiral provides
      com.dotobokuri.fleet.nativeapp.admiral.rememberAdmiral(session, vm::bindAdmiral),
    LocalComputerDirectory provides directory,
    LocalComputerUsers provides users,
    LocalRemoteActions provides fullRemoteActions,
    LocalAttentionUiBridge provides attentionBridge.takeIf { projection != null && !it.readOnly },
    LocalCommodoreSessionEntries provides sessionEntries.takeIf { !state.isReadOnly },
  ) {
    ChatFileLinkHost(session, state.commodores) {
    MarkdownLightboxHost {
      SettingsHost(vm, settingsOverlayVisible, covered = handoff != null, banner = {
        if (handoff != null) key(handoff) {
          val ownerPresent = state.commodores.any { it.id == handoff.commodoreId }
          LaunchedEffect(ownerPresent, inValidationCover, state.isReadOnly) {
            if ((!inValidationCover && !ownerPresent) || state.isReadOnly) handoffStack.pop(handoff)
          }
          Box(Modifier.background(MaterialTheme.colorScheme.background).visitCover(handoff.commodoreId)) {
            if (sharedBoardController != null && !inValidationCover && ownerPresent && !state.isReadOnly &&
              session.isValid && !state.managerVisible) {
              ObjectivesBrowserScreen(
                session = session,
                commodores = state.commodores,
                boardController = sharedBoardController,
                initialSelection = handoff.selectionKey,
                initialObjective = handoff,
                avatarLooks = state.avatarLooks,
                reduceMotion = reducedMotion,
                onBack = { handoffStack.pop(handoff) },
                onAuthBlocked = { handoffStack.clear() },
              )
            } else {
              BackHandler { handoffStack.pop(handoff) }
            }
          }
        }
        if (handoffs != null && handoffBanner != null && foreground && verified(null)) {
          ObjectiveHandoffBanner(
            banner = handoffBanner,
            modifier = Modifier.align(Alignment.TopCenter),
            onDismiss = { handoffs.dismiss(handoffBanner) },
            onOpen = {
              coroutineScope.launch {
                handoffs.open(
                  shown = handoffBanner,
                  currentSession = { (vm.uiState.value as? FleetUiState.Connected)?.session },
                  navigate = ::openHandoff,
                )
              }
            },
          )
        }
      }) {
      FleetHomeScreen(
        profileEnabled = !state.isReadOnly && !state.managerVisible && state.rosterValidation.phase == RosterValidationPhase.VERIFIED,
        previewEnabled = foreground && !state.managerVisible && state.errorMessage == null,
        model = HomeUiModel(
          activeConsoleId = state.activeConsoleId,
          accountKey = state.accountKey,
          consoleLabel = if (state.isReadOnly) "$label · ${ConnectionsStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()).readOnly}" else label,
          connectionStatus = if (state.errorMessage == null) HomeConnectionStatus.LIVE else HomeConnectionStatus.FAILED,
          commodores = state.commodores,
          isLoading = state.isRefreshing && state.commodores.isEmpty(),
          isRefreshing = state.isRefreshing,
          errorMessage = state.errorMessage,
          sidebarLayout = state.sidebarLayout,
        ),
        onApplySidebarSnapshot = if (state.isReadOnly) null else ({ snapshot ->
          vm.applySidebarLayoutUpdate(
            session = session,
            commodores = snapshot.commodores,
            order = snapshot.order,
            sidebarLayout = snapshot.sidebarLayout,
          )
        }),
        navigationStore = homeNavigationStore,
        moreController = moreController,
        systemReducedMotion = systemReducedMotion,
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
        onLaunchTaskForcePicker = if (state.isReadOnly) null else launchPicker@{ roomId, remainingSlots, source ->
          if (!(taskForceActive && session.isValid && !state.isReadOnly && !state.managerVisible &&
            taskForceState.visit?.id == roomId && remainingSlots > 0 && !tfPickCoordinator.isLaunchInFlight)
          ) {
            return@launchPicker true
          }
          tfPickCoordinator.beginPick(
            sessionKey = session.sessionKey,
            consoleId = session.activeConsoleId,
            accountKey = session.accountKey,
            roomId = roomId,
          ) ?: return@launchPicker true
          launchRoomPicker(source, remainingSlots)
          true
        },
        onOpenTaskForceById = if (state.isReadOnly) null else ::openTaskForceById,
        onCloseTaskForce = { visit ->
          tfPickCoordinator.clear()
          taskForceConnection.close(visit)
        },
        onRetryTaskForce = taskForceConnection::retry,
        onDismissTaskForceUnavailable = taskForceConnection::dismissUnavailable,
        onOpenObjectives = if (state.isReadOnly) null else ({ open() }),
        onOpenObjective = if (state.isReadOnly) null else ({ id, goal -> openObjectiveLink(ObjectiveSelectionKey(id, goal)) }),
        onActiveObjectivesChanged = { boardSnapshot = it },
        pendingOpenCommodoreId = pendingOpenCommodoreId,
        onConsumedPendingCommodore = { pendingOpenCommodoreId = null },
        isCoveredByOverlay = mounted || handoff != null || visit != null || isApprovalPanelOpen || archiveSearchMounted || settingsOverlayVisible,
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
              previewState = commodore.homeAvatarState(attentionBridge.counts.byOwnerId[commodore.id] ?: 0),
              runStep = commodore.runStep,
              fallbackInitial = commodore.name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F",
              size = 36.dp,
            )
          }
        },
        conversationContent = { consoleId, commodoreId, _, request ->
          val selected = state.commodores.firstOrNull { it.id == commodoreId }
          if (consoleId == session.activeConsoleId && selected != null && session.isValid) {
            val spec = MongleSharedRenderer.getInstance(LocalContext.current).spec
            val look = spec.resolveCommodoreLook(commodoreId, state.avatarLooks)
            // The archive stays reachable from More, search and the drawer. Nothing sits below the conversation dock.
              val ownerBoardObjectives = (sharedBoardController?.state?.collectAsState()?.value as? com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBoardUiState.Content)
                ?.aggregate
                ?.objectivesFor(commodoreId)
                .orEmpty()
              val ownerObjectivesById = remember(ownerBoardObjectives) {
                ownerBoardObjectives.associateBy { it.id }
              }
              CommodoreConversationScreen(
                consoleId = consoleId,
                commodoreId = commodoreId,
                session = session,
                commodoreName = selected.name,
                ownerRequest = request,
                tone = look.tone ?: spec.preset(look.base).tone,
                // Also the target of the commodore detail's memory, map and sessions fallback, which
                // ask while the detail window is still closing: openObjectiveLink waits for focus.
                onOpenObjective = if (state.isReadOnly) null else ({ objectiveId ->
                  openObjectiveLink(ObjectiveSelectionKey(commodoreId, objectiveId))
                }),
                // OpenUI targets: an objective this commodore owns (active or archived), a commodore in the roster.
                // These run while drawing; the open paths below re-verify the session at click time.
                canOpenObjective = { objectiveId ->
                  ownsCommodoreObjective(commodoreId, objectiveId)
                },
                resolveObjective = { objectiveId ->
                  resolveCommodoreObjective(commodoreId, objectiveId)
                },
                canOpenCommodore = { targetId -> !state.isReadOnly && state.commodores.any { it.id == targetId } },
                onOpenCommodore = { targetId ->
                  if (verified(targetId) && state.commodores.any { it.id == targetId }) pendingOpenCommodoreId = targetId
                },
                commodores = state.commodores,
                activeObjectives = activeObjectives,
                avatarLooks = state.avatarLooks,
                onOpenPeerObjective = if (state.isReadOnly) null else ({ ownerId, objectiveId ->
                  if (state.commodores.any { it.id == ownerId }) {
                    openObjectiveLink(ObjectiveSelectionKey(ownerId, objectiveId))
                  }
                }),
                consultations = ownerBoardObjectives.flatMap { obj ->
                  obj.consultations.map { c ->
                    com.dotobokuri.fleet.nativeapp.conversation.ConversationConsultation(
                      id = c.id,
                      objectiveId = obj.id,
                      objectiveTitle = obj.title,
                      question = c.question,
                      askedAt = c.at,
                      replyText = c.reply?.text,
                      repliedAt = c.reply?.at,
                      noAdvice = c.reply != null && c.reply.text == null,
                      executionMode = obj.executionMode,
                    )
                  }
                },
                objectivesById = ownerObjectivesById,
                isBoardMutating = boardBusy,
                onApproveCriterionProposal = if (state.isReadOnly || sharedBoardController == null) null else ({ objectiveId, proposalId ->
                  if (verified(commodoreId)) {
                    sharedBoardController.approveCriterionProposal(
                      session = session,
                      target = ObjectiveSelectionKey(commodoreId, objectiveId),
                      proposalId = proposalId,
                    )
                  }
                }),
                onApproveAllCriterionProposals = if (state.isReadOnly || sharedBoardController == null) null else ({ objectiveId ->
                  if (verified(commodoreId)) {
                    sharedBoardController.approveAllCriterionProposals(
                      session = session,
                      target = ObjectiveSelectionKey(commodoreId, objectiveId),
                    )
                  }
                }),
                onRejectCriterionProposal = if (state.isReadOnly || sharedBoardController == null) null else ({ objectiveId, proposalId ->
                  if (verified(commodoreId)) {
                    sharedBoardController.rejectCriterionProposal(
                      session = session,
                      target = ObjectiveSelectionKey(commodoreId, objectiveId),
                      proposalId = proposalId,
                    )
                  }
                }),
                onCompleteObjective = if (state.isReadOnly || sharedBoardController == null) null else ({ objectiveId ->
                  if (verified(commodoreId)) {
                    sharedBoardController.completeObjective(
                      session = session,
                      target = ObjectiveSelectionKey(commodoreId, objectiveId),
                    )
                  }
                }),
              )
          }
        },
        objectiveOverlay = { pane, displayedTaskForces, handleOpenTaskForce, openDrawer ->
          if (archiveSearchMounted && matchedAssembly != null && archiveCoordinator != null) key(session.sessionKey) {
            val background = MaterialTheme.colorScheme.background
            val windowInfo = LocalWindowInfo.current
            val lifecycleState = lifecycle.currentStateAsState()
            val validation = rememberUpdatedState(state.rosterValidation)
            Box(pane.clipToBounds().coverSiblingsBelow()) {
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
                val searchAvatarSlots = remember(state.avatarLooks, state.commodores) {
                  val commodoresById = state.commodores.associateBy { it.id }
                  val looks = state.avatarLooks
                  object : ArchiveSearchAvatarSlots {
                    @Composable
                    override fun CommodoreAvatar(
                      commodoreId: String,
                      displayName: String,
                      size: androidx.compose.ui.unit.Dp,
                    ) {
                      val item = commodoresById[commodoreId]
                      MongleAvatarView(
                        commodoreId = commodoreId,
                        avatarLooks = looks,
                        runPhase = item?.runPhase,
                        runStep = item?.runStep,
                        fallbackInitial = displayName.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F",
                        size = size,
                      )
                    }

                    @Composable
                    override fun TaskForceAvatar(
                      taskForceId: String,
                      name: String,
                      memberIds: List<String>,
                      size: androidx.compose.ui.unit.Dp,
                    ) {
                      com.dotobokuri.fleet.nativeapp.taskforce.TaskForceAvatarCluster(
                        memberIds = memberIds,
                        avatarLooks = looks,
                        memberName = { id -> commodoresById[id]?.name ?: id },
                        size = size,
                      )
                    }

                    @Composable
                    override fun ObjectiveAvatar(
                      objectiveId: String,
                      face: ObjectiveSearchFace,
                      size: androidx.compose.ui.unit.Dp,
                    ) {
                      if (MongleSpec.objectiveAvatarKey(objectiveId) !in looks) {
                        ArchiveSearchAvatarSlots.Default.ObjectiveAvatar(objectiveId, face, size)
                        return
                      }
                      MongleObjectiveAvatarView(
                        objectiveId = objectiveId,
                        avatarLooks = looks,
                        fallbackInitial = "O",
                        size = size,
                        state = face.name.lowercase(),
                      )
                    }

                    @Composable
                    override fun ArchivedAvatar(
                      targetId: String,
                      size: androidx.compose.ui.unit.Dp,
                    ) {
                      if (MongleSpec.objectiveAvatarKey(targetId) !in looks) {
                        ArchiveSearchAvatarSlots.Default.ArchivedAvatar(targetId, size)
                        return
                      }
                      MongleObjectiveAvatarView(
                        objectiveId = targetId,
                        avatarLooks = looks,
                        fallbackInitial = "O",
                        size = size,
                        state = "ended",
                      )
                    }
                  }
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
                  onRetryArchive = matchedAssembly.onRetryArchive,
                  embedded = embedded,
                  onOpenDrawerMenu = matchedAssembly.onOpenDrawerMenu ?: openDrawer,
                  avatarSlots = searchAvatarSlots,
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
            Box(pane.clipToBounds().coverSiblingsBelow()) {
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
                      initialCommodoreFilterId = destination?.commodoreFilter,
                      avatarLooks = state.avatarLooks,
                      reduceMotion = reducedMotion,
                      onBack = { if (verified(owner)) leaving = true else route = null },
                      onAuthBlocked = { route = null },
                      // The detail's "talk to the commodore" opens that commodore's own conversation.
                      onTalkToCommodore = { commodoreId ->
                        if (!isApprovalPanelOpen && verified(commodoreId)) {
                          focusManager.clearFocus(force = true)
                          attentionReturnOrigin = null
                          isAttentionFullListOpen = false
                          homeNavigationStore.scopeFor(homeScopeKey).openCommodoreConversation(commodoreId)
                          leaving = true
                        }
                      },
                      onArchiveStandalone = matchedAssembly?.let { assembly ->
                        val targetDestination = destination
                        val gen = assembly.controller.captureGeneration()
                        val action: (ObjectiveItem) -> Unit = { obj ->
                          val auth = assembly.controller.state.authority
                          if (route === targetDestination && !isApprovalPanelOpen && !settingsOverlayVisible &&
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
                          if (route === targetDestination && !isApprovalPanelOpen && !settingsOverlayVisible &&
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
        banner = bannerModel.takeIf { handoffBanner == null && handoff == null && visit == null && sessionReadyForBanner && !isApprovalPanelOpen && !settingsOverlayVisible },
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
          isOpen = (isApprovalPanelOpen || queuedCard != null || queuedBrowser != null) && foreground && projection != null && !settingsOverlayVisible,
          entries = when {
            !foreground -> emptyList()
            visit != null -> listOfNotNull(queuedCard)
            else -> attentionBridge.panelEntries
          },
          browserRows = when {
            !foreground -> emptyList()
            visit != null -> listOfNotNull(queuedBrowser)
            else -> projection?.browserRows.orEmpty()
          },
          readOnly = attentionBridge.readOnly,
          fromList = visit != null,
          covered = handoff != null,
        ),
        onClose = {
          focusManager.clearFocus(force = true)
          queue = null
          isApprovalPanelOpen = false
        },
        onDecide = submitAttentionDecision,
        clock = { attentionNow },
        reducedMotion = reducedMotion,
      )
      val queuedObjective = when (val dest = visit?.row?.destination) {
        is AttentionDestination.Information -> ObjectiveSelectionKey(dest.ownerId, dest.objectiveId)
        is AttentionDestination.Commander -> ObjectiveSelectionKey(dest.ownerId, dest.objectiveId)
        else -> null
      }
      if (visit != null && queuedObjective != null && sharedBoardController != null && projection != null && !state.isReadOnly) {
        key(visit.row.id) {
          val locked = rememberTransitionGuard(visit.row.id)
          Box(Modifier.background(MaterialTheme.colorScheme.background).visitCover(queuedObjective.commodoreId)) {
            ObjectivesBrowserScreen(
              session = session,
              commodores = state.commodores,
              boardController = sharedBoardController,
              initialSelection = queuedObjective,
              avatarLooks = state.avatarLooks,
              reduceMotion = reducedMotion,
              onBack = { queue = null },
              onAuthBlocked = { queue = null },
              modifier = Modifier.semantics { if (locked) hideFromAccessibility() },
            )
            if (locked) Box(Modifier.fillMaxSize().coverSiblingsBelow())
          }
        }
      }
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
  }
}

// Keep the actual search/board visit mounted, but hide its actions while Settings covers it.
@Composable
private fun SettingsHost(
  vm: FleetViewModel,
  visible: Boolean,
  covered: Boolean,
  banner: @Composable BoxScope.() -> Unit,
  home: @Composable BoxScope.() -> Unit,
) {
  Box(Modifier.fillMaxSize()) {
    Box(
      modifier = Modifier.fillMaxSize().semantics { if (visible || covered) hideFromAccessibility() },
      content = home,
    )
    if (visible) {
      Box(
        modifier = Modifier.fillMaxSize().coverSiblingsBelow().semantics { if (covered) hideFromAccessibility() },
      ) {
        SettingsPhoneHost(coordinator = vm.settingsCoordinator, onLeaveSettings = { _ -> })
      }
    }
    banner()
  }
}

/**
 * 덮는 화면(설정·목표·보관함/검색)의 터치 가림막. 이 노드가 있는 것만으로 이 영역이 맞은 것으로 판정되어
 * Compose는 아래 형제(홈 화면)에 터치를 보내지 않는다. 애니메이션 중 빈 영역도 같이 가린다.
 *
 * 이벤트는 소비하지 않는다. 가림막은 덮는 화면 콘텐츠의 조상이므로 Main 패스에서 소비하면
 * 자식 스크롤·드래그(LazyColumn·verticalScroll)의 터치 슬롭 판정이 Final 패스에서 소비를 보고 매번 취소된다
 * (버튼 탭은 되고 스크롤만 막히던 원인). 조상 쪽 서랍 스와이프는 덮인 동안 isCoveredByOverlay로 꺼져 있다.
 */
private fun Modifier.coverSiblingsBelow(): Modifier = pointerInput(Unit) {
  awaitPointerEventScope {
    while (true) awaitPointerEvent()
  }
}

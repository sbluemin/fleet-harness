package com.dotobokuri.fleet.nativeapp.archivesearch

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.objectives.DirectObjectiveFallbackResult
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.fetchDirectObjectiveFallback
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveDetailResolution
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveDetailScreen
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveSelectionKey
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBlockReason
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBoardController
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBoardUiState
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesStrings
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceDirectoryState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import java.util.Locale
import java.util.UUID

/**
 * Externally injected assembly bundle passed into [com.dotobokuri.fleet.nativeapp.ui.CommodoresScreen]
 * so Search/Archive shares the host's verified [ArchiveRecordsApi], [ArchiveSearchStateController],
 * [ObjectivesBoardController], and the same Home directory snapshot without owning More's entry adapter.
 */
internal class ArchiveSearchHomeAssembly(
  val sessionKey: String,
  val controller: ArchiveSearchStateController,
  val boardController: ObjectivesBoardController,
  val taskForceState: StateFlow<TaskForceDirectoryState>? = null,
  val onOpenTaskForce: ((taskForceId: String, generation: UUID) -> Boolean)? = null,
  val api: ArchiveRecordsApi,
  val activeObjectives: () -> List<SearchableObjectiveConversation>,
  val freshClusters: () -> List<SearchableFreshCluster>,
  val activeObjectiveIdsByCommodore: () -> Map<String, Set<String>>,
  val theatersByCommodore: () -> Map<String, List<SearchableTheater>> = { emptyMap() },
  val theaterNames: () -> Map<String, String>,
  val onReturnToDeparture: (SearchReturnTarget) -> Unit,
  val onExitDestination: () -> Unit,
  val onClearReturnTarget: () -> Unit,
  val onRetryArchive: () -> Unit,
  val onBindEntry: (ArchiveSearchHomeEntry?) -> Unit,
  val onOpenDrawerMenu: (() -> Unit)? = null,
)

@Composable
internal fun ArchiveSearchDestinationHost(
  session: ConsoleSessionHandle,
  coordinator: ArchiveSearchHomeCoordinator,
  directoryState: TaskForceDirectoryState?,
  openTaskForce: ((String, UUID) -> Boolean)?,
  boardController: ObjectivesBoardController,
  api: ArchiveRecordsApi,
  commodores: List<SearchableCommodore>,
  activeObjectives: List<SearchableObjectiveConversation>,
  freshClusters: List<SearchableFreshCluster>,
  activeObjectiveIdsByCommodore: Map<String, Set<String>>,
  theaterNames: Map<String, String>,
  onRetryArchive: () -> Unit,
  embedded: Boolean = false,
  onOpenDrawerMenu: (() -> Unit)? = null,
  avatarSlots: ArchiveSearchAvatarSlots = ArchiveSearchAvatarSlots.Default,
  reducedMotionOverride: Boolean? = null,
  modifier: Modifier = Modifier,
) {
  val controller = coordinator.controller
  val scope = rememberCoroutineScope()
  val locale = com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()
  val searchStrings = remember(locale) { ArchiveSearchStrings.forLocale(locale) }
  val objectiveStrings = remember(locale) { ObjectivesStrings.forLocale(locale) }
  val reducedMotion = rememberArchiveReducedMotion(reducedMotionOverride)

  var sharedState by remember(controller) { mutableStateOf(controller.state) }
  DisposableEffect(controller) {
    val stop = controller.addListener { next -> sharedState = next }
    onDispose(stop)
  }

  var activeRoute by remember(coordinator) { mutableStateOf(coordinator.activeRoute) }
  DisposableEffect(coordinator) {
    val stop = coordinator.addRouteListener { next -> activeRoute = next }
    onDispose(stop)
  }

  val boardState by boardController.state.collectAsState()

  val taskForces = remember(directoryState, openTaskForce != null) {
    if (openTaskForce != null && directoryState?.phase == TaskForceDirectoryState.Phase.READY) {
      directoryState.rows.map { row ->
        SearchableTaskForce(
          id = row.id,
          name = row.name,
          topic = row.topic,
          previewText = row.preview?.text,
          memberIds = row.members,
        )
      }
    } else {
      emptyList()
    }
  }

  val searchInput = remember(commodores, taskForces, activeObjectives, freshClusters, sharedState.archiveState, sharedState.restoredRows) {
    val display = sharedState.displaySnapshot()
    val inArchive = (display as? ArchiveSnapshotState.Ready)?.entries.orEmpty()
      .mapTo(hashSetOf()) { it.commodoreId to it.rootObjectiveId }
    ArchiveSearchInput(
      commodores = commodores,
      taskForces = taskForces,
      activeObjectives = activeObjectives.filterNot { (it.commodoreId to it.objectiveId) in inArchive },
      freshClusters = freshClusters.filterNot { (it.commodoreId to it.objectiveId) in inArchive },
      archiveState = display,
    )
  }
  val latestCommodores by rememberUpdatedState(commodores)
  val latestActiveObjectives by rememberUpdatedState(activeObjectives)
  val latestFreshClusters by rememberUpdatedState(freshClusters)

  val commodoreNames = remember(commodores) {
    commodores.associate { it.commodoreId to it.displayName }
  }

  val currentActive = activeRoute ?: return
  val routeId = currentActive.instanceId
  fun archiveAction(selection: ObjectiveSelectionKey): ((ObjectiveItem) -> Unit)? {
    val gen = controller.captureGeneration()
    if (sharedState.authority?.canMutate != true || !boardController.canWrite(session)) return null
    return { item ->
      scope.launch {
        if (coordinator.activeRoute !== currentActive || item.selectionKey != selection || item.archived ||
          (item.hasSession && !item.isDone) || !controller.isGenerationCurrent(gen) ||
          !isSessionAuthorityAligned(session, controller.state.authority, item.commodoreId) ||
          !boardController.canWrite(session)) return@launch
        // Started root records issue the server receipt needed for the eight-second Undo.
        val archived = if (item.hasSession) {
          controller.archiveRootRecord(item.commodoreId, item.id, item.title) != null
        } else {
          controller.archiveStandaloneObjective(item.commodoreId, item.id, item.title)
        }
        if (archived && controller.isGenerationCurrent(gen)) coordinator.exitDestination(routeId)
      }
    }
  }
  when (val current = currentActive.route) {
    is ArchiveSearchHostRoute.UnifiedSearch -> {
      val visit = coordinator.activeVisit ?: return
      ArchiveUnifiedSearchScreen(
        api = api,
        onShortcut = { coordinator.runShortcut(visit, it) },
        input = searchInput,
        sharedState = sharedState,
        callbacks = visit.boundCallbacks,
        onOpenObjective = { owner, id -> coordinator.openSearchObjective(visit, owner, id) },
        onSelectDestination = { destination ->
          coordinator.selectDestination(
            visit = visit,
            displayedDirectory = directoryState,
            openTaskForce = openTaskForce,
            destination = destination,
            commodores = latestCommodores,
            activeObjectives = latestActiveObjectives,
            freshClusters = latestFreshClusters,
          )
        },
        onRestoreArchived = { entry ->
          scope.launch { coordinator.restoreEntryForVisit(visit, entry) }
        },
        onRetryArchive = onRetryArchive,
        returnTarget = current.returnTarget,
        embedded = embedded,
        strings = searchStrings,
        avatarSlots = avatarSlots,
        reducedMotionOverride = reducedMotionOverride,
        modifier = modifier,
      )
    }

    is ArchiveSearchHostRoute.Archive -> {
      val visit = coordinator.activeVisit ?: return
      ArchiveScreen(
        policy = rememberArchiveRetention(session, visit.token),
        onRestoreBatch = { rows, revision ->
          scope.launch { coordinator.restoreBatchForVisit(visit, rows, revision) }
        },
        sharedState = sharedState,
        callbacks = visit.boundCallbacks,
        onOpenObjective = { owner, id -> coordinator.openSearchObjective(visit, owner, id) },
        onRestoreArchived = { entry ->
          scope.launch { coordinator.restoreEntryForVisit(visit, entry) }
        },
        onRetryArchive = onRetryArchive,
        onUndoArchive = { receipt ->
          scope.launch {
            if (controller.isVisitActive(visit.token)) controller.undoArchive(receipt)
          }
        },
        onOpenDrawerMenu = onOpenDrawerMenu,
        returnTarget = current.returnTarget,
        embedded = embedded,
        strings = searchStrings,
        avatarSlots = avatarSlots,
        reducedMotionOverride = reducedMotionOverride,
        modifier = modifier,
      )
    }

    is ArchiveSearchHostRoute.ArchiveSearch -> {
      val visit = coordinator.activeVisit ?: return
      ArchiveScopedSearchScreen(
        sharedState = sharedState,
        callbacks = visit.boundCallbacks,
        onOpenObjective = { owner, id -> coordinator.openSearchObjective(visit, owner, id) },
        onRestoreArchived = { entry ->
          scope.launch { coordinator.restoreEntryForVisit(visit, entry) }
        },
        onRetryArchive = onRetryArchive,
        embedded = embedded,
        strings = searchStrings,
        avatarSlots = avatarSlots,
        reducedMotionOverride = reducedMotionOverride,
        modifier = modifier,
      )
    }

    is ArchiveSearchHostRoute.CommodoreArchivedFinished -> {
      val activeIds = activeObjectiveIdsByCommodore[current.commodoreId].orEmpty()
      val exitSection: () -> Unit = { coordinator.exitArchivedFinishedSection(routeId) }
      BackHandler(onBack = exitSection)
      CommodoreArchivedFinishedSectionHost(
        session = session,
        commodoreId = current.commodoreId,
        activeObjectiveIds = activeIds,
        sharedState = sharedState,
        controller = controller,
        api = api,
        onOpenReadOnly = { owner, id, gen ->
          coordinator.openArchivedFinishedDetailFromSection(routeId, owner, id, gen)
        },
        strings = searchStrings,
        avatarSlots = avatarSlots,
        reducedMotionOverride = reducedMotionOverride,
        modifier = modifier,
      )
    }

    is ArchiveSearchHostRoute.FreshObjectiveDetail -> {
      val selection = ObjectiveSelectionKey(current.commodoreId, current.objectiveId)
      val resolved = resolveVerifiedBoardDetail(session, sharedState, boardState, selection)
      val resolution = if (resolved is ObjectiveDetailResolution.Found &&
        (resolved.objective.isDone || resolved.objective.hasSession)
      ) ObjectiveDetailResolution.Missing else resolved
      val ownerName = commodoreNames[current.commodoreId] ?: objectiveStrings.blockedCommodoreDeletedTitle
      val listState = rememberLazyListState()
      val exitDetail: () -> Unit = { coordinator.exitDestination(routeId) }

      BackHandler(onBack = exitDetail)
      ObjectiveDetailScreen(
        resolution = resolution,
        sessionKey = session.sessionKey,
        commodoreName = ownerName,
        theaterNames = theaterNames,
        strings = objectiveStrings,
        reducedMotion = reducedMotion,
        listState = listState,
        isRefreshing = (boardState as? ObjectivesBoardUiState.Content)?.isRefreshing == true,
        onBack = exitDetail,
        onRefresh = boardController::refresh,
        onRetry = boardController::retry,
        readSession = session,
        onArchiveStandalone = archiveAction(selection),
      )
    }

    is ArchiveSearchHostRoute.StartedObjectiveDetail -> {
      // A search result for an objective whose commander session started opens its details, like any
      // other objective; the native commander chat was retired.
      val selection = ObjectiveSelectionKey(current.commodoreId, current.objectiveId)
      val boardDetail = resolveVerifiedBoardDetail(session, sharedState, boardState, selection)
      var retry by remember(routeId) { mutableIntStateOf(0) }
      val revision = (sharedState.archiveState as? ArchiveSnapshotState.Ready)?.revision
      var fallback by remember(routeId, boardDetail, retry, revision) {
        mutableStateOf<ObjectiveDetailResolution>(ObjectiveDetailResolution.Loading)
      }
      val missing = boardDetail is ObjectiveDetailResolution.Missing
      LaunchedEffect(routeId, boardDetail, retry, revision) {
        if (!missing) return@LaunchedEffect
        val gen = controller.captureGeneration()
        val result = fetchDirectObjectiveFallback(session, selection)
        if (!controller.isGenerationCurrent(gen) || coordinator.activeRoute !== currentActive ||
          !isSessionAuthorityAligned(session, controller.state.authority, current.commodoreId)) return@LaunchedEffect
        fallback = when (result) {
          is DirectObjectiveFallbackResult.Archived -> ObjectiveDetailResolution.Found(result.objective)
          is DirectObjectiveFallbackResult.Unarchived -> ObjectiveDetailResolution.Found(result.objective)
          is DirectObjectiveFallbackResult.Blocked -> ObjectiveDetailResolution.Blocked(result.reason)
          is DirectObjectiveFallbackResult.Error -> ObjectiveDetailResolution.Error(result.cause)
          DirectObjectiveFallbackResult.Missing -> ObjectiveDetailResolution.Missing
          DirectObjectiveFallbackResult.Loading -> ObjectiveDetailResolution.Loading
        }
      }
      val resolution = if (missing) fallback else boardDetail
      val archived = (resolution as? ObjectiveDetailResolution.Found)?.objective?.archived == true
      val ownerName = commodoreNames[current.commodoreId]
      val auth = sharedState.authority
      val canOpen = ownerName != null &&
        isSessionAuthorityAligned(session, auth, current.commodoreId) &&
        boardState.sessionKey == session.sessionKey
      val exitDetail: () -> Unit = { coordinator.exitDestination(routeId) }

      BackHandler(onBack = exitDetail)
      if (canOpen) {
        val listState = rememberLazyListState()
        ObjectiveDetailScreen(
          resolution = resolution,
          sessionKey = session.sessionKey,
          commodoreName = ownerName,
          theaterNames = theaterNames,
          strings = objectiveStrings,
          reducedMotion = reducedMotion,
          listState = listState,
          isRefreshing = (boardState as? ObjectivesBoardUiState.Content)?.isRefreshing == true,
          onBack = exitDetail,
          onRefresh = {
            retry++
            boardController.refresh()
          },
          onRetry = {
            retry++
            boardController.retry()
          },
          readSession = session,
          waitingSession = session.takeUnless { archived },
          onArchiveStandalone = if (archived) null else archiveAction(selection),
          onTalkToCommodore = if (archived) null else {
            { coordinator.openCommodoreFromDestination(routeId, current.commodoreId) }
          },
        )
      } else {
        NeutralUnavailablePane(
          isLoading = resolution is ObjectiveDetailResolution.Loading &&
            isSessionAuthorityAligned(session, auth, current.commodoreId),
          blockReason = when {
            auth == null || !session.isValid -> ArchiveBlockReason.SESSION_INVALIDATED
            !auth.hasFullAccess || session.accessGrade != ConsoleEntry.ACCESS_FULL -> ArchiveBlockReason.MONITORING_OR_NO_FULL_ACCESS
            !auth.isConnected || session.conversationEvents?.isReady != true -> ArchiveBlockReason.DISCONNECTED
            !auth.isForeground || !auth.hasWindowFocus -> ArchiveBlockReason.INACTIVE_WINDOW
            !auth.ownsCommodore(current.commodoreId) -> ArchiveBlockReason.OWNER_REMOVED
            else -> ArchiveBlockReason.SESSION_INVALIDATED
          },
          strings = searchStrings,
          onBack = exitDetail,
          modifier = modifier,
        )
      }
    }

    is ArchiveSearchHostRoute.ArchivedFinishedDetail -> {
      val ownerName = commodoreNames[current.commodoreId] ?: objectiveStrings.blockedCommodoreDeletedTitle
      ArchivedFinishedReadOnlyDetailScreen(
        session = session,
        commodoreId = current.commodoreId,
        objectiveId = current.objectiveId,
        ownerName = ownerName,
        theaterNames = theaterNames,
        sharedState = sharedState,
        controller = controller,
        api = api,
        strings = objectiveStrings,
        reducedMotion = reducedMotion,
        onBack = { coordinator.exitArchivedFinishedDetail(routeId) },
      )
    }
  }
}

@Composable
internal fun CommodoreArchivedFinishedSectionHost(
  session: ConsoleSessionHandle,
  commodoreId: String,
  activeObjectiveIds: Set<String>,
  sharedState: ArchiveSearchSharedState,
  controller: ArchiveSearchStateController,
  api: ArchiveRecordsApi,
  onOpenReadOnly: (commodoreId: String, objectiveId: String, expectedGeneration: Long) -> Boolean,
  strings: ArchiveSearchStrings = ArchiveSearchStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()),
  avatarSlots: ArchiveSearchAvatarSlots = ArchiveSearchAvatarSlots.Default,
  reducedMotionOverride: Boolean? = null,
  modifier: Modifier = Modifier,
) {
  val auth = sharedState.authority
  val aligned = isSessionAuthorityAligned(session, auth, commodoreId)
  val scopeKey = if (aligned) auth?.identity else null
  val sectionGeneration = remember(session.sessionKey, scopeKey, commodoreId) {
    controller.captureGeneration()
  }
  val archiveRevision = (sharedState.archiveState as? ArchiveSnapshotState.Ready)?.revision

  LaunchedEffect(session.sessionKey, scopeKey, commodoreId, activeObjectiveIds, archiveRevision) {
    if (!aligned) return@LaunchedEffect
    val gen = controller.captureGeneration()
    try {
      val items = api.finished(commodoreId, activeObjectiveIds)
      if (!controller.isGenerationCurrent(gen)) return@LaunchedEffect
      if (!isSessionAuthorityAligned(session, controller.state.authority, commodoreId)) return@LaunchedEffect
      controller.applyArchivedFinished(gen, commodoreId, items)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      if (!controller.isGenerationCurrent(gen)) return@LaunchedEffect
      controller.applyArchivedFinishedError(gen, commodoreId, e.message)
    }
  }

  if (!aligned) return

  ArchivedFinishedSection(
    commodoreId = commodoreId,
    finishedState = sharedState.archivedFinishedByCommodore[commodoreId],
    onOpenReadOnly = { owner, id ->
      onOpenReadOnly(owner, id, sectionGeneration)
    },
    strings = strings,
    avatarSlots = avatarSlots,
    reducedMotionOverride = reducedMotionOverride,
    modifier = modifier,
  )
}

@Composable
internal fun ArchivedFinishedReadOnlyDetailScreen(
  session: ConsoleSessionHandle,
  commodoreId: String,
  objectiveId: String,
  ownerName: String,
  theaterNames: Map<String, String>,
  sharedState: ArchiveSearchSharedState,
  controller: ArchiveSearchStateController,
  api: ArchiveRecordsApi,
  strings: ObjectivesStrings,
  reducedMotion: Boolean,
  onBack: () -> Unit,
) {
  val auth = sharedState.authority
  val aligned = isSessionAuthorityAligned(session, auth, commodoreId)
  val authorityKey = if (aligned) auth?.identity else null
  val archiveRevision = (sharedState.archiveState as? ArchiveSnapshotState.Ready)?.revision
  val archiveSignalKey = archiveRevision to sharedState.locallyRestoredIds
  var reloadTick by remember(session.sessionKey, authorityKey, commodoreId, objectiveId) { mutableIntStateOf(0) }
  var resolution by remember(session.sessionKey, authorityKey, commodoreId, objectiveId, archiveSignalKey) {
    mutableStateOf<ObjectiveDetailResolution>(
      if (!aligned) {
        ObjectiveDetailResolution.Blocked(mapBlockReason(session, auth, commodoreId))
      } else {
        ObjectiveDetailResolution.Loading
      },
    )
  }

  LaunchedEffect(session.sessionKey, authorityKey, commodoreId, objectiveId, archiveSignalKey, reloadTick) {
    val currentAuth = controller.state.authority
    if (!isSessionAuthorityAligned(session, currentAuth, commodoreId)) {
      resolution = ObjectiveDetailResolution.Blocked(mapBlockReason(session, currentAuth, commodoreId))
      return@LaunchedEffect
    }
    val gen = controller.captureGeneration()
    resolution = ObjectiveDetailResolution.Loading
    try {
      val item = api.readFinishedObjective(commodoreId, objectiveId)
      if (!controller.isGenerationCurrent(gen)) return@LaunchedEffect
      val latestAuth = controller.state.authority
      if (!isSessionAuthorityAligned(session, latestAuth, commodoreId) ||
        item.commodoreId != commodoreId ||
        item.id != objectiveId
      ) {
        resolution = ObjectiveDetailResolution.Blocked(mapBlockReason(session, latestAuth, commodoreId))
        return@LaunchedEffect
      }
      resolution = ObjectiveDetailResolution.Found(item)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      if (!controller.isGenerationCurrent(gen)) return@LaunchedEffect
      val status = (e as? ArchiveHttpFailure)?.status
      resolution = when (status) {
        401 -> ObjectiveDetailResolution.Blocked(ObjectivesBlockReason.UNAUTHORIZED)
        403 -> ObjectiveDetailResolution.Blocked(ObjectivesBlockReason.ACCESS_DENIED)
        404 -> ObjectiveDetailResolution.Missing
        else -> ObjectiveDetailResolution.Error(e)
      }
    }
  }

  val listState: LazyListState = rememberLazyListState()
  BackHandler(onBack = onBack)
  ObjectiveDetailScreen(
    resolution = resolution,
    sessionKey = session.sessionKey,
    commodoreName = ownerName,
    theaterNames = theaterNames,
    strings = strings,
    reducedMotion = reducedMotion,
    listState = listState,
    isRefreshing = resolution is ObjectiveDetailResolution.Loading,
    onBack = onBack,
    onRefresh = { reloadTick += 1 },
    onRetry = { reloadTick += 1 },
    readSession = session,
  )
}

@Composable
private fun NeutralUnavailablePane(
  isLoading: Boolean,
  blockReason: ArchiveBlockReason,
  strings: ArchiveSearchStrings,
  onBack: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = rememberArchiveSearchPalette()
  Box(
    modifier = modifier
      .fillMaxSize()
      .background(palette.canvas)
      .statusBarsPadding(),
    contentAlignment = Alignment.Center,
  ) {
    if (isLoading) {
      CircularProgressIndicator(color = palette.secondaryText)
    } else {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
      ) {
        ArchiveBlockedCard(reason = blockReason, strings = strings, palette = palette)
        OutlinedButton(onClick = onBack) {
          Text(text = strings.backAria, color = palette.primaryText)
        }
      }
    }
  }
}

private fun isSessionAuthorityAligned(
  session: ConsoleSessionHandle,
  auth: ArchiveAuthorityContext?,
  commodoreId: String,
): Boolean {
  if (auth == null) return false
  return session.isValid &&
    session.accessGrade == ConsoleEntry.ACCESS_FULL &&
    session.activeConsoleId == auth.consoleId &&
    session.accountKey == auth.accountKey &&
    auth.canReadSensitiveData &&
    auth.ownsCommodore(commodoreId)
}

private fun resolveVerifiedBoardDetail(
  session: ConsoleSessionHandle,
  sharedState: ArchiveSearchSharedState,
  boardState: ObjectivesBoardUiState,
  selection: ObjectiveSelectionKey,
): ObjectiveDetailResolution {
  val auth = sharedState.authority
  if (!isSessionAuthorityAligned(session, auth, selection.commodoreId) ||
    boardState.sessionKey != session.sessionKey
  ) {
    return ObjectiveDetailResolution.Blocked(mapBlockReason(session, auth, selection.commodoreId))
  }
  return ObjectivesBoardController.resolveDetailFromState(boardState, selection)
}

private fun mapBlockReason(
  session: ConsoleSessionHandle,
  auth: ArchiveAuthorityContext?,
  commodoreId: String,
): ObjectivesBlockReason = when {
  auth == null || !session.isValid -> ObjectivesBlockReason.SESSION_INVALIDATED
  session.accessGrade != ConsoleEntry.ACCESS_FULL || !auth.hasFullAccess -> ObjectivesBlockReason.ACCESS_DENIED
  session.activeConsoleId != auth.consoleId || session.accountKey != auth.accountKey -> ObjectivesBlockReason.SESSION_INVALIDATED
  !auth.isConnected || !auth.isForeground || !auth.hasWindowFocus -> ObjectivesBlockReason.SESSION_INVALIDATED
  !auth.ownsCommodore(commodoreId) -> ObjectivesBlockReason.COMMODORE_DELETED
  else -> ObjectivesBlockReason.SESSION_INVALIDATED
}

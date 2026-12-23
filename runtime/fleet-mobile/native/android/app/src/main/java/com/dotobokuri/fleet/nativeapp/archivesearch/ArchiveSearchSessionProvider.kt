package com.dotobokuri.fleet.nativeapp.archivesearch

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.ArchiveSocketSignal
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveBoardColumn
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBoardController
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBoardUiState
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceDirectoryState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.UUID

/**
 * Minimal session transport & lifecycle port used by [ArchiveSearchSessionProvider].
 * Production callers use [ArchiveSearchSessionBinding.from] backed by [ConsoleSessionHandle].
 */
internal interface ArchiveSearchSessionBinding {
  val activeConsoleId: String
  val accountKey: String
  val sessionKey: String
  val accessGrade: String
  val isValid: Boolean
  val isEventHubReady: Boolean
  suspend fun archiveRecords(request: ArchiveRecordsRequest): ConsoleJSONResponse
  fun watchArchiveSearch(receive: (ArchiveSocketSignal) -> Unit): () -> Unit
  fun onInvalidate(cancel: () -> Unit): () -> Unit

  companion object {
    fun from(session: ConsoleSessionHandle): ArchiveSearchSessionBinding = object : ArchiveSearchSessionBinding {
      override val activeConsoleId: String get() = session.activeConsoleId
      override val accountKey: String get() = session.accountKey
      override val sessionKey: String get() = session.sessionKey
      override val accessGrade: String get() = session.accessGrade
      override val isValid: Boolean get() = session.isValid
      override val isEventHubReady: Boolean get() = session.conversationEvents?.isReady == true
      override suspend fun archiveRecords(request: ArchiveRecordsRequest): ConsoleJSONResponse =
        session.archiveRecords(request)
      override fun watchArchiveSearch(receive: (ArchiveSocketSignal) -> Unit): () -> Unit =
        session.conversationEvents?.watchArchiveSearch(receive) ?: {}
      override fun onInvalidate(cancel: () -> Unit): () -> Unit =
        session.onInvalidate(cancel)
    }
  }
}

/**
 * Per-login provider owning one [ArchiveSearchStateController], one [ArchiveRecordsApi],
 * and one [ArchiveSearchHomeAssembly] pinned to [session.sessionKey].
 *
 * - Observes ONLY the injected [boardController] (never creates, binds, or stops it).
 * - Never modifies TaskForce or socket lifecycles.
 * - Retains the host's raw entry until host unbinds (`null`) or permanent disposal (`dispose`/401/403/`onInvalidate`);
 *   suspends exposure on transient blocks (board block/mismatch, gap, focus/access loss) and auto-issues a
 *   fresh scoped wrapper on recovery (permanently rejecting earlier wrappers without duplicate emission).
 */
internal class ArchiveSearchSessionProvider internal constructor(
  private val scope: CoroutineScope,
  private val binding: ArchiveSearchSessionBinding,
  private val sessionId: Long,
  private val boardController: ObjectivesBoardController,
  private val taskForceState: StateFlow<TaskForceDirectoryState>? = null,
  private val onOpenTaskForce: ((taskForceId: String, generation: UUID) -> Boolean)? = null,
  private val onReturnToDeparture: (SearchReturnTarget) -> Unit,
  private val onExitDestination: () -> Unit,
  private val onClearReturnTarget: () -> Unit,
  private val onBindEntry: (ArchiveSearchHomeEntry?) -> Unit,
  private val onOpenDrawerMenu: (() -> Unit)? = null,
  private val theatersByCommodore: () -> Map<String, List<SearchableTheater>> = { emptyMap() },
  private val theaterNames: () -> Map<String, String> = { emptyMap() },
  private val mainDispatcher: CoroutineDispatcher = Dispatchers.Main.immediate,
  private val clockMs: () -> Long = { System.currentTimeMillis() },
) {
  constructor(
    scope: CoroutineScope,
    session: ConsoleSessionHandle,
    sessionId: Long,
    boardController: ObjectivesBoardController,
    taskForceState: StateFlow<TaskForceDirectoryState>? = null,
    onOpenTaskForce: ((taskForceId: String, generation: UUID) -> Boolean)? = null,
    onReturnToDeparture: (SearchReturnTarget) -> Unit,
    onExitDestination: () -> Unit,
    onClearReturnTarget: () -> Unit,
    onBindEntry: (ArchiveSearchHomeEntry?) -> Unit,
    onOpenDrawerMenu: (() -> Unit)? = null,
    theatersByCommodore: () -> Map<String, List<SearchableTheater>> = { emptyMap() },
    theaterNames: () -> Map<String, String> = { emptyMap() },
  ) : this(
    scope = scope,
    binding = ArchiveSearchSessionBinding.from(session),
    sessionId = sessionId,
    boardController = boardController,
    taskForceState = taskForceState,
    onOpenTaskForce = onOpenTaskForce,
    onReturnToDeparture = onReturnToDeparture,
    onExitDestination = onExitDestination,
    onClearReturnTarget = onClearReturnTarget,
    onBindEntry = onBindEntry,
    onOpenDrawerMenu = onOpenDrawerMenu,
    theatersByCommodore = theatersByCommodore,
    theaterNames = theaterNames,
  )

  private data class UpdateInputs(
    val commodores: List<CommodoreItem> = emptyList(),
    val rosterVerified: Boolean = false,
    val isReadOnly: Boolean = false,
    val isManagerVisible: Boolean = false,
    val isForeground: Boolean = false,
    val hasWindowFocus: Boolean = false,
  )

  val sessionKey: String
    get() = binding.sessionKey

  private val pinnedIdentity = ArchiveAuthorityContext.Identity(
    consoleId = binding.activeConsoleId,
    accountKey = binding.accountKey,
    loginGeneration = sessionId,
  )

  private var disposed: Boolean = false
  private var hasConnectionGap: Boolean = false
  private var hasReceivedUpdate: Boolean = false
  private var lastInputs: UpdateInputs = UpdateInputs()
  private var lastCommodoreNames: Map<String, String> = emptyMap()

  private var activeRecords = emptyList<SearchableObjectiveConversation>()
  private var latestActiveObjectives by mutableStateOf<List<SearchableObjectiveConversation>>(emptyList())
  private var latestFreshClusters by mutableStateOf<List<SearchableFreshCluster>>(emptyList())
  private var latestActiveObjectiveIdsByCommodore by mutableStateOf<Map<String, Set<String>>>(emptyMap())

  private var rawBoundEntry: ArchiveSearchHomeEntry? = null
  private var nextEntryToken: Long = 1L
  private var activeEntryToken: Long? = null
  private var activeEntryGeneration: Long = -1L
  private var lastDeliveredNull: Boolean = false

  private var snapshotJob: Job? = null
  private var activeRecordsJob: Job? = null
  private var initialLoadTriggeredForGeneration: Long = -1L

  private var boardObserverJob: Job? = null
  private var detachInvalidate: (() -> Unit)? = null
  private var detachSocket: (() -> Unit)? = null

  val api: ArchiveRecordsApi = ArchiveRecordsApi(
    identity = pinnedIdentity,
    context = { if (disposed) null else controller.state.authority },
    refreshObjectives = {
      if (!disposed && isOperational()) {
        boardController.refresh()
        triggerRefreshActiveRecords(controller.captureGeneration())
      }
    },
    refreshSnapshot = { refreshArchiveSnapshotInternal() },
    send = { request -> binding.archiveRecords(request) },
  )

  val controller: ArchiveSearchStateController = ArchiveSearchStateController(
    gateway = api,
    clockMs = clockMs,
  )

  val assembly: ArchiveSearchHomeAssembly = ArchiveSearchHomeAssembly(
    sessionKey = binding.sessionKey,
    controller = controller,
    boardController = boardController,
    taskForceState = taskForceState,
    onOpenTaskForce = onOpenTaskForce,
    api = api,
    activeObjectives = { latestActiveObjectives },
    freshClusters = { latestFreshClusters },
    activeObjectiveIdsByCommodore = { latestActiveObjectiveIdsByCommodore },
    theatersByCommodore = theatersByCommodore,
    theaterNames = theaterNames,
    onReturnToDeparture = onReturnToDeparture,
    onExitDestination = onExitDestination,
    onClearReturnTarget = onClearReturnTarget,
    onRetryArchive = { triggerRefreshAll() },
    onBindEntry = { entry -> handleBindEntry(entry) },
    onOpenDrawerMenu = onOpenDrawerMenu,
  )

  init {
    if (scope.isActive) {
      boardObserverJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
        boardController.state.collect { boardState ->
          if (!disposed) {
            onBoardStateChanged(boardState)
          }
        }
      }
    }

    val invalidateReg = binding.onInvalidate {
      if (scope.isActive) {
        scope.launch(mainDispatcher) { dispose() }
      } else {
        dispose()
      }
    }
    if (disposed) {
      invalidateReg()
    } else {
      detachInvalidate = invalidateReg
    }

    if (!disposed) {
      val socketReg = binding.watchArchiveSearch { signal ->
        handleSocketSignal(signal)
      }
      if (disposed) {
        socketReg()
      } else {
        detachSocket = socketReg
      }
    }
  }

  fun update(
    commodores: List<CommodoreItem>,
    rosterVerified: Boolean,
    isReadOnly: Boolean,
    isManagerVisible: Boolean,
    isForeground: Boolean,
    hasWindowFocus: Boolean,
  ) {
    if (disposed) return
    hasReceivedUpdate = true
    lastInputs = UpdateInputs(
      commodores = commodores,
      rosterVerified = rosterVerified,
      isReadOnly = isReadOnly,
      isManagerVisible = isManagerVisible,
      isForeground = isForeground,
      hasWindowFocus = hasWindowFocus,
    )
    lastCommodoreNames = commodores.associate { it.id to it.name }
    recomputeAuthorityAndSync()
  }

  fun dispose() {
    if (disposed) return
    disposed = true
    detachInvalidate?.invoke()
    detachInvalidate = null
    detachSocket?.invoke()
    detachSocket = null
    boardObserverJob?.cancel()
    boardObserverJob = null
    cancelInFlightFetches()
    clearSensitiveProjections()
    controller.updateAuthority(null)
    val previous = rawBoundEntry
    rawBoundEntry = null
    activeEntryToken = null
    activeEntryGeneration = -1L
    previous?.dismiss()
    deliverNullEntryOnce()
  }

  private fun onBoardStateChanged(boardState: ObjectivesBoardUiState) {
    if (disposed) return
    if (hasReceivedUpdate) {
      recomputeAuthorityAndSync(boardState)
    } else if (isBoardBlockedOrMismatched(boardState)) {
      cancelInFlightFetches()
      clearSensitiveProjections()
      controller.updateAuthority(null)
      suspendBoundEntryExposure()
    }
  }

  private fun recomputeAuthorityAndSync(
    boardState: ObjectivesBoardUiState = boardController.state.value,
  ) {
    if (disposed) return
    val inputs = lastInputs
    val boardBlockedOrMismatched = isBoardBlockedOrMismatched(boardState)
    val hasFullAccess = !inputs.isReadOnly &&
      !inputs.isManagerVisible &&
      !boardBlockedOrMismatched &&
      binding.isValid &&
      binding.accessGrade == ConsoleEntry.ACCESS_FULL
    val isConnected = !hasConnectionGap && binding.isEventHubReady
    val knownIds = if (inputs.rosterVerified) {
      inputs.commodores.mapTo(LinkedHashSet()) { it.id }
    } else {
      emptySet()
    }
    val nextAuth = ArchiveAuthorityContext(
      consoleId = binding.activeConsoleId,
      accountKey = binding.accountKey,
      loginGeneration = sessionId,
      hasFullAccess = hasFullAccess,
      isConnected = isConnected,
      isForeground = inputs.isForeground,
      hasWindowFocus = inputs.hasWindowFocus,
      knownCommodoreIds = knownIds,
    )
    controller.updateAuthority(nextAuth)

    if (!nextAuth.canReadSensitiveData || knownIds.isEmpty() || boardBlockedOrMismatched) {
      cancelInFlightFetches()
      clearSensitiveProjections()
      suspendBoundEntryExposure()
      return
    }

    if (initialLoadTriggeredForGeneration != controller.captureGeneration()) clearSensitiveProjections()
    projectBoardState(boardState)
    publishBoundEntryIfOperational()

    val currentGen = controller.captureGeneration()
    if (initialLoadTriggeredForGeneration != currentGen) {
      initialLoadTriggeredForGeneration = currentGen
      triggerRefreshAll()
    }
  }

  private fun isBoardBlockedOrMismatched(boardState: ObjectivesBoardUiState): Boolean {
    if (boardState is ObjectivesBoardUiState.Blocked) return true
    val boardSession = boardState.sessionKey
    return boardSession != null && boardSession != binding.sessionKey
  }

  private fun isOperational(): Boolean {
    val auth = controller.state.authority ?: return false
    return !disposed &&
      scope.isActive &&
      auth.canReadSensitiveData &&
      auth.knownCommodoreIds.isNotEmpty() &&
      !isBoardBlockedOrMismatched(boardController.state.value)
  }

  private fun clearSensitiveProjections() {
    activeRecords = emptyList()
    latestActiveObjectives = emptyList()
    latestFreshClusters = emptyList()
    latestActiveObjectiveIdsByCommodore = emptyMap()
  }

  private fun projectBoardState(boardState: ObjectivesBoardUiState) {
    val auth = controller.state.authority
    if (disposed ||
      auth == null ||
      !auth.canReadSensitiveData ||
      auth.knownCommodoreIds.isEmpty() ||
      boardState !is ObjectivesBoardUiState.Content ||
      boardState.sessionKey != binding.sessionKey
    ) {
      latestFreshClusters = emptyList()
      latestActiveObjectiveIdsByCommodore = emptyMap()
      return
    }
    // A ready board is already searchable while the separate records request is pending or failed.
    val active = activeRecords.associateByTo(linkedMapOf()) { it.commodoreId to it.objectiveId }
    val aggregate = boardState.aggregate
    val fresh = ArrayList<SearchableFreshCluster>()
    val activeIdsByOwner = LinkedHashMap<String, Set<String>>()
    for ((ownerId, snapshot) in aggregate.byCommodore) {
      if (!auth.ownsCommodore(ownerId)) continue
      val ids = LinkedHashSet<String>(snapshot.objectives.size)
      for (obj in snapshot.objectives) {
        if (obj.commodoreId != ownerId || obj.archived || !obj.recorded) continue
        ids.add(obj.id)
        val face = when (obj.boardColumn) {
          ObjectiveBoardColumn.REVIEW -> ObjectiveSearchFace.REVIEW
          ObjectiveBoardColumn.ACTIVE -> ObjectiveSearchFace.RUNNING
          ObjectiveBoardColumn.DONE -> ObjectiveSearchFace.DONE
          ObjectiveBoardColumn.FRESH -> ObjectiveSearchFace.FRESH
        }
        val key = ownerId to obj.id
        val record = active[key]
        if (obj.boardColumn == ObjectiveBoardColumn.FRESH &&
          !obj.hasSession &&
          !obj.isDone &&
          record == null
        ) {
          fresh.add(
            SearchableFreshCluster(
              commodoreId = obj.commodoreId,
              objectiveId = obj.id,
              title = obj.title,
              ownerDisplayName = lastCommodoreNames[obj.commodoreId],
              hasRootConversation = false,
              hasRow = true,
              isCommodoreRow = false,
              isDone = false,
              avatarObjectiveId = obj.id,
              executionMode = obj.executionMode,
            ),
          )
        } else {
          active[key] = SearchableObjectiveConversation(
            commodoreId = ownerId,
            objectiveId = obj.id,
            title = obj.title,
            ownerDisplayName = lastCommodoreNames[ownerId],
            updatedAt = record?.updatedAt ?: obj.boardUpdatedAt ?: obj.createdAt,
            face = face,
            avatarObjectiveId = obj.id,
            executionMode = obj.executionMode ?: record?.executionMode,
          )
        }
      }
      activeIdsByOwner[ownerId] = ids
    }
    latestActiveObjectives = active.values.toList()
    latestFreshClusters = fresh
    latestActiveObjectiveIdsByCommodore = activeIdsByOwner
  }

  private fun handleSocketSignal(signal: ArchiveSocketSignal) {
    if (disposed || !scope.isActive) return
    when (signal) {
      is ArchiveSocketSignal.ArchiveChanged -> {
        if (!isOperational()) return
        val gen = controller.captureGeneration()
        scope.launch {
          if (!disposed && controller.isGenerationCurrent(gen)) {
            controller.onSocketArchiveChanged(signal.revision, signal.total)
          }
        }
      }
      ArchiveSocketSignal.ClusterChanged -> {
        if (!isOperational()) return
        val gen = controller.captureGeneration()
        triggerRefreshActiveRecords(gen)
        scope.launch {
          if (!disposed && controller.isGenerationCurrent(gen)) {
            controller.onSocketClusterOrReconnect()
          }
        }
      }
      ArchiveSocketSignal.ConnectionGap -> {
        hasConnectionGap = true
        recomputeAuthorityAndSync()
      }
      ArchiveSocketSignal.Reconnected -> {
        hasConnectionGap = false
        val genBefore = initialLoadTriggeredForGeneration
        recomputeAuthorityAndSync()
        val genNow = controller.captureGeneration()
        if (isOperational() && initialLoadTriggeredForGeneration == genBefore && genNow == genBefore) {
          triggerRefreshAll()
        }
      }
    }
  }

  private fun triggerRefreshAll() {
    if (!isOperational()) return
    val gen = controller.captureGeneration()
    triggerRefreshActiveRecords(gen)
    snapshotJob?.cancel()
    snapshotJob = scope.launch {
      refreshArchiveSnapshotInternal(expectedGeneration = gen)
    }
  }

  private fun triggerRefreshActiveRecords(gen: Long) {
    if (!scope.isActive) return
    activeRecordsJob?.cancel()
    activeRecordsJob = scope.launch {
      try {
        val records = api.activeRecords()
        if (disposed || !controller.isGenerationCurrent(gen)) return@launch
        val auth = controller.state.authority ?: return@launch
        activeRecords = records
          .filter { auth.ownsCommodore(it.commodoreId) }
          .map { record ->
            record.copy(ownerDisplayName = lastCommodoreNames[record.commodoreId] ?: record.ownerDisplayName)
          }
        latestActiveObjectives = activeRecords
        projectBoardState(boardController.state.value)
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        if (disposed || !controller.isGenerationCurrent(gen)) return@launch
        val status = (e as? ArchiveHttpFailure)?.status
        if (status == 401 || status == 403) {
          // 401/403 permanently retires this provider & cancels all in-flight work.
          dispose()
        }
      }
    }
  }

  private suspend fun refreshArchiveSnapshotInternal(
    expectedGeneration: Long = controller.captureGeneration(),
  ) {
    if (disposed || !controller.isGenerationCurrent(expectedGeneration)) return
    try {
      val ready = api.snapshot()
      if (disposed || !controller.isGenerationCurrent(expectedGeneration)) return
      controller.applyArchiveSnapshot(
        generation = expectedGeneration,
        revision = ready.revision,
        total = ready.total,
        entries = ready.entries.map { entry ->
          val ownerName = lastCommodoreNames[entry.commodoreId] ?: entry.ownerDisplayName
          if (ownerName != entry.ownerDisplayName) entry.copy(ownerDisplayName = ownerName) else entry
        },
      )
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      if (disposed || !controller.isGenerationCurrent(expectedGeneration)) return
      val status = (e as? ArchiveHttpFailure)?.status
      if (status == 401 || status == 403) {
        dispose()
      } else {
        controller.applyArchiveError(
          generation = expectedGeneration,
          message = e.message,
          isAuthFailure = false,
        )
      }
    }
  }

  private fun handleBindEntry(entry: ArchiveSearchHomeEntry?) {
    if (disposed) {
      entry?.dismiss()
      deliverNullEntryOnce()
      return
    }
    if (entry == null) {
      val prev = rawBoundEntry
      rawBoundEntry = null
      activeEntryToken = null
      activeEntryGeneration = -1L
      prev?.dismiss()
      deliverNullEntryOnce()
      return
    }
    val prev = rawBoundEntry
    if (prev !== entry) {
      prev?.dismiss()
      rawBoundEntry = entry
      activeEntryToken = null
      activeEntryGeneration = -1L
    }
    if (!isOperational()) {
      suspendBoundEntryExposure()
      return
    }
    publishBoundEntryIfOperational()
  }

  private fun publishBoundEntryIfOperational() {
    val entry = rawBoundEntry ?: return
    if (!isOperational()) return
    val currentGen = controller.captureGeneration()
    if (activeEntryToken != null && activeEntryGeneration == currentGen) return
    val token = nextEntryToken++
    activeEntryToken = token
    activeEntryGeneration = currentGen
    lastDeliveredNull = false
    val scoped = object : ArchiveSearchHomeEntry {
      private fun isLive(): Boolean =
        isOperational() &&
          activeEntryToken == token &&
          rawBoundEntry === entry &&
          controller.isGenerationCurrent(currentGen)

      override fun openUnifiedSearch(returnTarget: SearchReturnTarget) {
        if (isLive()) entry.openUnifiedSearch(returnTarget)
      }

      override fun openArchive(returnTarget: SearchReturnTarget) {
        if (isLive()) entry.openArchive(returnTarget)
      }

      override fun openArchiveSearch(archiveReturnTarget: SearchReturnTarget) {
        if (isLive()) entry.openArchiveSearch(archiveReturnTarget)
      }

      override fun openArchivedFinishedSection(commodoreId: String, returnTarget: SearchReturnTarget) {
        if (isLive()) entry.openArchivedFinishedSection(commodoreId, returnTarget)
      }

      override fun dismiss() {
        if (isLive()) entry.dismiss()
      }
    }
    onBindEntry(scoped)
  }

  /** Suspends exposure on transient blocks while retaining [rawBoundEntry] for automatic recovery. */
  private fun suspendBoundEntryExposure() {
    activeEntryToken = null
    activeEntryGeneration = -1L
    rawBoundEntry?.dismiss()
    deliverNullEntryOnce()
  }

  private fun deliverNullEntryOnce() {
    if (!lastDeliveredNull) {
      lastDeliveredNull = true
      onBindEntry(null)
    }
  }

  private fun cancelInFlightFetches() {
    snapshotJob?.cancel()
    snapshotJob = null
    activeRecordsJob?.cancel()
    activeRecordsJob = null
  }
}

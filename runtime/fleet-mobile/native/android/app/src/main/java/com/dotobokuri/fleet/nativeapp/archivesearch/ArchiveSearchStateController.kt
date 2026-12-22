package com.dotobokuri.fleet.nativeapp.archivesearch

/**
 * Shared coordinator for Archive, Unified Search, Archive Search, Archived Finished, and More badge.
 *
 * Enforces:
 * - Single shared restore lock across all 3 screens and pre-flight snapshot/owner/root validation.
 * - Strict authority, foreground/focus, connection, and roster-shrink generation invalidation.
 * - Monotonic archive snapshot revisions without permanently hiding re-archived IDs.
 * - Separate standalone (`restorable=true`, no receipt) vs root-record archive (8s strict `<8000ms` receipt).
 * - Per-screen single selection lock (blocks rapid taps across same or different targets).
 */
class ArchiveSearchStateController(
  private val gateway: ArchiveOperationGateway,
  private val clockMs: () -> Long = { System.currentTimeMillis() },
) {
  private var _state: ArchiveSearchSharedState = ArchiveSearchSharedState(authority = null)
  val state: ArchiveSearchSharedState
    get() = _state

  private val listeners = LinkedHashSet<(ArchiveSearchSharedState) -> Unit>()

  private var authorityGeneration: Long = 0L
  private var nextToastId: Long = 1L
  private var lastRevision: Long = -1L
  private var nextVisitId: Long = 1L
  private var activeVisit: ArchiveSearchVisitToken? = null
  private var selectionLocked: Boolean = false

  fun addListener(listener: (ArchiveSearchSharedState) -> Unit): () -> Unit {
    listeners.add(listener)
    listener(_state)
    return { listeners.remove(listener) }
  }

  private fun updateState(transform: (ArchiveSearchSharedState) -> ArchiveSearchSharedState) {
    val next = transform(_state)
    if (next != _state) {
      _state = next
      for (listener in listeners.toList()) {
        listener(next)
      }
    }
  }

  fun updateAuthority(next: ArchiveAuthorityContext?) {
    val prev = _state.authority
    val identityChanged = prev?.identity != next?.identity
    val rosterShrank = prev != null && next != null &&
      (prev.knownCommodoreIds - next.knownCommodoreIds).isNotEmpty()
    val cannotRead = next == null || !next.canReadSensitiveData

    if (identityChanged || rosterShrank || cannotRead) {
      authorityGeneration += 1L
      selectionLocked = false
      activeVisit = null
      lastRevision = -1L
      val nextArchiveState = if (next != null && next.canReadSensitiveData) {
        ArchiveSnapshotState.Loading
      } else {
        ArchiveSnapshotState.Blocked(blockReasonFor(next))
      }
      updateState {
        ArchiveSearchSharedState(
          authority = next,
          archiveState = nextArchiveState,
          archivedFinishedByCommodore = emptyMap(),
          restoringTargetId = null,
          locallyRestoredIds = emptySet(),
          archivingKeys = emptySet(),
          activeUndoReceipt = null,
          latestToast = null,
          archiveBadgeCount = 0,
        )
      }
      return
    }

    val validReceipt = _state.activeUndoReceipt?.takeIf { receipt ->
      receipt.authorityIdentity == next.identity &&
        next.ownsCommodore(receipt.commodoreId) &&
        receipt.isValidAt(clockMs())
    }
    updateState { current ->
      val nextArchiveState = if (current.archiveState is ArchiveSnapshotState.Blocked) {
        ArchiveSnapshotState.Loading
      } else {
        current.archiveState
      }
      val nextBadge = if (nextArchiveState is ArchiveSnapshotState.Ready) {
        ArchiveSearchEngine.computeArchiveBadgeCount(
          archiveState = nextArchiveState,
          locallyRestoredIds = current.locallyRestoredIds,
          canShowArchived = next.canReadSensitiveData,
        )
      } else {
        current.archiveBadgeCount
      }
      current.copy(
        authority = next,
        archiveState = nextArchiveState,
        activeUndoReceipt = validReceipt,
        archiveBadgeCount = nextBadge,
      )
    }
  }

  fun captureGeneration(): Long = authorityGeneration

  fun isGenerationCurrent(generation: Long): Boolean {
    if (generation != authorityGeneration) return false
    return _state.authority?.canReadSensitiveData == true
  }

  fun applyArchiveSnapshot(
    generation: Long,
    revision: Long,
    total: Int,
    entries: List<ArchivedRecordItem>,
  ): Boolean {
    if (!isGenerationCurrent(generation)) return false
    if (revision < lastRevision) return false
    val auth = _state.authority ?: return false
    val filteredEntries = entries.filter { auth.ownsCommodore(it.commodoreId) }
    val sorted = ArchiveSearchEngine.sortArchiveEntries(filteredEntries)
    val isNewerRevision = revision > lastRevision
    val nextLocallyRestored = if (isNewerRevision) {
      emptySet()
    } else {
      val snapshotIds = sorted.flatMap { listOf(it.targetId, it.rootObjectiveId) }.toSet()
      _state.locallyRestoredIds.filterTo(LinkedHashSet()) { it in snapshotIds }
    }
    lastRevision = revision
    val nextArchiveState = ArchiveSnapshotState.Ready(
      revision = revision,
      total = maxOf(total, sorted.size),
      entries = sorted,
      isRefreshing = false,
    )
    updateState { current ->
      current.copy(
        archiveState = nextArchiveState,
        locallyRestoredIds = nextLocallyRestored,
        restoredRows = current.restoredRows.filterNot { restored ->
          sorted.any { it.targetId == restored.targetId && it.targetId !in nextLocallyRestored }
        },
        archiveBadgeCount = ArchiveSearchEngine.computeArchiveBadgeCount(
          archiveState = nextArchiveState,
          locallyRestoredIds = nextLocallyRestored,
          canShowArchived = auth.canReadSensitiveData,
        ),
      )
    }
    return true
  }

  fun applyArchiveError(
    generation: Long,
    message: String?,
    isAuthFailure: Boolean = false,
  ): Boolean {
    if (!isGenerationCurrent(generation)) return false
    if (isAuthFailure) {
      updateAuthority(null)
      return true
    }
    // A transient read failure does not invalidate the last authorized count.
    updateState { it.copy(archiveState = ArchiveSnapshotState.Error(message = message)) }
    return true
  }

  fun applyArchivedFinished(
    generation: Long,
    commodoreId: String,
    items: List<ArchivedFinishedItem>,
  ): Boolean {
    if (!isGenerationCurrent(generation)) return false
    val auth = _state.authority ?: return false
    if (!auth.ownsCommodore(commodoreId)) return false
    val ownItems = items
      .filter { it.commodoreId == commodoreId }
      .sortedWith(compareByDescending<ArchivedFinishedItem> { it.completedAt }.thenBy { it.objectiveId })
    updateState { current ->
      current.copy(
        archivedFinishedByCommodore = current.archivedFinishedByCommodore +
          (commodoreId to ArchivedFinishedState.Ready(ownItems)),
      )
    }
    return true
  }

  fun applyArchivedFinishedError(
    generation: Long,
    commodoreId: String,
    message: String?,
  ): Boolean {
    if (!isGenerationCurrent(generation)) return false
    val auth = _state.authority ?: return false
    if (!auth.ownsCommodore(commodoreId)) return false
    updateState { current ->
      current.copy(
        archivedFinishedByCommodore = current.archivedFinishedByCommodore +
          (commodoreId to ArchivedFinishedState.Error(message)),
      )
    }
    return true
  }

  suspend fun onSocketArchiveChanged(revision: Long, total: Int) {
    val auth = _state.authority ?: return
    if (!auth.canReadSensitiveData || revision <= lastRevision || total < 0) return
    val gen = authorityGeneration
    lastRevision = revision
    // An event gives a count, not the rows. Never relabel old restore targets as the new revision.
    updateState { current ->
      current.copy(
        archiveState = ArchiveSnapshotState.Loading,
        archivedFinishedByCommodore = emptyMap(),
        locallyRestoredIds = emptySet(),
        archiveBadgeCount = total,
      )
    }
    if (isGenerationCurrent(gen)) {
      gateway.refreshArchiveSnapshot()
    }
  }

  suspend fun onSocketClusterOrReconnect() {
    val gen = authorityGeneration
    if (isGenerationCurrent(gen)) {
      gateway.refreshArchiveSnapshot()
    }
  }

  suspend fun restoreEntry(entry: ArchivedRecordItem): Boolean = restore(listOf(entry), null)

  suspend fun restoreBatch(entries: List<ArchivedRecordItem>, revision: Long): Boolean =
    restore(entries, revision)

  private suspend fun restore(entries: List<ArchivedRecordItem>, revision: Long?): Boolean {
    val auth = _state.authority ?: return false
    if (!auth.canMutate || _state.isRestoreBusy || entries.isEmpty()) return false
    val ready = _state.archiveState as? ArchiveSnapshotState.Ready ?: return false
    if (revision != null && (revision != ready.revision || revision != lastRevision)) return false
    val byTarget = ready.entries.associateBy { it.targetId }
    val ids = entries.mapTo(mutableSetOf()) { it.targetId }
    if (ids.size != entries.size || entries.any {
        !auth.ownsCommodore(it.commodoreId) || byTarget[it.targetId] != it ||
          it.targetId in _state.locallyRestoredIds || it.rootObjectiveId in _state.locallyRestoredIds
      }) return false

    val live = entries.first()
    val gen = authorityGeneration
    val visit = activeVisit
    updateState { it.copy(restoringTargetId = live.targetId) }
    return try {
      val result = if (revision != null) {
        gateway.restoreBatch(entries, revision)
      } else {
        gateway.restoreEnsureActive(live.commodoreId, live.targetId, live.rootObjectiveId).map { op ->
          ids.addAll(op.restoredIds)
          ids.add(op.rootObjectiveId)
          ids.add(op.targetId)
          Unit
        }
      }
      if (!isGenerationCurrent(gen) || _state.authority?.canMutate != true) return false
      if (result.isFailure) {
        updateState { it.copy(latestToast = nextToast(ArchiveToastKind.RESTORE_FAILED)) }
        if ((result.exceptionOrNull() as? ArchiveHttpFailure)?.status == 409) gateway.refreshArchiveSnapshot()
        return false
      }

      val current = _state.archiveState as? ArchiveSnapshotState.Ready
      // A newer socket snapshot can already contain a re-archive. Never mask it.
      val hidden = if (current != null && current.revision > ready.revision) _state.locallyRestoredIds
        else _state.locallyRestoredIds + ids
      val keepRow = entries.size == 1 && visit != null && isVisitActive(visit) &&
        (live.targetId in hidden || current?.entries?.none { it.targetId == live.targetId } == true)
      updateState { state ->
        state.copy(
          locallyRestoredIds = hidden,
          restoredRows = if (keepRow) state.restoredRows + live else state.restoredRows,
          activeUndoReceipt = state.activeUndoReceipt?.takeUnless { it.targetId in ids },
          latestToast = nextToast(ArchiveToastKind.RESTORED),
          archiveBadgeCount = if (current == null) state.archiveBadgeCount else
            ArchiveSearchEngine.computeArchiveBadgeCount(current, hidden, true),
        )
      }
      runCatching { gateway.refreshGeneralObjectives() }
      if (isGenerationCurrent(gen)) runCatching { gateway.refreshArchiveSnapshot() }
      true
    } finally {
      if (gen == authorityGeneration) updateState { it.copy(restoringTargetId = null) }
    }
  }

  suspend fun archiveStandaloneObjective(
    commodoreId: String,
    objectiveId: String,
    title: String,
  ): Boolean {
    val auth = _state.authority ?: return false
    if (!auth.canMutate || !auth.ownsCommodore(commodoreId)) return false
    val gen = authorityGeneration

    val key = auth.consoleId to objectiveId
    if (key in _state.archivingKeys) return false
    updateState { it.copy(archivingKeys = it.archivingKeys + key) }
    try {
      val result = gateway.archiveStandaloneObjective(commodoreId, objectiveId)
      if (!isGenerationCurrent(gen)) return false
      val currentAuth = _state.authority ?: return false
      if (!currentAuth.ownsCommodore(commodoreId)) return false

      return if (result.isSuccess) {
        val toast = nextToast(ArchiveToastKind.ARCHIVED_STANDALONE, title = title)
        updateState { current ->
          current.copy(
            locallyRestoredIds = current.locallyRestoredIds - objectiveId,
            latestToast = toast,
          )
        }
        runCatching { gateway.refreshGeneralObjectives() }
        if (isGenerationCurrent(gen)) {
          runCatching { gateway.refreshArchiveSnapshot() }
        }
        true
      } else {
        val toast = nextToast(ArchiveToastKind.ARCHIVE_FAILED, title = title)
        updateState { it.copy(latestToast = toast) }
        false
      }
    } finally {
      if (gen == authorityGeneration) updateState { it.copy(archivingKeys = it.archivingKeys - key) }
    }
  }

  suspend fun archiveRootRecord(
    commodoreId: String,
    targetId: String,
    title: String,
  ): ArchiveUndoReceipt? {
    val auth = _state.authority ?: return null
    if (!auth.canMutate || !auth.ownsCommodore(commodoreId)) return null

    val dedupeKey = auth.consoleId to targetId
    if (dedupeKey in _state.archivingKeys) return null

    val gen = authorityGeneration
    updateState { it.copy(archivingKeys = it.archivingKeys + dedupeKey) }

    return try {
      val result = gateway.archiveRootRecord(commodoreId, targetId)
      if (!isGenerationCurrent(gen)) return null
      val currentAuth = _state.authority ?: return null
      if (!currentAuth.ownsCommodore(commodoreId)) return null

      if (result.isSuccess) {
        val op = result.getOrThrow()
        val now = clockMs()
        val receipt = ArchiveUndoReceipt(
          authorityIdentity = currentAuth.identity,
          commodoreId = commodoreId,
          targetId = op.targetId,
          archiveId = op.archiveId,
          title = title,
          issuedAtMs = now,
        )
        val toast = nextToast(
          kind = ArchiveToastKind.ARCHIVED_WITH_UNDO,
          title = title,
          receipt = receipt,
        )
        updateState { current ->
          current.copy(
            locallyRestoredIds = current.locallyRestoredIds - targetId - op.targetId,
            activeUndoReceipt = receipt,
            latestToast = toast,
          )
        }
        runCatching { gateway.refreshGeneralObjectives() }
        if (isGenerationCurrent(gen)) {
          runCatching { gateway.refreshArchiveSnapshot() }
        }
        receipt
      } else {
        val toast = nextToast(ArchiveToastKind.ARCHIVE_FAILED, title = title)
        updateState { it.copy(latestToast = toast) }
        null
      }
    } finally {
      if (gen == authorityGeneration) {
        updateState { it.copy(archivingKeys = it.archivingKeys - dedupeKey) }
      }
    }
  }

  suspend fun undoArchive(receipt: ArchiveUndoReceipt): Boolean {
    val auth = _state.authority ?: return false
    if (!auth.canMutate || !auth.ownsCommodore(receipt.commodoreId)) return false
    val active = _state.activeUndoReceipt ?: return false

    if (active.authorityIdentity != auth.identity ||
      receipt.authorityIdentity != auth.identity ||
      active.commodoreId != receipt.commodoreId ||
      active.targetId != receipt.targetId ||
      active.archiveId != receipt.archiveId
    ) {
      return false
    }

    val now = clockMs()
    if (!active.isValidAt(now) || !receipt.isValidAt(now)) {
      updateState { it.copy(activeUndoReceipt = null) }
      return false
    }

    val gen = authorityGeneration
    updateState { it.copy(activeUndoReceipt = null) }

    val result = gateway.undoRootArchive(
      commodoreId = receipt.commodoreId,
      targetId = receipt.targetId,
      archiveId = receipt.archiveId,
    )
    if (!isGenerationCurrent(gen)) return false
    val currentAuth = _state.authority ?: return false
    if (!currentAuth.ownsCommodore(receipt.commodoreId)) return false

    return if (result.isSuccess) {
      val toast = nextToast(ArchiveToastKind.UNDO_SUCCEEDED, title = receipt.title)
      updateState { it.copy(latestToast = toast) }
      runCatching { gateway.refreshGeneralObjectives() }
      if (isGenerationCurrent(gen)) {
        runCatching { gateway.refreshArchiveSnapshot() }
      }
      true
    } else {
      val toast = nextToast(ArchiveToastKind.UNDO_FAILED, title = receipt.title)
      updateState { it.copy(latestToast = toast) }
      false
    }
  }

  fun expireUndoReceiptIfNeeded() {
    val active = _state.activeUndoReceipt ?: return
    if (active.isExpiredAt(clockMs())) {
      updateState { it.copy(activeUndoReceipt = null) }
    }
  }

  fun dismissToast(toastId: Long) {
    if (_state.latestToast?.id == toastId) {
      updateState { it.copy(latestToast = null) }
    }
  }

  fun resetSelectionGuard() {
    selectionLocked = false
  }

  fun beginVisit(
    surface: ArchiveSearchVisitSurface,
    returnTarget: SearchReturnTarget = SearchReturnTarget.HOME,
  ): ArchiveSearchVisitToken {
    val effectiveTarget = if (surface == ArchiveSearchVisitSurface.ARCHIVE_SEARCH) {
      SearchReturnTarget.ARCHIVE
    } else {
      returnTarget
    }
    val token = ArchiveSearchVisitToken(
      id = nextVisitId++,
      surface = surface,
      generation = authorityGeneration,
      returnTarget = effectiveTarget,
    )
    updateState { it.copy(restoredRows = emptyList()) }
    activeVisit = token.takeIf { isGenerationCurrent(it.generation) }
    selectionLocked = false
    return token
  }

  fun isVisitActive(token: ArchiveSearchVisitToken): Boolean =
    activeVisit === token && isGenerationCurrent(token.generation)

  fun cancelVisit(token: ArchiveSearchVisitToken) {
    if (activeVisit === token) {
      activeVisit = null
      updateState { it.copy(restoredRows = emptyList()) }
    }
  }

  fun closeVisit(
    token: ArchiveSearchVisitToken,
    callbacks: ArchiveSearchNavigationCallbacks,
  ): Boolean {
    if (!isVisitActive(token) || selectionLocked) return false
    cancelVisit(token)
    callbacks.onClose(token.returnTarget)
    return true
  }

  fun bindVisitCallbacks(
    token: ArchiveSearchVisitToken,
    callbacks: ArchiveSearchNavigationCallbacks,
  ): ArchiveSearchNavigationCallbacks = object : ArchiveSearchNavigationCallbacks by callbacks {
    override fun onClose(returnTarget: SearchReturnTarget) {
      closeVisit(token, callbacks)
    }
  }

  fun selectTaskForce(
    taskForceId: String,
    expectedGeneration: Long,
    currentTaskForces: List<SearchableTaskForce>,
    callbacks: ArchiveSearchNavigationCallbacks,
    visitToken: ArchiveSearchVisitToken? = null,
  ): Boolean {
    if (!isGenerationCurrent(expectedGeneration) || selectionLocked) return false
    if (visitToken != null && !isVisitActive(visitToken)) return false
    val liveMatch = currentTaskForces.firstOrNull { it.id == taskForceId } ?: return false
    selectionLocked = true
    activeVisit?.let(::cancelVisit)
    callbacks.onClearReturnTarget()
    callbacks.onOpenTaskForce(liveMatch.id)
    return true
  }

  fun selectDestination(
    destination: ArchiveSearchDestination,
    expectedGeneration: Long,
    currentInput: ArchiveSearchInput,
    callbacks: ArchiveSearchNavigationCallbacks,
    visitToken: ArchiveSearchVisitToken? = null,
  ): Boolean {
    if (!isGenerationCurrent(expectedGeneration) || selectionLocked) return false
    if (visitToken != null && !isVisitActive(visitToken)) return false
    val auth = _state.authority ?: return false

    return when (destination) {
      is ArchiveSearchDestination.TaskForce -> selectTaskForce(
        taskForceId = destination.taskForceId,
        expectedGeneration = expectedGeneration,
        currentTaskForces = currentInput.taskForces,
        callbacks = callbacks,
        visitToken = visitToken,
      )
      is ArchiveSearchDestination.Commodore -> {
        val live = currentInput.commodores.firstOrNull { it.commodoreId == destination.commodoreId }
          ?: return false
        if (!auth.ownsCommodore(live.commodoreId)) return false
        selectionLocked = true
        activeVisit?.let(::cancelVisit)
        callbacks.onClearReturnTarget()
        callbacks.onOpenCommodore(live.commodoreId, live.firstAvailableTheaterId)
        true
      }
      is ArchiveSearchDestination.ObjectiveConversation -> {
        val live = currentInput.activeObjectives.firstOrNull {
          it.commodoreId == destination.commodoreId && it.objectiveId == destination.objectiveId
        } ?: return false
        if (!auth.ownsCommodore(live.commodoreId)) return false
        selectionLocked = true
        activeVisit?.let(::cancelVisit)
        callbacks.onClearReturnTarget()
        callbacks.onOpenObjectiveConversation(live.commodoreId, live.objectiveId)
        true
      }
      is ArchiveSearchDestination.FreshObjective -> {
        val live = currentInput.freshClusters.firstOrNull {
          it.commodoreId == destination.commodoreId &&
            it.objectiveId == destination.objectiveId &&
            it.isEligibleForSearch
        } ?: return false
        if (!auth.ownsCommodore(live.commodoreId)) return false
        selectionLocked = true
        activeVisit?.let(::cancelVisit)
        callbacks.onClearReturnTarget()
        callbacks.onOpenFreshObjective(live.commodoreId, live.objectiveId)
        true
      }
      is ArchiveSearchDestination.ArchivedFinishedDetail -> openArchivedFinishedReadOnly(
        commodoreId = destination.commodoreId,
        objectiveId = destination.objectiveId,
        expectedGeneration = expectedGeneration,
        callbacks = callbacks,
      )
    }
  }

  fun openArchivedFinishedReadOnly(
    commodoreId: String,
    objectiveId: String,
    expectedGeneration: Long,
    callbacks: ArchiveSearchNavigationCallbacks,
  ): Boolean {
    if (!isGenerationCurrent(expectedGeneration)) return false
    val auth = _state.authority ?: return false
    if (!auth.ownsCommodore(commodoreId)) return false
    val finishedState = _state.archivedFinishedByCommodore[commodoreId] as? ArchivedFinishedState.Ready
      ?: return false
    val exists = finishedState.items.any {
      it.commodoreId == commodoreId && it.objectiveId == objectiveId
    }
    if (!exists) return false

    callbacks.onOpenArchivedFinishedReadOnly(commodoreId, objectiveId)
    return true
  }

  private fun blockReasonFor(auth: ArchiveAuthorityContext?): ArchiveBlockReason = when {
    auth == null -> ArchiveBlockReason.SESSION_INVALIDATED
    !auth.hasFullAccess -> ArchiveBlockReason.MONITORING_OR_NO_FULL_ACCESS
    !auth.isConnected -> ArchiveBlockReason.DISCONNECTED
    !auth.isForeground || !auth.hasWindowFocus -> ArchiveBlockReason.INACTIVE_WINDOW
    else -> ArchiveBlockReason.SESSION_INVALIDATED
  }

  private fun nextToast(
    kind: ArchiveToastKind,
    title: String? = null,
    receipt: ArchiveUndoReceipt? = null,
  ): ArchiveToastEvent {
    val id = nextToastId++
    return ArchiveToastEvent(
      id = id,
      kind = kind,
      title = title,
      receipt = receipt,
    )
  }
}

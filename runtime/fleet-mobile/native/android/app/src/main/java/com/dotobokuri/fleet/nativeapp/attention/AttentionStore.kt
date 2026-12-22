package com.dotobokuri.fleet.nativeapp.attention

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

internal enum class AttentionAccessGrade {
  FULL,
  MONITORING;

  companion object {
    fun fromWire(value: String?): AttentionAccessGrade =
      if (value == "full") FULL else MONITORING
  }
}

internal data class AttentionSession(
  val scope: AttentionScope,
  val accessGrade: AttentionAccessGrade,
)

internal data class AttentionRequestKey(
  val kind: AttentionRequest.Kind,
  val id: String,
)

internal data class AttentionLockKey(
  val consoleId: String,
  val accountKey: String,
  val sessionKey: String,
  val kind: AttentionRequest.Kind,
  val requestId: String,
) {
  companion object {
    fun of(scope: AttentionScope, request: AttentionRequest): AttentionLockKey =
      AttentionLockKey(scope.consoleId, scope.accountKey, scope.sessionKey, request.kind, request.id)
  }
}

internal enum class AttentionTerminalReason {
  APPROVED,
  REJECTED,
  EXPIRED,
  WITHDRAWN,
  UNKNOWN,
}

internal enum class AttentionItemStatus {
  PENDING,
  IN_FLIGHT,
  CONFLICT,
  RECONCILING,
  UNCERTAIN,
}

internal data class AttentionEntry(
  val selection: AttentionSelection,
  val status: AttentionItemStatus,
  val terminalHint: AttentionTerminalReason? = null,
) {
  val request: AttentionRequest get() = selection.request
  val isSubmittable: Boolean get() = status == AttentionItemStatus.PENDING
}

internal data class AttentionTerminalRecord(
  val kind: AttentionRequest.Kind,
  val id: String,
  val ownerId: String,
  val reason: AttentionTerminalReason,
)

internal data class AttentionStoreState(
  val scope: AttentionScope?,
  val accessGrade: AttentionAccessGrade,
  val isSessionValid: Boolean,
  val entries: List<AttentionEntry>,
  val activeRequests: List<AttentionRequest>,
  val terminalRecords: Map<AttentionRequestKey, AttentionTerminalRecord>,
  val hasConflict: Boolean,
  val approvalsReady: Boolean = false,
) {
  fun selectionFor(kind: AttentionRequest.Kind, id: String): AttentionSelection? =
    entries.firstOrNull { it.request.kind == kind && it.request.id == id }?.selection

  fun canSubmit(selection: AttentionSelection, decision: AttentionDecision, now: Long): Boolean {
    if (!isSessionValid || accessGrade != AttentionAccessGrade.FULL || scope != selection.scope) {
      return false
    }
    val entry = entries.firstOrNull {
      it.request.kind == selection.request.kind && it.request.id == selection.request.id
    } ?: return false
    return entry.isSubmittable &&
      entry.selection == selection &&
      selection.request.accepts(decision, now)
  }
}

internal sealed interface AttentionRespondResult {
  data class Resolved(val reason: AttentionTerminalReason) : AttentionRespondResult
  data object Forbidden : AttentionRespondResult
  data object Unauthorized : AttentionRespondResult
  data class ConflictOrMissing(
    val statusCode: Int,
    val reason: AttentionTerminalReason? = null,
  ) : AttentionRespondResult
  data class Uncertain(val message: String? = null) : AttentionRespondResult
}

internal sealed interface AttentionFetchResult {
  data class Success(
    val requests: List<AttentionRequest>,
    val rawJson: String? = null,
  ) : AttentionFetchResult
  data object Forbidden : AttentionFetchResult
  data object Unauthorized : AttentionFetchResult
  data class Failure(val message: String? = null) : AttentionFetchResult
}

internal interface AttentionTransport {
  suspend fun respond(selection: AttentionSelection, decision: AttentionDecision): AttentionRespondResult
  suspend fun fetchApprovals(scope: AttentionScope): AttentionFetchResult
  suspend fun fetchOwnerQuestions(scope: AttentionScope, ownerId: String): AttentionFetchResult
}

internal sealed interface AttentionHubEvent {
  data class ApprovalSnapshot(val requests: List<AttentionRequest>, val version: Long? = null) : AttentionHubEvent
  data class UsageSnapshot(val requests: List<AttentionRequest>, val version: Long? = null) : AttentionHubEvent
  data class OwnerQuestions(
    val ownerId: String,
    val requests: List<AttentionRequest>,
    val version: Long? = null,
  ) : AttentionHubEvent
  data class TerminalNotice(
    val kind: AttentionRequest.Kind,
    val id: String,
    val ownerId: String? = null,
    val reason: AttentionTerminalReason,
    val version: Long? = null,
  ) : AttentionHubEvent
  data object Reconnected : AttentionHubEvent
}

internal enum class AttentionRejectReason {
  SESSION_INVALID,
  PERMISSION_DENIED,
  ALREADY_IN_FLIGHT,
  ALREADY_RESOLVED,
  NOT_PENDING,
  STALE_SELECTION,
  CONFLICT_OR_RECONCILING,
  UNCERTAIN,
  EXPIRED,
  INVALID_DECISION,
}

internal sealed interface AttentionSubmitOutcome {
  data class Resolved(val reason: AttentionTerminalReason) : AttentionSubmitOutcome
  data class Rejected(val reason: AttentionRejectReason) : AttentionSubmitOutcome
  data object Forbidden : AttentionSubmitOutcome
  data object Unauthorized : AttentionSubmitOutcome
  data class Reconciling(val statusCode: Int, val reason: AttentionTerminalReason? = null) : AttentionSubmitOutcome
  data object Uncertain : AttentionSubmitOutcome
}

internal sealed interface AttentionReconcileAction {
  data class FetchApprovals(val scope: AttentionScope) : AttentionReconcileAction
  data class FetchOwnerQuestions(val scope: AttentionScope, val ownerId: String) : AttentionReconcileAction
}

/**
 * Session-scoped shared attention ledger and cross-window response lock.
 *
 * Holds decoded approval snapshots, computer-only usage snapshots, per-owner questions,
 * and terminal hints without real network I/O or OS persistence/logging.
 */
internal class AttentionStore(
  initialSession: AttentionSession?,
  private val transport: AttentionTransport,
  private val clock: () -> Long = System::currentTimeMillis,
  private val onUnauthorized: (AttentionScope) -> Unit = {},
  private val onPermissionDowngraded: (AttentionScope) -> Unit = {},
  private val onApprovalsFetchAccepted: (
    scope: AttentionScope,
    rawJson: String?,
    supersededUsage: Boolean,
    epoch: Long,
  ) -> Unit = { _, _, _, _ -> },
  private val onOwnerQuestionsFetchAccepted: (
    scope: AttentionScope,
    ownerId: String,
    rawJson: String?,
  ) -> Unit = { _, _, _ -> },
) {
  private data class TrackedItem(
    var request: AttentionRequest,
    var revision: Long,
    var ledgerEpoch: Long,
    var status: AttentionItemStatus = AttentionItemStatus.PENDING,
    var terminalHint: AttentionTerminalReason? = null,
  )

  private val stateLock = Any()

  private var currentScope: AttentionScope? = initialSession?.scope
  private var accessGrade: AttentionAccessGrade = initialSession?.accessGrade ?: AttentionAccessGrade.MONITORING
  private var isSessionValid: Boolean = initialSession != null

  private var nextEpoch: Long = 0L
  private var nextRevision: Long = 0L

  private var hasApprovalSnapshot: Boolean = false
  private var approvalEpoch: Long = 0L
  private var approvalMutationEpoch: Long = 0L
  private var approvalVersion: Long? = null
  private val approvalSource = LinkedHashMap<AttentionRequestKey, AttentionRequest>()

  private var hasUsageSnapshot: Boolean = false
  private var usageEpoch: Long = 0L
  private var usageSupersededEpoch: Long = 0L
  private var usageVersion: Long? = null
  private val usageSource = LinkedHashMap<AttentionRequestKey, AttentionRequest>()

  private val ownerQuestionEpochs = mutableMapOf<String, Long>()
  private val ownerQuestionVersions = mutableMapOf<String, Long>()
  private val ownerQuestions = LinkedHashMap<String, LinkedHashMap<AttentionRequestKey, AttentionRequest>>()

  private val items = LinkedHashMap<AttentionRequestKey, TrackedItem>()
  private val terminalRecords = LinkedHashMap<AttentionRequestKey, AttentionTerminalRecord>()
  private val inFlightLocks = mutableSetOf<AttentionLockKey>()
  private val resolvedLocks = mutableSetOf<AttentionLockKey>()
  private val ownerRefetchGuards = mutableSetOf<String>()

  private val _state = MutableStateFlow(buildStateLocked())
  val state: StateFlow<AttentionStoreState> = _state.asStateFlow()

  fun replaceSession(session: AttentionSession?) {
    synchronized(stateLock) {
      // A second window attaching to this login must not reset its in-flight or settled keys.
      if (session != null && matchesActiveSessionLocked(session.scope)) {
        updateAccessGrade(session.accessGrade)
        return
      }
      resetLedgerLocked()
      currentScope = session?.scope
      accessGrade = session?.accessGrade ?: AttentionAccessGrade.MONITORING
      isSessionValid = session != null
      publishLocked()
    }
  }

  fun invalidateSession(sessionKey: String? = null) {
    val invalidatedScope = synchronized(stateLock) {
      val scope = currentScope ?: return
      if (sessionKey != null && scope.sessionKey != sessionKey) return
      if (!isSessionValid) return
      resetLedgerLocked()
      isSessionValid = false
      publishLocked()
      scope
    }
    onUnauthorized(invalidatedScope)
  }

  fun updateAccessGrade(grade: AttentionAccessGrade) {
    synchronized(stateLock) {
      if (!isSessionValid || accessGrade == grade) return
      accessGrade = grade
      bumpAllRevisionsLocked()
      publishLocked()
    }
  }

  suspend fun handleEvent(scope: AttentionScope, event: AttentionHubEvent) {
    val actions = when (event) {
      is AttentionHubEvent.ApprovalSnapshot -> applyApprovalSnapshot(scope, event.requests, event.version)
      is AttentionHubEvent.UsageSnapshot -> applyUsageSnapshot(scope, event.requests, event.version)
      is AttentionHubEvent.OwnerQuestions -> applyOwnerQuestions(scope, event.ownerId, event.requests, event.version)
      is AttentionHubEvent.TerminalNotice -> applyTerminalNotice(
        scope = scope,
        kind = event.kind,
        id = event.id,
        ownerId = event.ownerId,
        reason = event.reason,
        version = event.version,
      )
      AttentionHubEvent.Reconnected -> applyReconnected(scope)
    }
    executeFollowUps(actions)
  }

  fun applyApprovalSnapshot(
    scope: AttentionScope,
    requests: List<AttentionRequest>,
    version: Long? = null,
  ): List<AttentionReconcileAction> = synchronized(stateLock) {
    if (!matchesActiveSessionLocked(scope)) return emptyList()
    if (version != null && approvalVersion != null && version < approvalVersion!!) return emptyList()
    val epoch = ++nextEpoch
    hasApprovalSnapshot = true
    approvalEpoch = epoch
    if (version != null) approvalVersion = version
    replaceSourceMap(approvalSource, requests.filter { it.kind != AttentionRequest.Kind.ASK })
    reconcileApprovalsLocked(scope, epoch, authoritativeFetchStartEpoch = null)
  }

  fun applyUsageSnapshot(
    scope: AttentionScope,
    requests: List<AttentionRequest>,
    version: Long? = null,
  ): List<AttentionReconcileAction> = synchronized(stateLock) {
    if (!matchesActiveSessionLocked(scope)) return emptyList()
    if (version != null && usageVersion != null && version < usageVersion!!) return emptyList()
    val epoch = ++nextEpoch
    hasUsageSnapshot = true
    usageEpoch = epoch
    if (version != null) usageVersion = version
    // UsageSnapshot carries computer approvals only; descriptions live exclusively in approvalSource.
    replaceSourceMap(usageSource, requests.filter { it.kind == AttentionRequest.Kind.COMPUTER })
    reconcileApprovalsLocked(scope, epoch, authoritativeFetchStartEpoch = null)
  }

  fun applyOwnerQuestions(
    scope: AttentionScope,
    ownerId: String,
    requests: List<AttentionRequest>,
    version: Long? = null,
  ): List<AttentionReconcileAction> = synchronized(stateLock) {
    if (!matchesActiveSessionLocked(scope) || ownerId.isEmpty()) return emptyList()
    val prevVersion = ownerQuestionVersions[ownerId]
    if (version != null && prevVersion != null && version < prevVersion) return emptyList()
    val epoch = ++nextEpoch
    ownerQuestionEpochs[ownerId] = epoch
    if (version != null) ownerQuestionVersions[ownerId] = version
    applyOwnerQuestionsLocked(scope, ownerId, requests, epoch)
    publishLocked()
    emptyList()
  }

  fun applyTerminalNotice(
    scope: AttentionScope,
    kind: AttentionRequest.Kind,
    id: String,
    ownerId: String? = null,
    reason: AttentionTerminalReason,
    version: Long? = null,
  ): List<AttentionReconcileAction> = synchronized(stateLock) {
    if (!matchesActiveSessionLocked(scope) || id.isEmpty()) return emptyList()
    val key = AttentionRequestKey(kind, id)

    // Terminal notices are not the ledger and must not overwrite a newer pending state.
    if (version != null) {
      val knownVersion = when (kind) {
        AttentionRequest.Kind.ASK -> ownerId?.let { ownerQuestionVersions[it] }
        AttentionRequest.Kind.COMPUTER, AttentionRequest.Kind.DESCRIPTION ->
          listOfNotNull(approvalVersion, usageVersion).maxOrNull()
      }
      if (knownVersion != null && version < knownVersion) return emptyList()
    }

    val existing = items[key]
    val actions = mutableListOf<AttentionReconcileAction>()
    if (existing != null) {
      existing.terminalHint = reason
      if (existing.status != AttentionItemStatus.IN_FLIGHT) {
        existing.status = AttentionItemStatus.RECONCILING
      }
      existing.revision = ++nextRevision
      if (kind == AttentionRequest.Kind.ASK) {
        val targetOwner = ownerId ?: existing.request.ownerId
        if (targetOwner.isNotEmpty()) ownerQuestionEpochs[targetOwner] = ++nextEpoch
        maybeQueueOwnerRefreshLocked(scope, targetOwner, id, existing.ledgerEpoch, actions)
      } else {
        approvalMutationEpoch = ++nextEpoch
        if (accessGrade == AttentionAccessGrade.FULL) {
          actions.add(AttentionReconcileAction.FetchApprovals(scope))
        }
      }
      publishLocked()
    } else {
      val prior = terminalRecords[key]
      val resolvedOwner = ownerId?.takeIf { it.isNotEmpty() } ?: prior?.ownerId.orEmpty()
      if (prior == null || prior.reason == AttentionTerminalReason.UNKNOWN) {
        terminalRecords[key] = AttentionTerminalRecord(kind, id, resolvedOwner, reason)
        publishLocked()
      }
      if (kind == AttentionRequest.Kind.ASK && resolvedOwner.isNotEmpty() && prior == null) {
        ownerQuestionEpochs[resolvedOwner] = ++nextEpoch
        maybeQueueOwnerRefreshLocked(scope, resolvedOwner, id, null, actions)
      } else if (kind != AttentionRequest.Kind.ASK) {
        approvalMutationEpoch = ++nextEpoch
      }
    }
    actions
  }

  fun applyReconnected(scope: AttentionScope): List<AttentionReconcileAction> = synchronized(stateLock) {
    if (!matchesActiveSessionLocked(scope)) return emptyList()
    val actions = mutableListOf<AttentionReconcileAction>()
    invalidateReadsLocked()
    // Invalidate all pre-reconnect selections and block submission until fresh server reconciliation.
    for (item in items.values) {
      item.revision = ++nextRevision
      if (item.status != AttentionItemStatus.IN_FLIGHT) {
        item.status = AttentionItemStatus.RECONCILING
      }
    }
    publishLocked()

    if (accessGrade == AttentionAccessGrade.FULL) {
      actions.add(AttentionReconcileAction.FetchApprovals(scope))
      val owners = linkedSetOf<String>()
      owners.addAll(ownerQuestions.keys)
      items.values.filter { it.request.kind == AttentionRequest.Kind.ASK }.forEach { owners.add(it.request.ownerId) }
      owners.forEach { ownerId ->
        actions.add(AttentionReconcileAction.FetchOwnerQuestions(scope, ownerId))
      }
    }
    actions
  }

  fun snapshotEpochs(scope: AttentionScope): Pair<Long, Long>? = synchronized(stateLock) {
    if (!matchesActiveSessionLocked(scope)) null else approvalEpoch to usageEpoch
  }

  /**
   * Atomically re-applies metadata-redecoded approval/usage snapshots only if no newer
   * snapshot, notice, reconnect, or resolution occurred since the cached snapshot's epoch.
   * Never clears RECONCILING/UNCERTAIN status or revives resolved items.
   */
  fun reapplyMetadata(
    scope: AttentionScope,
    approvals: List<AttentionRequest>?,
    approvalsBaseEpoch: Long?,
    uses: List<AttentionRequest>?,
    usesBaseEpoch: Long?,
  ): Pair<Long, Long>? = synchronized(stateLock) {
    if (!matchesActiveSessionLocked(scope)) return null
    val canApplyApprovals = approvals != null &&
      approvalsBaseEpoch != null &&
      hasApprovalSnapshot &&
      approvalsBaseEpoch == approvalEpoch &&
      approvalMutationEpoch <= approvalsBaseEpoch
    val canApplyUses = uses != null &&
      usesBaseEpoch != null &&
      hasUsageSnapshot &&
      usesBaseEpoch == usageEpoch &&
      usageEpoch > usageSupersededEpoch &&
      approvalMutationEpoch <= usesBaseEpoch
    if (!canApplyApprovals && !canApplyUses) return null

    val epoch = ++nextEpoch
    if (canApplyApprovals) {
      approvalEpoch = epoch
      replaceSourceMap(approvalSource, approvals!!.filter { it.kind != AttentionRequest.Kind.ASK })
    }
    if (canApplyUses) {
      usageEpoch = epoch
      replaceSourceMap(usageSource, uses!!.filter { it.kind == AttentionRequest.Kind.COMPUTER })
    }
    reconcileApprovalsLocked(scope, epoch, authoritativeFetchStartEpoch = null)
    approvalEpoch to usageEpoch
  }

  suspend fun refreshApprovals(expectedScope: AttentionScope? = null): AttentionFetchResult {
    val (scope, startEpoch) = synchronized(stateLock) {
      val active = currentScope
      if (!isSessionValid || active == null || (expectedScope != null && active != expectedScope)) {
        return AttentionFetchResult.Unauthorized
      }
      if (accessGrade != AttentionAccessGrade.FULL) return AttentionFetchResult.Forbidden
      approvalMutationEpoch = ++nextEpoch
      active to nextEpoch
    }

    val result = transport.fetchApprovals(scope)
    var unauthorizedScope: AttentionScope? = null
    var downgradedScope: AttentionScope? = null
    var acceptedMeta: Triple<String?, Boolean, Long>? = null

    synchronized(stateLock) {
      if (!matchesActiveSessionLocked(scope)) return result
      when (result) {
        is AttentionFetchResult.Success -> {
          if (approvalEpoch > startEpoch || usageEpoch > startEpoch || approvalMutationEpoch > startEpoch) {
            return result
          }
          val applyEpoch = ++nextEpoch
          val supersededUsage = hasUsageSnapshot && usageEpoch <= startEpoch
          hasApprovalSnapshot = true
          approvalEpoch = applyEpoch
          replaceSourceMap(approvalSource, result.requests.filter { it.kind != AttentionRequest.Kind.ASK })
          reconcileApprovalsLocked(scope, applyEpoch, authoritativeFetchStartEpoch = startEpoch)
          acceptedMeta = Triple(result.rawJson, supersededUsage, applyEpoch)
        }
        AttentionFetchResult.Forbidden -> downgradedScope = downgradeToMonitoringLocked(scope)
        AttentionFetchResult.Unauthorized -> unauthorizedScope = invalidateLocked(scope)
        is AttentionFetchResult.Failure -> Unit
      }
    }

    acceptedMeta?.let { (raw, superseded, epoch) ->
      onApprovalsFetchAccepted(scope, raw, superseded, epoch)
    }
    downgradedScope?.let(onPermissionDowngraded)
    unauthorizedScope?.let(onUnauthorized)
    return result
  }

  suspend fun refreshOwnerQuestions(
    ownerId: String,
    expectedScope: AttentionScope? = null,
  ): AttentionFetchResult {
    val (scope, startEpoch) = synchronized(stateLock) {
      val active = currentScope
      if (!isSessionValid || active == null || (expectedScope != null && active != expectedScope)) {
        return AttentionFetchResult.Unauthorized
      }
      if (accessGrade != AttentionAccessGrade.FULL) return AttentionFetchResult.Forbidden
      if (ownerId.isEmpty()) return AttentionFetchResult.Failure("Missing ownerId")
      ownerQuestionEpochs[ownerId] = ++nextEpoch
      active to nextEpoch
    }

    val result = transport.fetchOwnerQuestions(scope, ownerId)
    var unauthorizedScope: AttentionScope? = null
    var downgradedScope: AttentionScope? = null
    var accepted = false
    var acceptedRaw: String? = null

    synchronized(stateLock) {
      if (!matchesActiveSessionLocked(scope)) return result
      when (result) {
        is AttentionFetchResult.Success -> {
          if ((ownerQuestionEpochs[ownerId] ?: 0L) > startEpoch) return result
          val applyEpoch = ++nextEpoch
          ownerQuestionEpochs[ownerId] = applyEpoch
          applyOwnerQuestionsLocked(scope, ownerId, result.requests, applyEpoch)
          publishLocked()
          accepted = true
          acceptedRaw = result.rawJson
        }
        AttentionFetchResult.Forbidden -> downgradedScope = downgradeToMonitoringLocked(scope)
        AttentionFetchResult.Unauthorized -> unauthorizedScope = invalidateLocked(scope)
        is AttentionFetchResult.Failure -> Unit
      }
    }

    if (accepted) {
      onOwnerQuestionsFetchAccepted(scope, ownerId, acceptedRaw)
    }
    downgradedScope?.let(onPermissionDowngraded)
    unauthorizedScope?.let(onUnauthorized)
    return result
  }

  suspend fun submit(
    selection: AttentionSelection,
    decision: AttentionDecision,
  ): AttentionSubmitOutcome {
    val key = AttentionRequestKey(selection.request.kind, selection.request.id)
    val lockKey = AttentionLockKey.of(selection.scope, selection.request)
    var missingAskFollowUp: AttentionReconcileAction? = null

    val rejection: AttentionRejectReason? = synchronized(stateLock) {
      if (!matchesActiveSessionLocked(selection.scope)) {
        return@synchronized AttentionRejectReason.SESSION_INVALID
      }
      if (accessGrade != AttentionAccessGrade.FULL) {
        return@synchronized AttentionRejectReason.PERMISSION_DENIED
      }
      if (lockKey in inFlightLocks) return@synchronized AttentionRejectReason.ALREADY_IN_FLIGHT
      if (lockKey in resolvedLocks) return@synchronized AttentionRejectReason.ALREADY_RESOLVED

      val tracked = items[key]
      if (tracked == null) {
        if (
          selection.request.kind == AttentionRequest.Kind.ASK &&
          selection.request.ownerId.isNotEmpty() &&
          (terminalRecords[key]?.reason == null || terminalRecords[key]?.reason == AttentionTerminalReason.UNKNOWN)
        ) {
          val actions = mutableListOf<AttentionReconcileAction>()
          maybeQueueOwnerRefreshLocked(selection.scope, selection.request.ownerId, selection.request.id, null, actions)
          missingAskFollowUp = actions.firstOrNull()
        }
        return@synchronized AttentionRejectReason.NOT_PENDING
      }
      when (tracked.status) {
        AttentionItemStatus.UNCERTAIN -> return@synchronized AttentionRejectReason.UNCERTAIN
        AttentionItemStatus.CONFLICT, AttentionItemStatus.RECONCILING ->
          return@synchronized AttentionRejectReason.CONFLICT_OR_RECONCILING
        AttentionItemStatus.IN_FLIGHT -> return@synchronized AttentionRejectReason.ALREADY_IN_FLIGHT
        AttentionItemStatus.PENDING -> Unit
      }
      if (tracked.revision != selection.revision || tracked.request != selection.request) {
        return@synchronized AttentionRejectReason.STALE_SELECTION
      }

      val now = clock()
      val payload = selection.request.payload
      if (payload is AttentionRequest.Payload.Computer && payload.expiresAt <= now) {
        items.remove(key)
        approvalSource.remove(key)
        usageSource.remove(key)
        terminalRecords[key] = AttentionTerminalRecord(
          kind = selection.request.kind,
          id = selection.request.id,
          ownerId = selection.request.ownerId,
          reason = AttentionTerminalReason.EXPIRED,
        )
        publishLocked()
        return@synchronized AttentionRejectReason.EXPIRED
      }
      if (!selection.request.accepts(decision, now)) {
        return@synchronized AttentionRejectReason.INVALID_DECISION
      }

      inFlightLocks.add(lockKey)
      tracked.status = AttentionItemStatus.IN_FLIGHT
      publishLocked()
      null
    }

    if (rejection != null) {
      if (rejection == AttentionRejectReason.EXPIRED) refreshApprovals(selection.scope)
      missingAskFollowUp?.let { executeFollowUps(listOf(it)) }
      return AttentionSubmitOutcome.Rejected(rejection)
    }

    val response = try {
      transport.respond(selection, decision)
    } catch (ce: CancellationException) {
      synchronized(stateLock) {
        if (matchesActiveSessionLocked(selection.scope)) {
          inFlightLocks.remove(lockKey)
          items[key]?.let {
            it.status = AttentionItemStatus.UNCERTAIN
            it.revision = ++nextRevision
          }
          publishLocked()
        }
      }
      throw ce
    } catch (_: Throwable) {
      AttentionRespondResult.Uncertain()
    }

    var unauthorizedScope: AttentionScope? = null
    var downgradedScope: AttentionScope? = null
    val followUps = mutableListOf<AttentionReconcileAction>()

    val outcome: AttentionSubmitOutcome = synchronized(stateLock) {
      if (!matchesActiveSessionLocked(selection.scope)) {
        return@synchronized AttentionSubmitOutcome.Rejected(AttentionRejectReason.SESSION_INVALID)
      }
      inFlightLocks.remove(lockKey)
      fun retire(reason: AttentionTerminalReason) {
        resolvedLocks.add(lockKey)
        items.remove(key)
        approvalSource.remove(key)
        usageSource.remove(key)
        ownerQuestions[selection.request.ownerId]?.remove(key)
        if (selection.request.kind == AttentionRequest.Kind.ASK) {
          ownerQuestionEpochs[selection.request.ownerId] = ++nextEpoch
        } else {
          approvalMutationEpoch = ++nextEpoch
        }
        terminalRecords[key] = AttentionTerminalRecord(
          kind = selection.request.kind,
          id = selection.request.id,
          ownerId = selection.request.ownerId,
          reason = reason,
        )
      }
      when (response) {
        is AttentionRespondResult.Resolved -> {
          retire(response.reason)
          publishLocked()
          AttentionSubmitOutcome.Resolved(response.reason)
        }
        AttentionRespondResult.Forbidden -> {
          items[key]?.let { if (it.status == AttentionItemStatus.IN_FLIGHT) it.status = AttentionItemStatus.PENDING }
          downgradedScope = downgradeToMonitoringLocked(selection.scope)
          AttentionSubmitOutcome.Forbidden
        }
        AttentionRespondResult.Unauthorized -> {
          unauthorizedScope = invalidateLocked(selection.scope)
          AttentionSubmitOutcome.Unauthorized
        }
        is AttentionRespondResult.ConflictOrMissing -> {
          val tracked = items[key]
          if (isTerminalAttentionConflict(selection.request.kind, response.statusCode, response.reason)) {
            // The server retired this request. A failed follow-up read must not resurrect it.
            retire(response.reason ?: AttentionTerminalReason.UNKNOWN)
          } else if (tracked != null) {
            // Recoverable approval conflicts (such as 409 experiment_disabled) keep the request
            // pending so reconciliation restores a fresh revision for declining or retrying.
            tracked.status = AttentionItemStatus.RECONCILING
            if (response.reason != null) tracked.terminalHint = response.reason
            tracked.revision = ++nextRevision
          }
          queueReconcileForRequestLocked(selection.scope, selection.request, tracked?.ledgerEpoch, followUps)
          publishLocked()
          AttentionSubmitOutcome.Reconciling(response.statusCode, response.reason)
        }
        is AttentionRespondResult.Uncertain -> {
          val tracked = items[key]
          if (tracked != null) {
            tracked.status = AttentionItemStatus.UNCERTAIN
            tracked.revision = ++nextRevision
          }
          queueReconcileForRequestLocked(selection.scope, selection.request, tracked?.ledgerEpoch, followUps)
          publishLocked()
          AttentionSubmitOutcome.Uncertain
        }
      }
    }

    downgradedScope?.let(onPermissionDowngraded)
    unauthorizedScope?.let(onUnauthorized)
    executeFollowUps(followUps)
    return outcome
  }

  private suspend fun executeFollowUps(actions: List<AttentionReconcileAction>) {
    for (action in actions) {
      when (action) {
        is AttentionReconcileAction.FetchApprovals -> refreshApprovals(action.scope)
        is AttentionReconcileAction.FetchOwnerQuestions -> refreshOwnerQuestions(action.ownerId, action.scope)
      }
    }
  }

  private fun reconcileApprovalsLocked(
    scope: AttentionScope,
    epoch: Long,
    authoritativeFetchStartEpoch: Long?,
  ): List<AttentionReconcileAction> {
    val now = clock()
    val actions = mutableListOf<AttentionReconcileAction>()

    if (authoritativeFetchStartEpoch != null && hasUsageSnapshot && usageEpoch <= authoritativeFetchStartEpoch) {
      usageSupersededEpoch = usageEpoch
    }

    val compareUsage = hasApprovalSnapshot && hasUsageSnapshot && usageEpoch > usageSupersededEpoch
    val candidateKeys = LinkedHashSet<AttentionRequestKey>()
    candidateKeys.addAll(approvalSource.keys)
    if (usageEpoch > usageSupersededEpoch) {
      candidateKeys.addAll(usageSource.keys)
    }

    val previousApprovalKeys = items.keys.filter { it.kind != AttentionRequest.Kind.ASK }.toSet()
    val nextApprovalKeys = LinkedHashSet<AttentionRequestKey>()
    var needsApprovalReconcile = false

    for (key in candidateKeys) {
      val fromApproval = approvalSource[key]
      val fromUsage = if (key.kind == AttentionRequest.Kind.COMPUTER && usageEpoch > usageSupersededEpoch) {
        usageSource[key]
      } else {
        null
      }
      val chosen = when {
        fromApproval != null && fromUsage != null ->
          if (approvalEpoch >= usageEpoch) fromApproval else fromUsage
        fromApproval != null -> fromApproval
        fromUsage != null -> fromUsage
        else -> continue
      }

      val lockKey = AttentionLockKey.of(scope, chosen)
      if (lockKey in resolvedLocks) {
        approvalSource.remove(key)
        usageSource.remove(key)
        continue
      }

      val hasMismatch = key.kind == AttentionRequest.Kind.COMPUTER && compareUsage && fromApproval != fromUsage
      nextApprovalKeys.add(key)

      val existing = items[key]
      if (existing == null) {
        items[key] = TrackedItem(
          request = chosen,
          revision = ++nextRevision,
          ledgerEpoch = epoch,
          status = if (hasMismatch) AttentionItemStatus.CONFLICT else AttentionItemStatus.PENDING,
        )
        if (hasMismatch) needsApprovalReconcile = true
      } else {
        val changed = existing.request != chosen
        val wasBlocked = existing.status == AttentionItemStatus.CONFLICT ||
          existing.status == AttentionItemStatus.RECONCILING ||
          existing.status == AttentionItemStatus.UNCERTAIN
        existing.request = chosen
        existing.ledgerEpoch = epoch
        if (hasMismatch) {
          needsApprovalReconcile = true
          if (existing.status != AttentionItemStatus.IN_FLIGHT) {
            existing.status = AttentionItemStatus.CONFLICT
          }
          if (changed) existing.revision = ++nextRevision
        } else {
          if (existing.status != AttentionItemStatus.IN_FLIGHT) {
            existing.status = AttentionItemStatus.PENDING
          }
          existing.terminalHint = null
          if (changed || wasBlocked) existing.revision = ++nextRevision
        }
      }
    }

    for (removedKey in previousApprovalKeys - nextApprovalKeys) {
      val removed = items.remove(removedKey) ?: continue
      val removedPayload = removed.request.payload
      val reason = removed.terminalHint ?: when {
        removedPayload is AttentionRequest.Payload.Computer && removedPayload.expiresAt <= now ->
          AttentionTerminalReason.EXPIRED
        else -> AttentionTerminalReason.UNKNOWN
      }
      terminalRecords[removedKey] = AttentionTerminalRecord(
        kind = removed.request.kind,
        id = removed.request.id,
        ownerId = removed.request.ownerId,
        reason = reason,
      )
    }

    if (needsApprovalReconcile && authoritativeFetchStartEpoch == null && accessGrade == AttentionAccessGrade.FULL) {
      actions.add(AttentionReconcileAction.FetchApprovals(scope))
    }

    publishLocked()
    return actions
  }

  private fun applyOwnerQuestionsLocked(
    scope: AttentionScope,
    ownerId: String,
    requests: List<AttentionRequest>,
    epoch: Long,
  ) {
    val filtered = requests.filter { it.kind == AttentionRequest.Kind.ASK && it.ownerId == ownerId }
    val ownerMap = ownerQuestions.getOrPut(ownerId) { LinkedHashMap() }
    val previousKeys = ownerMap.keys.toSet()
    ownerMap.clear()

    val nextKeys = LinkedHashSet<AttentionRequestKey>()
    for (req in filtered) {
      val key = AttentionRequestKey(req.kind, req.id)
      if (AttentionLockKey.of(scope, req) in resolvedLocks) continue
      ownerMap[key] = req
      nextKeys.add(key)

      val existing = items[key]
      if (existing == null) {
        items[key] = TrackedItem(request = req, revision = ++nextRevision, ledgerEpoch = epoch)
      } else {
        val changed = existing.request != req
        val wasBlocked = existing.status == AttentionItemStatus.RECONCILING ||
          existing.status == AttentionItemStatus.UNCERTAIN
        existing.request = req
        existing.ledgerEpoch = epoch
        if (existing.status != AttentionItemStatus.IN_FLIGHT) {
          existing.status = AttentionItemStatus.PENDING
        }
        existing.terminalHint = null
        if (changed || wasBlocked) existing.revision = ++nextRevision
      }
    }

    for (removedKey in previousKeys - nextKeys) {
      val removed = items.remove(removedKey) ?: continue
      val reason = removed.terminalHint ?: AttentionTerminalReason.UNKNOWN
      terminalRecords[removedKey] = AttentionTerminalRecord(
        kind = removed.request.kind,
        id = removed.request.id,
        ownerId = removed.request.ownerId,
        reason = reason,
      )
    }
  }

  private fun queueReconcileForRequestLocked(
    scope: AttentionScope,
    request: AttentionRequest,
    ledgerEpoch: Long?,
    actions: MutableList<AttentionReconcileAction>,
  ) {
    if (accessGrade != AttentionAccessGrade.FULL) return
    if (request.kind == AttentionRequest.Kind.ASK) {
      maybeQueueOwnerRefreshLocked(scope, request.ownerId, request.id, ledgerEpoch, actions)
    } else {
      actions.add(AttentionReconcileAction.FetchApprovals(scope))
    }
  }

  private fun maybeQueueOwnerRefreshLocked(
    scope: AttentionScope,
    ownerId: String,
    askId: String,
    ledgerEpoch: Long?,
    actions: MutableList<AttentionReconcileAction>,
  ) {
    if (accessGrade != AttentionAccessGrade.FULL || ownerId.isEmpty()) return
    val guardKey = "$ownerId:$askId:${ledgerEpoch ?: "missing"}"
    if (ownerRefetchGuards.add(guardKey)) {
      actions.add(AttentionReconcileAction.FetchOwnerQuestions(scope, ownerId))
    }
  }

  private fun matchesActiveSessionLocked(scope: AttentionScope): Boolean =
    isSessionValid && currentScope == scope

  private fun downgradeToMonitoringLocked(scope: AttentionScope): AttentionScope? {
    if (accessGrade == AttentionAccessGrade.MONITORING) {
      publishLocked()
      return null
    }
    accessGrade = AttentionAccessGrade.MONITORING
    bumpAllRevisionsLocked()
    publishLocked()
    return scope
  }

  private fun invalidateLocked(scope: AttentionScope): AttentionScope {
    resetLedgerLocked()
    isSessionValid = false
    publishLocked()
    return scope
  }

  private fun replaceSourceMap(
    target: LinkedHashMap<AttentionRequestKey, AttentionRequest>,
    requests: List<AttentionRequest>,
  ) {
    target.clear()
    for (req in requests) {
      target[AttentionRequestKey(req.kind, req.id)] = req
    }
  }

  private fun invalidateReadsLocked() {
    approvalMutationEpoch = ++nextEpoch
    for (owner in ownerQuestionEpochs.keys) ownerQuestionEpochs[owner] = nextEpoch
  }

  private fun bumpAllRevisionsLocked() {
    invalidateReadsLocked()
    for (item in items.values) {
      item.revision = ++nextRevision
    }
  }

  private fun resetLedgerLocked() {
    hasApprovalSnapshot = false
    approvalEpoch = 0L
    approvalMutationEpoch = 0L
    approvalVersion = null
    approvalSource.clear()

    hasUsageSnapshot = false
    usageEpoch = 0L
    usageSupersededEpoch = 0L
    usageVersion = null
    usageSource.clear()

    ownerQuestionEpochs.clear()
    ownerQuestionVersions.clear()
    ownerQuestions.clear()

    items.clear()
    terminalRecords.clear()
    inFlightLocks.clear()
    resolvedLocks.clear()
    ownerRefetchGuards.clear()
  }

  private fun publishLocked() {
    _state.value = buildStateLocked()
  }

  private fun buildStateLocked(): AttentionStoreState {
    val scope = currentScope
    val entries = if (scope == null || !isSessionValid) {
      emptyList()
    } else {
      items.values.map { item ->
        AttentionEntry(
          selection = AttentionSelection(scope, item.request, item.revision),
          status = item.status,
          terminalHint = item.terminalHint,
        )
      }
    }
    return AttentionStoreState(
      scope = scope,
      accessGrade = accessGrade,
      isSessionValid = isSessionValid,
      entries = entries,
      activeRequests = entries.map { it.request },
      terminalRecords = terminalRecords.toMap(),
      hasConflict = entries.any { it.status == AttentionItemStatus.CONFLICT },
      approvalsReady = isSessionValid && (hasApprovalSnapshot || hasUsageSnapshot),
    )
  }
}

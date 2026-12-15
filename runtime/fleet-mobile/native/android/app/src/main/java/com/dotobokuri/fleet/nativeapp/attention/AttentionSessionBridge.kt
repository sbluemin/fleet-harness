package com.dotobokuri.fleet.nativeapp.attention

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.AttentionHubSignal
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreEventHub
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Semantic [AttentionTransport] backed by an existing [ConsoleSessionHandle].
 * Enforces full-access gating, strictly validates 200 contract bodies (never assuming
 * success on malformed/unexpected 2xx), and returns raw JSON for epoch-gated caching.
 */
internal class ConsoleAttentionTransport(
  private val session: ConsoleSessionHandle,
  private val wireFactory: () -> AttentionWire,
  private val clock: () -> Long = System::currentTimeMillis,
) : AttentionTransport {

  private fun matchesScope(scope: AttentionScope): Boolean =
    session.activeConsoleId == scope.consoleId &&
      session.accountKey == scope.accountKey &&
      session.sessionKey == scope.sessionKey

  override suspend fun fetchApprovals(scope: AttentionScope): AttentionFetchResult {
    if (!session.isValid || !matchesScope(scope)) return AttentionFetchResult.Unauthorized
    if (session.accessGrade != ConsoleEntry.ACCESS_FULL) return AttentionFetchResult.Forbidden
    return try {
      val response = session.post(ConsoleRoute.APPROVALS_LIST, "{}".encodeToByteArray())
      when (response.status) {
        200 -> {
          val body = response.body.decodeToString(throwOnInvalidSequence = true)
          AttentionFetchResult.Success(wireFactory().approvals(body), rawJson = body)
        }
        401 -> AttentionFetchResult.Unauthorized
        403 -> AttentionFetchResult.Forbidden
        else -> AttentionFetchResult.Failure("http_${response.status}")
      }
    } catch (ce: CancellationException) {
      throw ce
    } catch (e: FleetException) {
      mapFetchFleetException(e)
    } catch (_: Throwable) {
      AttentionFetchResult.Failure("transport_error")
    }
  }

  override suspend fun fetchOwnerQuestions(scope: AttentionScope, ownerId: String): AttentionFetchResult {
    if (!session.isValid || !matchesScope(scope)) return AttentionFetchResult.Unauthorized
    if (session.accessGrade != ConsoleEntry.ACCESS_FULL) return AttentionFetchResult.Forbidden
    if (ownerId.isEmpty()) return AttentionFetchResult.Failure("missing_owner")
    return try {
      val payload = JSONObject().put("commodoreId", ownerId).toString().encodeToByteArray()
      val response = session.post(ConsoleRoute.COMMODORE_STATE, payload)
      when (response.status) {
        200 -> {
          val body = response.body.decodeToString(throwOnInvalidSequence = true)
          AttentionFetchResult.Success(AttentionWire.questions(body, ownerId), rawJson = body)
        }
        401 -> AttentionFetchResult.Unauthorized
        403 -> AttentionFetchResult.Forbidden
        else -> AttentionFetchResult.Failure("http_${response.status}")
      }
    } catch (ce: CancellationException) {
      throw ce
    } catch (e: FleetException) {
      mapFetchFleetException(e)
    } catch (_: Throwable) {
      AttentionFetchResult.Failure("transport_error")
    }
  }

  override suspend fun respond(
    selection: AttentionSelection,
    decision: AttentionDecision,
  ): AttentionRespondResult {
    if (!session.isValid || !matchesScope(selection.scope)) return AttentionRespondResult.Unauthorized
    if (session.accessGrade != ConsoleEntry.ACCESS_FULL) return AttentionRespondResult.Forbidden

    val submission = try {
      AttentionWire.submission(selection.request, decision, clock())
    } catch (_: IllegalArgumentException) {
      return AttentionRespondResult.ConflictOrMissing(400, null)
    }

    val route = when (submission) {
      is AttentionWire.Submission.Approval -> ConsoleRoute.APPROVALS_ANSWER
      is AttentionWire.Submission.Question -> ConsoleRoute.COMMODORE_ASK_ANSWER
    }
    val rawBody = when (submission) {
      is AttentionWire.Submission.Approval -> submission.body
      is AttentionWire.Submission.Question -> submission.body
    }

    return try {
      val response = session.post(route, rawBody.encodeToByteArray())
      val body = runCatching { response.body.decodeToString(throwOnInvalidSequence = true) }.getOrDefault("")
      when (response.status) {
        200 -> parseVerifiedAnswer200(submission, selection.request, body)
        401 -> AttentionRespondResult.Unauthorized
        403 -> AttentionRespondResult.Forbidden
        404, 409 -> AttentionRespondResult.ConflictOrMissing(response.status, parseStatusReason(body))
        else -> AttentionRespondResult.Uncertain("http_${response.status}")
      }
    } catch (ce: CancellationException) {
      throw ce
    } catch (e: FleetException) {
      when (e.code) {
        FleetErrorCode.UNAUTHORIZED, FleetErrorCode.SESSION_ENDED -> AttentionRespondResult.Unauthorized
        FleetErrorCode.ACCESS_DENIED -> AttentionRespondResult.Forbidden
        else -> AttentionRespondResult.Uncertain(e.code.name)
      }
    } catch (_: Throwable) {
      AttentionRespondResult.Uncertain("transport_error")
    }
  }

  /**
   * Verifies the exact server 200 contract before declaring a response Resolved:
   * - `/api/v1/approvals/answer` returns `{ request: { id, status } }` with terminal status.
   * - `/api/v1/commodore/ask/answer` returns `{ commodoreId, ask: { id, settled: { outcome } } }`.
   * Any malformed, missing, mismatched, or non-terminal 2xx is treated as Uncertain (reconcile).
   */
  private fun parseVerifiedAnswer200(
    submission: AttentionWire.Submission,
    request: AttentionRequest,
    rawJson: String,
  ): AttentionRespondResult {
    if (rawJson.isBlank()) return AttentionRespondResult.Uncertain("empty_response")
    return try {
      val root = JSONObject(rawJson)
      when (submission) {
        is AttentionWire.Submission.Approval -> {
          val reqObj = root.optJSONObject("request")
            ?: return AttentionRespondResult.Uncertain("missing_request")
          val id = reqObj.opt("id") as? String
          val reason = mapWireStatusToReason(reqObj.opt("status") as? String)
          if (id == request.id && reason != null) {
            AttentionRespondResult.Resolved(reason)
          } else {
            AttentionRespondResult.Uncertain("invalid_approval_response")
          }
        }
        is AttentionWire.Submission.Question -> {
          val commodoreId = root.opt("commodoreId") as? String
          val askObj = root.optJSONObject("ask")
            ?: return AttentionRespondResult.Uncertain("missing_ask")
          val askId = askObj.opt("id") as? String
          val settled = askObj.optJSONObject("settled")
            ?: return AttentionRespondResult.Uncertain("unsettled_ask")
          val outcome = settled.opt("outcome") as? String
          val reason = when (outcome) {
            "answered" -> AttentionTerminalReason.APPROVED
            "withdrawn" -> AttentionTerminalReason.WITHDRAWN
            else -> null
          }
          if (commodoreId == request.ownerId && askId == request.id && reason != null) {
            AttentionRespondResult.Resolved(reason)
          } else {
            AttentionRespondResult.Uncertain("invalid_ask_response")
          }
        }
      }
    } catch (_: Throwable) {
      AttentionRespondResult.Uncertain("invalid_json")
    }
  }

  private fun mapFetchFleetException(error: FleetException): AttentionFetchResult = when (error.code) {
    FleetErrorCode.UNAUTHORIZED, FleetErrorCode.SESSION_ENDED -> AttentionFetchResult.Unauthorized
    FleetErrorCode.ACCESS_DENIED -> AttentionFetchResult.Forbidden
    else -> AttentionFetchResult.Failure(error.code.name)
  }

  private fun parseStatusReason(rawJson: String): AttentionTerminalReason? = try {
    if (rawJson.isBlank()) null
    else {
      val root = JSONObject(rawJson)
      val status = (root.opt("status") as? String)
        ?: (root.optJSONObject("request")?.opt("status") as? String)
      mapWireStatusToReason(status)
    }
  } catch (_: Throwable) {
    null
  }
}

internal fun mapWireStatusToReason(status: String?): AttentionTerminalReason? = when (status) {
  "approved" -> AttentionTerminalReason.APPROVED
  "rejected" -> AttentionTerminalReason.REJECTED
  "expired" -> AttentionTerminalReason.EXPIRED
  "withdrawn" -> AttentionTerminalReason.WITHDRAWN
  else -> null
}

internal fun parseApprovalNotice(
  rawJson: String,
  objectiveOwners: Map<String, String>,
): AttentionHubEvent.TerminalNotice? = try {
  val root = JSONObject(rawJson)
  val id = (root.opt("id") as? String)?.takeIf { it.isNotEmpty() } ?: return null
  val reason = mapWireStatusToReason(root.opt("status") as? String) ?: return null
  val payload = root.optJSONObject("payload")
  val (kind, ownerId) = when (root.opt("type") as? String) {
    "computer.use" -> {
      val objId = payload?.opt("objectiveId") as? String
      AttentionRequest.Kind.COMPUTER to objId?.let { objectiveOwners[it] }
    }
    "commodore.description" -> {
      val targetId = payload?.opt("targetId") as? String
      AttentionRequest.Kind.DESCRIPTION to targetId
    }
    else -> return null
  }
  AttentionHubEvent.TerminalNotice(
    kind = kind,
    id = id,
    ownerId = ownerId?.takeIf { it.isNotEmpty() },
    reason = reason,
  )
} catch (_: Throwable) {
  null
}

private fun extractCommodoreDescription(rawJson: String?): String? = try {
  if (rawJson.isNullOrBlank()) null
  else JSONObject(rawJson).optJSONObject("state")?.optJSONObject("description")?.opt("text") as? String
} catch (_: Throwable) {
  null
}

/**
 * Login-generation-scoped binding connecting one [ConsoleSessionHandle], its single
 * [CommodoreEventHub], and its shared [AttentionStore].
 */
internal class AttentionSessionBinding(
  val session: ConsoleSessionHandle,
  private val hub: CommodoreEventHub? = session.conversationEvents,
  dispatcher: CoroutineDispatcher = Dispatchers.Default,
  clock: () -> Long = System::currentTimeMillis,
) {
  val scope = AttentionScope(
    consoleId = session.activeConsoleId,
    accountKey = session.accountKey,
    sessionKey = session.sessionKey,
  )

  private val objectiveOwners = ConcurrentHashMap<String, String>()
  private val descriptions = ConcurrentHashMap<String, String>()
  private val coroutineScope = CoroutineScope(SupervisorJob() + dispatcher.limitedParallelism(1))
  private val lifecycleLock = Any()
  private var sawGap = false
  private var initialFetched = false
  private var disposed = false
  private var lastApprovalJson: String? = null
  private var lastApprovalEpoch: Long? = null
  private var lastUseJson: String? = null
  private var lastUseEpoch: Long? = null
  private val verifiedRosterOwners = LinkedHashSet<String>()
  private val fetchedRosterOwners = LinkedHashSet<String>()
  @Volatile private var detachInvalidation: (() -> Unit)? = null
  @Volatile private var detachHub: (() -> Unit)? = null

  private val transport = ConsoleAttentionTransport(
    session = session,
    wireFactory = { AttentionWire(objectiveOwners.toMap(), descriptions.toMap()) },
    clock = clock,
  )

  val store = AttentionStore(
    initialSession = AttentionSession(
      scope = scope,
      accessGrade = AttentionAccessGrade.fromWire(session.accessGrade),
    ),
    transport = transport,
    clock = clock,
    onApprovalsFetchAccepted = { acceptedScope, rawJson, supersededUsage, epoch ->
      if (acceptedScope == scope && !disposed) {
        synchronized(lifecycleLock) {
          if (!disposed) {
            if (rawJson != null) {
              lastApprovalJson = rawJson
              lastApprovalEpoch = epoch
            }
            if (supersededUsage) {
              lastUseJson = null
              lastUseEpoch = null
            }
          }
        }
      }
    },
    onOwnerQuestionsFetchAccepted = { acceptedScope, ownerId, rawJson ->
      if (acceptedScope == scope && !disposed) {
        val desc = extractCommodoreDescription(rawJson)
        val changed = if (desc != null) {
          descriptions.put(ownerId, desc) != desc
        } else {
          descriptions.remove(ownerId) != null
        }
        if (changed) {
          scheduleMetadataReapply()
        }
      }
    },
  )

  init {
    detachInvalidation = session.onInvalidate {
      store.invalidateSession(scope.sessionKey)
      dispose()
    }
    if (!disposed && session.accessGrade == ConsoleEntry.ACCESS_FULL && session.isValid) {
      detachHub = hub?.subscribeAttention(::onHubSignal)
    }
  }

  /**
   * Updates the objectiveId -> ownerId map from the verified objective board.
   * No-ops when unchanged (0 duplicate fetches); when changed, atomically re-decodes
   * still-current cached snapshots via [AttentionStore.reapplyMetadata].
   */
  fun updateObjectiveOwners(owners: Map<String, String>) {
    if (disposed || !session.isValid) return
    val sanitized = LinkedHashMap<String, String>(owners.size)
    for ((objId, ownerId) in owners) {
      if (objId.isNotBlank() && ownerId.isNotBlank()) {
        sanitized[objId] = ownerId
      }
    }
    val changed = synchronized(lifecycleLock) {
      if (disposed || sanitized == objectiveOwners) {
        false
      } else {
        objectiveOwners.clear()
        objectiveOwners.putAll(sanitized)
        true
      }
    }
    if (changed) scheduleMetadataReapply()
  }

  /**
   * Reconciles per-owner questions and standing descriptions for verified roster owners
   * on a full-access session. Never fetches in monitoring mode or duplicates unchanged owners.
   */
  fun syncVerifiedRosterOwners(ownerIds: List<String>) {
    if (disposed || !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) return
    val normalized = ownerIds.filter { it.isNotBlank() }.toCollection(LinkedHashSet())
    val (toFetch, toRemove) = synchronized(lifecycleLock) {
      if (disposed) return
      val removed = verifiedRosterOwners.filter { it !in normalized }
      verifiedRosterOwners.clear()
      verifiedRosterOwners.addAll(normalized)
      fetchedRosterOwners.removeAll(removed.toSet())
      val added = normalized.filter { it !in fetchedRosterOwners }
      fetchedRosterOwners.addAll(added)
      added to removed
    }
    for (removedOwner in toRemove) {
      descriptions.remove(removedOwner)
      store.applyOwnerQuestions(scope, removedOwner, emptyList())
    }
    if (toFetch.isNotEmpty()) {
      coroutineScope.launch {
        for (ownerId in toFetch) {
          if (disposed || !session.isValid) break
          store.refreshOwnerQuestions(ownerId, scope)
        }
      }
    }
  }

  private fun scheduleMetadataReapply() {
    coroutineScope.launch {
      if (disposed || !session.isValid) return@launch
      val (ownersSnap, descSnap, appJson, appEpoch, useJson, useEpoch) = synchronized(lifecycleLock) {
        if (disposed) return@launch
        CachedSnapshotBundle(
          owners = objectiveOwners.toMap(),
          descriptions = descriptions.toMap(),
          approvalJson = lastApprovalJson,
          approvalEpoch = lastApprovalEpoch,
          useJson = lastUseJson,
          useEpoch = lastUseEpoch,
        )
      }
      if (appJson == null && useJson == null) return@launch
      val wire = AttentionWire(ownersSnap, descSnap)
      val decodedApprovals = appJson?.let { runCatching { wire.approvals(it) }.getOrNull() }
      val decodedUses = useJson?.let { runCatching { wire.uses(it) }.getOrNull() }
      val updatedEpochs = store.reapplyMetadata(
        scope = scope,
        approvals = decodedApprovals,
        approvalsBaseEpoch = appEpoch,
        uses = decodedUses,
        usesBaseEpoch = useEpoch,
      ) ?: return@launch
      synchronized(lifecycleLock) {
        if (!disposed) {
          if (lastApprovalJson === appJson && lastApprovalEpoch == appEpoch) {
            lastApprovalEpoch = updatedEpochs.first
          }
          if (lastUseJson === useJson && lastUseEpoch == useEpoch) {
            lastUseEpoch = updatedEpochs.second
          }
        }
      }
    }
  }

  private data class CachedSnapshotBundle(
    val owners: Map<String, String>,
    val descriptions: Map<String, String>,
    val approvalJson: String?,
    val approvalEpoch: Long?,
    val useJson: String?,
    val useEpoch: Long?,
  )

  private fun onHubSignal(signal: AttentionHubSignal) {
    if (disposed || !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) return
    when (signal) {
      AttentionHubSignal.Gap -> {
        synchronized(lifecycleLock) { sawGap = true }
      }
      AttentionHubSignal.Ready -> {
        val action = synchronized(lifecycleLock) {
          when {
            sawGap -> {
              sawGap = false
              lastApprovalJson = null
              lastApprovalEpoch = null
              lastUseJson = null
              lastUseEpoch = null
              "reconnect"
            }
            !initialFetched -> {
              initialFetched = true
              "initial"
            }
            else -> null
          }
        }
        when (action) {
          "reconnect" -> {
            val ownersToReconcile = synchronized(lifecycleLock) { verifiedRosterOwners.toList() }
            coroutineScope.launch {
              val actions = store.applyReconnected(scope)
              val alreadyQueuedOwners = actions
                .filterIsInstance<AttentionReconcileAction.FetchOwnerQuestions>()
                .map { it.ownerId }
                .toSet()
              store.refreshApprovals(scope)
              val allOwners = LinkedHashSet<String>(alreadyQueuedOwners)
              allOwners.addAll(ownersToReconcile)
              for (ownerId in allOwners) {
                if (disposed || !session.isValid) break
                store.refreshOwnerQuestions(ownerId, scope)
              }
            }
          }
          "initial" -> coroutineScope.launch { store.refreshApprovals(scope) }
        }
      }
      is AttentionHubSignal.ObjectiveOwnerHint -> {
        val updated = synchronized(lifecycleLock) {
          if (signal.hidden) {
            objectiveOwners.remove(signal.objectiveId) != null
          } else {
            objectiveOwners.put(signal.objectiveId, signal.commodoreId) != signal.commodoreId
          }
        }
        if (updated) scheduleMetadataReapply()
      }
      is AttentionHubSignal.ApprovalState -> {
        coroutineScope.launch {
          if (disposed || !session.isValid) return@launch
          val requests = runCatching {
            AttentionWire(objectiveOwners.toMap(), descriptions.toMap()).approvals(signal.json)
          }.getOrNull() ?: return@launch
          val actions = store.applyApprovalSnapshot(scope, requests)
          val epoch = store.snapshotEpochs(scope)?.first
          synchronized(lifecycleLock) {
            if (!disposed) {
              lastApprovalJson = signal.json
              lastApprovalEpoch = epoch
            }
          }
          for (action in actions) {
            if (action is AttentionReconcileAction.FetchApprovals) store.refreshApprovals(action.scope)
          }
        }
      }
      is AttentionHubSignal.ObjectiveUseState -> {
        coroutineScope.launch {
          if (disposed || !session.isValid) return@launch
          val requests = runCatching {
            AttentionWire(objectiveOwners.toMap(), descriptions.toMap()).uses(signal.json)
          }.getOrNull() ?: return@launch
          val actions = store.applyUsageSnapshot(scope, requests)
          val epoch = store.snapshotEpochs(scope)?.second
          synchronized(lifecycleLock) {
            if (!disposed) {
              lastUseJson = signal.json
              lastUseEpoch = epoch
            }
          }
          for (action in actions) {
            if (action is AttentionReconcileAction.FetchApprovals) store.refreshApprovals(action.scope)
          }
        }
      }
      is AttentionHubSignal.ApprovalNotice -> {
        synchronized(lifecycleLock) {
          lastApprovalJson = null
          lastApprovalEpoch = null
          lastUseJson = null
          lastUseEpoch = null
        }
        val notice = parseApprovalNotice(signal.json, objectiveOwners.toMap()) ?: return
        coroutineScope.launch { store.handleEvent(scope, notice) }
      }
      is AttentionHubSignal.CommodoreAsksChanged,
      is AttentionHubSignal.CommodoreDescriptionChanged -> {
        val ownerId = when (signal) {
          is AttentionHubSignal.CommodoreAsksChanged -> signal.commodoreId
          is AttentionHubSignal.CommodoreDescriptionChanged -> signal.commodoreId
          else -> return
        }
        coroutineScope.launch { store.refreshOwnerQuestions(ownerId, scope) }
      }
    }
  }

  fun dispose() {
    val shouldCleanup = synchronized(lifecycleLock) {
      if (disposed) false else {
        disposed = true
        lastApprovalJson = null
        lastApprovalEpoch = null
        lastUseJson = null
        lastUseEpoch = null
        verifiedRosterOwners.clear()
        fetchedRosterOwners.clear()
        true
      }
    }
    if (!shouldCleanup) return
    detachHub?.invoke()
    detachHub = null
    detachInvalidation?.invoke()
    detachInvalidation = null
    coroutineScope.cancel()
    objectiveOwners.clear()
    descriptions.clear()
  }
}

/**
 * Login-generation lifecycle holder owned by [com.dotobokuri.fleet.nativeapp.ui.FleetViewModel].
 * Replaces and disposes the shared [AttentionStore] whenever the active [ConsoleSessionHandle] changes.
 */
internal class AttentionSessionRegistry(
  private val bindingFactory: (ConsoleSessionHandle) -> AttentionSessionBinding = { AttentionSessionBinding(it) },
) {
  private val lock = Any()
  private var activeBinding: AttentionSessionBinding? = null
  private val _attentionStore = MutableStateFlow<AttentionStore?>(null)
  val attentionStore: StateFlow<AttentionStore?> = _attentionStore.asStateFlow()

  fun syncSession(session: ConsoleSessionHandle?) {
    val previous: AttentionSessionBinding?
    val nextStore: AttentionStore?
    synchronized(lock) {
      val current = activeBinding
      if (session == null || !session.isValid) {
        previous = current
        activeBinding = null
        nextStore = null
      } else if (current != null && current.session === session) {
        return
      } else {
        previous = current
        val created = bindingFactory(session)
        activeBinding = created
        nextStore = created.store
      }
    }
    previous?.dispose()
    _attentionStore.value = nextStore
  }

  fun updateObjectiveOwners(session: ConsoleSessionHandle, owners: Map<String, String>) {
    val binding = synchronized(lock) { activeBinding?.takeIf { it.session === session } } ?: return
    binding.updateObjectiveOwners(owners)
  }

  fun syncVerifiedRosterOwners(session: ConsoleSessionHandle, ownerIds: List<String>) {
    val binding = synchronized(lock) { activeBinding?.takeIf { it.session === session } } ?: return
    binding.syncVerifiedRosterOwners(ownerIds)
  }

  fun clear() {
    val previous = synchronized(lock) {
      activeBinding.also { activeBinding = null }
    }
    previous?.dispose()
    _attentionStore.value = null
  }
}

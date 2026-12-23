package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreEventHub
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreStreamEvent
import com.dotobokuri.fleet.nativeapp.conversation.HubSignal
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlinx.coroutines.withContext

/**
 * Per-session lookup abstraction for `POST /api/v1/objectives/state`.
 *
 * Production callers reuse [ConsoleSessionHandle.post] with [ConsoleRoute.OBJECTIVES_STATE]
 * via [ObjectivesBoardFetcher.forSession]; tests can inject a deterministic fake without
 * opening sockets or touching shared session code.
 */
fun interface ObjectivesBoardFetcher {
  suspend fun fetchObjectivesState(
    commodoreId: String,
    requestBody: ByteArray,
  ): ConsoleJSONResponse

  companion object {
    fun forSession(session: ConsoleSessionHandle): ObjectivesBoardFetcher =
      ObjectivesBoardFetcher { _, body ->
        session.post(ConsoleRoute.OBJECTIVES_STATE, body)
      }
  }
}

/**
 * Minimal session identity and lifetime contract bound to [ObjectivesBoardController].
 * Production callers construct this from [ConsoleSessionHandle] via [from].
 */
interface ObjectivesSessionBinding {
  val activeConsoleId: String
  val accountKey: String
  val sessionKey: String
  val accessGrade: String
  val isValid: Boolean
  fun onInvalidate(cancel: () -> Unit): () -> Unit
  fun updateReferenceMode(objectiveId: String, mode: String?) {}

  companion object {
    fun from(session: ConsoleSessionHandle): ObjectivesSessionBinding = object : ObjectivesSessionBinding {
      override val activeConsoleId: String get() = session.activeConsoleId
      override val accountKey: String get() = session.accountKey
      override val sessionKey: String get() = session.sessionKey
      override val accessGrade: String get() = session.accessGrade
      override val isValid: Boolean get() = session.isValid
      override fun onInvalidate(cancel: () -> Unit): () -> Unit = session.onInvalidate(cancel)
      override fun updateReferenceMode(objectiveId: String, mode: String?) {
        session.objectiveReferenceModes.update(objectiveId, mode)
      }
    }
  }
}

/**
 * Minimal subscription adapter over [CommodoreEventHub] so [ObjectivesBoardController]
 * shares the session's existing event stream without opening any separate socket or timer.
 */
internal interface ObjectivesHubBinding {
  val isReady: Boolean
  fun subscribe(commodoreId: String, receive: (HubSignal) -> Unit): () -> Unit

  companion object {
    fun from(hub: CommodoreEventHub): ObjectivesHubBinding = object : ObjectivesHubBinding {
      override val isReady: Boolean get() = hub.isReady
      override fun subscribe(commodoreId: String, receive: (HubSignal) -> Unit): () -> Unit =
        hub.subscribe(commodoreId, receive)
    }
  }
}

enum class ObjectivesBlockReason {
  UNAUTHORIZED,
  SESSION_ENDED,
  SESSION_INVALIDATED,
  ACCESS_DENIED,
  COMMODORE_DELETED,
}

sealed interface ObjectivesBoardUiState {
  val sessionKey: String?

  data class Loading(
    override val sessionKey: String,
  ) : ObjectivesBoardUiState

  data class Empty(
    override val sessionKey: String,
    val isRefreshing: Boolean = false,
    val inlineError: Throwable? = null,
  ) : ObjectivesBoardUiState

  data class Content(
    override val sessionKey: String,
    val aggregate: ObjectivesBoardAggregate,
    val isRefreshing: Boolean = false,
    val inlineError: Throwable? = null,
  ) : ObjectivesBoardUiState

  data class Error(
    override val sessionKey: String,
    val cause: Throwable,
  ) : ObjectivesBoardUiState

  data class Blocked(
    override val sessionKey: String?,
    val reason: ObjectivesBlockReason,
  ) : ObjectivesBoardUiState
}

/**
 * Resolution of an objective detail view against the CURRENT board only.
 * Detail always queries by `(commodoreId, objectiveId)` pair and never renders a detached object.
 */
sealed interface ObjectiveDetailResolution {
  data object None : ObjectiveDetailResolution
  data object Loading : ObjectiveDetailResolution
  data class Found(val objective: ObjectiveItem) : ObjectiveDetailResolution
  data object Missing : ObjectiveDetailResolution
  data class Error(val cause: Throwable) : ObjectiveDetailResolution
  data class Blocked(val reason: ObjectivesBlockReason) : ObjectiveDetailResolution
}

/** Result of an on-demand `POST /api/v1/objectives/objective/get` fallback for a direct objective link. */
internal sealed interface DirectObjectiveFallbackResult {
  data object Loading : DirectObjectiveFallbackResult
  data class Archived(val objective: ObjectiveItem) : DirectObjectiveFallbackResult
  data class Unarchived(val objective: ObjectiveItem) : DirectObjectiveFallbackResult
  data object Missing : DirectObjectiveFallbackResult
  data class Blocked(val reason: ObjectivesBlockReason) : DirectObjectiveFallbackResult
  data class Error(val cause: Throwable) : DirectObjectiveFallbackResult
}

private val DIRECT_OBJECTIVE_ID_REGEX = Regex("^[A-Za-z0-9._:-]{1,128}$")

internal suspend fun fetchDirectObjectiveFallback(
  session: ConsoleSessionHandle,
  selection: ObjectiveSelectionKey,
  postObjectiveGet: suspend (ByteArray) -> ConsoleJSONResponse = { body ->
    session.post(ConsoleRoute.OBJECTIVE_GET, body)
  },
): DirectObjectiveFallbackResult {
  val id = selection.objectiveId.trim()
  val owner = selection.commodoreId.trim()
  if (owner.isEmpty() || id == "." || id == ".." || !DIRECT_OBJECTIVE_ID_REGEX.matches(id)) {
    return DirectObjectiveFallbackResult.Missing
  }
  if (!session.isValid) {
    return DirectObjectiveFallbackResult.Blocked(ObjectivesBlockReason.SESSION_INVALIDATED)
  }
  if (session.accessGrade != ConsoleEntry.ACCESS_FULL) {
    return DirectObjectiveFallbackResult.Blocked(ObjectivesBlockReason.ACCESS_DENIED)
  }
  val requestBody = JSONObject().put("objectiveId", id).toString().toByteArray(Charsets.UTF_8)
  val response = try {
    postObjectiveGet(requestBody)
  } catch (e: CancellationException) {
    throw e
  } catch (e: FleetException) {
    return when (e.code) {
      FleetErrorCode.UNAUTHORIZED, FleetErrorCode.SESSION_ENDED ->
        DirectObjectiveFallbackResult.Blocked(ObjectivesBlockReason.UNAUTHORIZED)
      FleetErrorCode.ACCESS_DENIED ->
        DirectObjectiveFallbackResult.Blocked(ObjectivesBlockReason.ACCESS_DENIED)
      else -> DirectObjectiveFallbackResult.Error(e)
    }
  } catch (e: Exception) {
    return DirectObjectiveFallbackResult.Error(e)
  }
  if (!session.isValid) {
    return DirectObjectiveFallbackResult.Blocked(ObjectivesBlockReason.SESSION_INVALIDATED)
  }
  return when (response.status) {
    in 200..299 -> {
      try {
        val parsed = withContext(Dispatchers.Default) {
          ObjectivesResponseParser.parseDirectObjective(response.body, ObjectiveSelectionKey(owner, id))
        }
        if (parsed != null) {
          session.objectiveReferenceModes.update(parsed.id, parsed.executionMode)
        }
        when {
          parsed == null -> DirectObjectiveFallbackResult.Missing
          parsed.archived -> DirectObjectiveFallbackResult.Archived(parsed)
          else -> DirectObjectiveFallbackResult.Unarchived(parsed)
        }
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        DirectObjectiveFallbackResult.Error(e)
      }
    }
    401 -> DirectObjectiveFallbackResult.Blocked(ObjectivesBlockReason.UNAUTHORIZED)
    403 -> DirectObjectiveFallbackResult.Blocked(ObjectivesBlockReason.ACCESS_DENIED)
    404 -> DirectObjectiveFallbackResult.Missing
    429 -> DirectObjectiveFallbackResult.Error(FleetException(FleetErrorCode.TOO_MANY_ATTEMPTS))
    503 -> DirectObjectiveFallbackResult.Error(FleetException(FleetErrorCode.SERVER_BUSY))
    else -> {
      val serverCode = ObjectivesResponseParser.parseServerErrorCode(response.body)
      if (serverCode == "unknown_objective" || serverCode == "objective_removed") {
        DirectObjectiveFallbackResult.Missing
      } else {
        DirectObjectiveFallbackResult.Error(FleetException(FleetErrorCode.UNREACHABLE))
      }
    }
  }
}

/**
 * Lifecycle- and security-hardened state controller for reading active objectives across
 * either the full Commodore roster (All Objectives board) or a single Commodore (direct detail).
 *
 * Invariants:
 * - Reuses `session.post(ConsoleRoute.OBJECTIVES_STATE, {"commodoreId", "language"})` and the `full` access gate.
 * - Fetches per-commodore `/state` with bounded concurrency ([maxConcurrency]) and supports partial failure + retry.
 * - Subscribes to `session.conversationEvents` (`HubSignal`) without creating any separate socket or timer:
 *   - Initial bind checks `hub.isReady` (Ready is not re-emitted automatically).
 *   - `HubSignal.Objective`: if `hidden`, immediately removes `(commodoreId, objectiveId)` from board/detail
 *     and invalidates only that commodore's in-flight sequence (never cancelling other commodores' fetches);
 *     coalesces all objective changes briefly into per-commodore `/state` re-fetches.
 *   - `HubSignal.Gap`: cancels all in-flight requests and immediately hides content.
 *   - `HubSignal.Ready`: deduplicated via `awaitingHubReady` so a broadcast across N subscriptions triggers one fetch.
 *   - `HubSignal.Event`: evicts/blocks on `Removed`/`Removing`, ignores all other stream events.
 * - Immediately clears all cached data and cancels in-flight work on session switch, session invalidation,
 *   401/403 responses, or single-owner deletion.
 * - Rejects stale/out-of-order responses via monotonic `(generation, commodoreSeq[commodoreId])` tokens.
 * - Resolves detail strictly by `(commodoreId, objectiveId)` from the current board aggregate.
 */
class ObjectivesBoardController(
  private val scope: CoroutineScope,
  private val workDispatcher: CoroutineDispatcher = Dispatchers.Default,
  private val maxConcurrency: Int = DEFAULT_MAX_CONCURRENCY,
  private val coalesceDelayMs: Long = DEFAULT_COALESCE_DELAY_MS,
  private val onAuthBlocked: (ObjectivesBlockReason) -> Unit = {},
) {
  private val lock = Any()
  private var activeBinding: ObjectivesSessionBinding? = null
  private var activeFetcher: ObjectivesBoardFetcher? = null
  private var activeHub: ObjectivesHubBinding? = null
  private var activeCommodoreIds: List<String> = emptyList()
  private var singleOwnerMode: Boolean = false
  private var activeLanguage: String = "ko"
  private var detachInvalidation: (() -> Unit)? = null
  private val hubSubscriptions = LinkedHashMap<String, () -> Unit>()
  private var batchJob: Job? = null
  private val perCommodoreJobs = LinkedHashMap<String, Job>()
  private var coalesceJob: Job? = null
  private val pendingCoalescedCommodores = LinkedHashSet<String>()
  private var generation: Long = 0L
  private val commodoreSeq = LinkedHashMap<String, Long>()
  private var blockedReason: ObjectivesBlockReason? = null
  private var awaitingHubReady: Boolean = false
  private var validationCovered = false
  // Talking to a commodore dismisses the board route. Keep only a one-shot, login-scoped return position.
  private var reviewReturn: ReviewReturn? = null

  internal fun rememberReview(sessionKey: String, position: ReviewReturn) = synchronized(lock) {
    if (activeBinding?.sessionKey == sessionKey && !validationCovered && blockedReason == null) {
      reviewReturn = position
    }
  }

  internal fun takeReview(sessionKey: String): ReviewReturn? = synchronized(lock) {
    if (activeBinding?.sessionKey != sessionKey) null else reviewReturn.also { reviewReturn = null }
  }

  // The old search assembly may still hold this reference during a composition change.
  // Erase snapshots and invalidate outstanding reads before hiding the provider.
  internal fun coverForValidation() {
    synchronized(lock) {
      val binding = activeBinding ?: return
      if (blockedReason != null || validationCovered) return
      reviewReturn = null
      validationCovered = true
      cancelAllJobsLocked()
      pendingCoalescedCommodores.clear()
      activeCommodoreIds.forEach { nextCommodoreSeqLocked(it) }
      _state.value = ObjectivesBoardUiState.Loading(binding.sessionKey)
    }
  }

  internal fun resumeAfterValidation() {
    synchronized(lock) {
      val binding = activeBinding ?: return
      if (!validationCovered || blockedReason != null) return
      validationCovered = false
      awaitingHubReady = activeHub?.isReady == false
      if (activeCommodoreIds.isEmpty()) {
        _state.value = ObjectivesBoardUiState.Empty(binding.sessionKey)
        return
      }
    }
    onResume()
  }

  private val _state = MutableStateFlow<ObjectivesBoardUiState>(
    ObjectivesBoardUiState.Blocked(
      sessionKey = null,
      reason = ObjectivesBlockReason.SESSION_INVALIDATED,
    ),
  )
  val state: StateFlow<ObjectivesBoardUiState> = _state.asStateFlow()

  private val _isMutating = MutableStateFlow(false)
  val isMutating: StateFlow<Boolean> = _isMutating.asStateFlow()

  fun isLaunchAvailable(commodoreId: String): Boolean {
    val content = _state.value as? ObjectivesBoardUiState.Content ?: return false
    return content.aggregate.byCommodore[commodoreId]?.launchAvailable == true
  }

  fun canWrite(session: ConsoleSessionHandle): Boolean = synchronized(lock) {
    !validationCovered &&
      blockedReason == null &&
      session.isValid &&
      session.accessGrade == ConsoleEntry.ACCESS_FULL &&
      activeBinding?.sessionKey == session.sessionKey &&
      activeBinding?.activeConsoleId == session.activeConsoleId &&
      activeBinding?.accountKey == session.accountKey
  }

  fun bind(
    session: ConsoleSessionHandle,
    commodoreIds: List<String>,
    language: String,
    singleOwner: Boolean = false,
    fetcher: ObjectivesBoardFetcher = ObjectivesBoardFetcher.forSession(session),
  ) {
    bindInternal(
      binding = ObjectivesSessionBinding.from(session),
      commodoreIds = commodoreIds,
      language = language,
      singleOwner = singleOwner,
      fetcher = fetcher,
      hub = session.conversationEvents?.let(ObjectivesHubBinding::from),
    )
  }

  internal fun bindForTest(
    binding: ObjectivesSessionBinding,
    commodoreIds: List<String>,
    language: String,
    fetcher: ObjectivesBoardFetcher,
    singleOwner: Boolean = false,
    hub: ObjectivesHubBinding? = null,
  ) {
    bindInternal(binding, commodoreIds, language, singleOwner, fetcher, hub)
  }

  private fun bindInternal(
    binding: ObjectivesSessionBinding,
    commodoreIds: List<String>,
    language: String,
    singleOwner: Boolean,
    fetcher: ObjectivesBoardFetcher,
    hub: ObjectivesHubBinding?,
  ) {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    val normalizedIds = commodoreIds.map(String::trim).filter(String::isNotEmpty).distinct()

    val needsFullBind: Boolean
    val boundGen: Long
    var immediateBlock: ObjectivesBlockReason? = null
    var incrementalAddedIds: List<String> = emptyList()
    var incrementalHub: ObjectivesHubBinding? = null

    synchronized(lock) {
      val sameSession = activeBinding?.sessionKey == binding.sessionKey &&
        activeBinding?.activeConsoleId == binding.activeConsoleId &&
        activeBinding?.accountKey == binding.accountKey
      val sameScope = sameSession &&
        activeCommodoreIds == normalizedIds &&
        singleOwnerMode == singleOwner &&
        blockedReason == null &&
        binding.isValid &&
        binding.accessGrade == ConsoleEntry.ACCESS_FULL
      val canSyncRosterIncrementally = sameSession &&
        !singleOwner &&
        !singleOwnerMode &&
        blockedReason == null &&
        binding.isValid &&
        binding.accessGrade == ConsoleEntry.ACCESS_FULL

      if (sameScope) {
        activeLanguage = normalizedLanguage
        activeFetcher = fetcher
        needsFullBind = false
        boundGen = generation
      } else if (canSyncRosterIncrementally) {
        val removedIds = activeCommodoreIds.filter { it !in normalizedIds }
        val addedIds = normalizedIds.filter { it !in activeCommodoreIds }
        activeLanguage = normalizedLanguage
        activeFetcher = fetcher
        activeCommodoreIds = normalizedIds
        needsFullBind = false
        boundGen = generation
        incrementalAddedIds = addedIds
        incrementalHub = activeHub

        for (rId in removedIds) {
          hubSubscriptions.remove(rId)?.invoke()
          perCommodoreJobs.remove(rId)?.cancel()
          nextCommodoreSeqLocked(rId)
          pendingCoalescedCommodores.remove(rId)
        }

        if (removedIds.isNotEmpty()) {
          val cur = _state.value
          if (cur is ObjectivesBoardUiState.Content) {
            val updatedMap = LinkedHashMap(cur.aggregate.byCommodore).apply {
              removedIds.forEach(::remove)
            }
            val updatedFailed = cur.aggregate.failedCommodoreIds - removedIds.toSet()
            val updatedAggregate = ObjectivesBoardAggregate(
              byCommodore = updatedMap,
              failedCommodoreIds = updatedFailed,
            )
            _state.value = if (normalizedIds.isEmpty() ||
              (updatedAggregate.allObjectives.isEmpty() && updatedFailed.isEmpty() && addedIds.isEmpty())
            ) {
              ObjectivesBoardUiState.Empty(sessionKey = cur.sessionKey)
            } else {
              cur.copy(aggregate = updatedAggregate)
            }
          } else if (normalizedIds.isEmpty()) {
            _state.value = ObjectivesBoardUiState.Empty(sessionKey = binding.sessionKey)
          }
        }
      } else {
        teardownLocked()
        generation += 1L
        boundGen = generation
        activeBinding = binding
        activeFetcher = fetcher
        activeHub = hub
        activeCommodoreIds = normalizedIds
        singleOwnerMode = singleOwner
        activeLanguage = normalizedLanguage
        needsFullBind = true

        immediateBlock = when {
          !binding.isValid -> ObjectivesBlockReason.SESSION_INVALIDATED
          binding.accessGrade != ConsoleEntry.ACCESS_FULL -> ObjectivesBlockReason.ACCESS_DENIED
          singleOwner && normalizedIds.isEmpty() -> ObjectivesBlockReason.COMMODORE_DELETED
          else -> null
        }

        val block = immediateBlock
        if (block != null) {
          blockedReason = block
          _state.value = ObjectivesBoardUiState.Blocked(
            sessionKey = binding.sessionKey,
            reason = block,
          )
        } else if (normalizedIds.isEmpty()) {
          blockedReason = null
          awaitingHubReady = false
          _state.value = ObjectivesBoardUiState.Empty(sessionKey = binding.sessionKey)
        } else {
          blockedReason = null
          awaitingHubReady = hub != null && !hub.isReady
          _state.value = ObjectivesBoardUiState.Loading(sessionKey = binding.sessionKey)
        }
      }
    }

    if (!needsFullBind) {
      if (incrementalAddedIds.isNotEmpty()) {
        val currentHub = incrementalHub
        val addedSubs = LinkedHashMap<String, () -> Unit>()
        if (currentHub != null) {
          for (aId in incrementalAddedIds) {
            addedSubs[aId] = currentHub.subscribe(aId) { signal ->
              handleHubSignal(boundGen, aId, signal)
            }
          }
        }
        val staleSubs = ArrayList<() -> Unit>()
        var fetchTargets: List<String>? = null
        var shouldFetch = false
        synchronized(lock) {
          if (generation == boundGen && blockedReason == null && activeBinding?.isValid == true) {
            for ((aId, unsub) in addedSubs) {
              if (aId in activeCommodoreIds && aId !in hubSubscriptions) {
                hubSubscriptions[aId] = unsub
              } else {
                staleSubs.add(unsub)
              }
            }
            val activeAdded = incrementalAddedIds.filter { it in activeCommodoreIds }
            if (activeAdded.isNotEmpty()) {
              if (_state.value is ObjectivesBoardUiState.Empty) {
                _state.value = ObjectivesBoardUiState.Loading(binding.sessionKey)
              }
              if (currentHub == null || currentHub.isReady) {
                shouldFetch = true
                // If an initial batch is still running, refetch the whole active roster so
                // already-in-flight commodores are not dropped when batchJob is replaced.
                fetchTargets = if (batchJob?.isActive == true) null else activeAdded
              } else {
                awaitingHubReady = true
              }
            }
          } else {
            staleSubs.addAll(addedSubs.values)
          }
        }
        staleSubs.forEach { it() }
        if (shouldFetch) {
          triggerBatchFetch(expectedGen = boundGen, targetCommodoreIds = fetchTargets, showRefreshing = false)
        }
      }
      return
    }

    val block = immediateBlock
    if (block != null) {
      if (block == ObjectivesBlockReason.ACCESS_DENIED ||
        block == ObjectivesBlockReason.SESSION_INVALIDATED
      ) {
        onAuthBlocked(block)
      }
      return
    }

    val unregisterInvalidation = binding.onInvalidate {
      handleSessionInvalidated(boundGen)
    }

    val newHubSubs = LinkedHashMap<String, () -> Unit>()
    if (hub != null) {
      for (cId in normalizedIds) {
        newHubSubs[cId] = hub.subscribe(cId) { signal ->
          handleHubSignal(boundGen, cId, signal)
        }
      }
    }

    var shouldFetchNow = false
    var stillCurrent = false
    synchronized(lock) {
      if (generation == boundGen && activeBinding === binding && blockedReason == null && binding.isValid) {
        detachInvalidation = unregisterInvalidation
        hubSubscriptions.putAll(newHubSubs)
        stillCurrent = true
        shouldFetchNow = normalizedIds.isNotEmpty() && (hub == null || hub.isReady)
        awaitingHubReady = hub != null && !hub.isReady
      }
    }

    if (!stillCurrent) {
      newHubSubs.values.forEach { it() }
      unregisterInvalidation()
      return
    }

    if (shouldFetchNow) {
      triggerBatchFetch(expectedGen = boundGen, targetCommodoreIds = null, showRefreshing = false)
    }
  }

  private fun handleHubSignal(expectedGen: Long, commodoreId: String, signal: HubSignal) {
    if (synchronized(lock) { validationCovered }) return
    when (signal) {
      is HubSignal.Objective -> {
        var shouldCoalesce = false
        synchronized(lock) {
          if (validationCovered || generation != expectedGen || blockedReason != null || activeBinding?.isValid != true) return
          if (commodoreId !in activeCommodoreIds) return
          if (signal.hidden) {
            // Invalidate ONLY this commodore's in-flight sequence so other commodores'
            // in-flight results in a concurrent board refresh are never cancelled or lost.
            perCommodoreJobs.remove(commodoreId)?.cancel()
            nextCommodoreSeqLocked(commodoreId)
            evictObjectiveLocked(commodoreId, signal.objectiveId)
          }
          pendingCoalescedCommodores.add(commodoreId)
          shouldCoalesce = true
        }
        if (shouldCoalesce) {
          scheduleCoalescedRefresh(expectedGen)
        }
      }
      HubSignal.Gap -> {
        synchronized(lock) {
          if (validationCovered || generation != expectedGen || blockedReason != null) return
          val binding = activeBinding ?: return
          cancelAllJobsLocked()
          pendingCoalescedCommodores.clear()
          for (cId in activeCommodoreIds) {
            nextCommodoreSeqLocked(cId)
          }
          awaitingHubReady = true
          _state.value = ObjectivesBoardUiState.Loading(binding.sessionKey)
        }
      }
      HubSignal.Ready -> {
        val shouldFetch = synchronized(lock) {
          if (validationCovered || generation != expectedGen || blockedReason != null || activeBinding?.isValid != true) {
            return@synchronized false
          }
          // Deduplicate Ready broadcast across per-commodore subscriptions strictly via awaitingHubReady.
          if (!awaitingHubReady) return@synchronized false
          awaitingHubReady = false
          activeCommodoreIds.isNotEmpty()
        }
        if (shouldFetch) {
          triggerBatchFetch(expectedGen = expectedGen, targetCommodoreIds = null, showRefreshing = false)
        }
      }
      is HubSignal.Event -> {
        if (signal.event is CommodoreStreamEvent.Removed || signal.event is CommodoreStreamEvent.Removing) {
          onCommodoreRemoved(commodoreId)
        }
      }
    }
  }

  private fun evictObjectiveLocked(commodoreId: String, objectiveId: String) {
    val cur = _state.value as? ObjectivesBoardUiState.Content ?: return
    val existing = cur.aggregate.byCommodore[commodoreId] ?: return
    val remaining = existing.objectives.filterNot { it.id == objectiveId }
    if (remaining.size == existing.objectives.size) return
    val updatedMap = LinkedHashMap(cur.aggregate.byCommodore)
    updatedMap[commodoreId] = existing.copy(objectives = remaining)
    val updatedAggregate = cur.aggregate.copy(byCommodore = updatedMap)
    _state.value = if (updatedAggregate.allObjectives.isEmpty() && updatedAggregate.failedCommodoreIds.isEmpty()) {
      ObjectivesBoardUiState.Empty(
        sessionKey = cur.sessionKey,
        isRefreshing = false,
        inlineError = null,
      )
    } else {
      cur.copy(aggregate = updatedAggregate, isRefreshing = false)
    }
  }

  private fun scheduleCoalescedRefresh(expectedGen: Long) {
    val job = scope.launch {
      if (coalesceDelayMs > 0L) {
        delay(coalesceDelayMs)
      }
      val targets = synchronized(lock) {
        if (validationCovered || generation != expectedGen || blockedReason != null || activeBinding?.isValid != true) {
          return@synchronized emptyList<String>()
        }
        val copy = pendingCoalescedCommodores.filter { it in activeCommodoreIds }
        pendingCoalescedCommodores.clear()
        copy
      }
      for (cId in targets) {
        triggerSingleCommodoreRefresh(expectedGen = expectedGen, commodoreId = cId)
      }
    }
    synchronized(lock) {
      if (generation == expectedGen && blockedReason == null && activeBinding?.isValid == true) {
        coalesceJob?.cancel()
        coalesceJob = job
      } else {
        job.cancel()
      }
    }
  }

  fun updateLanguage(language: String) {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    synchronized(lock) {
      activeLanguage = normalizedLanguage
    }
  }

  fun refresh() {
    val gen = synchronized(lock) {
      if (blockedReason != null || activeBinding?.isValid != true) return
      if (activeHub != null && activeHub?.isReady != true) return
      if (activeCommodoreIds.isEmpty()) return
      generation
    }
    triggerBatchFetch(expectedGen = gen, targetCommodoreIds = null, showRefreshing = true)
  }

  fun retry() {
    val (gen, targets) = synchronized(lock) {
      if (blockedReason != null || activeBinding?.isValid != true || awaitingHubReady) return
      val binding = activeBinding ?: return
      if (activeCommodoreIds.isEmpty()) return
      val cur = _state.value
      val failedOnly = (cur as? ObjectivesBoardUiState.Content)
        ?.aggregate
        ?.failedCommodoreIds
        ?.filter { it in activeCommodoreIds }
        ?.takeIf { it.isNotEmpty() }
      if (cur is ObjectivesBoardUiState.Error) {
        _state.value = ObjectivesBoardUiState.Loading(binding.sessionKey)
      }
      generation to failedOnly
    }
    triggerBatchFetch(expectedGen = gen, targetCommodoreIds = targets, showRefreshing = targets != null)
  }

  /**
   * Called when the screen resumes from background or returns from privacy cover (`RosterPrivacy`).
   * Re-fetches `/state` if the session is valid and (when a hub is attached) ready.
   */
  fun onResume() {
    val gen = synchronized(lock) {
      if (blockedReason != null || activeBinding?.isValid != true) return
      if (activeHub != null && activeHub?.isReady != true) return
      if (activeCommodoreIds.isEmpty()) return
      generation
    }
    triggerBatchFetch(expectedGen = gen, targetCommodoreIds = null, showRefreshing = false)
  }

  /** Immediately evicts a deleted commodore; blocks the screen if single-owner. */
  fun onCommodoreRemoved(removedCommodoreId: String) {
    synchronized(lock) {
      if (removedCommodoreId !in activeCommodoreIds) return
      hubSubscriptions.remove(removedCommodoreId)?.invoke()
      perCommodoreJobs.remove(removedCommodoreId)?.cancel()
      nextCommodoreSeqLocked(removedCommodoreId)
      pendingCoalescedCommodores.remove(removedCommodoreId)
      activeCommodoreIds = activeCommodoreIds.filterNot { it == removedCommodoreId }
      if (singleOwnerMode) {
        blockLocked(ObjectivesBlockReason.COMMODORE_DELETED)
        return
      }
      val cur = _state.value as? ObjectivesBoardUiState.Content ?: return
      val updatedMap = LinkedHashMap(cur.aggregate.byCommodore).apply { remove(removedCommodoreId) }
      val updatedFailed = cur.aggregate.failedCommodoreIds - removedCommodoreId
      val updatedAggregate = ObjectivesBoardAggregate(byCommodore = updatedMap, failedCommodoreIds = updatedFailed)
      _state.value = if (updatedAggregate.allObjectives.isEmpty() && updatedFailed.isEmpty()) {
        ObjectivesBoardUiState.Empty(sessionKey = cur.sessionKey)
      } else {
        cur.copy(aggregate = updatedAggregate)
      }
    }
  }

  /** Reconciles against the latest known commodore roster. */
  fun syncValidCommodoreIds(validCommodoreIds: Set<String>) {
    val removed = synchronized(lock) {
      activeCommodoreIds.filter { it !in validCommodoreIds }
    }
    removed.forEach(::onCommodoreRemoved)
  }

  /** Resolves detail strictly by `(commodoreId, objectiveId)` from the current board state. */
  fun resolveDetail(selection: ObjectiveSelectionKey?): ObjectiveDetailResolution =
    resolveDetailFromState(_state.value, selection)

  fun clear() {
    synchronized(lock) {
      teardownLocked()
      generation += 1L
      blockedReason = ObjectivesBlockReason.SESSION_INVALIDATED
      _state.value = ObjectivesBoardUiState.Blocked(
        sessionKey = null,
        reason = ObjectivesBlockReason.SESSION_INVALIDATED,
      )
    }
  }

  private fun handleSessionInvalidated(expectedGen: Long) {
    val notified = synchronized(lock) {
      if (generation != expectedGen) return@synchronized false
      blockLocked(ObjectivesBlockReason.SESSION_INVALIDATED)
      true
    }
    if (notified) {
      onAuthBlocked(ObjectivesBlockReason.SESSION_INVALIDATED)
    }
  }

  private sealed interface SingleFetchOutcome {
    data class Success(val commodoreId: String, val snapshot: ObjectivesBoardSnapshot) : SingleFetchOutcome
    data class Deleted(val commodoreId: String) : SingleFetchOutcome
    data class TransientFailure(val commodoreId: String, val cause: Throwable) : SingleFetchOutcome
    data class AuthBlock(val reason: ObjectivesBlockReason) : SingleFetchOutcome
  }

  private fun triggerSingleCommodoreRefresh(expectedGen: Long, commodoreId: String) {
    val binding: ObjectivesSessionBinding
    val fetcher: ObjectivesBoardFetcher
    val language: String
    val seq: Long

    synchronized(lock) {
      if (validationCovered || generation != expectedGen || blockedReason != null) return
      val b = activeBinding ?: return
      val f = activeFetcher ?: return
      if (!b.isValid) {
        blockLocked(ObjectivesBlockReason.SESSION_INVALIDATED)
        return
      }
      if (b.accessGrade != ConsoleEntry.ACCESS_FULL) {
        blockLocked(ObjectivesBlockReason.ACCESS_DENIED)
        return
      }
      if (commodoreId !in activeCommodoreIds) return
      perCommodoreJobs.remove(commodoreId)?.cancel()
      seq = nextCommodoreSeqLocked(commodoreId)
      binding = b
      fetcher = f
      language = activeLanguage
    }

    val job = scope.launch {
      // The session hub's subscriber set belongs to Main. Only I/O and decoding leave this scope.
      val outcome = withContext(workDispatcher) { fetchOne(fetcher, commodoreId, language) }
      when (outcome) {
        is SingleFetchOutcome.AuthBlock -> {
          applyImmediateBlock(expectedGen, binding, outcome.reason)
        }
        is SingleFetchOutcome.Success -> publishOutcomes(
          expectedGen = expectedGen,
          binding = binding,
          expectedSeqs = mapOf(commodoreId to seq),
          isPartialUpdate = true,
          fetchedSnapshots = mapOf(commodoreId to outcome.snapshot),
          deletedIds = emptySet(),
          failedIds = emptySet(),
          firstTransientError = null,
        )
        is SingleFetchOutcome.Deleted -> publishOutcomes(
          expectedGen = expectedGen,
          binding = binding,
          expectedSeqs = mapOf(commodoreId to seq),
          isPartialUpdate = true,
          fetchedSnapshots = emptyMap(),
          deletedIds = setOf(commodoreId),
          failedIds = emptySet(),
          firstTransientError = null,
        )
        is SingleFetchOutcome.TransientFailure -> publishOutcomes(
          expectedGen = expectedGen,
          binding = binding,
          expectedSeqs = mapOf(commodoreId to seq),
          isPartialUpdate = true,
          fetchedSnapshots = emptyMap(),
          deletedIds = emptySet(),
          failedIds = setOf(commodoreId),
          firstTransientError = outcome.cause,
        )
      }
    }

    synchronized(lock) {
      if (generation == expectedGen && commodoreSeq[commodoreId] == seq && blockedReason == null) {
        perCommodoreJobs[commodoreId] = job
      } else {
        job.cancel()
      }
    }
  }

  private fun triggerBatchFetch(
    expectedGen: Long,
    targetCommodoreIds: List<String>?,
    showRefreshing: Boolean,
  ) {
    val binding: ObjectivesSessionBinding
    val fetcher: ObjectivesBoardFetcher
    val targets: List<String>
    val expectedSeqs: Map<String, Long>
    val isPartialUpdate: Boolean
    val language: String

    synchronized(lock) {
      if (validationCovered || generation != expectedGen || blockedReason != null) return
      val b = activeBinding ?: return
      val f = activeFetcher ?: return
      if (!b.isValid) {
        blockLocked(ObjectivesBlockReason.SESSION_INVALIDATED)
        return
      }
      if (b.accessGrade != ConsoleEntry.ACCESS_FULL) {
        blockLocked(ObjectivesBlockReason.ACCESS_DENIED)
        return
      }
      val resolvedTargets = (targetCommodoreIds ?: activeCommodoreIds).filter { it in activeCommodoreIds }.distinct()
      if (resolvedTargets.isEmpty()) return

      batchJob?.cancel()
      if (targetCommodoreIds == null) {
        coalesceJob?.cancel()
        coalesceJob = null
        pendingCoalescedCommodores.clear()
        perCommodoreJobs.values.forEach { it.cancel() }
        perCommodoreJobs.clear()
      } else {
        for (cId in resolvedTargets) {
          perCommodoreJobs.remove(cId)?.cancel()
        }
      }
      val seqMap = LinkedHashMap<String, Long>(resolvedTargets.size)
      for (cId in resolvedTargets) {
        seqMap[cId] = nextCommodoreSeqLocked(cId)
      }
      expectedSeqs = seqMap
      binding = b
      fetcher = f
      targets = resolvedTargets
      isPartialUpdate = targetCommodoreIds != null
      language = activeLanguage

      if (showRefreshing) {
        when (val cur = _state.value) {
          is ObjectivesBoardUiState.Content ->
            _state.value = cur.copy(isRefreshing = true, inlineError = null)
          is ObjectivesBoardUiState.Empty ->
            _state.value = cur.copy(isRefreshing = true, inlineError = null)
          is ObjectivesBoardUiState.Error ->
            _state.value = ObjectivesBoardUiState.Loading(b.sessionKey)
          else -> Unit
        }
      }
    }

    val job = scope.launch {
      val fetchedSnapshots = LinkedHashMap<String, ObjectivesBoardSnapshot>()
      val deletedIds = LinkedHashSet<String>()
      val failedIds = LinkedHashSet<String>()
      var firstTransientError: Throwable? = null

      val chunkSize = maxConcurrency.coerceAtLeast(1)
      for (batch in targets.chunked(chunkSize)) {
        ensureActive()
        if (!binding.isValid) return@launch
        val outcomes = coroutineScope {
          batch.map { cId ->
            async(workDispatcher) { fetchOne(fetcher, cId, language) }
          }.awaitAll()
        }
        for (outcome in outcomes) {
          when (outcome) {
            is SingleFetchOutcome.AuthBlock -> {
              applyImmediateBlock(expectedGen, binding, outcome.reason)
              return@launch
            }
            is SingleFetchOutcome.Success -> fetchedSnapshots[outcome.commodoreId] = outcome.snapshot
            is SingleFetchOutcome.Deleted -> deletedIds.add(outcome.commodoreId)
            is SingleFetchOutcome.TransientFailure -> {
              failedIds.add(outcome.commodoreId)
              if (firstTransientError == null) firstTransientError = outcome.cause
            }
          }
        }
      }

      publishOutcomes(
        expectedGen = expectedGen,
        binding = binding,
        expectedSeqs = expectedSeqs,
        isPartialUpdate = isPartialUpdate,
        fetchedSnapshots = fetchedSnapshots,
        deletedIds = deletedIds,
        failedIds = failedIds,
        firstTransientError = firstTransientError,
      )
    }

    synchronized(lock) {
      if (generation == expectedGen && blockedReason == null) {
        batchJob = job
      } else {
        job.cancel()
      }
    }
  }

  private suspend fun fetchOne(
    fetcher: ObjectivesBoardFetcher,
    commodoreId: String,
    language: String,
  ): SingleFetchOutcome {
    val requestBody = ObjectivesResponseParser.buildStateRequestBody(commodoreId, language)
    val response = try {
      fetcher.fetchObjectivesState(commodoreId, requestBody)
    } catch (cancel: CancellationException) {
      throw cancel
    } catch (failure: FleetException) {
      return when (failure.code) {
        FleetErrorCode.UNAUTHORIZED -> SingleFetchOutcome.AuthBlock(ObjectivesBlockReason.UNAUTHORIZED)
        FleetErrorCode.SESSION_ENDED -> SingleFetchOutcome.AuthBlock(ObjectivesBlockReason.SESSION_ENDED)
        FleetErrorCode.ACCESS_DENIED -> SingleFetchOutcome.AuthBlock(ObjectivesBlockReason.ACCESS_DENIED)
        else -> SingleFetchOutcome.TransientFailure(commodoreId, failure)
      }
    } catch (failure: Throwable) {
      return SingleFetchOutcome.TransientFailure(commodoreId, failure)
    }

    return when (response.status) {
      in 200..299 -> try {
        SingleFetchOutcome.Success(
          commodoreId = commodoreId,
          snapshot = ObjectivesResponseParser.parseStateResponse(response.body, commodoreId),
        )
      } catch (parseError: Throwable) {
        SingleFetchOutcome.TransientFailure(commodoreId, parseError)
      }
      401 -> SingleFetchOutcome.AuthBlock(ObjectivesBlockReason.UNAUTHORIZED)
      403 -> SingleFetchOutcome.AuthBlock(ObjectivesBlockReason.ACCESS_DENIED)
      404 -> SingleFetchOutcome.Deleted(commodoreId)
      429 -> SingleFetchOutcome.TransientFailure(
        commodoreId,
        FleetException(FleetErrorCode.TOO_MANY_ATTEMPTS, httpStatus = 429),
      )
      503 -> SingleFetchOutcome.TransientFailure(
        commodoreId,
        FleetException(FleetErrorCode.SERVER_BUSY, httpStatus = 503),
      )
      else -> SingleFetchOutcome.TransientFailure(
        commodoreId,
        FleetException(FleetErrorCode.INVALID_RESPONSE, httpStatus = response.status),
      )
    }
  }

  private fun publishOutcomes(
    expectedGen: Long,
    binding: ObjectivesSessionBinding,
    expectedSeqs: Map<String, Long>,
    isPartialUpdate: Boolean,
    fetchedSnapshots: Map<String, ObjectivesBoardSnapshot>,
    deletedIds: Set<String>,
    failedIds: Set<String>,
    firstTransientError: Throwable?,
  ) {
    synchronized(lock) {
      if (!isCurrentGenerationLocked(expectedGen, binding)) return

      // Filter outcomes strictly to active commodores whose sequence token is still current
      // so a commodore removed mid-batch can never be re-exposed or leak a transient error.
      val validDeleted = deletedIds.filter {
        it in activeCommodoreIds && isCurrentCommodoreSeqLocked(it, expectedSeqs[it])
      }
      val validFetched = fetchedSnapshots.filterKeys {
        it in activeCommodoreIds && isCurrentCommodoreSeqLocked(it, expectedSeqs[it])
      }
      val validFailed = failedIds.filter {
        it in activeCommodoreIds && isCurrentCommodoreSeqLocked(it, expectedSeqs[it])
      }
      val effectiveTransientError = if (validFailed.isNotEmpty()) firstTransientError else null

      if (validDeleted.isEmpty() && validFetched.isEmpty() && validFailed.isEmpty()) return

      if (validDeleted.isNotEmpty()) {
        for (dId in validDeleted) {
          hubSubscriptions.remove(dId)?.invoke()
          perCommodoreJobs.remove(dId)?.cancel()
        }
        activeCommodoreIds = activeCommodoreIds.filterNot { it in validDeleted }
        if (singleOwnerMode) {
          blockLocked(ObjectivesBlockReason.COMMODORE_DELETED)
          return
        }
      }

      val previousAggregate = (_state.value as? ObjectivesBoardUiState.Content)?.aggregate
      val mergedMap = LinkedHashMap<String, ObjectivesBoardSnapshot>()
      val mergedFailed = LinkedHashSet<String>()

      // Always preserve already-loaded snapshots for commodores not superseded by this publish
      // (including when a single-commodore refresh completes while a full batch is in flight).
      if (previousAggregate != null) {
        for ((cId, snap) in previousAggregate.byCommodore) {
          if (cId in activeCommodoreIds) mergedMap[cId] = snap
        }
        for (cId in previousAggregate.failedCommodoreIds) {
          if (cId in activeCommodoreIds) mergedFailed.add(cId)
        }
      }

      for ((cId, snap) in validFetched) {
        if (cId in activeCommodoreIds) {
          mergedMap[cId] = snap
          mergedFailed.remove(cId)
          for (obj in snap.objectives) {
            binding.updateReferenceMode(obj.id, obj.executionMode)
          }
        }
      }
      for (cId in validFailed) {
        if (cId in activeCommodoreIds) {
          mergedFailed.add(cId)
        }
      }

      if (mergedMap.isEmpty() && effectiveTransientError != null && !isPartialUpdate) {
        _state.value = ObjectivesBoardUiState.Error(
          sessionKey = binding.sessionKey,
          cause = effectiveTransientError,
        )
        return
      }
      if (mergedMap.isEmpty() && effectiveTransientError != null && previousAggregate == null) {
        _state.value = ObjectivesBoardUiState.Error(
          sessionKey = binding.sessionKey,
          cause = effectiveTransientError,
        )
        return
      }

      val aggregate = ObjectivesBoardAggregate(
        byCommodore = mergedMap,
        failedCommodoreIds = mergedFailed,
      )
      _state.value = if (aggregate.allObjectives.isEmpty() && mergedFailed.isEmpty()) {
        ObjectivesBoardUiState.Empty(
          sessionKey = binding.sessionKey,
          isRefreshing = false,
          inlineError = effectiveTransientError,
        )
      } else {
        ObjectivesBoardUiState.Content(
          sessionKey = binding.sessionKey,
          aggregate = aggregate,
          isRefreshing = false,
          inlineError = effectiveTransientError,
        )
      }
    }
  }

  private fun applyImmediateBlock(
    expectedGen: Long,
    binding: ObjectivesSessionBinding,
    reason: ObjectivesBlockReason,
  ) {
    val blocked = synchronized(lock) {
      if (!isCurrentGenerationLocked(expectedGen, binding)) return@synchronized false
      blockLocked(reason)
      true
    }
    if (blocked && reason != ObjectivesBlockReason.COMMODORE_DELETED) {
      onAuthBlocked(reason)
    }
  }

  private fun nextCommodoreSeqLocked(commodoreId: String): Long {
    val next = (commodoreSeq[commodoreId] ?: 0L) + 1L
    commodoreSeq[commodoreId] = next
    return next
  }

  private fun isCurrentGenerationLocked(
    expectedGen: Long,
    binding: ObjectivesSessionBinding,
  ): Boolean = !validationCovered && generation == expectedGen &&
    blockedReason == null &&
    activeBinding === binding &&
    binding.isValid

  private fun isCurrentCommodoreSeqLocked(commodoreId: String, expectedSeq: Long?): Boolean =
    expectedSeq != null && commodoreSeq[commodoreId] == expectedSeq

  private fun cancelAllJobsLocked() {
    batchJob?.cancel()
    batchJob = null
    coalesceJob?.cancel()
    coalesceJob = null
    perCommodoreJobs.values.forEach { it.cancel() }
    perCommodoreJobs.clear()
  }

  private fun blockLocked(reason: ObjectivesBlockReason) {
    val sessionKey = activeBinding?.sessionKey
    cancelAllJobsLocked()
    pendingCoalescedCommodores.clear()
    hubSubscriptions.values.forEach { it() }
    hubSubscriptions.clear()
    reviewReturn = null
    blockedReason = reason
    _isMutating.value = false
    _state.value = ObjectivesBoardUiState.Blocked(
      sessionKey = sessionKey,
      reason = reason,
    )
  }

  private fun teardownLocked() {
    reviewReturn = null
    validationCovered = false
    cancelAllJobsLocked()
    pendingCoalescedCommodores.clear()
    hubSubscriptions.values.forEach { it() }
    hubSubscriptions.clear()
    commodoreSeq.clear()
    detachInvalidation?.invoke()
    detachInvalidation = null
    activeBinding = null
    activeFetcher = null
    activeHub = null
    activeCommodoreIds = emptyList()
    awaitingHubReady = false
    _isMutating.value = false
  }

  // ── Objective Write Actions ─────────────────────────────────────────────

  /** Publish the record id before any subsequent request so a retry can't create another record. */
  internal suspend fun createObjective(
    session: ConsoleSessionHandle,
    draft: ObjectiveCreation,
    saved: CreationProgress?,
    onProgress: (CreationProgress) -> Unit,
  ): List<String> {
    val owner = draft.commodoreId
    val language = synchronized(lock) { activeLanguage }
    val current = saved ?: run {
      val body = ObjectivesResponseParser.buildCreateRecordBody(owner, draft.theaterId, draft.title, language)
      val response = performWrite(session, ConsoleRoute.OBJECTIVE_CREATE, body, owner, refreshAfter = false)
      CreationProgress(ObjectivesResponseParser.parseCreatedRecordId(response), draft.title, null, null).also(onProgress)
    }
    val target = ObjectiveSelectionKey(owner, current.id)
    if (draft.title != current.title || draft.note != current.note || draft.dueDate != current.dueDate) {
      try {
        patchObjective(
          session, target,
          title = draft.title.takeIf { it != current.title },
          note = draft.note.takeIf { it != current.note },
          dueDate = DueDateChange(draft.dueDate).takeIf { draft.dueDate != current.dueDate },
        )
        onProgress(CreationProgress(current.id, draft.title, draft.note, draft.dueDate))
      } catch (e: ObjectiveActionException) {
        refresh()
        throw e
      }
    }
    when (draft.mode) {
      ObjectiveStartMode.REGISTER -> Unit
      ObjectiveStartMode.PLAN -> requestPlan(session, target)
      ObjectiveStartMode.START -> return commenceObjective(session, target)
    }
    return emptyList()
  }

  suspend fun patchObjective(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    title: String? = null,
    note: String? = null,
    today: Boolean? = null,
    dueDate: DueDateChange? = null,
  ) {
    val cleanTitle = title?.trim()
    if (cleanTitle != null && cleanTitle.isEmpty()) {
      throw ObjectiveActionException(serverCode = "invalid_request")
    }
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildPatchBody(
      objectiveId = target.objectiveId,
      language = language,
      title = cleanTitle,
      note = note,
      today = today,
      dueDate = dueDate,
    )
    performWrite(session, ConsoleRoute.OBJECTIVE_PATCH, body, target.commodoreId)
  }

  suspend fun requestPlan(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    context: String? = null,
  ) {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildContextBody(target.objectiveId, context, language)
    performWrite(session, ConsoleRoute.OBJECTIVE_PLAN_REQUEST, body, target.commodoreId)
  }

  suspend fun commenceObjective(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    context: String? = null,
  ): List<String> {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildContextBody(target.objectiveId, context, language)
    val raw = performWrite(session, ConsoleRoute.COMMANDER_START, body, target.commodoreId)
    return ObjectivesResponseParser.parseStartFailedRoles(raw)
  }

  suspend fun steerObjective(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    context: String? = null,
  ) {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildContextBody(target.objectiveId, context, language)
    performWrite(session, ConsoleRoute.COMMANDER_STEER, body, target.commodoreId)
  }

  suspend fun stopObjective(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
  ) {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildRefBody(target.objectiveId, language)
    performWrite(session, ConsoleRoute.COMMANDER_STOP, body, target.commodoreId)
  }

  suspend fun handOffObjective(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
  ) {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildRefBody(target.objectiveId, language)
    performWrite(session, ConsoleRoute.OBJECTIVE_HAND_OFF, body, target.commodoreId)
  }

  suspend fun completeObjective(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    undone: Boolean? = null,
    batchId: String? = null,
    followups: List<Pair<String, Int>> = emptyList(),
  ) {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildCompleteBody(target.objectiveId, undone, language, batchId, followups)
    performWrite(session, ConsoleRoute.OBJECTIVE_COMPLETE, body, target.commodoreId)
  }

  suspend fun extendObjective(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    context: String,
  ) {
    val trimmed = context.trim()
    if (trimmed.isEmpty()) {
      throw ObjectiveActionException(serverCode = "invalid_request")
    }
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildContextBody(target.objectiveId, trimmed, language)
    performWrite(session, ConsoleRoute.OBJECTIVE_EXTEND, body, target.commodoreId)
  }

  suspend fun archiveObjective(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
  ) {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildArchiveBody(target.objectiveId, language)
    performWrite(session, ConsoleRoute.OBJECTIVE_ARCHIVE, body, target.commodoreId)
  }

  internal suspend fun changeRoster(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    change: RosterChange,
  ) {
    val language = synchronized(lock) {
      val objective = (_state.value as? ObjectivesBoardUiState.Content)?.aggregate?.find(target)
        ?: throw ObjectiveActionException(serverCode = "unknown_objective")
      if (objective.archived || objective.isDone) throw ObjectiveActionException(serverCode = "objective_done")
      if (change.memberId != null && objective.members.none { it.id == change.memberId }) {
        throw ObjectiveActionException(serverCode = "unknown_member")
      }
      activeLanguage
    }
    performWrite(session, change.route, change.body(target.objectiveId, language), target.commodoreId)
  }

  suspend fun approveCriterionProposal(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    proposalId: String,
  ) {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildProposalBody(target.objectiveId, proposalId, language)
    performWrite(session, ConsoleRoute.CRITERION_APPROVE, body, target.commodoreId)
  }

  suspend fun approveAllCriterionProposals(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
  ) {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildRefBody(target.objectiveId, language)
    performWrite(session, ConsoleRoute.CRITERION_APPROVE_ALL, body, target.commodoreId)
  }

  suspend fun rejectCriterionProposal(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    proposalId: String,
  ) {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildProposalBody(target.objectiveId, proposalId, language)
    performWrite(session, ConsoleRoute.CRITERION_REJECT, body, target.commodoreId)
  }

  suspend fun annotateCriterionProposal(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    proposalId: String,
    annotation: String,
  ) {
    val language = synchronized(lock) {
      val current = (_state.value as? ObjectivesBoardUiState.Content)?.aggregate?.find(target)
      if (current == null || current.archived || current.isDone || current.criteriaProposals.none { it.id == proposalId }) {
        throw ObjectiveActionException(serverCode = "unknown_proposal")
      }
      activeLanguage
    }
    val body = ObjectivesResponseParser.buildAnnotationBody(target.objectiveId, proposalId, annotation, language)
    performWrite(session, ConsoleRoute.CRITERION_ANNOTATE, body, target.commodoreId)
  }

  suspend fun returnPersonHold(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    holdTarget: String,
  ) {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildPersonHoldReturnBody(target.objectiveId, holdTarget, language)
    performWrite(session, ConsoleRoute.PERSON_HOLD_RETURN, body, target.commodoreId)
  }

  suspend fun adoptFollowups(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    batchId: String,
    followups: List<Pair<String, Int>>,
  ) {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildFollowupAdoptBody(target.objectiveId, batchId, followups, language)
    performWrite(session, ConsoleRoute.FOLLOWUP_ADOPT, body, target.commodoreId)
  }

  suspend fun discardFollowup(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    candidateId: String,
  ) {
    val language = synchronized(lock) {
      val currentObjective = (_state.value as? ObjectivesBoardUiState.Content)
        ?.aggregate
        ?.byCommodore
        ?.get(target.commodoreId)
        ?.objectives
        ?.firstOrNull { it.id == target.objectiveId }
      if (currentObjective != null) {
        val stillOpen = !currentObjective.archived &&
          currentObjective.followups.any { it.id == candidateId && it.state == "open" }
        if (!stillOpen) {
          throw ObjectiveActionException(cause = FleetException(FleetErrorCode.INVALID_RESPONSE))
        }
      }
      activeLanguage
    }
    val body = ObjectivesResponseParser.buildFollowupDiscardBody(target.objectiveId, candidateId, language)
    performWrite(session, ConsoleRoute.FOLLOWUP_DISCARD, body, target.commodoreId)
  }

  suspend fun retryFollowup(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    batchId: String,
    candidateId: String,
  ) {
    val language = synchronized(lock) { activeLanguage }
    val body = ObjectivesResponseParser.buildFollowupRetryBody(target.objectiveId, batchId, candidateId, language)
    performWrite(session, ConsoleRoute.FOLLOWUP_RETRY, body, target.commodoreId)
  }

  internal suspend fun uploadBriefImage(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    name: String,
    bytes: ByteArray,
  ) {
    requireEditableBrief(target, adding = true)
    require(bytes.size in 1..ObjectiveFilesContract.MAX_FILE_BYTES)
    performMutation(session, target.commodoreId, true) {
      session.uploadObjectiveImage(target.objectiveId, name, bytes)
    }
  }

  internal suspend fun removeBriefImage(
    session: ConsoleSessionHandle,
    target: ObjectiveSelectionKey,
    attachmentId: String,
  ) {
    val objective = requireEditableBrief(target, adding = false)
    if (objective.attachments.none { it.id == attachmentId }) throw ObjectiveActionException("unknown_attachment")
    val body = JSONObject().put("objectiveId", target.objectiveId).put("attachmentId", attachmentId)
      .put("language", synchronized(lock) { activeLanguage }).toString().encodeToByteArray()
    performWrite(session, ConsoleRoute.OBJECTIVE_ATTACHMENT_REMOVE, body, target.commodoreId)
  }

  private fun requireEditableBrief(target: ObjectiveSelectionKey, adding: Boolean): ObjectiveItem {
    val item = (_state.value as? ObjectivesBoardUiState.Content)?.aggregate?.find(target)
      ?: throw ObjectiveActionException("unknown_objective")
    if (item.isDone || item.archived) throw ObjectiveActionException("objective_done")
    if (adding && item.attachments.size >= MAX_BRIEF_IMAGES) throw ObjectiveActionException("too_many_attachments")
    return item
  }

  private suspend fun performWrite(
    session: ConsoleSessionHandle,
    route: ConsoleRoute,
    body: ByteArray,
    commodoreId: String,
    refreshAfter: Boolean = true,
  ): ByteArray = performMutation(session, commodoreId, refreshAfter) { session.post(route, body) }

  private suspend fun performMutation(
    session: ConsoleSessionHandle,
    commodoreId: String,
    refreshAfter: Boolean,
    send: suspend () -> ConsoleJSONResponse,
  ): ByteArray {
    val (expectedGen, binding) = synchronized(lock) {
      val currentBinding = activeBinding
      if (validationCovered || blockedReason != null || currentBinding == null) {
        throw ObjectiveActionException(cause = FleetException(FleetErrorCode.UNAUTHORIZED))
      }
      if (!session.isValid ||
        currentBinding.sessionKey != session.sessionKey ||
        currentBinding.activeConsoleId != session.activeConsoleId ||
        currentBinding.accountKey != session.accountKey
      ) {
        throw ObjectiveActionException(cause = FleetException(FleetErrorCode.SESSION_ENDED))
      }
      if (session.accessGrade != ConsoleEntry.ACCESS_FULL) {
        blockLocked(ObjectivesBlockReason.ACCESS_DENIED)
        throw ObjectiveActionException(cause = FleetException(FleetErrorCode.ACCESS_DENIED))
      }
      if (commodoreId !in activeCommodoreIds) {
        throw ObjectiveActionException(serverCode = "unknown_objective")
      }
      if (_isMutating.value) throw ObjectiveActionException(serverCode = "objective_busy")
      _isMutating.value = true
      generation to currentBinding
    }

    try {
      val response = try {
        send()
      } catch (e: CancellationException) {
        throw e
      } catch (e: FleetException) {
        when (e.code) {
          FleetErrorCode.UNAUTHORIZED -> applyImmediateBlock(expectedGen, binding, ObjectivesBlockReason.UNAUTHORIZED)
          FleetErrorCode.SESSION_ENDED -> applyImmediateBlock(expectedGen, binding, ObjectivesBlockReason.SESSION_ENDED)
          FleetErrorCode.ACCESS_DENIED -> applyImmediateBlock(expectedGen, binding, ObjectivesBlockReason.ACCESS_DENIED)
          else -> Unit
        }
        throw ObjectiveActionException(cause = e)
      } catch (e: Exception) {
        throw ObjectiveActionException(cause = FleetException(FleetErrorCode.UNREACHABLE, cause = e))
      }

      if (!session.isValid) {
        throw CancellationException("Console session closed")
      }

      when (response.status) {
        in 200..299 -> {
          if (refreshAfter) {
            triggerBatchFetch(
              expectedGen = expectedGen,
              targetCommodoreIds = listOf(commodoreId),
              showRefreshing = false,
            )
          }
          return response.body
        }
        401 -> {
          applyImmediateBlock(expectedGen, binding, ObjectivesBlockReason.UNAUTHORIZED)
          throw ObjectiveActionException(cause = FleetException(FleetErrorCode.UNAUTHORIZED))
        }
        403 -> {
          applyImmediateBlock(expectedGen, binding, ObjectivesBlockReason.ACCESS_DENIED)
          throw ObjectiveActionException(cause = FleetException(FleetErrorCode.ACCESS_DENIED))
        }
        429 -> throw ObjectiveActionException(cause = FleetException(FleetErrorCode.TOO_MANY_ATTEMPTS))
        503 -> throw ObjectiveActionException(cause = FleetException(FleetErrorCode.SERVER_BUSY))
        else -> {
          val serverCode = ObjectivesResponseParser.parseServerErrorCode(response.body)
          if (serverCode == "followup_changed") {
            triggerBatchFetch(
              expectedGen = expectedGen,
              targetCommodoreIds = listOf(commodoreId),
              showRefreshing = false,
            )
          }
          if (serverCode != null) {
            throw ObjectiveActionException(serverCode = serverCode, httpStatus = response.status)
          }
          throw ObjectiveActionException(httpStatus = response.status)
        }
      }
    } finally {
      synchronized(lock) {
        if (generation == expectedGen) {
          _isMutating.value = false
        }
      }
    }
  }

  companion object {
    const val DEFAULT_MAX_CONCURRENCY: Int = 3
    const val DEFAULT_COALESCE_DELAY_MS: Long = 80L

    fun resolveDetailFromState(
      state: ObjectivesBoardUiState,
      selection: ObjectiveSelectionKey?,
    ): ObjectiveDetailResolution {
      if (selection == null || selection.commodoreId.isBlank() || selection.objectiveId.isBlank()) {
        return ObjectiveDetailResolution.None
      }
      return when (state) {
        is ObjectivesBoardUiState.Blocked -> ObjectiveDetailResolution.Blocked(state.reason)
        is ObjectivesBoardUiState.Loading -> ObjectiveDetailResolution.Loading
        is ObjectivesBoardUiState.Error -> ObjectiveDetailResolution.Error(state.cause)
        is ObjectivesBoardUiState.Empty -> ObjectiveDetailResolution.Missing
        is ObjectivesBoardUiState.Content -> {
          val found = state.aggregate.find(selection)
          when {
            found != null -> ObjectiveDetailResolution.Found(found)
            selection.commodoreId in state.aggregate.failedCommodoreIds ->
              ObjectiveDetailResolution.Error(
                state.inlineError ?: FleetException(FleetErrorCode.UNREACHABLE),
              )
            else -> ObjectiveDetailResolution.Missing
          }
        }
      }
    }
  }
}

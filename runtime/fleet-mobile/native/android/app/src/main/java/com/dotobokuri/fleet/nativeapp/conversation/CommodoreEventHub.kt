package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import java.util.concurrent.ConcurrentHashMap
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.connections.HomeRosterEvent
import com.dotobokuri.fleet.nativeapp.handoff.ObjectiveHandoffController
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveReferenceModesStore
import com.dotobokuri.fleet.nativeapp.presence.PresenceDeviceListTracker
import com.dotobokuri.fleet.nativeapp.presence.PresenceDevicesPayload
import com.dotobokuri.fleet.nativeapp.presence.PresenceParseResult
import com.dotobokuri.fleet.nativeapp.remote.RemoteStateStore
import com.dotobokuri.fleet.nativeapp.settings.SettingsModelsSignal
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

internal sealed interface HubSignal {
  data object Ready : HubSignal
  data object Gap : HubSignal
  data class Event(val event: CommodoreStreamEvent) : HubSignal
  data class Objective(
    val objectiveId: String,
    val hidden: Boolean,
    val executionMode: String? = null,
  ) : HubSignal
}

internal sealed interface AttentionHubSignal {
  data object Ready : AttentionHubSignal
  data object Gap : AttentionHubSignal
  data class ApprovalState(val json: String) : AttentionHubSignal
  data class ObjectiveUseState(val json: String) : AttentionHubSignal
  data class ApprovalNotice(val json: String) : AttentionHubSignal
  data class CommodoreAsksChanged(val commodoreId: String) : AttentionHubSignal
  data class CommodoreDescriptionChanged(val commodoreId: String) : AttentionHubSignal
  data class ObjectiveOwnerHint(val commodoreId: String, val objectiveId: String, val hidden: Boolean) : AttentionHubSignal
}

/**
 * One login, one foreground connection. Like the conversation controller, all
 * lifecycle, roster and subscriber mutations run on Main. The transport and JSON
 * decoding run off Main. No lock is held across callbacks into the coordinator.
 */
internal class CommodoreEventHub(
  private val eventsProvider: ConversationEventsProvider,
  private val reportRoster: (HomeRosterEvent, String?) -> Unit,
  private val isSessionValid: () -> Boolean,
  observeInvalidation: (() -> Unit) -> () -> Unit,
  dispatcher: CoroutineDispatcher = Dispatchers.Main.immediate,
  private val ioDispatcher: CoroutineDispatcher = Dispatchers.Default,
  private val initialReconnectDelayMs: Long = 1_000L,
  private val maxReconnectDelayMs: Long = 15_000L,
  val handoffs: ObjectiveHandoffController? = null,
  private val remote: RemoteStateStore? = null,
  private val referenceModes: ObjectiveReferenceModesStore? = null,
) {
  constructor(session: ConsoleSessionHandle) : this(
    eventsProvider = session::commodoreEvents,
    reportRoster = session::reportRosterEvent,
    isSessionValid = { session.isValid },
    observeInvalidation = session::onInvalidate,
    handoffs = if (session.accessGrade == ConsoleEntry.ACCESS_FULL) ObjectiveHandoffController(session) else null,
    remote = session.remoteState,
    referenceModes = session.objectiveReferenceModes,
  )

  private class Subscriber(val id: String, val receive: (HubSignal) -> Unit)

  private val scope = CoroutineScope(SupervisorJob() + dispatcher)
  // Invalidation can arrive off Main (or immediately during construction).
  // Only outstanding IDs need an offscreen listener. Never replay an event or keep
  // a record of previously confirmed sends. Invalidation may arrive off Main.
  private class ReceiptTarget(val store: ConversationMemoryStore, val key: ConversationScopeKey, val login: String)
  private val pending = ConcurrentHashMap<String, ReceiptTarget>()
  private val presenceLock = Any()
  private val presenceTracker = PresenceDeviceListTracker()
  private val _presenceDevices = MutableStateFlow<PresenceDevicesPayload?>(null)
  val presenceDevices: StateFlow<PresenceDevicesPayload?> = _presenceDevices.asStateFlow()

  private val detach = observeInvalidation {
    scope.cancel()
    clearPending()
    remote?.reset()
    handoffs?.reset()
    referenceModes?.clear()
    resetPresence()
  }
  private class AgentObserver(val ids: Set<String>, val refresh: () -> Unit)
  private val observers = mutableSetOf<AgentObserver>()

  fun watchAgents(ids: Set<String>, refresh: () -> Unit): () -> Unit {
    if (!valid) return {}
    val observer = AgentObserver(ids, refresh)
    observers.add(observer)
    return { observers.remove(observer) }
  }

  // A null payload signals a readiness change. This observer never leases a second socket.
  private val admiralObservers = mutableSetOf<(AdmiralFrame?) -> Unit>()

  fun watchAdmiral(receive: (AdmiralFrame?) -> Unit): () -> Unit {
    if (!valid) return {}
    admiralObservers.add(receive)
    return { admiralObservers.remove(receive) }
  }

  private fun notifyAdmiral(frame: AdmiralFrame? = null) {
    for (receive in admiralObservers.toList()) {
      if (valid && receive in admiralObservers) receive(frame)
    }
  }

  private val roomObservers = mutableSetOf<(TaskForceEvent?) -> Unit>()

  fun watchTaskForces(receive: (TaskForceEvent?) -> Unit): () -> Unit {
    if (!valid) return {}
    roomObservers.add(receive)
    return { roomObservers.remove(receive) }
  }

  private fun notifyRooms(frame: TaskForceFrame? = null) {
    for (receive in roomObservers.toList()) {
      if (valid && receive in roomObservers) receive(frame?.event)
    }
  }

  // A passive registration on this login's existing connection. No socket lease.
  private val archiveObservers = mutableMapOf<Any, (ArchiveSocketSignal) -> Unit>()

  fun watchArchiveSearch(receive: (ArchiveSocketSignal) -> Unit): () -> Unit {
    if (!valid) return {}
    val token = Any()
    archiveObservers[token] = receive
    return { archiveObservers.remove(token) }
  }

  private fun notifyArchive(signal: ArchiveSocketSignal) {
    for (token in archiveObservers.keys.toList()) {
      if (!valid) return
      archiveObservers[token]?.invoke(signal)
    }
  }

  // Provider sign-ins, models and CLI versions. A passive registration, like the others.
  private val modelsObservers = mutableSetOf<(SettingsModelsSignal) -> Unit>()

  fun watchModels(receive: (SettingsModelsSignal) -> Unit): () -> Unit {
    if (!valid) return {}
    modelsObservers.add(receive)
    return { modelsObservers.remove(receive) }
  }

  private fun notifyModels(signal: SettingsModelsSignal) {
    for (receive in modelsObservers.toList()) {
      if (valid && receive in modelsObservers) receive(signal)
    }
  }

  private val subscribers = mutableSetOf<Subscriber>()
  private val attentionSubscribers = mutableSetOf<(AttentionHubSignal) -> Unit>()
  private val leases = mutableSetOf<Any>()
  private val cleared = mutableMapOf<String, Long>()
  private val changed = mutableMapOf<String, Long>()
  private var loop: Job? = null
  private var attempt: Any? = null
  private var ready = false
  private val valid get() = scope.isActive && isSessionValid()
  val isReady get() = ready && valid

  // While GAP blocks roster reads, a manual retry may only wake the existing
  // socket loop. Never interrupt a live attempt, start a second one or queue retries.
  private val waitingToReconnect = MutableStateFlow(false)
  val canRetryConnection = waitingToReconnect.asStateFlow()

  fun retryConnection() {
    if (valid && leases.isNotEmpty()) waitingToReconnect.value = false
  }

  fun acquireForegroundLease(): () -> Unit {
    if (!valid) return {}
    val token = Any()
    leases.add(token)
    if (leases.size == 1) {
      // A chat can attach before the list's lifecycle observer fires. Do not
      // cancel its fresh page request just because the first lease arrived.
      reportRoster(HomeRosterEvent.GAP, null)
      val previous = loop
      // Even a lease cancelled during teardown must pass the wait on to the
      // next lease. Never launch the transport in a separate, detached job.
      loop = scope.launch(start = CoroutineStart.UNDISPATCHED) {
        if (previous != null) withContext(NonCancellable) { previous.join() }
        var backoff = initialReconnectDelayMs
        while (isActive && valid && leases.isNotEmpty()) {
          val current = Any()
          attempt = current
          resetPresence()
          try {
            eventsProvider().collect { frame ->
              currentCoroutineContext().ensureActive()
              if (!valid || attempt !== current) return@collect
              when (frame) {
                ConversationEvent.Opened -> if (!ready) {
                  ready = true
                  remote?.open(this)
                  backoff = initialReconnectDelayMs
                  resetPresence()
                  reportRoster(HomeRosterEvent.READY, null)
                  notifySubscribers(HubSignal.Ready)
                  notifyAttention(AttentionHubSignal.Ready)
                  notifyRooms()
                  if (isReady) notifyAdmiral()
                  if (isReady) notifyArchive(ArchiveSocketSignal.Reconnected)
                  if (isReady) notifyModels(SettingsModelsSignal.RECONNECTED)
                  if (isReady) referenceModes?.refresh()
                }
                is RemoteFrame -> if (isReady) remote?.stream(frame.feed, frame.state)
                is ModelsFrame -> if (isReady) notifyModels(frame.signal)
                is ArchiveFrame -> if (isReady) notifyArchive(frame.signal)
                is AdmiralFrame -> if (isReady) notifyAdmiral(frame)
                is TaskForceFrame -> if (isReady) notifyRooms(frame)
                is ConversationEvent.AgentChanged -> if (isReady) {
                  for (observer in observers.toList()) {
                    if (observer in observers && frame.sessionId in observer.ids) observer.refresh()
                  }
                }
                is ConversationEvent.Objective -> if (ready) {
                  referenceModes?.update(frame.objectiveId, frame.executionMode)
                  notifySubscribers(HubSignal.Objective(frame.objectiveId, frame.hidden, frame.executionMode), frame.commodoreId)
                  notifyAttention(AttentionHubSignal.ObjectiveOwnerHint(frame.commodoreId, frame.objectiveId, frame.hidden))
                }
                is ConversationEvent.ApprovalState -> if (ready) {
                  notifyAttention(AttentionHubSignal.ApprovalState(frame.json))
                }
                is ConversationEvent.ObjectiveUseState -> if (ready) {
                  notifyAttention(AttentionHubSignal.ObjectiveUseState(frame.json))
                }
                is ConversationEvent.ApprovalNotice -> if (ready) {
                  notifyAttention(AttentionHubSignal.ApprovalNotice(frame.json))
                }
                is PhoneHandoffFrame -> if (isReady) handoffs?.receive(frame.handoff)
                is ConversationEvent.PresenceDevicesFrame -> if (ready) {
                  val parsedFrame = withContext(ioDispatcher) {
                    val trimmed = frame.rawJson.trim()
                    if (trimmed.startsWith("{")) {
                      try { JSONObject(trimmed) } catch (_: Exception) { null }
                    } else {
                      null
                    }
                  }
                  if (parsedFrame != null && valid && attempt === current) {
                    applyPresenceFrame(parsedFrame)
                  }
                }
                is ConversationEvent.Data -> if (ready) {
                  val event = withContext(ioDispatcher) { ConversationJsonParser.parseStreamEvent(frame.json) }
                  if (event != null && valid && attempt === current) {
                    reportBeforeFiltering(event)
                    notifySubscribers(HubSignal.Event(event), event.commodoreId)
                    notifyAttentionFromCommodoreEvent(event)
                    finishOffscreen(event)
                  }
                }
              }
            }
          } catch (cancel: CancellationException) {
            ensureActive()
          } catch (_: Exception) {
            // A ticket failure is not a per-owner 403/404. Session 401 handling
            // invalidates the handle and cancels this scope before returning.
          }
          if (!isActive || !valid || attempt !== current) return@launch
          gap()
          waitingToReconnect.value = true
          try {
            withTimeoutOrNull(backoff) { waitingToReconnect.first { !it } }
          } finally {
            waitingToReconnect.value = false
          }
          backoff = (backoff * 2).coerceAtMost(maxReconnectDelayMs)
        }
      }
    }
    return {
      if (leases.remove(token) && leases.isEmpty()) {
        loop?.cancel()
        gap()
      }
    }
  }

  fun subscribe(commodoreId: String, receive: (HubSignal) -> Unit): () -> Unit {
    if (!valid) return {}
    val subscriber = Subscriber(commodoreId, receive)
    subscribers.add(subscriber)
    return { subscribers.remove(subscriber) }
  }

  fun subscribeAttention(receive: (AttentionHubSignal) -> Unit): () -> Unit {
    if (!valid) return {}
    attentionSubscribers.add(receive)
    if (isReady) receive(AttentionHubSignal.Ready)
    return { attentionSubscribers.remove(receive) }
  }

  private fun resetPresence() {
    synchronized(presenceLock) {
      presenceTracker.reset()
      _presenceDevices.value = null
    }
  }

  private fun applyPresenceFrame(rawFrame: Any?) {
    synchronized(presenceLock) {
      if (!valid) return
      val result = presenceTracker.applyFrame(rawFrame)
      if (result is PresenceParseResult.Apply) {
        _presenceDevices.value = result.data
      }
    }
  }

  private fun gap() {
    attempt = null
    ready = false
    remote?.reset()
    handoffs?.reset()
    resetPresence()
    if (!valid) return
    reportRoster(HomeRosterEvent.GAP, null)
    notifyArchive(ArchiveSocketSignal.ConnectionGap)
    notifySubscribers(HubSignal.Gap)
    notifyAttention(AttentionHubSignal.Gap)
    notifyRooms()
  }

  private fun notifyAttention(signal: AttentionHubSignal) {
    for (sub in attentionSubscribers.toList()) {
      if (valid && sub in attentionSubscribers) sub(signal)
    }
  }

  private fun notifyAttentionFromCommodoreEvent(event: CommodoreStreamEvent) {
    when (event) {
      is CommodoreStreamEvent.StateUpdated -> when (event.change) {
        "asks" -> notifyAttention(AttentionHubSignal.CommodoreAsksChanged(event.commodoreId))
        "description" -> notifyAttention(AttentionHubSignal.CommodoreDescriptionChanged(event.commodoreId))
      }
      is CommodoreStreamEvent.Removing, is CommodoreStreamEvent.Removed ->
        notifyAttention(AttentionHubSignal.CommodoreAsksChanged(event.commodoreId))
      else -> Unit
    }
  }

  private fun notifySubscribers(signal: HubSignal, id: String? = null) {
    // A removal can unsubscribe its own controller during delivery.
    for (sub in subscribers.toList()) {
      if (valid && sub in subscribers && (id == null || sub.id == id)) sub.receive(signal)
    }
  }

  fun trackSend(store: ConversationMemoryStore, key: ConversationScopeKey, login: String) {
    pending[key.commodoreId] = ReceiptTarget(store, key, login)
    if (!valid) forgetSend(key.commodoreId)
  }

  fun forgetSend(id: String) {
    val target = pending.remove(id) ?: return
    target.store.forgetSend(target.key, target.login)
  }

  private fun clearPending() { pending.keys.forEach(::forgetSend) }

  private fun finishOffscreen(event: CommodoreStreamEvent) {
    if (event !is CommodoreStreamEvent.TranscriptAppended || event.entry !is TranscriptEntry.HumanMessage) return
    val id = event.commodoreId
    val target = pending[id] ?: return
    val echo = event.clientSendId ?: return
    if (event.entry.seq > clearBoundary(id) && target.store.confirmSend(target.key, target.login, echo)) {
      pending.remove(id, target)
    }
  }

  private fun reportBeforeFiltering(event: CommodoreStreamEvent) {
    val id = event.commodoreId
    when (event) {
      is CommodoreStreamEvent.Removing -> {
        forgetSend(id)
        reportRoster(HomeRosterEvent.NOT_FOUND, id)
      }
      is CommodoreStreamEvent.Removed -> {
        forgetSend(id)
        reportRoster(HomeRosterEvent.REMOVED, id)
      }
      is CommodoreStreamEvent.RunChanged -> reportRoster(HomeRosterEvent.CHANGED, id)
      is CommodoreStreamEvent.TranscriptAppended -> {
        val entry = event.entry
        if (entry is TranscriptEntry.HumanMessage || entry is TranscriptEntry.CommodoreText) {
          reportTranscriptChanged(id, entry.seq)
        }
      }
      is CommodoreStreamEvent.Cleared -> {
        reportClearedBoundary(id, event.clearedThrough)
      }
      is CommodoreStreamEvent.StateUpdated -> {
        if (event.clearedThrough != null && reportClearedBoundary(id, event.clearedThrough)) return
        when (event.change) {
          "clear" -> if (event.clearedThrough == null) {
            forgetSend(id)
            reportRoster(HomeRosterEvent.CLEARED, id)
          }
          "created", "alias", "theaters", "order", "run" -> reportRoster(HomeRosterEvent.CHANGED, id)
        }
      }
      is CommodoreStreamEvent.LiveTextDelta, is CommodoreStreamEvent.LiveToolStart -> Unit
    }
  }

  // Sequence watermarks only: deduplicate the send receipt, its WSS echo and
  // repeated state snapshots without retaining message bodies or a replay log.
  fun reportTranscriptChanged(id: String, seq: Long) {
    if (!valid || seq <= maxOf(changed[id] ?: 0L, cleared[id] ?: 0L)) return
    changed[id] = seq
    reportRoster(HomeRosterEvent.CHANGED, id)
  }

  fun clearBoundary(id: String): Long = cleared[id] ?: 0L

  fun reportClearedBoundary(id: String, boundary: Long): Boolean {
    if (!valid || boundary <= (cleared[id] ?: 0L)) return false
    cleared[id] = boundary
    forgetSend(id)
    reportRoster(HomeRosterEvent.CLEARED, id)
    return true
  }

  fun reportDenied(id: String, notFound: Boolean) {
    forgetSend(id)
    if (valid) reportRoster(if (notFound) HomeRosterEvent.NOT_FOUND else HomeRosterEvent.FORBIDDEN, id)
  }

  fun invalidate() {
    scope.cancel()
    detach()
    remote?.reset()
    handoffs?.reset()
    resetPresence()
    subscribers.clear()
    attentionSubscribers.clear()
    observers.clear()
    roomObservers.clear()
    admiralObservers.clear()
    archiveObservers.clear()
    modelsObservers.clear()
    leases.clear()
    clearPending()
  }
}

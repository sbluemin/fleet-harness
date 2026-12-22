package com.dotobokuri.fleet.nativeapp.taskforce

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

internal class TaskForceChannel(
  val ready: () -> Boolean,
  val observe: ((TaskForceEvent?) -> Unit) -> (() -> Unit),
  val request: suspend (TaskForceWire.Route, ByteArray, UUID?) -> TaskForceWire.Response,
)

// Confined to the home UI scope. The existing roster lease owns the only event connection.
internal class TaskForceConnection(
  private val channel: TaskForceChannel,
  private val scope: CoroutineScope,
  private val memory: TaskForceMemory = TaskForceMemory(),
) {
  constructor(session: ConsoleSessionHandle, scope: CoroutineScope, memory: TaskForceMemory, isAuthorized: () -> Boolean) :
    this(session.taskForceChannel(scope, isAuthorized), scope, memory)

  private var active = false
  private val permitted get() = active && scope.isActive && channel.ready()
  private var stop: (() -> Unit)? = null
  private var load: Job? = null
  private var visit: TaskForceVisit? = null
  private val directory = TaskForceDirectory(api(null), memory) { permitted }
  val snapshot = directory.snapshot
  private val current = MutableStateFlow<TaskForceRoomStore?>(null)
  val room = current.asStateFlow()

  private fun api(target: TaskForceVisit?): TaskForceWire = TaskForceWire { action, body, sendId ->
    if (!permitted || !owns(target, action)) throw CancellationException("Expired task force visit")
    channel.request(action, body, sendId)
  }

  private fun owns(target: TaskForceVisit?, action: TaskForceWire.Route): Boolean =
    if (target == null) action == TaskForceWire.Route.LIST else directory.isCurrent(target)

  fun setActive(enabled: Boolean) {
    active = enabled
    if (!enabled) {
      stop?.invoke()
      stop = null
      conceal()
      return
    }
    if (stop == null) stop = channel.observe(::receive)
    receive(null)
  }

  private fun conceal() {
    load?.cancel()
    load = null
    if (snapshot.value.phase == TaskForceDirectoryState.Phase.HIDDEN) return
    directory.hide(reconnecting = true)
    syncRoom()
  }

  private fun receive(event: TaskForceEvent?) {
    if (!permitted) return conceal()
    if (event != null) {
      directory.receive(event)
      if (event is TaskForceEvent.Ledger && current.value?.roomId != event.id) memory.confirmAway(event)
      current.value?.receive(event)
      syncRoom()
    } else if (snapshot.value.phase == TaskForceDirectoryState.Phase.HIDDEN) retry()
  }

  fun retry() {
    if (!permitted || load?.isActive == true) return
    load = scope.launch(start = CoroutineStart.UNDISPATCHED) {
      directory.load()
      if (isActive) syncRoom()
    }
  }

  fun onOpenTaskForce(taskForceId: String, generation: UUID): Boolean {
    if (!permitted) {
      conceal()
      return false
    }
    val accepted = directory.onOpenTaskForce(taskForceId, generation)
    syncRoom()
    return accepted
  }

  fun close(visit: TaskForceVisit): Boolean {
    if (!directory.isCurrent(visit)) return false
    directory.close(visit)
    syncRoom()
    return true
  }

  fun dismissUnavailable() = directory.dismissUnavailable()

  private fun syncRoom() {
    val state = snapshot.value
    if (visit == state.visit) return
    current.value?.enforceCurrent()
    visit = state.visit
    current.value = state.visit?.let { target ->
      TaskForceRoomStore(target.id, api(target), isCurrent = { directory.isCurrent(target) },
        initialSummary = state.rows.firstOrNull { it.id == target.id },
        draft = memory.draft(target.id), cursors = memory.cursors, onRead = directory::refreshUnread,
        onPage = directory::acceptPage)
    }
  }
}

private fun ConsoleSessionHandle.taskForceChannel(scope: CoroutineScope, isAuthorized: () -> Boolean): TaskForceChannel {
  val hub = conversationEvents
  return TaskForceChannel(
    ready = { isValid && accessGrade == ConsoleEntry.ACCESS_FULL && hub?.isReady == true && isAuthorized() },
    observe = { receive ->
      val detach = hub?.watchTaskForces(receive)
      val unregister = onInvalidate { scope.launch { receive(null) } }
      val release: () -> Unit = { detach?.invoke(); unregister() }
      release
    },
    request = { action, body, sendId ->
      val route = when (action) {
        TaskForceWire.Route.LIST -> ConsoleRoute.TASK_FORCE_LIST
        TaskForceWire.Route.READ -> ConsoleRoute.TASK_FORCE_READ
        TaskForceWire.Route.POST -> ConsoleRoute.TASK_FORCE_POST
      }
      val reply = post(route, body, sendId)
      TaskForceWire.Response(reply.status, reply.body)
    },
  )
}

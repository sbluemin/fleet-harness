package com.dotobokuri.fleet.nativeapp.taskforce

import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

// Reopening the same ID must not revive a previous window's callbacks.
internal data class TaskForceVisit(val id: String, val token: UUID = UUID.randomUUID())

internal data class TaskForceDirectoryState(
  val phase: Phase = Phase.HIDDEN,
  val generation: UUID = UUID.randomUUID(),
  val rows: List<TaskForceSummary> = emptyList(),
  val visit: TaskForceVisit? = null,
  val unavailable: Boolean = false,
  private val removed: Set<String> = emptySet(),
) {
  enum class Phase { HIDDEN, LOADING, READY, FAILED }

  fun applying(event: TaskForceEvent): TaskForceDirectoryState = when (event) {
    is TaskForceEvent.Removed -> copy(
      rows = rows.filterNot { it.id == event.id },
      visit = visit?.takeUnless { it.id == event.id },
      unavailable = unavailable || visit?.id == event.id,
      removed = removed + event.id,
    )
    is TaskForceEvent.State -> {
      val room = event.room
      if (room.id in removed) this
      else if (rows.none { it.id == room.id }) copy(rows = rows + room)
      else update(room.id) { old ->
        if (old.lastSeq > room.lastSeq) old
        else {
          val status = if (room.status.at > old.status.at) room.status else old.status
          room.copy(preview = room.preview ?: old.preview, judging = status.judging.filter { it in room.members }, status = status)
        }
      }
    }
    is TaskForceEvent.Ledger -> update(event.id) { it.withEntry(event.entry) }
    is TaskForceEvent.Judging -> update(event.id) { old ->
      if (event.at < old.status.at) old
      else old.copy(judging = event.members.filter { it in old.members }, status = event.status)
    }
  }

  private inline fun update(id: String, change: (TaskForceSummary) -> TaskForceSummary) =
    copy(rows = rows.map { if (it.id == id) change(it) else it })
}

// Main-thread owner, one per verified login. Roster and search observe the same snapshot.
internal class TaskForceDirectory(
  private val api: TaskForceAPI,
  private val memory: TaskForceMemory = TaskForceMemory(),
  private val isAuthorized: () -> Boolean,
) {
  private val mutable = MutableStateFlow(TaskForceDirectoryState())
  val snapshot = mutable.asStateFlow()
  private var resumeId: String? = null
  private val pending = mutableListOf<TaskForceEvent>()

  private fun withUnread(row: TaskForceSummary): TaskForceSummary =
    row.copy(unread = computeTaskforceUnreadCount(row, memory.cursors.seedReadCursorIfAbsent(row)))

  fun refreshUnread() {
    val state = mutable.value
    if (state.phase == TaskForceDirectoryState.Phase.READY && isAuthorized()) {
      mutable.value = state.copy(rows = state.rows.map(::withUnread))
    }
  }

  fun acceptPage(room: TaskForceSummary) {
    val state = mutable.value
    if (state.visit?.id != room.id || !isAuthorized()) return
    mutable.value = state.copy(rows = state.rows.map {
      if (it.id == room.id && it.lastSeq <= room.lastSeq) withUnread(room) else it
    })
  }

  fun hide(reconnecting: Boolean = false) {
    resumeId = if (reconnecting) mutable.value.visit?.id ?: resumeId else null
    pending.clear()
    mutable.value = TaskForceDirectoryState()
  }

  suspend fun load() {
    if (!isAuthorized()) return hide()
    if (mutable.value.phase !in listOf(TaskForceDirectoryState.Phase.HIDDEN, TaskForceDirectoryState.Phase.FAILED)) return
    val loading = TaskForceDirectoryState(phase = TaskForceDirectoryState.Phase.LOADING)
    mutable.value = loading
    val rows = try {
      api.list().also { currentCoroutineContext().ensureActive() }
    } catch (e: CancellationException) {
      if (loading == mutable.value) hide()
      throw e
    } catch (_: Exception) {
      if (loading != mutable.value) return
      if (!isAuthorized()) return hide()
      pending.clear()
      mutable.value = TaskForceDirectoryState(phase = TaskForceDirectoryState.Phase.FAILED)
      return
    }
    if (loading != mutable.value) return
    if (!isAuthorized()) return hide()
    var next = TaskForceDirectoryState(phase = TaskForceDirectoryState.Phase.READY, rows = rows.map(::withUnread))
    for (event in pending) next = next.applying(event)
    pending.clear()
    resumeId?.let { id ->
      next = if (next.rows.any { it.id == id }) next.copy(visit = TaskForceVisit(id))
      else next.copy(unavailable = true)
    }
    resumeId = null
    memory.reconcile(next.rows.map { it.id }.toSet())
    mutable.value = next.copy(rows = next.rows.map(::withUnread))
  }

  // Bind generation when building the source (including search), never at tap time.
  fun onOpenTaskForce(taskForceId: String, generation: UUID): Boolean {
    val state = mutable.value
    if (state.generation != generation || state.phase != TaskForceDirectoryState.Phase.READY) return false
    if (!isAuthorized()) {
      hide()
      return false
    }
    if (state.rows.none { it.id == taskForceId }) {
      mutable.value = state.copy(visit = null, unavailable = true)
      return false
    }
    val visit = state.visit?.takeIf { it.id == taskForceId } ?: TaskForceVisit(taskForceId)
    mutable.value = state.copy(visit = visit, unavailable = false)
    return true
  }

  fun isCurrent(visit: TaskForceVisit): Boolean =
    mutable.value.visit == visit && mutable.value.phase == TaskForceDirectoryState.Phase.READY && isAuthorized()

  fun close(visit: TaskForceVisit) {
    if (mutable.value.visit == visit) mutable.value = mutable.value.copy(visit = null)
  }

  fun dismissUnavailable() { mutable.value = mutable.value.copy(unavailable = false) }

  fun receive(event: TaskForceEvent) {
    if (!isAuthorized()) return hide()
    when (mutable.value.phase) {
      TaskForceDirectoryState.Phase.LOADING -> {
        // Never allow a late list to resurrect a removed room. Bound replay on stalled requests.
        if (pending.size < 256) pending.add(event)
        else {
          pending.clear()
          mutable.value = TaskForceDirectoryState(phase = TaskForceDirectoryState.Phase.FAILED)
        }
      }
      TaskForceDirectoryState.Phase.READY -> {
        if (event is TaskForceEvent.Removed) memory.remove(event.id)
        val next = mutable.value.applying(event)
        mutable.value = next.copy(rows = next.rows.map(::withUnread))
      }
      else -> Unit
    }
  }
}

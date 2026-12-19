package com.dotobokuri.fleet.nativeapp.handoff

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.objectives.DirectObjectiveFallbackResult
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.fetchDirectObjectiveFallback
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

// Identity distinguishes a fresh delivery even when its payload is identical.
internal class HandoffBanner(val handoff: ObjectiveHandoff, val status: Status = Status.PENDING) {
  enum class Status { PENDING, CHECKING, FAILED }
}

/** Owned by one login's event hub. Only explicit taps can request a destination. */
internal class ObjectiveHandoffController(private val session: ConsoleSessionHandle) {
  private val pending = MutableStateFlow<HandoffBanner?>(null)
  val banner = pending.asStateFlow()
  private val valid get() = session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL

  fun receive(handoff: ObjectiveHandoff) {
    if (!valid) return
    pending.value = HandoffBanner(handoff)
    // Invalidation can run off Main during delivery.
    if (!valid) reset()
  }

  fun reset() {
    pending.value = null
  }

  fun dismiss(shown: HandoffBanner) {
    pending.compareAndSet(shown, null)
  }

  suspend fun open(
    shown: HandoffBanner,
    currentSession: () -> ConsoleSessionHandle?,
    navigate: (ObjectiveItem) -> Boolean,
  ) {
    if (shown.status == HandoffBanner.Status.CHECKING) return
    val checking = HandoffBanner(shown.handoff, HandoffBanner.Status.CHECKING)
    if (!pending.compareAndSet(shown, checking)) return
    fun current() = valid && currentSession() === session
    var opened = false
    try {
      if (!current()) return
      val objective = when (val result = fetchDirectObjectiveFallback(session, shown.handoff.target)) {
        is DirectObjectiveFallbackResult.Archived -> result.objective
        is DirectObjectiveFallbackResult.Unarchived -> result.objective
        else -> return
      }
      if (pending.value === checking && current()) opened = navigate(objective)
    } finally {
      // A socket gap, dismissal or newer delivery wins over a late response.
      val next = if (opened || !current()) null else HandoffBanner(shown.handoff, HandoffBanner.Status.FAILED)
      pending.compareAndSet(checking, next)
    }
  }
}

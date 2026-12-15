package com.dotobokuri.fleet.nativeapp.memory

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.HubSignal
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class MemoryBlockReason {
  UNAUTHORIZED,
  FORBIDDEN,
  SESSION_INVALIDATED,
  COMMODORE_NOT_FOUND,
}

sealed interface MemoryPhase {
  data object Loading : MemoryPhase
  data object Loaded : MemoryPhase
  data class Failed(val message: String) : MemoryPhase
  data class Blocked(val reason: MemoryBlockReason) : MemoryPhase
}

data class CommodoreMemoryUiState(
  val phase: MemoryPhase = MemoryPhase.Loading,
  val entries: List<MemoryEntry> = emptyList(),
  val isRefreshing: Boolean = false,
  val inlineError: String? = null,
  val query: String = "",
  val statusFilter: MemoryStatusFilter? = null,
  val openedBranches: Set<MemoryBranch> = emptySet(),
  val trail: List<String> = emptyList(),
  val selectedSource: MemorySource? = null,
) {
  val isSearching: Boolean get() = query.trim().isNotEmpty()

  val latestUpdatedMs: Long get() = entries.maxOfOrNull { it.updated } ?: 0L

  val currentEntry: MemoryEntry?
    get() = trail.lastOrNull()?.let { ref -> entries.firstOrNull { it.ref == ref } }

  val previousEntryTitle: String?
    get() = if (trail.size >= 2) {
      val prevRef = trail[trail.size - 2]
      entries.firstOrNull { it.ref == prevRef }?.title
    } else {
      null
    }

  fun isBranchOpen(branch: MemoryBranch): Boolean =
    isSearching || statusFilter != null || branch in openedBranches
}

/**
 * Session-scoped controller for reading a single Commodore's fleet-memory via
 * `POST /api/v1/commodore/memory`. Strictly read-only (mirrors `CommodoreMobileMemory`).
 */
internal class CommodoreMemoryController(
  private val session: ConsoleSessionHandle,
  private val commodoreId: String,
  private val strings: MemoryStrings,
) {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private val _state = MutableStateFlow(CommodoreMemoryUiState())
  val state: StateFlow<CommodoreMemoryUiState> = _state.asStateFlow()

  private var requestTicket: Int = 0
  private var loadJob: Job? = null
  private var detachInvalidation: (() -> Unit)? = null
  private var detachEvents: (() -> Unit)? = null
  private var started = false

  fun start() {
    if (started) return
    started = true

    if (!session.isValid) {
      block(MemoryBlockReason.SESSION_INVALIDATED)
      return
    }
    if (session.accessGrade != ConsoleEntry.ACCESS_FULL) {
      block(MemoryBlockReason.FORBIDDEN)
      return
    }

    detachInvalidation = session.onInvalidate {
      scope.launch { block(MemoryBlockReason.SESSION_INVALIDATED) }
    }

    detachEvents = session.conversationEvents?.subscribe(commodoreId) { signal ->
      when (signal) {
        HubSignal.Ready, HubSignal.Gap -> {
          if (_state.value.phase == MemoryPhase.Loaded) {
            refresh(quiet = true)
          }
        }
        else -> Unit
      }
    }

    refresh(quiet = false)
  }

  fun dispose() {
    loadJob?.cancel()
    loadJob = null
    detachEvents?.invoke()
    detachEvents = null
    detachInvalidation?.invoke()
    detachInvalidation = null
    scope.cancel()
  }

  fun refresh(quiet: Boolean = false) {
    if (!session.isValid) {
      block(MemoryBlockReason.SESSION_INVALIDATED)
      return
    }
    if (session.accessGrade != ConsoleEntry.ACCESS_FULL) {
      block(MemoryBlockReason.FORBIDDEN)
      return
    }

    requestTicket += 1
    val ticket = requestTicket
    loadJob?.cancel()

    _state.update { current ->
      if (current.entries.isEmpty() && !quiet) {
        current.copy(phase = MemoryPhase.Loading, inlineError = null)
      } else {
        current.copy(isRefreshing = true, inlineError = null)
      }
    }

    loadJob = scope.launch {
      performLoad(ticket)
    }
  }

  fun updateQuery(query: String) {
    _state.update { it.copy(query = query) }
  }

  fun toggleBranch(branch: MemoryBranch) {
    _state.update { current ->
      val next = if (branch in current.openedBranches) {
        current.openedBranches - branch
      } else {
        current.openedBranches + branch
      }
      current.copy(openedBranches = next)
    }
  }

  fun toggleStatusFilter(filter: MemoryStatusFilter?) {
    _state.update { current ->
      val next = if (filter == null || current.statusFilter == filter) null else filter
      current.copy(statusFilter = next)
    }
  }

  fun openEntry(ref: String) {
    _state.update { current ->
      if (current.entries.none { it.ref == ref }) return@update current
      if (current.trail.lastOrNull() == ref) return@update current.copy(selectedSource = null)
      val existingIndex = current.trail.indexOf(ref)
      val nextTrail = if (existingIndex >= 0) {
        current.trail.subList(0, existingIndex + 1)
      } else {
        current.trail + ref
      }
      current.copy(trail = nextTrail, selectedSource = null)
    }
  }

  fun popTrail() {
    _state.update { current ->
      if (current.trail.isEmpty()) current else current.copy(trail = current.trail.dropLast(1))
    }
  }

  fun clearTrail() {
    _state.update { it.copy(trail = emptyList()) }
  }

  fun selectSource(source: MemorySource?) {
    _state.update { it.copy(selectedSource = source) }
  }

  private suspend fun performLoad(ticket: Int) {
    try {
      val body = MemoryJsonParser.encodeRequest(commodoreId)
      val response = session.post(ConsoleRoute.COMMODORE_MEMORY, body)
      if (ticket != requestTicket) return

      when (response.status) {
        in 200..299 -> {
          val parsed = MemoryJsonParser.parseResponse(response.body)
          if (parsed.commodoreId != null && parsed.commodoreId != commodoreId) {
            fail(strings.failed)
            return
          }
          val validRefs = parsed.entries.mapTo(HashSet()) { it.ref }
          _state.update { current ->
            val missingIndex = current.trail.indexOfFirst { it !in validRefs }
            val trimmedTrail = if (missingIndex >= 0) current.trail.subList(0, missingIndex) else current.trail
            current.copy(
              phase = MemoryPhase.Loaded,
              entries = parsed.entries,
              trail = trimmedTrail,
              isRefreshing = false,
              inlineError = null,
            )
          }
        }
        401 -> block(MemoryBlockReason.UNAUTHORIZED)
        403 -> block(MemoryBlockReason.FORBIDDEN)
        404 -> block(MemoryBlockReason.COMMODORE_NOT_FOUND)
        else -> fail(strings.failed)
      }
    } catch (cancel: CancellationException) {
      throw cancel
    } catch (error: FleetException) {
      if (ticket != requestTicket) return
      when (error.code) {
        FleetErrorCode.UNAUTHORIZED, FleetErrorCode.SESSION_ENDED -> block(MemoryBlockReason.UNAUTHORIZED)
        FleetErrorCode.ACCESS_DENIED -> block(MemoryBlockReason.FORBIDDEN)
        else -> if (error.httpStatus == 404) {
          block(MemoryBlockReason.COMMODORE_NOT_FOUND)
        } else {
          fail(strings.failed)
        }
      }
    } catch (_: Throwable) {
      if (ticket != requestTicket) return
      fail(strings.failed)
    } finally {
      if (ticket == requestTicket) {
        _state.update { it.copy(isRefreshing = false) }
      }
    }
  }

  private fun fail(message: String) {
    _state.update { current ->
      if (current.entries.isEmpty()) {
        current.copy(phase = MemoryPhase.Failed(message), isRefreshing = false, inlineError = null)
      } else {
        current.copy(phase = MemoryPhase.Loaded, isRefreshing = false, inlineError = message)
      }
    }
  }

  private fun block(reason: MemoryBlockReason) {
    loadJob?.cancel()
    loadJob = null
    _state.update { current ->
      current.copy(
        phase = MemoryPhase.Blocked(reason),
        entries = emptyList(),
        trail = emptyList(),
        selectedSource = null,
        inlineError = null,
        isRefreshing = false,
      )
    }
  }
}

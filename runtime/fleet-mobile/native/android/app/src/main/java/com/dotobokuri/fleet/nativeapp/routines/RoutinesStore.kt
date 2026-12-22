package com.dotobokuri.fleet.nativeapp.routines

import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreStreamEvent
import com.dotobokuri.fleet.nativeapp.conversation.HubSignal
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import org.json.JSONObject
import kotlinx.coroutines.launch

internal data class RoutinesUiState(
  val snapshot: CommodoreRoutinesSnapshot? = null,
  val isLoading: Boolean = false,
  val isRefreshing: Boolean = false,
  val isBusy: Boolean = false,
  val notice: String? = null,
  val errorMessage: String? = null,
) {
  val routines: List<CommodoreRoutine> get() = snapshot?.routines.orEmpty()
}

internal class CommodoreRoutinesController(
  private val session: ConsoleSessionHandle,
  private val commodoreId: String,
  val strings: RoutinesStrings = RoutinesStrings.current(),
) {
  private val _state = MutableStateFlow(RoutinesUiState())
  val state: StateFlow<RoutinesUiState> = _state.asStateFlow()

  fun clearNotice() {
    _state.update { it.copy(notice = null) }
  }

  fun clearError() {
    _state.update { it.copy(errorMessage = null) }
  }

  /**
   * Subscribes to the login's `commodore` WebSocket event hub so routine additions, toggles,
   * removals, and next-run updates from console or agent turns reflect in real time.
   */
  fun observeRealtime(scope: CoroutineScope): () -> Unit {
    val hub = session.conversationEvents ?: return {}
    var pendingReload: Job? = null
    val scheduleReload: () -> Unit = {
      if (pendingReload?.isActive != true) {
        pendingReload = scope.launch {
          delay(150L)
          if (session.isValid && !_state.value.isBusy) {
            load(isPullRefresh = false, silent = true)
          }
        }
      }
    }
    val unsubscribe = hub.subscribe(commodoreId) { signal ->
      when (signal) {
        HubSignal.Ready -> scheduleReload()
        is HubSignal.Event -> when (signal.event) {
          is CommodoreStreamEvent.StateUpdated,
          is CommodoreStreamEvent.RunChanged -> scheduleReload()
          is CommodoreStreamEvent.Removed -> {
            pendingReload?.cancel()
            _state.update { it.copy(snapshot = null, errorMessage = strings.commodoreInactive) }
          }
          else -> Unit
        }
        HubSignal.Gap, is HubSignal.Objective -> Unit
      }
    }
    return {
      pendingReload?.cancel()
      unsubscribe()
    }
  }

  suspend fun load(isPullRefresh: Boolean = false, silent: Boolean = false) {
    if (!session.isValid || session.accessGrade != "full") {
      if (!silent) {
        _state.update { it.copy(isLoading = false, isRefreshing = false, errorMessage = strings.accessDenied) }
      }
      return
    }
    if (!silent) {
      _state.update {
        it.copy(
          isLoading = !isPullRefresh && it.snapshot == null,
          isRefreshing = isPullRefresh,
          errorMessage = null,
        )
      }
    }
    try {
      val payload = JSONObject().put("commodoreId", commodoreId).toString().encodeToByteArray()
      val response = session.post(ConsoleRoute.COMMODORE_STATE, payload)
      val snapshot = parseStateResponse(response)
      _state.update {
        it.copy(
          snapshot = snapshot,
          isLoading = false,
          isRefreshing = false,
          errorMessage = if (silent) it.errorMessage else null,
        )
      }
    } catch (ce: CancellationException) {
      throw ce
    } catch (error: Throwable) {
      if (!silent) {
        _state.update {
          it.copy(
            isLoading = false,
            isRefreshing = false,
            errorMessage = describe(error),
          )
        }
      }
    }
  }

  suspend fun toggle(routine: CommodoreRoutine, enabled: Boolean): Boolean {
    if (_state.value.isBusy) return false
    if (!session.isValid || session.accessGrade != "full") {
      _state.update { it.copy(errorMessage = strings.accessDenied) }
      return false
    }
    _state.update { it.copy(isBusy = true, errorMessage = null) }
    return try {
      val payload = JSONObject()
        .put("commodoreId", commodoreId)
        .put("routineId", routine.id)
        .put("enabled", enabled)
        .toString()
        .encodeToByteArray()
      val response = session.post(ConsoleRoute.COMMODORE_ROUTINE_TOGGLE, payload)
      val snapshot = parseStateResponse(response)
      _state.update {
        it.copy(
          snapshot = snapshot,
          isBusy = false,
          notice = if (enabled) strings.enabled else strings.paused,
        )
      }
      true
    } catch (ce: CancellationException) {
      _state.update { it.copy(isBusy = false) }
      throw ce
    } catch (error: Throwable) {
      _state.update { it.copy(isBusy = false, errorMessage = describe(error)) }
      false
    }
  }

  suspend fun runNow(routine: CommodoreRoutine): Boolean {
    if (_state.value.isBusy || !routine.enabled) return false
    if (!session.isValid || session.accessGrade != "full") {
      _state.update { it.copy(errorMessage = strings.accessDenied) }
      return false
    }
    _state.update { it.copy(isBusy = true, errorMessage = null) }
    return try {
      val prompt = strings.runNowPrompt(routine)
      val payload = JSONObject()
        .put("commodoreId", commodoreId)
        .put("text", prompt)
        .toString()
        .encodeToByteArray()
      val response = session.post(ConsoleRoute.MESSAGE, payload, UUID.randomUUID())
      if (response.status !in 200..299) {
        throw RoutinesWireException(
          status = response.status,
          serverCode = RoutinesWire.decodeErrorCode(response.body),
        )
      }
      _state.update { it.copy(isBusy = false, notice = strings.ranNow) }
      true
    } catch (ce: CancellationException) {
      _state.update { it.copy(isBusy = false) }
      throw ce
    } catch (error: Throwable) {
      _state.update { it.copy(isBusy = false, errorMessage = describe(error)) }
      false
    }
  }

  suspend fun remove(routine: CommodoreRoutine): Boolean {
    if (_state.value.isBusy) return false
    if (!session.isValid || session.accessGrade != "full") {
      _state.update { it.copy(errorMessage = strings.accessDenied) }
      return false
    }
    _state.update { it.copy(isBusy = true, errorMessage = null) }
    return try {
      val payload = JSONObject()
        .put("commodoreId", commodoreId)
        .put("routineId", routine.id)
        .toString()
        .encodeToByteArray()
      val response = session.post(ConsoleRoute.COMMODORE_ROUTINE_REMOVE, payload)
      val snapshot = parseStateResponse(response)
      _state.update {
        it.copy(
          snapshot = snapshot,
          isBusy = false,
          notice = strings.removed,
        )
      }
      true
    } catch (ce: CancellationException) {
      _state.update { it.copy(isBusy = false) }
      throw ce
    } catch (error: Throwable) {
      _state.update { it.copy(isBusy = false, errorMessage = describe(error)) }
      false
    }
  }

  private fun parseStateResponse(response: ConsoleJSONResponse): CommodoreRoutinesSnapshot {
    if (response.status !in 200..299) {
      throw RoutinesWireException(
        status = response.status,
        serverCode = RoutinesWire.decodeErrorCode(response.body),
      )
    }
    return RoutinesWire.decodeSnapshot(response.body, commodoreId)
  }

  private fun describe(error: Throwable): String {
    if (error is RoutinesWireException) {
      if (error.serverCode == "commodore_inactive" || error.serverCode == "commodore_disabled") {
        return strings.commodoreInactive
      }
      return strings.failed(error.serverCode ?: error.status?.let { "http_$it" } ?: "invalid_response")
    }
    if (error is FleetException) {
      if (error.code == FleetErrorCode.ACCESS_DENIED ||
        error.code == FleetErrorCode.UNAUTHORIZED ||
        error.code == FleetErrorCode.SESSION_ENDED
      ) {
        return strings.accessDenied
      }
      return strings.failed(error.code.name.lowercase())
    }
    return strings.failed(error.message ?: "failed")
  }
}

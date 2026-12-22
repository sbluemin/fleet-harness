package com.dotobokuri.fleet.nativeapp.remote

import androidx.compose.runtime.compositionLocalOf
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

internal const val BROWSER_HANDOFF_EXTEND_MS = 120_000L
internal const val BROWSER_HANDOFF_EXTEND_CONFIRM_TIMEOUT_MS = 6_000L

internal enum class ComputerStopStatus {
  STOPPING,
  FAILED,
}

internal enum class BrowserExtendStatus {
  EXTENDING,
  FAILED,
}

internal val LocalRemoteActions = compositionLocalOf<RemoteActionsController?> { null }

/**
 * Session-scoped coordinator for full-access remote actions:
 * - Individual computer-use operator stop (`POST /api/v1/computer-use/stop-operator`)
 * - Browser handoff wait-time extension (`POST /api/v1/browser/objectives/global/control`)
 */
internal class RemoteActionsController(
  private val isFullSession: () -> Boolean,
  private val remoteState: StateFlow<RemoteState>,
  private val postStopOperator: suspend (String) -> ConsoleJSONResponse,
  private val refreshObjectiveUse: suspend () -> Unit,
  private val postBrowserExtend: suspend (String, Long) -> ConsoleJSONResponse,
  private val extendConfirmTimeoutMs: Long = BROWSER_HANDOFF_EXTEND_CONFIRM_TIMEOUT_MS,
  private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default),
) {
  constructor(session: ConsoleSessionHandle) : this(
    isFullSession = { session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL },
    remoteState = session.remoteState.state,
    postStopOperator = session::stopComputerOperator,
    refreshObjectiveUse = session.remoteState::refreshUse,
    postBrowserExtend = session::extendBrowserHandoff,
  )

  private val _stopStates = MutableStateFlow<Map<String, ComputerStopStatus>>(emptyMap())
  val stopStates: StateFlow<Map<String, ComputerStopStatus>> = _stopStates.asStateFlow()

  private val _extendStates = MutableStateFlow<Map<String, BrowserExtendStatus>>(emptyMap())
  val extendStates: StateFlow<Map<String, BrowserExtendStatus>> = _extendStates.asStateFlow()

  private val stateLock = Any()
  private val inFlightStops = mutableMapOf<String, Job>()
  private val inFlightExtends = mutableMapOf<String, Job>()

  private val pruneJob: Job = scope.launch {
    remoteState.collect { snapshot ->
      val activeSpaces = snapshot.handoffs.mapTo(mutableSetOf()) { it.spaceId }
      val activeOperators = snapshot.use?.operators?.mapTo(mutableSetOf()) { it.id }.orEmpty()
      synchronized(stateLock) {
        val currentExtends = _extendStates.value
        val prunedExtends = currentExtends.filterKeys { it in activeSpaces || it in inFlightExtends }
        if (prunedExtends.size != currentExtends.size) _extendStates.value = prunedExtends

        val currentStops = _stopStates.value
        val prunedStops = currentStops.filterKeys { it in activeOperators || it in inFlightStops }
        if (prunedStops.size != currentStops.size) _stopStates.value = prunedStops
      }
    }
  }

  /**
   * 1-tap immediate individual operator stop.
   * Locks until the call (and any 404 objective-use reconciliation) finishes.
   * On 403/5xx/other failures/network errors, unlocks and surfaces [ComputerStopStatus.FAILED]
   * instead of silently reverting.
   */
  fun stopOperator(operatorId: String): Boolean {
    if (operatorId.isBlank() || !isFullSession()) return false
    val job: Job = synchronized(stateLock) {
      if (operatorId in inFlightStops) return false
      _stopStates.update { it + (operatorId to ComputerStopStatus.STOPPING) }
      val created = scope.launch(start = CoroutineStart.LAZY) {
        var failed = false
        try {
          val response = postStopOperator(operatorId)
          when (response.status) {
            in 200..299 -> failed = false
            404 -> {
              // Already ended on host: reconcile via GET /api/v1/objective-use without falling back to global stop.
              failed = false
              if (isFullSession()) refreshObjectiveUse()
            }
            else -> {
              // 403 / 5xx / other non-2xx failure: unlock and show failure notice.
              failed = true
            }
          }
        } catch (cancel: CancellationException) {
          throw cancel
        } catch (_: Exception) {
          // Network/transport failure: unlock and show failure notice.
          failed = true
        } finally {
          synchronized(stateLock) {
            inFlightStops.remove(operatorId)
            val stillPresent = remoteState.value.use?.operators?.any { it.id == operatorId } == true
            _stopStates.update { current ->
              if (failed && isFullSession() && stillPresent) {
                current + (operatorId to ComputerStopStatus.FAILED)
              } else {
                current - operatorId
              }
            }
          }
        }
      }
      inFlightStops[operatorId] = created
      created
    }
    job.start()
    return true
  }

  /**
   * Extends a browser handoff by +2 minutes (`extendMs = 120000`).
   * Locks immediately and counts success ONLY when `browser:state` updates
   * `attention.expiresAt` to a value strictly greater than [previousExpiresAt].
   */
  fun extendBrowserHandoff(spaceId: String, previousExpiresAt: Long): Boolean {
    if (spaceId.isBlank() || previousExpiresAt <= 0L || !isFullSession()) return false
    val job: Job = synchronized(stateLock) {
      if (spaceId in inFlightExtends) return false
      _extendStates.update { it + (spaceId to BrowserExtendStatus.EXTENDING) }
      val created = scope.launch(start = CoroutineStart.LAZY) {
        var succeeded = false
        try {
          val response = postBrowserExtend(spaceId, BROWSER_HANDOFF_EXTEND_MS)
          if (response.status in 200..299 && isFullSession()) {
            val outcome = withTimeoutOrNull(extendConfirmTimeoutMs) {
              remoteState.first { snapshot ->
                val current = snapshot.handoffs.find { it.spaceId == spaceId }
                current == null || (current.expiresAt != null && current.expiresAt > previousExpiresAt)
              }
            }
            val confirmed = outcome?.handoffs?.find { it.spaceId == spaceId }?.expiresAt
            succeeded = confirmed != null && confirmed > previousExpiresAt
          }
        } catch (cancel: CancellationException) {
          throw cancel
        } catch (_: Exception) {
          succeeded = false
        } finally {
          synchronized(stateLock) {
            inFlightExtends.remove(spaceId)
            _extendStates.update { current ->
              if (succeeded) {
                current - spaceId
              } else {
                current + (spaceId to BrowserExtendStatus.FAILED)
              }
            }
          }
        }
      }
      inFlightExtends[spaceId] = created
      created
    }
    job.start()
    return true
  }

  fun dispose() {
    synchronized(stateLock) {
      inFlightStops.values.forEach { it.cancel() }
      inFlightStops.clear()
      inFlightExtends.values.forEach { it.cancel() }
      inFlightExtends.clear()
      _stopStates.value = emptyMap()
      _extendStates.value = emptyMap()
    }
    pruneJob.cancel()
    scope.cancel()
  }
}

internal fun stopButtonLabel(targetName: String?, multiple: Boolean, ko: Boolean): String {
  val stop = if (ko) "중지" else "Stop"
  val trimmed = targetName?.trim()?.takeIf { it.isNotEmpty() }
  return if (multiple && trimmed != null) "$trimmed · $stop" else stop
}

internal fun stopButtonContentDescription(targetName: String?, ko: Boolean): String {
  val trimmed = targetName?.trim()?.takeIf { it.isNotEmpty() }
  return when {
    trimmed != null && ko -> "$trimmed 컴퓨터 사용 중지"
    trimmed != null -> "Stop Computer Use for $trimmed"
    ko -> "컴퓨터 사용 중지"
    else -> "Stop Computer Use"
  }
}

internal fun computerStopFailureMessage(ko: Boolean): String = if (ko) "멈추지 못했어요" else "Couldn't stop"

internal fun browserExtendButtonLabel(ko: Boolean): String = if (ko) "+2분 연장" else "+2m"

internal fun browserExtendFailureMessage(ko: Boolean): String = if (ko) "연장하지 못했어요" else "Couldn't extend"

internal fun browserUntitledTab(ko: Boolean): String = if (ko) "제목 없는 탭" else "Untitled tab"

internal fun browserLoadingPreviewLabel(ko: Boolean): String = if (ko) "탭 화면을 불러오는 중…" else "Loading tab preview…"

internal fun browserPreviewUnavailableLabel(ko: Boolean): String = if (ko) "미리보기를 불러올 수 없어요" else "Preview unavailable"

internal fun browserActionLabel(action: String?, ko: Boolean): String = when (action) {
  "navigate" -> if (ko) "페이지 이동 중" else "Navigating"
  "act", "computer" -> if (ko) "페이지 조작 중" else "Interacting with page"
  "form_input" -> if (ko) "입력하는 중" else "Filling form"
  "wait_for" -> if (ko) "기다리는 중" else "Waiting"
  "observe", "read_page", "find", "get_page_text" -> if (ko) "페이지 읽는 중" else "Reading page"
  "capture" -> if (ko) "화면 확인 중" else "Capturing screen"
  "resize_window" -> if (ko) "화면 크기 조정 중" else "Resizing viewport"
  "tabs_create", "tabs_select", "tabs_close", "tabs_context", "compare_tabs" ->
    if (ko) "탭 관리 중" else "Managing tabs"
  "read_console_messages", "read_network_requests", "javascript_tool" ->
    if (ko) "페이지 확인 중" else "Inspecting page"
  "browser_batch" -> if (ko) "연속 작업 중" else "Running actions"
  "handoff" -> if (ko) "내 조치 필요" else "Needs your action"
  else -> if (ko) "에이전트가 제어 중" else "Agent is in control"
}

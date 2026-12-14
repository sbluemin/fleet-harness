package com.dotobokuri.fleet.nativeapp.ui

import android.app.Application
import android.os.Build
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.dotobokuri.fleet.nativeapp.data.AccessLink
import com.dotobokuri.fleet.nativeapp.data.AvatarBookSync
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

sealed interface FleetUiState {
  data class Disconnected(
    val linkInput: String = "",
    val isConnecting: Boolean = false,
    val errorMessage: String? = null,
  ) : FleetUiState

  data class Connected(
    val console: SavedConsole,
    val commodores: List<CommodoreItem>,
    val isRefreshing: Boolean = false,
    val errorMessage: String? = null,
    val avatarLooks: Map<String, AvatarLook> = emptyMap(),
    val sessionId: Long = 0L,
  ) : FleetUiState
}

/**
 * Holds session state strictly in process memory (Stage 1 parity with iOS).
 * Each connection owns a distinct [activeSessionId]; disconnecting bumps the id and clears
 * cookies immediately so any in-flight refresh response is discarded without restoring cookies.
 */
class FleetViewModel(application: Application) : AndroidViewModel(application) {
  private val client = FleetRemoteClient()
  private val avatarBookSync = AvatarBookSync(viewModelScope, Dispatchers.IO, client::fetchAvatars)
  private var activeSessionId: Long = 0L
  private var activeListGeneration: Long = 0L
  private var activeCookies: Map<String, String> = emptyMap()

  private val _uiState = MutableStateFlow<FleetUiState>(FleetUiState.Disconnected())
  val uiState: StateFlow<FleetUiState> = _uiState.asStateFlow()

  fun onLinkInputChange(value: String) {
    val current = _uiState.value as? FleetUiState.Disconnected ?: return
    _uiState.value = current.copy(linkInput = value, errorMessage = null)
  }

  fun connect() {
    val current = _uiState.value as? FleetUiState.Disconnected ?: return
    if (current.isConnecting) return
    val rawLink = current.linkInput.trim()
    if (rawLink.isEmpty()) {
      _uiState.value = current.copy(errorMessage = "연결 링크를 입력해 주세요.")
      return
    }

    val attemptSessionId = ++activeSessionId
    _uiState.value = current.copy(isConnecting = true, errorMessage = null)

    viewModelScope.launch {
      try {
        val target = AccessLink.parse(rawLink)
        val savedConsole = target.toSavedConsole()
        val deviceName = buildDeviceName()

        val (commodores, cookies) = withContext(Dispatchers.IO) {
          val joinResult = client.join(
            target = savedConsole,
            token = target.token,
            deviceName = deviceName,
            existingCookies = emptyMap(),
          )
          val listResult = client.fetchCommodores(
            target = savedConsole,
            cookies = joinResult.cookies,
          )
          listResult.commodores to listResult.cookies
        }

        if (activeSessionId != attemptSessionId) return@launch
        val listGeneration = ++activeListGeneration
        activeCookies = cookies
        _uiState.value = FleetUiState.Connected(
          sessionId = attemptSessionId,
          console = savedConsole,
          commodores = commodores,
          avatarLooks = emptyMap(),
          isRefreshing = false,
          errorMessage = null,
        )
        requestAvatarsAsync(
          sessionId = attemptSessionId,
          listGeneration = listGeneration,
          console = savedConsole,
          cookiesSnapshot = cookies,
        )
      } catch (e: FleetException) {
        if (activeSessionId != attemptSessionId) return@launch
        val latest = _uiState.value as? FleetUiState.Disconnected ?: return@launch
        _uiState.value = latest.copy(
          isConnecting = false,
          errorMessage = e.userMessageKo(),
        )
      } catch (_: Exception) {
        if (activeSessionId != attemptSessionId) return@launch
        val latest = _uiState.value as? FleetUiState.Disconnected ?: return@launch
        _uiState.value = latest.copy(
          isConnecting = false,
          errorMessage = FleetException(FleetErrorCode.UNREACHABLE).userMessageKo(),
        )
      }
    }
  }

  fun refresh() {
    val current = _uiState.value as? FleetUiState.Connected ?: return
    if (current.isRefreshing) return

    val sessionId = activeSessionId
    val cookiesSnapshot = activeCookies.toMap()
    _uiState.value = current.copy(isRefreshing = true, errorMessage = null)

    viewModelScope.launch {
      try {
        val (commodores, updatedCookies) = withContext(Dispatchers.IO) {
          val result = client.fetchCommodores(current.console, cookiesSnapshot)
          result.commodores to result.cookies
        }
        if (activeSessionId != sessionId) return@launch
        val listGeneration = ++activeListGeneration
        activeCookies = updatedCookies
        val latest = _uiState.value as? FleetUiState.Connected ?: return@launch
        _uiState.value = latest.copy(
          commodores = commodores,
          isRefreshing = false,
          errorMessage = null,
        )
        requestAvatarsAsync(
          sessionId = sessionId,
          listGeneration = listGeneration,
          console = current.console,
          cookiesSnapshot = updatedCookies,
        )
      } catch (e: FleetException) {
        if (activeSessionId != sessionId) return@launch
        if (e.code == FleetErrorCode.UNAUTHORIZED || e.code == FleetErrorCode.ACCESS_DENIED) {
          activeSessionId += 1
          activeListGeneration += 1
          avatarBookSync.invalidate(activeSessionId, activeListGeneration)
          activeCookies = emptyMap()
          _uiState.value = FleetUiState.Disconnected(errorMessage = e.userMessageKo())
        } else {
          val latest = _uiState.value as? FleetUiState.Connected ?: return@launch
          _uiState.value = latest.copy(
            isRefreshing = false,
            errorMessage = e.userMessageKo(),
          )
        }
      } catch (_: Exception) {
        if (activeSessionId != sessionId) return@launch
        val latest = _uiState.value as? FleetUiState.Connected ?: return@launch
        _uiState.value = latest.copy(
          isRefreshing = false,
          errorMessage = FleetException(FleetErrorCode.UNREACHABLE).userMessageKo(),
        )
      }
    }
  }

  fun disconnect() {
    activeSessionId += 1
    activeListGeneration += 1
    avatarBookSync.invalidate(activeSessionId, activeListGeneration)
    activeCookies = emptyMap()
    _uiState.value = FleetUiState.Disconnected()
  }

  private fun requestAvatarsAsync(
    sessionId: Long,
    listGeneration: Long,
    console: SavedConsole,
    cookiesSnapshot: Map<String, String>,
  ) {
    avatarBookSync.syncForList(
      sessionId = sessionId,
      listGeneration = listGeneration,
      target = console,
      cookiesSnapshot = cookiesSnapshot,
    ) { avatars ->
      if (activeSessionId != sessionId || activeListGeneration != listGeneration) return@syncForList
      val latest = _uiState.value as? FleetUiState.Connected ?: return@syncForList
      _uiState.value = latest.copy(avatarLooks = avatars)
    }
  }

  private fun buildDeviceName(): String {
    val model = Build.MODEL?.trim().orEmpty()
    val manufacturer = Build.MANUFACTURER?.trim().orEmpty()
    val raw = when {
      model.isEmpty() -> "Android"
      manufacturer.isNotEmpty() && !model.startsWith(manufacturer, ignoreCase = true) -> "$manufacturer $model"
      else -> model
    }
    return raw.take(48)
  }
}

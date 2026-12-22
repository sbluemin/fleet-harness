package com.dotobokuri.fleet.nativeapp.settings

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import kotlinx.coroutines.CancellationException
import org.json.JSONObject

/**
 * Display-settings and console-extras transport bound strictly to an exact [ConsoleSessionHandle]
 * identity `(activeConsoleId, accountKey, sessionKey)` with live validity and `full` access checks.
 * Never looks up whichever console is currently active.
 */
internal class ConsoleSessionDisplaySettingsPort(
  private val resolveBoundHandle: (SettingsSessionBinding) -> ConsoleSessionHandle?,
) : DisplaySettingsPort, SettingsConsoleExtrasPort {

  override suspend fun getGlobalSettings(session: SettingsSessionBinding): DisplaySettingsHttpResponse {
    if (!session.isReadableNow()) {
      throw CancellationException("Display settings session is not readable")
    }
    val handle = requireMatchingHandle(session)
    val response = handle.readDisplaySettings()
    if (!session.isReadableNow() || requireMatchingHandle(session) !== handle) {
      throw CancellationException("Display settings session handle changed during read")
    }
    return DisplaySettingsHttpResponse(status = response.status, body = response.body)
  }

  override suspend fun putGlobalSettings(
    session: SettingsSessionBinding,
    body: ByteArray,
  ): DisplaySettingsHttpResponse {
    if (!session.isWritableNow()) {
      throw CancellationException("Display settings session is not writable")
    }
    val handle = requireMatchingHandle(session)
    val patchText = body.decodeToString(throwOnInvalidSequence = true)
    val response = when (patchText) {
      ADMIRAL_ENABLE_PATCH -> handle.setAdmiralEnabled(true)
      ADMIRAL_DISABLE_PATCH -> handle.setAdmiralEnabled(false)
      else -> handle.writeDisplaySetting(body)
    }
    if (!session.isWritableNow() || requireMatchingHandle(session) !== handle) {
      throw CancellationException("Display settings session handle changed during write")
    }
    return DisplaySettingsHttpResponse(status = response.status, body = response.body)
  }

  private companion object {
    const val ADMIRAL_ENABLE_PATCH = """{"experiments":{"admiral":true}}"""
    const val ADMIRAL_DISABLE_PATCH = """{"experiments":{"admiral":false}}"""
  }

  override suspend fun getConsoleStatus(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
    performRead(session) { it.readConsoleStatus() }

  override suspend fun checkConsoleUpdates(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
    performWrite(session) { it.post(ConsoleRoute.UPDATES_CHECK, "{}".encodeToByteArray()) }

  override suspend fun getQuotaSummary(
    session: SettingsSessionBinding,
    force: Boolean,
  ): DisplaySettingsHttpResponse =
    performRead(session) { it.readQuotaSummary(force = force) }

  override suspend fun getCachedQuotaSummary(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
    performRead(session) { it.readCachedQuotaSummary() }

  override suspend fun sendProviderRequest(
    session: SettingsSessionBinding,
    request: SettingsProviderRequest,
  ): DisplaySettingsHttpResponse =
    if (request.isRead) performRead(session) { it.sendProviderRequest(request) }
    else performWrite(session) { it.sendProviderRequest(request) }

  override suspend fun refreshAntigravityQuota(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
    performWrite(session) { it.post(ConsoleRoute.QUOTA_ANTIGRAVITY_REFRESH, "{}".encodeToByteArray()) }

  override suspend fun selectCodexAccount(
    session: SettingsSessionBinding,
    accountId: String,
  ): DisplaySettingsHttpResponse {
    val body = JSONObject().put("id", accountId).toString().encodeToByteArray()
    return performWrite(session) { it.post(ConsoleRoute.QUOTA_CODEX_SELECT, body) }
  }

  override suspend fun getModelRoster(
    session: SettingsSessionBinding,
    target: String,
  ): DisplaySettingsHttpResponse {
    val safeTarget = if (target == "agent") "agent" else "launch"
    return performRead(session) { it.readModelRoster(target = safeTarget) }
  }

  override suspend fun getReleaseNotes(
    session: SettingsSessionBinding,
    locale: String,
  ): DisplaySettingsHttpResponse {
    val safeLocale = if (locale == "ko") "ko" else "en"
    return performRead(session) { it.readReleaseNotes(locale = safeLocale) }
  }

  override suspend fun getAgentSettings(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
    performRead(session) { it.readAgentSettings() }

  override suspend fun putModelPoolSettings(
    session: SettingsSessionBinding,
    body: ByteArray,
  ): DisplaySettingsHttpResponse =
    performWrite(session) { it.writeModelPoolSettings(body) }

  private suspend fun performRead(
    session: SettingsSessionBinding,
    op: suspend (ConsoleSessionHandle) -> com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse,
  ): DisplaySettingsHttpResponse {
    if (!session.isReadableNow()) {
      throw CancellationException("Console extras session is not readable")
    }
    val handle = requireMatchingHandle(session)
    val response = op(handle)
    if (!session.isReadableNow() || requireMatchingHandle(session) !== handle) {
      throw CancellationException("Console extras session handle changed during read")
    }
    return DisplaySettingsHttpResponse(status = response.status, body = response.body)
  }

  private suspend fun performWrite(
    session: SettingsSessionBinding,
    op: suspend (ConsoleSessionHandle) -> com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse,
  ): DisplaySettingsHttpResponse {
    if (!session.isWritableNow()) {
      throw CancellationException("Console extras session is not writable")
    }
    val handle = requireMatchingHandle(session)
    val response = op(handle)
    if (!session.isWritableNow() || requireMatchingHandle(session) !== handle) {
      throw CancellationException("Console extras session handle changed during write")
    }
    return DisplaySettingsHttpResponse(status = response.status, body = response.body)
  }

  private fun requireMatchingHandle(session: SettingsSessionBinding): ConsoleSessionHandle {
    val handle = resolveBoundHandle(session)
      ?: throw CancellationException("Display settings session handle no longer bound")
    if (
      !handle.isValid ||
      handle.activeConsoleId != session.consoleId ||
      handle.accountKey != session.accountKey ||
      handle.sessionKey != session.sessionGeneration ||
      handle.accessGrade != ConsoleEntry.ACCESS_FULL
    ) {
      throw CancellationException("Display settings session handle invalidated or mismatched")
    }
    return handle
  }
}

internal fun ConsoleSessionHandle.toSettingsSessionBinding(
  isConnected: Boolean,
): SettingsSessionBinding = SettingsSessionBinding(
  consoleId = activeConsoleId,
  accountKey = accountKey,
  sessionGeneration = sessionKey,
  accessGrade = accessGrade,
  isConnected = isConnected,
  isReadOnly = accessGrade != ConsoleEntry.ACCESS_FULL,
  isValid = { isValid },
)

/**
 * Resolves [DisplaySettingsOwnerContext] without ever assuming the first console is home
 * and without ever falling back to the active console when a registered home is unavailable.
 */
internal fun buildMobileDisplayOwnerContext(
  homeRegistration: HomeRegistrationState,
  activeHandle: ConsoleSessionHandle?,
  activeConnected: Boolean,
  registeredHomeHandle: ConsoleSessionHandle? = null,
  registeredHomeConnected: Boolean = false,
): DisplaySettingsOwnerContext = DisplaySettingsOwnerContext(
  homeRegistration = homeRegistration,
  activeSession = activeHandle?.toSettingsSessionBinding(isConnected = activeConnected),
  registeredHomeSession = when (homeRegistration) {
    is HomeRegistrationState.RegisteredHome ->
      registeredHomeHandle
        ?.takeIf { it.activeConsoleId == homeRegistration.consoleId }
        ?.toSettingsSessionBinding(isConnected = registeredHomeConnected)
    HomeRegistrationState.Unresolved,
    HomeRegistrationState.NoHomeRegistered -> null
  },
)

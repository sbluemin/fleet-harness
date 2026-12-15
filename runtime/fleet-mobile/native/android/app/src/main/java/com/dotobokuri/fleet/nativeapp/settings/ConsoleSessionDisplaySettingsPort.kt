package com.dotobokuri.fleet.nativeapp.settings

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import kotlinx.coroutines.CancellationException

/**
 * Display-settings transport bound strictly to an exact [ConsoleSessionHandle] identity
 * `(activeConsoleId, accountKey, sessionKey)` with live validity and `full` access checks.
 * Never looks up whichever console is currently active.
 */
internal class ConsoleSessionDisplaySettingsPort(
  private val resolveBoundHandle: (SettingsSessionBinding) -> ConsoleSessionHandle?,
) : DisplaySettingsPort {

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
    val response = handle.writeDisplaySetting(body)
    if (!session.isWritableNow() || requireMatchingHandle(session) !== handle) {
      throw CancellationException("Display settings session handle changed during write")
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

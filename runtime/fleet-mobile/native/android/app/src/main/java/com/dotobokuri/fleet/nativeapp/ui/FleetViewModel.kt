package com.dotobokuri.fleet.nativeapp.ui

import android.app.Application
import android.os.Build
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.dotobokuri.fleet.nativeapp.attention.AttentionSessionRegistry
import com.dotobokuri.fleet.nativeapp.attention.AttentionStore
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionCoordinator
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.connections.EncryptedFileConsoleStore
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

enum class RosterValidationPhase { GAP, VERIFYING, VERIFIED, FAILED }

/**
 * Full-session preview barrier, not a loading indicator for individual row updates.
 * Compare epochs only within the same live session. A collector may skip GAP and
 * VERIFYING even when the new rows equal the old ones. Monitoring bypasses this gate.
 */
data class RosterValidation(val epoch: Long, val phase: RosterValidationPhase) {
  internal fun next(phase: RosterValidationPhase) = RosterValidation(epoch + 1, phase)
}

sealed interface FleetUiState {
  data class Disconnected(
    val linkInput: String = "",
    val isConnecting: Boolean = false,
    val errorMessage: String? = null,
    val consoles: List<ConsoleEntry> = emptyList(),
    val activeConsoleId: String? = null,
    val connectingConsoleId: String? = null,
    val repairTargetId: String? = null,
    val showAddForm: Boolean = false,
    val storageNotice: String? = null,
  ) : FleetUiState

  data class Connected(
    val console: SavedConsole,
    val commodores: List<CommodoreItem>,
    val isRefreshing: Boolean = false,
    val errorMessage: String? = null,
    val consoles: List<ConsoleEntry> = emptyList(),
    val session: ConsoleSessionHandle,
    val managerVisible: Boolean = false,
    val avatarLooks: Map<String, AvatarLook> = emptyMap(),
    val sessionId: Long,
    val rosterValidation: RosterValidation = RosterValidation(0L, RosterValidationPhase.VERIFYING),
  ) : FleetUiState {
    val activeConsoleId: String get() = session.activeConsoleId
    val sessionKey: String get() = session.sessionKey
    val accountKey: String get() = session.accountKey
    val accessGrade: String get() = session.accessGrade
    val isReadOnly: Boolean get() = accessGrade != ConsoleEntry.ACCESS_FULL
  }
}

class FleetViewModel(application: Application) : AndroidViewModel(application) {
  private val coordinator = ConsoleSessionCoordinator(
    scope = viewModelScope,
    store = EncryptedFileConsoleStore(application),
    transport = FleetRemoteClient(),
    deviceNameProvider = ::buildDeviceName,
  )

  val uiState: StateFlow<FleetUiState> = coordinator.uiState
  private val attentionRegistry = AttentionSessionRegistry()
  internal val attentionStore: StateFlow<AttentionStore?> = attentionRegistry.attentionStore

  init {
    viewModelScope.launch {
      uiState.collect { state ->
        val connected = state as? FleetUiState.Connected
        attentionRegistry.syncSession(connected?.session)
        if (
          connected != null &&
          connected.session.accessGrade == ConsoleEntry.ACCESS_FULL &&
          connected.rosterValidation.phase == RosterValidationPhase.VERIFIED
        ) {
          attentionRegistry.syncVerifiedRosterOwners(
            connected.session,
            connected.commodores.map { it.id },
          )
        }
      }
    }
    coordinator.initialize()
  }

  internal fun updateAttentionObjectives(session: ConsoleSessionHandle, owners: Map<String, String>) {
    attentionRegistry.updateObjectiveOwners(session, owners)
  }

  fun onLinkInputChange(value: String) = coordinator.onLinkInputChange(value)

  fun connect() = coordinator.connect()

  fun connectWithLink(rawLink: String) = coordinator.connectWithLink(rawLink)

  fun refresh() = coordinator.refresh()

  fun disconnect() = coordinator.disconnect()

  fun openConsoleManager() = coordinator.showConsoleManager(true)

  fun dismissConsoleManager() = coordinator.showConsoleManager(false)

  fun selectConsole(id: String) = coordinator.selectConsole(id)

  fun reopenConsole(id: String) = coordinator.reopenConsole(id)

  fun closeConsole(id: String) = coordinator.closeConsole(id)

  fun renameConsole(id: String, newLabel: String): Boolean = coordinator.renameConsole(id, newLabel)

  fun forgetConsole(id: String): Boolean = coordinator.forgetConsole(id)

  fun startRepair(id: String) = coordinator.startRepair(id)

  fun cancelRepair() = coordinator.cancelRepair()

  fun clearError() = coordinator.clearError()

  fun dismissStorageNotice() = coordinator.dismissStorageNotice()

  override fun onCleared() {
    attentionRegistry.clear()
    coordinator.clear()
    super.onCleared()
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

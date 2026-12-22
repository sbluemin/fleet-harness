package com.dotobokuri.fleet.nativeapp.ui

import android.app.Application
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceCursors
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceMemory
import android.os.Build
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.dotobokuri.fleet.nativeapp.admiral.AdmiralStore
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.job
import com.dotobokuri.fleet.nativeapp.attention.AttentionSessionRegistry
import com.dotobokuri.fleet.nativeapp.attention.AttentionStore
import com.dotobokuri.fleet.nativeapp.connections.ConnectionsStrings
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionCoordinator
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.connections.EncryptedFileConsoleStore
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreSidebarLayout
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBlockReason
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBoardController
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBoardUiState
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import com.dotobokuri.fleet.nativeapp.settings.ConsoleSessionDisplaySettingsPort
import com.dotobokuri.fleet.nativeapp.settings.DisplaySettingsOwnerContext
import com.dotobokuri.fleet.nativeapp.settings.HomeRegistrationState
import com.dotobokuri.fleet.nativeapp.settings.SettingsConsoleCardSummary
import com.dotobokuri.fleet.nativeapp.settings.SettingsCoordinator
import com.dotobokuri.fleet.nativeapp.settings.SettingsRegistry
import com.dotobokuri.fleet.nativeapp.settings.SharedPreferencesDeviceAppearanceStore
import com.dotobokuri.fleet.nativeapp.settings.buildMobileDisplayOwnerContext
import java.util.concurrent.ConcurrentHashMap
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
    /** A console-manager form error, such as an unreadable link. Not the live connection's health. */
    val managerError: String? = null,
    val avatarLooks: Map<String, AvatarLook> = emptyMap(),
    val sessionId: Long,
    val rosterValidation: RosterValidation = RosterValidation(0L, RosterValidationPhase.VERIFYING),
    val commodoreOrder: List<String> = emptyList(),
    val sidebarLayout: CommodoreSidebarLayout = CommodoreSidebarLayout.EMPTY,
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
    updating = { session ->
      session === observedSettingsSession && settingsCoordinator.extrasController?.state?.value?.updateProgress?.busy == true
    },
    stringsProvider = { ConnectionsStrings.forLocale(settingsCoordinator.state.value.resolvedLanguage.toLocale()) },
  )

  val uiState: StateFlow<FleetUiState> = coordinator.uiState
  private var taskForceLogin: Pair<ConsoleSessionHandle, TaskForceMemory>? = null

  internal fun taskForceMemory(session: ConsoleSessionHandle): TaskForceMemory {
    taskForceLogin?.takeIf { it.first === session }?.let { return it.second }
    taskForceLogin?.second?.clearDrafts()
    val prefs = TaskForceCursors.preferences(getApplication(), session.activeConsoleId)
    val memory = TaskForceMemory(TaskForceCursors(prefs), viewModelScope)
    taskForceLogin = session to memory
    session.onInvalidate {
      viewModelScope.launch {
        memory.clearDrafts()
        if (taskForceLogin?.first === session) taskForceLogin = null
      }
    }
    return memory
  }

  // Keep the draft and any in-flight send through Activity recreation, scoped to this exact login.
  private var admiral: AdmiralStore? = null
  internal fun bindAdmiral(session: ConsoleSessionHandle, strings: AttachmentStrings): AdmiralStore {
    admiral?.takeIf { it.session === session }?.let { return it }
    val context = viewModelScope.coroutineContext
    val job = SupervisorJob(context.job)
    session.onInvalidate { job.cancel() }
    return AdmiralStore(session, CoroutineScope(context + job), strings).also { admiral = it }
  }

  private val attentionRegistry = AttentionSessionRegistry()
  internal val attentionStore: StateFlow<AttentionStore?> = attentionRegistry.attentionStore

  private val objectivesBoardProvider = LoginScopedObjectivesBoardProvider(
    scope = viewModelScope,
    currentState = { uiState.value },
    languageProvider = { settingsCoordinator.state.value.resolvedLanguage.code },
  )

  private val boundSettingsHandles = ConcurrentHashMap<Triple<String, String, String>, ConsoleSessionHandle>()
  private var observedSettingsSession: ConsoleSessionHandle? = null
  private var detachSettingsSessionInvalidate: (() -> Unit)? = null
  private var detachSettingsAdmiralWatch: (() -> Unit)? = null
  private var detachSettingsModelsWatch: (() -> Unit)? = null
  private var settingsRegistrationVersion: Long = 0L

  private val mobileAppVersion: String? = runCatching {
    application.packageManager.getPackageInfo(application.packageName, 0).versionName
  }.getOrNull()?.takeIf { it.isNotBlank() }

  val settingsCoordinator: SettingsCoordinator = SettingsCoordinator(
    scope = viewModelScope,
    appearanceStore = SharedPreferencesDeviceAppearanceStore.create(application),
    displaySettingsPort = ConsoleSessionDisplaySettingsPort(
      resolveBoundHandle = { binding ->
        boundSettingsHandles[Triple(binding.consoleId, binding.accountKey, binding.sessionGeneration)]
      },
    ),
    initialOwnerContext = DisplaySettingsOwnerContext(
      homeRegistration = HomeRegistrationState.Unresolved,
    ),
    initialRegistry = SettingsRegistry(
      registrationVersion = 0L,
      rootEnabled = false,
      onOpenConsoleManager = ::openConsoleManager,
    ),
    mobileAppVersion = mobileAppVersion,
    onAdmiralExperimentConfirmed = { enabled ->
      admiral?.takeIf { it.session === observedSettingsSession }?.experiment(enabled)
    },
  )

  init {
    viewModelScope.launch {
      uiState.collect { state ->
        val connected = state as? FleetUiState.Connected
        if (admiral?.session !== connected?.session) admiral = null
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
        syncSettingsForState(connected)
      }
    }
    coordinator.initialize()
    objectivesBoardProvider.onUiStateChanged(uiState.value)
    viewModelScope.launch {
      uiState.collect(objectivesBoardProvider::onUiStateChanged)
    }
  }

  private fun syncSettingsForState(connected: FleetUiState.Connected?) {
    val session = connected?.session
    if (session !== observedSettingsSession) {
      detachSettingsSessionInvalidate?.invoke()
      detachSettingsSessionInvalidate = null
      detachSettingsAdmiralWatch?.invoke()
      detachSettingsAdmiralWatch = null
      detachSettingsModelsWatch?.invoke()
      detachSettingsModelsWatch = null
      boundSettingsHandles.clear()
      observedSettingsSession = session
      if (session != null) {
        val key = Triple(session.activeConsoleId, session.accountKey, session.sessionKey)
        boundSettingsHandles[key] = session
        detachSettingsSessionInvalidate = session.onInvalidate {
          onSessionInvalidated(session)
        }
        if (session.accessGrade == ConsoleEntry.ACCESS_FULL) {
          detachSettingsModelsWatch = session.conversationEvents?.watchModels { signal ->
            viewModelScope.launch {
              if (observedSettingsSession === session && session.isValid) {
                settingsCoordinator.extrasController?.onModelsSignal(signal)
              }
            }
          }
          detachSettingsAdmiralWatch = session.conversationEvents?.watchAdmiral { frame ->
            when {
              frame == null -> {
                viewModelScope.launch {
                  if (observedSettingsSession === session && session.isValid) {
                    settingsCoordinator.refreshAdmiralExperimentQuietly()
                  }
                }
              }
              frame.enabled != null -> {
                viewModelScope.launch {
                  if (observedSettingsSession === session && session.isValid) {
                    settingsCoordinator.applyRemoteAdmiralExperiment(frame.enabled)
                  }
                }
              }
            }
          }
        }
      }
    }

    val isLive = connected != null && connected.errorMessage == null && session?.isValid == true
    val ownerContext = buildMobileDisplayOwnerContext(
      // Native mobile currently has no registered home console slot; never assume consoles.first() is home.
      homeRegistration = HomeRegistrationState.NoHomeRegistered,
      activeHandle = session,
      activeConnected = isLive,
    )
    settingsCoordinator.syncOwnerContext(ownerContext, autoLoad = true)

    settingsCoordinator.updateConsoleCard(
      connected?.let {
        SettingsConsoleCardSummary(
          consoleId = it.activeConsoleId,
          name = it.console.label,
          isConnected = isLive,
        )
      },
    )

    val rootEnabled = connected != null && session?.isValid == true
    if (settingsCoordinator.state.value.registry.rootEnabled != rootEnabled) {
      settingsRegistrationVersion += 1L
      settingsCoordinator.syncRegistry(
        SettingsRegistry(
          registrationVersion = settingsRegistrationVersion,
          rootEnabled = rootEnabled,
          onOpenConsoleManager = ::openConsoleManager,
        ),
      )
    }
  }

  internal fun onSessionInvalidated(session: ConsoleSessionHandle) {
    val key = Triple(session.activeConsoleId, session.accountKey, session.sessionKey)
    boundSettingsHandles.remove(key, session)
    if (observedSettingsSession === session) {
      detachSettingsAdmiralWatch?.invoke()
      detachSettingsAdmiralWatch = null
      detachSettingsModelsWatch?.invoke()
      detachSettingsModelsWatch = null
      val ownerContext = buildMobileDisplayOwnerContext(
        homeRegistration = HomeRegistrationState.NoHomeRegistered,
        activeHandle = session,
        activeConnected = false,
      )
      settingsCoordinator.syncOwnerContext(ownerContext, autoLoad = false)
      if (settingsCoordinator.state.value.registry.rootEnabled) {
        settingsRegistrationVersion += 1L
        settingsCoordinator.syncRegistry(
          SettingsRegistry(
            registrationVersion = settingsRegistrationVersion,
            rootEnabled = false,
            onOpenConsoleManager = ::openConsoleManager,
          ),
        )
      }
    }
  }

  internal fun updateAttentionObjectives(session: ConsoleSessionHandle, owners: Map<String, String>) {
    attentionRegistry.updateObjectiveOwners(session, owners)
  }

  /**
   * Pure lookup for the single login-scoped [ObjectivesBoardController] matching [state] when the
   * current live login is valid, full-access, `VERIFIED`, and not auth-blocked; returns `null`
   * otherwise. Creation, binding, roster sync, `VERIFIED`-return resume, and teardown are driven
   * exclusively by [uiState] transitions and [onCleared], never by Compose render reads.
   */
  fun objectiveBoardFor(state: FleetUiState.Connected): ObjectivesBoardController? =
    objectivesBoardProvider.boardFor(state)

  fun onLinkInputChange(value: String) = coordinator.onLinkInputChange(value)

  fun connect() = coordinator.connect()

  fun connectWithLink(rawLink: String) = coordinator.connectWithLink(rawLink)

  fun refresh() = coordinator.refresh()

  internal fun applySidebarLayoutUpdate(
    session: ConsoleSessionHandle,
    commodores: List<CommodoreItem>? = null,
    order: List<String>? = null,
    sidebarLayout: CommodoreSidebarLayout? = null,
  ) = coordinator.applySidebarLayoutUpdate(session, commodores, order, sidebarLayout)

  fun disconnect() = coordinator.disconnect()

  fun openConsoleManager() = coordinator.showConsoleManager(true)

  fun dismissConsoleManager() = coordinator.showConsoleManager(false)

  fun selectConsole(id: String) = coordinator.selectConsole(id)

  fun reopenConsole(id: String) = coordinator.reopenConsole(id)

  fun closeConsole(id: String) = coordinator.closeConsole(id)

  fun renameConsole(id: String, newLabel: String): Boolean = coordinator.renameConsole(id, newLabel)

  fun forgetConsole(id: String): Boolean {
    if (!coordinator.forgetConsole(id)) return false
    TaskForceCursors.preferences(getApplication(), id).edit().clear().apply()
    return true
  }

  fun startRepair(id: String) = coordinator.startRepair(id)

  fun cancelRepair() = coordinator.cancelRepair()

  fun clearError() = coordinator.clearError()

  fun dismissStorageNotice() = coordinator.dismissStorageNotice()

  override fun onCleared() {
    detachSettingsSessionInvalidate?.invoke()
    detachSettingsSessionInvalidate = null
    detachSettingsAdmiralWatch?.invoke()
    detachSettingsAdmiralWatch = null
    detachSettingsModelsWatch?.invoke()
    detachSettingsModelsWatch = null
    boundSettingsHandles.clear()
    observedSettingsSession = null
    settingsCoordinator.syncOwnerContext(
      DisplaySettingsOwnerContext(homeRegistration = HomeRegistrationState.Unresolved),
      autoLoad = false,
    )
    attentionRegistry.clear()
    objectivesBoardProvider.clear()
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

internal class LoginScopedObjectivesBoardProvider(
  private val scope: CoroutineScope,
  private val currentState: () -> FleetUiState,
  private val languageProvider: () -> String = ::defaultObjectivesBoardLanguage,
  private val controllerFactory: (CoroutineScope, (ObjectivesBlockReason) -> Unit) -> ObjectivesBoardController =
    { boardScope, onAuthBlocked ->
      ObjectivesBoardController(scope = boardScope, onAuthBlocked = onAuthBlocked)
    },
  private val bindController: (ObjectivesBoardController, FleetUiState.Connected, String) -> Unit =
    { controller, connected, language ->
      controller.bind(
        session = connected.session,
        commodoreIds = connected.commodores.map { it.id },
        language = language,
        singleOwner = false,
      )
    },
) {
  private data class LoginIdentity(
    val session: ConsoleSessionHandle,
    val sessionId: Long,
  ) {
    fun matches(otherSession: ConsoleSessionHandle, otherSessionId: Long): Boolean =
      session === otherSession && sessionId == otherSessionId
  }

  private data class Entry(
    val identity: LoginIdentity,
    val controller: ObjectivesBoardController,
    val detachInvalidation: () -> Unit,
    var lastBoundCommodoreIds: List<String>,
    var pendingVerifiedResume: Boolean = false,
  )

  private val lock = Any()
  // A deny/invalidate can arrive independently of the roster StateFlow. Invalidate both
  // Compose readers without making either of them create or dispose a controller.
  private val publishedEntry = androidx.compose.runtime.mutableStateOf<Entry?>(null)
  private var entry: Entry?
    get() = publishedEntry.value
    set(value) { publishedEntry.value = value }
  private var authBlockedLogin: LoginIdentity? = null
  private var cleared: Boolean = false

  /**
   * Side-effect-free lookup for consumers (Objectives screen, Search assembly). Never creates or
   * binds a controller; returns `null` during `GAP`/`VERIFYING`/`FAILED`, read-only, auth-blocked,
   * invalidated, or stale-login states.
   */
  fun boardFor(state: FleetUiState.Connected): ObjectivesBoardController? {
    val live = matchingLiveVerifiedFullLogin(state) ?: return null
    return synchronized(lock) {
      val current = entry ?: return null
      if (cleared || !current.identity.matches(live.session, live.sessionId) ||
        authBlockedLogin?.matches(live.session, live.sessionId) == true ||
        current.pendingVerifiedResume || isAuthBlockedState(current.controller.state.value)
      ) return null
      current.controller
    }
  }

  fun onUiStateChanged(state: FleetUiState) {
    if (state !is FleetUiState.Connected) {
      val toDispose = synchronized(lock) {
        authBlockedLogin = null
        val prev = entry
        entry = null
        prev
      }
      toDispose?.dispose()
      return
    }

    if (!isEligibleFullLogin(state)) {
      val toDispose = synchronized(lock) {
        if (!state.session.isValid) {
          authBlockedLogin = LoginIdentity(state.session, state.sessionId)
        } else if (authBlockedLogin?.matches(state.session, state.sessionId) == false) {
          authBlockedLogin = null
        }
        val prev = entry
        entry = null
        prev
      }
      toDispose?.dispose()
      return
    }

    var staleToDispose: Entry? = null
    var existingToSync: ObjectivesBoardController? = null
    var shouldBindExisting = false
    var shouldResumeExisting = false
    var shouldCreate = false
    val normalizedIds = state.commodores.map { it.id.trim() }.filter(String::isNotEmpty).distinct()

    synchronized(lock) {
      if (cleared) return
      val blocked = authBlockedLogin
      if (blocked != null) {
        if (blocked.matches(state.session, state.sessionId)) {
          staleToDispose = entry
          entry = null
          // Sticky auth block for this login: never re-bind or recreate on avatar/roster updates.
          return@synchronized
        } else {
          authBlockedLogin = null
        }
      }

      val current = entry
      if (current != null && !current.identity.matches(state.session, state.sessionId)) {
        staleToDispose = current
        entry = null
      }

      val active = entry
      if (active != null && isAuthBlockedState(active.controller.state.value)) {
        authBlockedLogin = active.identity
        staleToDispose = active
        entry = null
        return@synchronized
      }

      if (state.rosterValidation.phase != RosterValidationPhase.VERIFIED) {
        // Never create, bind, or prefetch during GAP/VERIFYING/FAILED; mark existing login for
        // a single onResume() once VERIFIED returns.
        if (active != null) {
          if (!active.pendingVerifiedResume) active.controller.coverForValidation()
          active.pendingVerifiedResume = true
        }
        return@synchronized
      }

      if (active != null) {
        val rosterChanged = active.lastBoundCommodoreIds != normalizedIds
        val needsResume = active.pendingVerifiedResume
        active.lastBoundCommodoreIds = normalizedIds
        active.pendingVerifiedResume = false
        existingToSync = active.controller
        shouldBindExisting = rosterChanged
        shouldResumeExisting = needsResume
      } else {
        shouldCreate = true
      }
    }

    staleToDispose?.dispose()

    val controllerToUpdate = existingToSync
    if (controllerToUpdate != null) {
      if (shouldBindExisting) {
        bindController(controllerToUpdate, state, languageProvider())
      }
      if (shouldResumeExisting && !isAuthBlocked(state.session, state.sessionId)) {
        controllerToUpdate.resumeAfterValidation()
      }
      return
    }

    if (!shouldCreate) return

    val identity = LoginIdentity(state.session, state.sessionId)
    val controller = controllerFactory(scope) { reason ->
      handleAuthBlocked(identity, reason)
    }
    val detach = state.session.onInvalidate {
      handleAuthBlocked(identity, ObjectivesBlockReason.SESSION_INVALIDATED)
    }
    val candidate = Entry(
      identity = identity,
      controller = controller,
      detachInvalidation = detach,
      lastBoundCommodoreIds = normalizedIds,
      pendingVerifiedResume = false,
    )

    var racedToDispose: Entry? = null
    var installed = false
    synchronized(lock) {
      if (!cleared &&
        authBlockedLogin?.matches(state.session, state.sessionId) != true &&
        isEligibleFullLogin(state) &&
        state.rosterValidation.phase == RosterValidationPhase.VERIFIED
      ) {
        val raced = entry
        if (raced != null && raced.identity.matches(state.session, state.sessionId)) {
          installed = false
        } else {
          racedToDispose = raced
          entry = candidate
          installed = true
        }
      }
    }

    racedToDispose?.dispose()
    if (!installed) {
      candidate.dispose()
      return
    }

    bindController(controller, state, languageProvider())
    if (!state.session.isValid || isAuthBlockedState(controller.state.value)) {
      handleAuthBlocked(identity, ObjectivesBlockReason.SESSION_INVALIDATED)
    }
  }

  fun clear() {
    val toDispose = synchronized(lock) {
      cleared = true
      authBlockedLogin = null
      val prev = entry
      entry = null
      prev
    }
    toDispose?.dispose()
  }

  private fun handleAuthBlocked(identity: LoginIdentity, reason: ObjectivesBlockReason) {
    if (reason == ObjectivesBlockReason.COMMODORE_DELETED) return
    val toDispose = synchronized(lock) {
      val current = entry
      if (current != null && !current.identity.matches(identity.session, identity.sessionId)) {
        return@synchronized null
      }
      val live = currentState() as? FleetUiState.Connected
      if (live != null && (live.session !== identity.session || live.sessionId != identity.sessionId)) {
        return@synchronized null
      }
      authBlockedLogin = identity
      if (current != null) {
        entry = null
        current
      } else {
        null
      }
    }
    toDispose?.dispose()
  }

  private fun isAuthBlocked(session: ConsoleSessionHandle, sessionId: Long): Boolean =
    synchronized(lock) {
      authBlockedLogin?.matches(session, sessionId) == true
    }

  private fun isAuthBlockedState(state: ObjectivesBoardUiState): Boolean =
    state is ObjectivesBoardUiState.Blocked && state.reason != ObjectivesBlockReason.COMMODORE_DELETED

  private fun matchingLiveVerifiedFullLogin(state: FleetUiState.Connected): FleetUiState.Connected? {
    if (state.rosterValidation.phase != RosterValidationPhase.VERIFIED) return null
    val live = currentState() as? FleetUiState.Connected ?: return null
    if (live.session !== state.session || live.sessionId != state.sessionId) return null
    if (live.rosterValidation.phase != RosterValidationPhase.VERIFIED) return null
    if (!isEligibleFullLogin(live)) return null
    return live
  }

  private fun isEligibleFullLogin(state: FleetUiState.Connected): Boolean =
    state.session.isValid &&
      !state.isReadOnly &&
      state.accessGrade == ConsoleEntry.ACCESS_FULL

  private fun Entry.dispose() {
    detachInvalidation()
    controller.clear()
  }
}

private fun defaultObjectivesBoardLanguage(): String =
  if (Locale.getDefault().language.equals("ko", ignoreCase = true)) "ko" else "en"

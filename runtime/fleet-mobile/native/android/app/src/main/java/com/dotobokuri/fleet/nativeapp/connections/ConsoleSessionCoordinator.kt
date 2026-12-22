package com.dotobokuri.fleet.nativeapp.connections

import com.dotobokuri.fleet.nativeapp.data.AccessLink
import com.dotobokuri.fleet.nativeapp.data.AvatarBookSync
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreListResult
import com.dotobokuri.fleet.nativeapp.data.CommodoreSidebarLayout
import com.dotobokuri.fleet.nativeapp.data.FleetCookiePolicy
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.FAILED
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.GAP
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.VERIFIED
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.VERIFYING
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

/**
 * Coordinates multi-console pairing, encrypted persistence, [ConsoleSessionHandle] ownership,
 * [AvatarBookSync] list-generation sync, generation-guarded switching, and monitoring routing.
 */
internal class ConsoleSessionCoordinator(
  private val scope: CoroutineScope,
  private val store: ConsoleStore,
  private val transport: ConsoleTransport,
  private val deviceNameProvider: () -> String,
  private val stringsProvider: () -> ConnectionsStrings = { ConnectionsStrings.forLocale() },
  private val idGenerator: () -> String = { UUID.randomUUID().toString() },
  private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
  private val updating: (ConsoleSessionHandle) -> Boolean = { false },
) {
  private val stateLock = Any()
  private val avatarBookSync = AvatarBookSync(scope, ioDispatcher, transport::fetchAvatars)

  private var loaded = false
  private var records: MutableList<PersistedConsoleRecord> = mutableListOf()
  private var lastActiveConsoleId: String? = null
  private var activeConsoleId: String? = null
  private var activeSessionCookies: Map<String, String> = emptyMap()
  private var activeSessionHandle: ConsoleSessionHandle? = null
  private var switchGeneration: Long = 0L
  private var listGeneration: Long = 0L
  private var activeJob: Job? = null

  // Invalidate individual in-flight reads independently of the public preview
  // barrier: redacting one owner must not block every other owner.
  private var rosterEpoch = 0L
  private var rosterInFlight = false
  private var rosterPending = false
  private val removedIds = mutableSetOf<String>()

  private val _uiState = MutableStateFlow<FleetUiState>(FleetUiState.Disconnected())
  val uiState: StateFlow<FleetUiState> = _uiState.asStateFlow()

  fun initialize() {
    val initGen = synchronized(stateLock) { switchGeneration }
    val loadResult = try {
      store.load()
    } catch (_: Exception) {
      updateDisconnected { it.copy(storageNotice = stringsProvider().storageUnavailable) }
      return
    }
    var autoAttachId: String? = null
    synchronized(stateLock) {
      if (switchGeneration != initGen) return
      loaded = true
      records = loadResult.snapshot.consoles.toMutableList()
      lastActiveConsoleId = loadResult.snapshot.lastActiveConsoleId
      val notice = if (loadResult.recoveredFromCorruptedStore) stringsProvider().storageUnreadableNotice else null
      val candidate = lastActiveConsoleId?.let { id -> records.firstOrNull { it.id == id } }
      if (candidate != null && candidate.state == ConsoleState.READY && !candidate.pairingCookie.isNullOrEmpty()) {
        autoAttachId = candidate.id
      }
      _uiState.value = FleetUiState.Disconnected(
        consoles = currentEntriesLocked(),
        storageNotice = notice,
      )
    }
    autoAttachId?.let { selectConsole(it) }
  }

  fun clear() = synchronized(stateLock) {
    bumpGenerationAndClearSessionLocked()
    activeConsoleId = null
  }

  fun onLinkInputChange(value: String) = updateDisconnected { it.copy(linkInput = value, errorMessage = null) }

  fun clearError() = synchronized(stateLock) {
    when (val s = _uiState.value) {
      is FleetUiState.Disconnected -> _uiState.value = s.copy(errorMessage = null)
      is FleetUiState.Connected -> _uiState.value = s.copy(errorMessage = null, managerError = null)
    }
  }

  fun dismissStorageNotice() = updateDisconnected { it.copy(storageNotice = null) }

  fun startRepair(consoleId: String) = synchronized(stateLock) {
    if (records.none { it.id == consoleId }) return
    val s = _uiState.value as? FleetUiState.Disconnected ?: return
    _uiState.value = s.copy(repairTargetId = consoleId, showAddForm = true, linkInput = "", errorMessage = null)
  }

  fun cancelRepair() = updateDisconnected {
    it.copy(repairTargetId = null, showAddForm = false, linkInput = "", errorMessage = null)
  }

  fun showConsoleManager(visible: Boolean) = synchronized(stateLock) {
    val current = _uiState.value as? FleetUiState.Connected ?: return
    _uiState.value = current.copy(managerVisible = visible, managerError = null)
  }

  fun connect() {
    val raw = synchronized(stateLock) {
      val s = _uiState.value as? FleetUiState.Disconnected ?: return
      if (s.isConnecting) return
      s.linkInput
    }
    connectWithLink(raw)
  }

  fun connectWithLink(rawLink: String) {
    val strings = stringsProvider()
    val trimmed = rawLink.trim()
    updateDisconnected { it.copy(linkInput = "") }
    if (!loaded) {
      updateDisconnected { it.copy(storageNotice = strings.storageUnavailable) }
      return
    }
    if (trimmed.isEmpty()) {
      updateDisconnected { it.copy(errorMessage = strings.emptyLinkError) }
      return
    }
    val target = try {
      AccessLink.parse(trimmed)
    } catch (e: FleetException) {
      val message = strings.describeError(e)
      synchronized(stateLock) {
        when (val s = _uiState.value) {
          // A bad link typed into the console manager leaves the live connection untouched.
          is FleetUiState.Connected -> _uiState.value = s.copy(managerError = message)
          is FleetUiState.Disconnected -> _uiState.value = s.copy(errorMessage = message)
        }
      }
      return
    }

    val savedConsole = target.toSavedConsole()
    val gen: Long
    val existingMatch: PersistedConsoleRecord?
    synchronized(stateLock) {
      gen = bumpGenerationAndClearSessionLocked()
      existingMatch = records.firstOrNull { it.matchesOriginPortPin(savedConsole) }
      activeConsoleId = existingMatch?.id
      val base = (_uiState.value as? FleetUiState.Disconnected) ?: FleetUiState.Disconnected()
      _uiState.value = base.copy(
        activeConsoleId = null,
        linkInput = "",
        isConnecting = true,
        connectingConsoleId = existingMatch?.id,
        errorMessage = null,
        consoles = currentEntriesLocked(),
      )
    }

    launchForGeneration(gen) {
      try {
        val existingCookies = existingMatch?.pairingCookie
          ?.let { mapOf(FleetCookiePolicy.pairingName(savedConsole.port) to it) }
          ?: emptyMap()

        val joinResult = withContext(ioDispatcher) {
          transport.join(savedConsole, target.token, deviceNameProvider(), existingCookies)
        }
        val accessGrade = requireAccessGrade(joinResult.access)
        val pairingCookie = joinResult.cookies[FleetCookiePolicy.pairingName(savedConsole.port)]
          ?.takeIf(String::isNotEmpty) ?: throw FleetException(FleetErrorCode.COOKIE_INVALID)
        val sessionKey = idGenerator()
        val newAccountKey = idGenerator()

        val committed = synchronized(stateLock) {
          if (switchGeneration != gen) return@launchForGeneration
          val updated = if (existingMatch != null) {
            val current = records.firstOrNull { it.id == existingMatch.id } ?: return@launchForGeneration
            current.copy(
              accountKey = newAccountKey,
              label = current.label.ifBlank { savedConsole.label },
              pairingCookie = pairingCookie,
              state = ConsoleState.READY,
              lastAccessGrade = accessGrade,
            )
          } else {
            PersistedConsoleRecord(
              id = idGenerator(),
              accountKey = newAccountKey,
              origin = savedConsole.origin,
              hostname = savedConsole.hostname,
              port = savedConsole.port,
              label = savedConsole.label,
              fingerprint = savedConsole.fingerprint,
              pairingCookie = pairingCookie,
              state = ConsoleState.READY,
              lastAccessGrade = accessGrade,
            )
          }
          val candidate = records.toMutableList()
          val idx = candidate.indexOfFirst { it.id == updated.id }
          if (idx >= 0) candidate[idx] = updated else candidate.add(updated)
          if (!trySaveSnapshotLocked(candidate, updated.id)) {
            failConnectingLocked(strings.persistFailed)
            return@launchForGeneration
          }
          records = candidate
          lastActiveConsoleId = updated.id
          commitConnectedLocked(gen, updated, joinResult.cookies, accessGrade, sessionKey)
        }

        loadRoster(committed)
      } catch (e: CancellationException) {
        throw e
      } catch (e: FleetException) {
        synchronized(stateLock) {
          if (switchGeneration == gen) failConnectingLocked(strings.describeError(e))
        }
      } catch (_: Exception) {
        synchronized(stateLock) {
          if (switchGeneration == gen) failConnectingLocked(strings.describeError(FleetException(FleetErrorCode.UNREACHABLE)))
        }
      }
    }
  }

  fun selectConsole(id: String) {
    val record = synchronized(stateLock) {
      val current = _uiState.value as? FleetUiState.Connected
      if (current?.activeConsoleId == id && current.session.isValid) {
        _uiState.value = current.copy(managerVisible = false)
        return
      }
      records.firstOrNull { it.id == id }
    } ?: return
    when (record.state) {
      ConsoleState.CLOSED -> synchronized(stateLock) {
        bumpGenerationAndClearSessionLocked()
        activeConsoleId = null
        _uiState.value = FleetUiState.Disconnected(
          consoles = currentEntriesLocked(),
          errorMessage = stringsProvider().closedBody,
        )
      }
      ConsoleState.UNPAIRED -> synchronized(stateLock) {
        bumpGenerationAndClearSessionLocked()
        activeConsoleId = null
        _uiState.value = FleetUiState.Disconnected(
          consoles = currentEntriesLocked(),
          repairTargetId = record.id,
          showAddForm = true,
          errorMessage = stringsProvider().unpairedBody,
        )
      }
      ConsoleState.READY -> {
        if (record.pairingCookie.isNullOrEmpty()) {
          tightenAndDisconnect(record.id, ConsoleState.UNPAIRED, stringsProvider().unpairedBody)
        } else {
          attachConsole(record, isReopen = false)
        }
      }
    }
  }

  fun reopenConsole(id: String) {
    val record = synchronized(stateLock) { records.firstOrNull { it.id == id } } ?: return
    if (record.state == ConsoleState.UNPAIRED || record.pairingCookie.isNullOrEmpty()) {
      startRepair(id)
    } else {
      attachConsole(record, isReopen = true)
    }
  }

  fun refresh() {
    val request = synchronized(stateLock) {
      requestRosterLocked(manualRefresh = true)
    } ?: return
    launchForGeneration(request.gen) { loadRoster(request) }
  }

  /**
   * Optimistically applies or rolls back sidebar section/order changes for the currently active login.
   * Guarded by session handle identity and full access so stale/read-only updates are ignored.
   */
  internal fun applySidebarLayoutUpdate(
    session: ConsoleSessionHandle,
    commodores: List<CommodoreItem>? = null,
    order: List<String>? = null,
    sidebarLayout: CommodoreSidebarLayout? = null,
  ) {
    synchronized(stateLock) {
      val current = _uiState.value as? FleetUiState.Connected ?: return
      if (current.session !== session || current.session !== activeSessionHandle ||
        !session.isValid || current.isReadOnly) return
      _uiState.value = current.copy(
        commodores = commodores?.filterNot { it.id in removedIds } ?: current.commodores,
        commodoreOrder = order ?: current.commodoreOrder,
        sidebarLayout = sidebarLayout ?: current.sidebarLayout,
      )
    }
  }

  private fun handleRosterEvent(gen: Long, event: HomeRosterEvent, id: String?) {
    val request = synchronized(stateLock) {
      val current = _uiState.value as? FleetUiState.Connected ?: return
      if (switchGeneration != gen || current.session !== activeSessionHandle ||
        !current.session.isValid || current.isReadOnly) return

      // Invalidate first. No request, including a failed one, may undo a newer
      // privacy boundary. A normal append only queues a follow-up, avoiding starvation.
      if (event != HomeRosterEvent.CHANGED) rosterEpoch++
      when (event) {
        HomeRosterEvent.GAP, HomeRosterEvent.READY -> {
          val phase = if (event == HomeRosterEvent.GAP) GAP else VERIFYING
          rosterPending = false
          _uiState.value = current.copy(
            commodores = current.commodores.map { it.copy(preview = null, lastAt = null) },
            rosterValidation = current.rosterValidation.next(phase),
            isRefreshing = false,
            errorMessage = if (current.rosterValidation.phase == FAILED) null else current.errorMessage,
          )
        }
        HomeRosterEvent.REMOVED -> {
          removedIds.add(requireNotNull(id))
          // An authoritative removal reconciles selection even during a failed/manual refresh.
          _uiState.value = current.copy(
            commodores = current.commodores.filterNot { it.id == id },
            isRefreshing = false,
            errorMessage = null,
          )
        }
        HomeRosterEvent.CLEARED, HomeRosterEvent.FORBIDDEN, HomeRosterEvent.NOT_FOUND -> {
          _uiState.value = current.copy(commodores = current.commodores.map {
            if (it.id == id) it.copy(preview = null, lastAt = null) else it
          })
        }
        HomeRosterEvent.CHANGED -> Unit
      }
      requestRosterLocked()
    } ?: return
    launchForGeneration(request.gen) { loadRoster(request) }
  }

  /**
   * A look the editor just saved on this login. The PUT answers with the whole stored book, so it replaces
   * the roster's book; a background read already in flight is older than this write and is dropped.
   */
  private fun publishSavedAvatarBook(gen: Long, book: Map<String, AvatarLook>) {
    synchronized(stateLock) {
      val current = _uiState.value as? FleetUiState.Connected ?: return
      if (switchGeneration != gen || current.session !== activeSessionHandle || !current.session.isValid) return
      listGeneration += 1
      avatarBookSync.invalidate(switchGeneration, listGeneration)
      _uiState.value = current.copy(avatarLooks = book)
    }
  }

  private fun requestRosterLocked(manualRefresh: Boolean = false): FetchTarget? {
    val current = _uiState.value as? FleetUiState.Connected ?: return null
    val validation = current.rosterValidation
    if (validation.phase == GAP || !current.session.isValid) return null
    if (manualRefresh && current.isRefreshing) return null
    val retry = validation.phase == FAILED
    if (manualRefresh || retry) {
      _uiState.value = current.copy(
        isRefreshing = manualRefresh,
        errorMessage = null,
        rosterValidation = if (retry) validation.next(VERIFYING) else validation,
      )
    }
    if (rosterInFlight) {
      rosterPending = true
      return null
    }
    rosterInFlight = true
    return FetchTarget(switchGeneration, current.activeConsoleId, current.console, current.accessGrade,
      activeSessionCookies.toMap(), rosterEpoch)
  }

  fun disconnect() = synchronized(stateLock) {
    val closingId = activeConsoleId
    bumpGenerationAndClearSessionLocked()
    activeConsoleId = null
    val persistNotice = closingId?.let {
      applyTightenStateLocked(it, ConsoleState.CLOSED, clearPairing = false, clearLastActive = true)
    }
    _uiState.value = FleetUiState.Disconnected(
      consoles = currentEntriesLocked(),
      storageNotice = persistNotice,
    )
  }

  fun closeConsole(id: String) = synchronized(stateLock) {
    val wasActive = activeConsoleId == id
    if (wasActive) {
      bumpGenerationAndClearSessionLocked()
      activeConsoleId = null
    }
    val persistNotice = applyTightenStateLocked(
      consoleId = id,
      newState = ConsoleState.CLOSED,
      clearPairing = false,
      clearLastActive = lastActiveConsoleId == id,
    )
    val entries = currentEntriesLocked()
    if (wasActive) {
      _uiState.value = FleetUiState.Disconnected(consoles = entries, storageNotice = persistNotice)
    } else {
      syncEntriesLocked(entries, persistNotice)
    }
  }

  fun renameConsole(id: String, newLabel: String): Boolean {
    val cleaned = AccessLink.cleanLabel(newLabel).take(MAX_LABEL_LENGTH)
    if (cleaned.isEmpty()) return false
    synchronized(stateLock) {
      val idx = records.indexOfFirst { it.id == id }
      if (idx < 0) return false
      val candidate = records.toMutableList()
      val updated = candidate[idx].copy(label = cleaned)
      candidate[idx] = updated
      if (!trySaveSnapshotLocked(candidate, lastActiveConsoleId)) {
        setErrorInCurrentStateLocked(stringsProvider().persistFailed)
        return false
      }
      records = candidate
      val entries = currentEntriesLocked()
      when (val s = _uiState.value) {
        is FleetUiState.Connected -> _uiState.value = s.copy(
          console = if (s.activeConsoleId == id) updated.toSavedConsole() else s.console,
          consoles = entries,
        )
        is FleetUiState.Disconnected -> _uiState.value = s.copy(consoles = entries)
      }
      return true
    }
  }

  fun forgetConsole(id: String): Boolean = synchronized(stateLock) {
    val idx = records.indexOfFirst { it.id == id }
    if (idx < 0) return false
    val wasActive = activeConsoleId == id
    val candidate = records.toMutableList().apply { removeAt(idx) }
    val nextLastActive = if (lastActiveConsoleId == id) null else lastActiveConsoleId
    if (!trySaveSnapshotLocked(candidate, nextLastActive)) {
      setErrorInCurrentStateLocked(stringsProvider().persistFailed)
      return false
    }
    if (wasActive) {
      bumpGenerationAndClearSessionLocked()
      activeConsoleId = null
    }
    records = candidate
    lastActiveConsoleId = nextLastActive
    val entries = currentEntriesLocked()
    if (wasActive) {
      _uiState.value = FleetUiState.Disconnected(consoles = entries)
    } else {
      when (val s = _uiState.value) {
        is FleetUiState.Connected -> _uiState.value = s.copy(consoles = entries)
        is FleetUiState.Disconnected -> _uiState.value = s.copy(
          consoles = entries,
          repairTargetId = if (s.repairTargetId == id) null else s.repairTargetId,
        )
      }
    }
    true
  }

  private fun attachConsole(record: PersistedConsoleRecord, isReopen: Boolean) {
    val gen: Long
    val sessionKey = idGenerator()
    synchronized(stateLock) {
      // Atomically invalidate prior handle, avatars, list, title, and session cookies.
      gen = bumpGenerationAndClearSessionLocked()
      activeConsoleId = record.id
      val entries = currentEntriesLocked()
      val base = (_uiState.value as? FleetUiState.Disconnected) ?: FleetUiState.Disconnected()
      _uiState.value = base.copy(
        isConnecting = true,
        connectingConsoleId = record.id,
        activeConsoleId = record.id,
        errorMessage = null,
        consoles = entries,
      )
    }

    launchForGeneration(gen) {
      try {
        val savedConsole = record.toSavedConsole()
        val pairingCookies = record.pairingCookie
          ?.let { mapOf(FleetCookiePolicy.pairingName(record.port) to it) }
          ?: emptyMap()
        val joinResult = withContext(ioDispatcher) {
          transport.join(savedConsole, null, deviceNameProvider(), pairingCookies)
        }
        val accessGrade = requireAccessGrade(joinResult.access)
        val rotatedPairing = joinResult.cookies[FleetCookiePolicy.pairingName(record.port)] ?: record.pairingCookie

        val committed = synchronized(stateLock) {
          if (switchGeneration != gen) return@launchForGeneration
          val idx = records.indexOfFirst { it.id == record.id }
          if (idx < 0) return@launchForGeneration
          val updated = records[idx].copy(
            pairingCookie = rotatedPairing,
            state = ConsoleState.READY,
            lastAccessGrade = accessGrade,
          )
          val candidate = records.toMutableList().apply { set(idx, updated) }
          val needsSave = isReopen || updated != records[idx] || lastActiveConsoleId != updated.id
          if (needsSave && !trySaveSnapshotLocked(candidate, updated.id)) {
            activeConsoleId = null
            failConnectingLocked(stringsProvider().persistFailed)
            return@launchForGeneration
          }
          records = candidate
          lastActiveConsoleId = updated.id
          commitConnectedLocked(gen, updated, joinResult.cookies, accessGrade, sessionKey)
        }

        loadRoster(committed)
      } catch (e: CancellationException) {
        throw e
      } catch (e: FleetException) {
        handleAttachError(gen, record.id, e)
      } catch (_: Exception) {
        handleAttachError(gen, record.id, FleetException(FleetErrorCode.UNREACHABLE))
      }
    }
  }

  private suspend fun loadRoster(first: FetchTarget) {
    var request = first
    while (true) {
      fetchCommodoresAndAvatars(request)
      request = synchronized(stateLock) {
        if (switchGeneration != first.gen) return
        rosterInFlight = false
        if (!rosterPending) return
        rosterPending = false
        requestRosterLocked()
      } ?: return
    }
  }

  private fun currentRosterLocked(snap: FetchTarget): FleetUiState.Connected? {
    val current = _uiState.value as? FleetUiState.Connected ?: return null
    if (switchGeneration != snap.gen || rosterEpoch != snap.epoch ||
      current.session !== activeSessionHandle || !current.session.isValid ||
      current.rosterValidation.phase == GAP) return null
    return current
  }

  private suspend fun fetchCommodoresAndAvatars(snap: FetchTarget) {
    try {
      val result = withContext(ioDispatcher) {
        if (snap.accessGrade == ConsoleEntry.ACCESS_MONITORING) {
          transport.fetchRoster(snap.target, snap.cookies)
        } else {
          transport.fetchCommodores(snap.target, snap.cookies)
        }
      }
      val nextListGen = synchronized(stateLock) {
        val latest = currentRosterLocked(snap) ?: return
        activeSessionCookies = result.cookies
        val validation = latest.rosterValidation
        _uiState.value = latest.copy(
          commodores = result.commodores.filterNot { it.id in removedIds },
          commodoreOrder = result.order,
          sidebarLayout = result.sidebarLayout,
          rosterValidation = if (validation.phase == VERIFIED) validation.next(VERIFIED)
            else validation.copy(phase = VERIFIED),
          isRefreshing = false,
          errorMessage = null,
        )
        ++listGeneration
      }
      avatarBookSync.syncForList(snap.gen, nextListGen, snap.target, result.cookies) { avatars ->
        synchronized(stateLock) {
          if (switchGeneration != snap.gen || listGeneration != nextListGen) return@syncForList
          val latest = _uiState.value as? FleetUiState.Connected ?: return@syncForList
          _uiState.value = latest.copy(avatarLooks = avatars)
        }
      }
    } catch (e: CancellationException) {
      // A transport can cancel its own read; keep queued work unless the owner was cancelled.
      currentCoroutineContext().ensureActive()
      handleFetchError(snap, FleetException(FleetErrorCode.UNREACHABLE))
    } catch (e: FleetException) {
      handleFetchError(snap, e)
    } catch (_: Exception) {
      handleFetchError(snap, FleetException(FleetErrorCode.UNREACHABLE))
    }
  }

  private fun handleAttachError(gen: Long, consoleId: String, error: FleetException) {
    val strings = stringsProvider()
    synchronized(stateLock) {
      if (switchGeneration != gen) return
      when (error.code) {
        FleetErrorCode.SESSION_ENDED -> tightenAndDisconnectLocked(consoleId, ConsoleState.CLOSED, strings.describeError(error))
        FleetErrorCode.UNAUTHORIZED -> tightenAndDisconnectLocked(consoleId, ConsoleState.UNPAIRED, strings.describeError(error))
        else -> {
          activeConsoleId = null
          failConnectingLocked(strings.describeError(error))
        }
      }
    }
  }

  private fun handleFetchError(snap: FetchTarget, error: FleetException) {
    val strings = stringsProvider()
    var reauthRecord: PersistedConsoleRecord? = null
    synchronized(stateLock) {
      val latest = currentRosterLocked(snap) ?: return
      when (error.code) {
        FleetErrorCode.SESSION_ENDED -> {
          tightenAndDisconnectLocked(snap.consoleId, ConsoleState.CLOSED, strings.describeError(error))
        }
        FleetErrorCode.PIN_MISMATCH, FleetErrorCode.HOST_MISMATCH, FleetErrorCode.CERT_UNVERIFIED -> {
          tightenAndDisconnectLocked(snap.consoleId, ConsoleState.CLOSED, strings.describeError(error))
        }
        FleetErrorCode.UNAUTHORIZED, FleetErrorCode.ACCESS_DENIED -> {
          val candidate = if (snap.allowReauth) records.firstOrNull { it.id == snap.consoleId } else null
          if (candidate != null && !candidate.pairingCookie.isNullOrEmpty()) {
            // Immediately invalidate current session/generation and reuse attachConsole once.
            bumpGenerationAndClearSessionLocked()
            reauthRecord = candidate
          } else {
            tightenAndDisconnectLocked(snap.consoleId, ConsoleState.UNPAIRED, strings.describeError(error))
          }
        }
        else -> {
          // Restarting Console drops roster reads as well as the update poll. Keep the privacy
          // cover and session intact. Retry only for this roster epoch and login.
          if ((error.code == FleetErrorCode.UNREACHABLE || error.code == FleetErrorCode.SERVER_BUSY) &&
            updating(latest.session)) {
            scope.launch {
              delay(1_500)
              val retry = synchronized(stateLock) {
                if (currentRosterLocked(snap) == null) null else requestRosterLocked()
              }
              if (retry != null) loadRoster(retry)
            }
            return
          }
          // A failed full read needs a retry. A background update of one
          // redacted row must not hide the rest of an already verified list.
          val validation = latest.rosterValidation
          val fullRead = validation.phase == VERIFYING || latest.isRefreshing
          _uiState.value = latest.copy(
            rosterValidation = if (fullRead) validation.copy(phase = FAILED) else validation,
            isRefreshing = false,
            errorMessage = strings.describeError(error),
          )
        }
      }
    }
    reauthRecord?.let { attachConsole(it, isReopen = false) }
  }

  private fun handleSessionHandleUnauthorized(gen: Long, consoleId: String, ended: Boolean) {
    val strings = stringsProvider()
    var reauthRecord: PersistedConsoleRecord? = null
    synchronized(stateLock) {
      if (switchGeneration != gen || activeConsoleId != consoleId) return
      if (ended) {
        tightenAndDisconnectLocked(consoleId, ConsoleState.CLOSED, strings.closedBody)
        return
      }
      val candidate = records.firstOrNull { it.id == consoleId }
      if (candidate != null && !candidate.pairingCookie.isNullOrEmpty()) {
        bumpGenerationAndClearSessionLocked()
        reauthRecord = candidate
      } else {
        tightenAndDisconnectLocked(consoleId, ConsoleState.UNPAIRED, strings.unpairedBody)
      }
    }
    reauthRecord?.let { attachConsole(it, isReopen = false) }
  }

  private fun commitConnectedLocked(
    gen: Long,
    record: PersistedConsoleRecord,
    cookies: Map<String, String>,
    accessGrade: String,
    sessionKey: String,
  ): FetchTarget {
    activeConsoleId = record.id
    activeSessionCookies = cookies
    activeSessionHandle?.invalidate()
    val handle = ConsoleSessionHandle(
      activeConsoleId = record.id,
      accountKey = record.accountKey,
      sessionKey = sessionKey,
      accessGrade = accessGrade,
      target = record.toSavedConsole(),
      client = transport,
      cookies = cookies.toMap(),
      onRosterEvent = { event, id -> handleRosterEvent(gen, event, id) },
      onUnauthorized = { ended -> handleSessionHandleUnauthorized(gen, record.id, ended) },
      onAvatarBook = { book -> publishSavedAvatarBook(gen, book) },
    )
    activeSessionHandle = handle
    // Reserve the initial read before observers can signal a gap on this handle.
    val first = FetchTarget(gen, record.id, record.toSavedConsole(), accessGrade, cookies, rosterEpoch, allowReauth = false)
    rosterInFlight = true
    _uiState.value = FleetUiState.Connected(
      console = first.target,
      commodores = emptyList(),
      avatarLooks = emptyMap(),
      isRefreshing = true,
      errorMessage = null,
      consoles = currentEntriesLocked(),
      session = handle,
      sessionId = gen,
    )
    return first
  }

  private fun tightenAndDisconnect(consoleId: String, newState: ConsoleState, message: String) {
    synchronized(stateLock) { tightenAndDisconnectLocked(consoleId, newState, message) }
  }

  private fun tightenAndDisconnectLocked(consoleId: String, newState: ConsoleState, message: String) {
    bumpGenerationAndClearSessionLocked()
    activeConsoleId = null
    val persistNotice = applyTightenStateLocked(
      consoleId = consoleId,
      newState = newState,
      clearPairing = newState == ConsoleState.UNPAIRED,
      clearLastActive = lastActiveConsoleId == consoleId,
    )
    _uiState.value = FleetUiState.Disconnected(
      consoles = currentEntriesLocked(),
      repairTargetId = if (newState == ConsoleState.UNPAIRED) consoleId else null,
      showAddForm = newState == ConsoleState.UNPAIRED,
      errorMessage = message,
      storageNotice = persistNotice,
    )
  }

  private fun applyTightenStateLocked(
    consoleId: String,
    newState: ConsoleState,
    clearPairing: Boolean,
    clearLastActive: Boolean,
  ): String? {
    val idx = records.indexOfFirst { it.id == consoleId }
    if (idx < 0) return null
    val current = records[idx]
    val updated = current.copy(
      state = newState,
      pairingCookie = if (clearPairing) null else current.pairingCookie,
    )
    val candidate = records.toMutableList().apply { set(idx, updated) }
    val nextLastActive = if (clearLastActive) null else lastActiveConsoleId
    records = candidate
    lastActiveConsoleId = nextLastActive
    return if (trySaveSnapshotLocked(candidate, nextLastActive)) null else stringsProvider().persistFailed
  }

  private fun trySaveSnapshotLocked(
    candidateRecords: List<PersistedConsoleRecord>,
    candidateLastActive: String?,
  ): Boolean = try {
    store.save(PersistedConsoleSnapshot(candidateRecords.toList(), candidateLastActive))
    true
  } catch (_: ConsolePersistenceException) {
    false
  }

  private fun launchForGeneration(gen: Long, block: suspend () -> Unit) {
    val job = scope.launch { block() }
    synchronized(stateLock) {
      if (switchGeneration == gen) activeJob = job else job.cancel()
    }
  }

  private fun bumpGenerationAndClearSessionLocked(): Long {
    activeSessionHandle?.invalidate()
    activeSessionHandle = null
    switchGeneration += 1
    rosterEpoch = 0L
    rosterInFlight = false
    rosterPending = false
    removedIds.clear()
    listGeneration += 1
    avatarBookSync.invalidate(switchGeneration, listGeneration)
    activeJob?.cancel()
    activeJob = null
    activeSessionCookies = emptyMap()
    return switchGeneration
  }

  private fun failConnectingLocked(message: String) {
    val base = (_uiState.value as? FleetUiState.Disconnected) ?: FleetUiState.Disconnected()
    _uiState.value = base.copy(
      isConnecting = false,
      connectingConsoleId = null,
      errorMessage = message,
      consoles = currentEntriesLocked(),
    )
  }

  private fun updateDisconnected(transform: (FleetUiState.Disconnected) -> FleetUiState.Disconnected) {
    synchronized(stateLock) {
      val s = _uiState.value as? FleetUiState.Disconnected ?: return
      _uiState.value = transform(s)
    }
  }

  private fun syncEntriesLocked(entries: List<ConsoleEntry>, storageNotice: String?) {
    when (val s = _uiState.value) {
      is FleetUiState.Connected -> _uiState.value = s.copy(consoles = entries)
      is FleetUiState.Disconnected -> _uiState.value = s.copy(
        consoles = entries,
        storageNotice = storageNotice ?: s.storageNotice,
      )
    }
  }

  private fun setErrorInCurrentStateLocked(message: String) {
    when (val s = _uiState.value) {
      is FleetUiState.Connected -> _uiState.value = s.copy(errorMessage = message)
      is FleetUiState.Disconnected -> _uiState.value = s.copy(errorMessage = message)
    }
  }

  private fun currentEntriesLocked(): List<ConsoleEntry> = records.map { it.toEntry() }

  private fun requireAccessGrade(raw: String?): String = when (raw) {
    ConsoleEntry.ACCESS_FULL, ConsoleEntry.ACCESS_MONITORING -> raw
    else -> throw FleetException(FleetErrorCode.INVALID_RESPONSE)
  }

  private data class FetchTarget(
    val gen: Long,
    val consoleId: String,
    val target: SavedConsole,
    val accessGrade: String,
    val cookies: Map<String, String>,
    val epoch: Long,
    val allowReauth: Boolean = true,
  )

  companion object {
    private const val MAX_LABEL_LENGTH = 48
  }
}

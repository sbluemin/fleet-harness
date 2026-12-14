package com.dotobokuri.fleet.nativeapp.connections

import com.dotobokuri.fleet.nativeapp.data.AccessLink
import com.dotobokuri.fleet.nativeapp.data.AvatarBookSync
import com.dotobokuri.fleet.nativeapp.data.CommodoreListResult
import com.dotobokuri.fleet.nativeapp.data.FleetCookiePolicy
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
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
      is FleetUiState.Connected -> _uiState.value = s.copy(errorMessage = null)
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
    _uiState.value = current.copy(managerVisible = visible)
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
      synchronized(stateLock) { setErrorInCurrentStateLocked(strings.describeError(e)) }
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
          updated
        }

        loadInitialCommodores(gen, committed, joinResult.cookies, accessGrade)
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
    val snap = synchronized(stateLock) {
      val s = _uiState.value as? FleetUiState.Connected ?: return
      if (s.isRefreshing) return
      _uiState.value = s.copy(isRefreshing = true, errorMessage = null)
      FetchTarget(switchGeneration, s.activeConsoleId, s.console, s.accessGrade, activeSessionCookies.toMap())
    }
    launchForGeneration(snap.gen) {
      fetchCommodoresAndAvatars(snap, allowReauth = true)
    }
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
          updated
        }

        loadInitialCommodores(gen, committed, joinResult.cookies, accessGrade)
      } catch (e: CancellationException) {
        throw e
      } catch (e: FleetException) {
        handleAttachError(gen, record.id, e)
      } catch (_: Exception) {
        handleAttachError(gen, record.id, FleetException(FleetErrorCode.UNREACHABLE))
      }
    }
  }

  private suspend fun loadInitialCommodores(
    gen: Long,
    record: PersistedConsoleRecord,
    cookies: Map<String, String>,
    accessGrade: String,
  ) {
    val snap = FetchTarget(gen, record.id, record.toSavedConsole(), accessGrade, cookies)
    fetchCommodoresAndAvatars(snap, allowReauth = false)
  }

  private suspend fun fetchCommodoresAndAvatars(snap: FetchTarget, allowReauth: Boolean) {
    try {
      val result = withContext(ioDispatcher) {
        if (snap.accessGrade == ConsoleEntry.ACCESS_MONITORING) {
          transport.fetchRoster(snap.target, snap.cookies)
        } else {
          transport.fetchCommodores(snap.target, snap.cookies)
        }
      }
      val nextListGen = synchronized(stateLock) {
        if (switchGeneration != snap.gen) return
        activeSessionCookies = result.cookies
        val latest = _uiState.value as? FleetUiState.Connected ?: return
        _uiState.value = latest.copy(
          commodores = result.commodores,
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
      throw e
    } catch (e: FleetException) {
      handleFetchError(snap, e, allowReauth)
    } catch (_: Exception) {
      synchronized(stateLock) {
        if (switchGeneration != snap.gen) return
        val latest = _uiState.value as? FleetUiState.Connected ?: return
        _uiState.value = latest.copy(
          isRefreshing = false,
          errorMessage = stringsProvider().describeError(FleetException(FleetErrorCode.UNREACHABLE)),
        )
      }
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

  private fun handleFetchError(snap: FetchTarget, error: FleetException, allowReauth: Boolean) {
    val strings = stringsProvider()
    var reauthRecord: PersistedConsoleRecord? = null
    synchronized(stateLock) {
      if (switchGeneration != snap.gen) return
      when (error.code) {
        FleetErrorCode.SESSION_ENDED -> {
          tightenAndDisconnectLocked(snap.consoleId, ConsoleState.CLOSED, strings.describeError(error))
        }
        FleetErrorCode.PIN_MISMATCH, FleetErrorCode.HOST_MISMATCH, FleetErrorCode.CERT_UNVERIFIED -> {
          tightenAndDisconnectLocked(snap.consoleId, ConsoleState.CLOSED, strings.describeError(error))
        }
        FleetErrorCode.UNAUTHORIZED, FleetErrorCode.ACCESS_DENIED -> {
          val candidate = if (allowReauth) records.firstOrNull { it.id == snap.consoleId } else null
          if (candidate != null && !candidate.pairingCookie.isNullOrEmpty()) {
            // Immediately invalidate current session/generation and reuse attachConsole once.
            bumpGenerationAndClearSessionLocked()
            reauthRecord = candidate
          } else {
            tightenAndDisconnectLocked(snap.consoleId, ConsoleState.UNPAIRED, strings.describeError(error))
          }
        }
        else -> {
          val latest = _uiState.value as? FleetUiState.Connected ?: return
          _uiState.value = latest.copy(isRefreshing = false, errorMessage = strings.describeError(error))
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
  ) {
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
      onUnauthorized = { ended -> handleSessionHandleUnauthorized(gen, record.id, ended) },
    )
    activeSessionHandle = handle
    _uiState.value = FleetUiState.Connected(
      console = record.toSavedConsole(),
      commodores = emptyList(),
      avatarLooks = emptyMap(),
      isRefreshing = true,
      errorMessage = null,
      consoles = currentEntriesLocked(),
      session = handle,
      sessionId = gen,
    )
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
  )

  companion object {
    private const val MAX_LABEL_LENGTH = 48
  }
}

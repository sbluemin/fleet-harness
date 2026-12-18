package com.dotobokuri.fleet.nativeapp.settings

import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

data class SettingsConsoleStatusInfo(
  val name: String,
  val workspaces: Int,
  val version: String,
  val channel: String,
  val updateAvailable: Boolean,
  val latestVersion: String?,
  val shellUpdateRequired: Boolean,
  val port: Int,
  val portMode: String,
  val requestedPort: Int?,
  val effectivePort: Int,
  val portHonored: Boolean,
)

data class SettingsUpdateCheckResult(
  val updateAvailable: Boolean,
  val latestVersion: String?,
  val shellUpdateRequired: Boolean,
)

data class SettingsQuotaWindow(
  val id: String,
  val windowId: String,
  val scope: String?,
  val label: String?,
  val usedPercent: Double?,
  val resetsAt: Long?,
  val pressure: String?,
)

data class SettingsQuotaSpend(
  val currency: String,
  val spent: String,
  val budget: String?,
  val usedPercent: Double?,
)

data class SettingsQuotaCreditBalance(
  val unlimited: Boolean,
  val balance: String?,
  val overageLimitReached: Boolean,
)

data class SettingsQuotaProvider(
  val id: String,
  val status: String,
  val plan: String?,
  val windows: List<SettingsQuotaWindow>,
  val spend: SettingsQuotaSpend?,
  val creditBalance: SettingsQuotaCreditBalance?,
  val fetchedAt: Long?,
  val message: String?,
) {
  val hasReadableWindows: Boolean
    get() = (status == "ok" || status == "stale") &&
      (windows.isNotEmpty() || spend != null || creditBalance != null)
}

data class SettingsCodexAccountRow(
  val id: String,
  val primary: Boolean,
  val shortTag: String,
  val email: String?,
  val workspace: String?,
  val quota: SettingsQuotaProvider,
  val refreshing: Boolean,
) {
  val needsLogin: Boolean
    get() = quota.status == "expired" || quota.status == "signed_out" || quota.status == "not_connected"
}

enum class CodexAccountSelectError {
  ACCOUNTS_CHANGED,
  FAILED,
}

data class SettingsQuotaSummary(
  val providers: List<SettingsQuotaProvider>,
  val codexSelectedId: String?,
  val codexAccounts: List<SettingsCodexAccountRow>,
)

data class SettingsModelRow(
  val id: String,
  val label: String,
  val launchModel: String?,
  val contextWindow: Int?,
  val efforts: List<String>,
)

data class SettingsModelGroup(
  val id: String,
  val label: String,
  val rows: List<SettingsModelRow>,
)

data class SettingsReleaseNoteSection(
  val id: String,
  val heading: String,
  val items: List<String>,
)

data class SettingsReleaseNote(
  val id: String,
  val version: String,
  val date: String?,
  val sections: List<SettingsReleaseNoteSection>,
)

interface SettingsConsoleExtrasPort {
  suspend fun getConsoleStatus(session: SettingsSessionBinding): DisplaySettingsHttpResponse
  suspend fun checkConsoleUpdates(session: SettingsSessionBinding): DisplaySettingsHttpResponse
  suspend fun getQuotaSummary(session: SettingsSessionBinding, force: Boolean): DisplaySettingsHttpResponse
  suspend fun refreshAntigravityQuota(session: SettingsSessionBinding): DisplaySettingsHttpResponse
  suspend fun selectCodexAccount(session: SettingsSessionBinding, accountId: String): DisplaySettingsHttpResponse
  suspend fun getModelRoster(session: SettingsSessionBinding, target: String): DisplaySettingsHttpResponse
  suspend fun getReleaseNotes(session: SettingsSessionBinding, locale: String): DisplaySettingsHttpResponse
  suspend fun getAgentSettings(session: SettingsSessionBinding): DisplaySettingsHttpResponse
  suspend fun putModelPoolSettings(session: SettingsSessionBinding, body: ByteArray): DisplaySettingsHttpResponse
}

internal object SettingsConsoleExtrasCodec {
  private val defaultProviderOrder = listOf("claude", "codex", "antigravity", "anthropic")

  fun decodeConsoleStatus(status: Int, body: ByteArray): SettingsConsoleStatusInfo {
    val obj = parseSuccessObject(status, body)
    val name = obj.optStringOrNull("name") ?: throw IllegalArgumentException("Missing console name")
    val version = obj.optStringOrNull("version") ?: throw IllegalArgumentException("Missing console version")
    val port = obj.optInt("port", 0)
    return SettingsConsoleStatusInfo(
      name = name,
      workspaces = obj.optInt("workspaces", 0),
      version = version,
      channel = obj.optStringOrNull("channel") ?: "unknown",
      updateAvailable = obj.optBoolean("updateAvailable", false),
      latestVersion = obj.optStringOrNull("latestVersion"),
      shellUpdateRequired = obj.optBoolean("shellUpdateRequired", false),
      port = port,
      portMode = obj.optStringOrNull("portMode") ?: "dynamic",
      requestedPort = if (obj.has("requestedPort") && !obj.isNull("requestedPort")) obj.optInt("requestedPort") else null,
      effectivePort = if (obj.has("effectivePort") && !obj.isNull("effectivePort")) obj.optInt("effectivePort") else port,
      portHonored = obj.optBoolean("portHonored", true),
    )
  }

  fun decodeUpdateCheck(status: Int, body: ByteArray): SettingsUpdateCheckResult {
    val obj = parseSuccessObject(status, body)
    if (!obj.has("updateAvailable")) throw IllegalArgumentException("Missing updateAvailable")
    return SettingsUpdateCheckResult(
      updateAvailable = obj.optBoolean("updateAvailable", false),
      latestVersion = obj.optStringOrNull("latestVersion"),
      shellUpdateRequired = obj.optBoolean("shellUpdateRequired", false),
    )
  }

  internal data class DecodedCodexSelectResponse(
    val summary: SettingsQuotaSummary,
    val revalidating: Boolean,
  )

  internal class CodexAccountSelectException(
    val errorCode: String?,
    message: String,
  ) : IllegalStateException(message)

  fun decodeQuotaSummary(status: Int, body: ByteArray): SettingsQuotaSummary =
    decodeQuotaSummaryObject(parseSuccessObject(status, body))

  fun decodeCodexSelectResponse(status: Int, body: ByteArray): DecodedCodexSelectResponse {
    val text = body.decodeToString()
    if (status !in 200..299) {
      val errCode = runCatching { JSONObject(text).optStringOrNull("error") }.getOrNull()
      throw CodexAccountSelectException(errCode, errCode ?: "HTTP $status")
    }
    val obj = JSONObject(text)
    val providersObj = obj.optJSONObject("providers")
    if (providersObj?.optJSONObject("codex") == null || obj.optJSONObject("codexAccounts") == null) {
      throw CodexAccountSelectException("invalid_summary", "invalid_summary")
    }
    return DecodedCodexSelectResponse(
      summary = decodeQuotaSummaryObject(obj),
      revalidating = obj.optBoolean("revalidating", false),
    )
  }

  private fun decodeQuotaSummaryObject(obj: JSONObject): SettingsQuotaSummary {
    val providersObj = obj.optJSONObject("providers") ?: throw IllegalArgumentException("Missing providers")
    val providers = mutableListOf<SettingsQuotaProvider>()
    for (id in defaultProviderOrder) {
      val raw = providersObj.optJSONObject(id)
      if (raw != null) {
        providers.add(decodeProvider(id, raw))
      } else if (id == "antigravity") {
        providers.add(
          SettingsQuotaProvider(
            id = id,
            status = "not_connected",
            plan = null,
            windows = emptyList(),
            spend = null,
            creditBalance = null,
            fetchedAt = null,
            message = null,
          ),
        )
      }
    }

    var codexSelectedId: String? = null
    val codexAccounts = mutableListOf<SettingsCodexAccountRow>()
    val accountsObj = obj.optJSONObject("codexAccounts")
    if (accountsObj != null) {
      codexSelectedId = accountsObj.optStringOrNull("selectedId")
      val rows = accountsObj.optJSONArray("rows")
      if (rows != null) {
        for (i in 0 until rows.length()) {
          val row = rows.optJSONObject(i) ?: continue
          val id = row.optStringOrNull("id") ?: continue
          val quotaObj = row.optJSONObject("quota") ?: continue
          codexAccounts.add(
            SettingsCodexAccountRow(
              id = id,
              primary = row.optBoolean("primary", false),
              shortTag = row.optStringOrNull("shortTag") ?: id,
              email = row.optStringOrNull("email"),
              workspace = row.optStringOrNull("workspace"),
              quota = decodeProvider("codex", quotaObj),
              refreshing = row.optBoolean("refreshing", false),
            ),
          )
        }
      }
    }

    return SettingsQuotaSummary(
      providers = providers,
      codexSelectedId = codexSelectedId,
      codexAccounts = codexAccounts,
    )
  }

  fun decodeModelRoster(status: Int, body: ByteArray): List<SettingsModelGroup> {
    val obj = parseSuccessObject(status, body)
    val rosterArray = obj.optJSONArray("roster") ?: throw IllegalArgumentException("Missing roster")
    val groups = mutableListOf<SettingsModelGroup>()
    for (i in 0 until rosterArray.length()) {
      val groupObj = rosterArray.optJSONObject(i) ?: continue
      val id = groupObj.optStringOrNull("id") ?: continue
      val label = groupObj.optStringOrNull("label") ?: groupObj.optStringOrNull("title") ?: id
      val rawRows = groupObj.optJSONArray("rows") ?: continue
      val rows = mutableListOf<SettingsModelRow>()
      for (j in 0 until rawRows.length()) {
        val rowObj = rawRows.optJSONObject(j) ?: continue
        val rowId = rowObj.optStringOrNull("id") ?: continue
        val rowLabel = rowObj.optStringOrNull("label") ?: rowId
        val launchModel = rowObj.optJSONObject("launch")?.optStringOrNull("model")
        val contextWindow = if (rowObj.has("contextWindow") && !rowObj.isNull("contextWindow")) {
          rowObj.optInt("contextWindow")
        } else {
          null
        }
        val efforts = mutableListOf<String>()
        val chips = rowObj.optJSONArray("chips")
        if (chips != null) {
          for (k in 0 until chips.length()) {
            val chipId = chips.optJSONObject(k)?.optStringOrNull("id")
            if (chipId != null) efforts.add(chipId)
          }
        }
        rows.add(
          SettingsModelRow(
            id = rowId,
            label = rowLabel,
            launchModel = launchModel,
            contextWindow = contextWindow,
            efforts = efforts,
          ),
        )
      }
      if (rows.isNotEmpty()) {
        groups.add(SettingsModelGroup(id = id, label = label, rows = rows))
      }
    }
    return groups
  }

  fun decodeReleaseNotes(status: Int, body: ByteArray): List<SettingsReleaseNote> {
    val obj = parseSuccessObject(status, body)
    val notesArray = obj.optJSONArray("notes") ?: throw IllegalArgumentException("Missing notes")
    val notes = mutableListOf<SettingsReleaseNote>()
    for (i in 0 until notesArray.length()) {
      val noteObj = notesArray.optJSONObject(i) ?: continue
      val version = noteObj.optStringOrNull("version") ?: continue
      val date = noteObj.optStringOrNull("date")
      val rawSections = noteObj.optJSONArray("sections") ?: JSONArray()
      val sections = mutableListOf<SettingsReleaseNoteSection>()
      for (s in 0 until rawSections.length()) {
        val secObj = rawSections.optJSONObject(s) ?: continue
        val heading = secObj.optStringOrNull("heading") ?: continue
        val rawItems = secObj.optJSONArray("items") ?: JSONArray()
        val items = mutableListOf<String>()
        for (k in 0 until rawItems.length()) {
          val rawItem = rawItems.opt(k)
          when (rawItem) {
            is String -> if (rawItem.isNotBlank()) items.add(rawItem)
            is JSONObject -> rawItem.optStringOrNull("text")?.let { items.add(it) }
          }
        }
        if (items.isNotEmpty()) {
          sections.add(
            SettingsReleaseNoteSection(
              id = "$version-$heading-$s",
              heading = heading,
              items = items,
            ),
          )
        }
      }
      notes.add(
        SettingsReleaseNote(
          id = "$version-$i",
          version = version,
          date = date,
          sections = sections,
        ),
      )
    }
    return notes
  }

  private fun decodeProvider(id: String, obj: JSONObject): SettingsQuotaProvider {
    val status = obj.optStringOrNull("status") ?: "error"
    val plan = obj.optStringOrNull("plan")
    val fetchedAt = if (obj.has("fetchedAt") && !obj.isNull("fetchedAt")) obj.optLong("fetchedAt") else null
    val message = obj.optStringOrNull("message")

    val windows = mutableListOf<SettingsQuotaWindow>()
    val rawWindows = obj.optJSONArray("windows")
    if (rawWindows != null) {
      for (i in 0 until rawWindows.length()) {
        val win = rawWindows.optJSONObject(i) ?: continue
        val winId = win.optStringOrNull("id") ?: "window"
        val scope = win.optStringOrNull("scope")
        val label = win.optStringOrNull("label")
        val usedPercent = if (win.has("usedPercent") && !win.isNull("usedPercent")) {
          win.optDouble("usedPercent").takeIf { !it.isNaN() }
        } else {
          null
        }
        val resetsAt = if (win.has("resetsAt") && !win.isNull("resetsAt")) win.optLong("resetsAt") else null
        val pressure = win.optJSONObject("risk")?.optStringOrNull("pressure")
        windows.add(
          SettingsQuotaWindow(
            id = "$id-$winId-${scope ?: label ?: i}-$i",
            windowId = winId,
            scope = scope,
            label = label,
            usedPercent = usedPercent,
            resetsAt = resetsAt,
            pressure = pressure,
          ),
        )
      }
    }

    val spendObj = obj.optJSONObject("spend")
    val spend = spendObj?.optStringOrNull("spent")?.let { spent ->
      SettingsQuotaSpend(
        currency = spendObj.optStringOrNull("currency") ?: "USD",
        spent = spent,
        budget = spendObj.optStringOrNull("budget"),
        usedPercent = if (spendObj.has("usedPercent") && !spendObj.isNull("usedPercent")) {
          spendObj.optDouble("usedPercent").takeIf { !it.isNaN() }
        } else {
          null
        },
      )
    }

    val cbObj = obj.optJSONObject("creditBalance")
    val creditBalance = cbObj?.let {
      SettingsQuotaCreditBalance(
        unlimited = it.optBoolean("unlimited", false),
        balance = it.optStringOrNull("balance"),
        overageLimitReached = it.optBoolean("overageLimitReached", false),
      )
    }

    return SettingsQuotaProvider(
      id = id,
      status = status,
      plan = plan,
      windows = windows,
      spend = spend,
      creditBalance = creditBalance,
      fetchedAt = fetchedAt,
      message = message,
    )
  }

  private fun parseSuccessObject(status: Int, body: ByteArray): JSONObject {
    val text = body.decodeToString()
    if (status !in 200..299) {
      val errMsg = runCatching { JSONObject(text).optStringOrNull("error") }.getOrNull()
      throw IllegalStateException(errMsg ?: "HTTP $status")
    }
    return JSONObject(text)
  }

  private fun JSONObject.optStringOrNull(key: String): String? {
    if (!has(key) || isNull(key)) return null
    val value = optString(key, "")
    return value.takeIf { it.isNotEmpty() }
  }
}

data class SettingsConsoleExtrasState(
  val sessionEpoch: Long = 0L,
  val isReadOnlySession: Boolean = false,
  val canWriteSession: Boolean = false,
  val consoleStatus: SettingsConsoleStatusInfo? = null,
  val statusLoading: Boolean = false,
  val statusError: String? = null,
  val updateChecking: Boolean = false,
  val updateCheckResult: SettingsUpdateCheckResult? = null,
  val updateCheckError: String? = null,
  val quotaSummary: SettingsQuotaSummary? = null,
  val quotaLoading: Boolean = false,
  val quotaError: String? = null,
  val antigravityRefreshing: Boolean = false,
  val selectingCodexAccountId: String? = null,
  val codexSelectError: CodexAccountSelectError? = null,
  val modelGroups: List<SettingsModelGroup> = emptyList(),
  val modelsLoaded: Boolean = false,
  val modelsLoading: Boolean = false,
  val modelsError: String? = null,
  val agentSettings: SettingsAgentSettings? = null,
  val agentSettingsLoaded: Boolean = false,
  val agentSettingsLoading: Boolean = false,
  val agentSettingsError: String? = null,
  val routingPoolSaving: Boolean = false,
  val routingPoolSaveError: String? = null,
  val releaseNotes: List<SettingsReleaseNote> = emptyList(),
  val releaseNotesLocale: String? = null,
  val releaseNotesLoading: Boolean = false,
  val releaseNotesError: String? = null,
) {
  val effectiveUpdateAvailable: Boolean
    get() = updateCheckResult?.updateAvailable ?: consoleStatus?.updateAvailable ?: false

  val effectiveLatestVersion: String?
    get() = updateCheckResult?.latestVersion ?: consoleStatus?.latestVersion

  val quotaBusy: Boolean
    get() = quotaLoading || antigravityRefreshing || selectingCodexAccountId != null
}

class SettingsConsoleExtrasController(
  private val scope: CoroutineScope,
  private val port: SettingsConsoleExtrasPort,
) {
  private val _state = MutableStateFlow(SettingsConsoleExtrasState())
  val state: StateFlow<SettingsConsoleExtrasState> = _state.asStateFlow()

  private var boundSession: SettingsSessionBinding? = null
  private val jobs = mutableMapOf<String, Job>()

  fun syncSession(session: SettingsSessionBinding?) {
    val validSession = session?.takeIf { it.isReadableNow() }
    val same = validSession?.consoleId == boundSession?.consoleId &&
      validSession?.accountKey == boundSession?.accountKey &&
      validSession?.sessionGeneration == boundSession?.sessionGeneration &&
      validSession?.isReadOnly == boundSession?.isReadOnly &&
      (validSession != null) == (boundSession != null)
    if (same) return

    jobs.values.forEach { it.cancel() }
    jobs.clear()
    boundSession = validSession
    val nextEpoch = _state.value.sessionEpoch + 1L
    val writable = validSession?.isWritableNow() == true
    _state.value = SettingsConsoleExtrasState(
      sessionEpoch = nextEpoch,
      isReadOnlySession = validSession != null && !writable,
      canWriteSession = writable,
    )

    if (validSession != null) {
      loadConsoleStatus(force = false)
      loadQuotaSummary(force = false)
    }
  }

  fun quotaSummaryLine(strings: SettingsStrings): String? {
    val summary = _state.value.quotaSummary ?: return null
    for (provider in summary.providers) {
      if (!provider.hasReadableWindows) continue
      val win = provider.windows.firstOrNull { it.usedPercent != null } ?: continue
      val pct = win.usedPercent ?: continue
      val rounded = pct.coerceIn(0.0, 100.0).roundToInt()
      return "${windowTitle(win, strings)} ${strings.usageUsedPercent(rounded)}"
    }
    return null
  }

  fun loadConsoleStatus(force: Boolean = false) {
    val current = _state.value
    if (!force && (current.consoleStatus != null || current.statusLoading)) return
    val session = boundSession?.takeIf { it.isReadableNow() } ?: return
    val epoch = current.sessionEpoch
    jobs["status"]?.cancel()
    _state.value = current.copy(statusLoading = true, statusError = null)
    jobs["status"] = scope.launch {
      try {
        val response = port.getConsoleStatus(session)
        val decoded = SettingsConsoleExtrasCodec.decodeConsoleStatus(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          consoleStatus = decoded,
          statusLoading = false,
          statusError = null,
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          statusLoading = false,
          statusError = error.message ?: "status_failed",
        )
      }
    }
  }

  fun checkForUpdates() {
    val current = _state.value
    if (current.updateChecking) return
    val session = boundSession?.takeIf { it.isWritableNow() } ?: return
    val epoch = current.sessionEpoch
    jobs["updateCheck"]?.cancel()
    _state.value = current.copy(updateChecking = true, updateCheckError = null)
    jobs["updateCheck"] = scope.launch {
      try {
        val response = port.checkConsoleUpdates(session)
        val decoded = SettingsConsoleExtrasCodec.decodeUpdateCheck(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          updateChecking = false,
          updateCheckResult = decoded,
          updateCheckError = null,
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          updateChecking = false,
          updateCheckError = error.message ?: "update_check_failed",
        )
      }
    }
  }

  fun loadQuotaSummary(force: Boolean = false) {
    val current = _state.value
    if (current.quotaBusy || (!force && current.quotaSummary != null)) return
    val session = boundSession?.takeIf { it.isReadableNow() } ?: return
    val epoch = current.sessionEpoch
    jobs["quota"]?.cancel()
    _state.value = current.copy(
      quotaLoading = true,
      quotaError = null,
      codexSelectError = if (force) null else current.codexSelectError,
    )
    jobs["quota"] = scope.launch {
      try {
        val response = port.getQuotaSummary(session, force = force)
        val decoded = SettingsConsoleExtrasCodec.decodeQuotaSummary(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          quotaSummary = decoded,
          quotaLoading = false,
          quotaError = null,
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          quotaLoading = false,
          quotaError = error.message ?: "quota_failed",
        )
      }
    }
  }

  fun refreshAntigravityQuota() {
    val current = _state.value
    if (current.quotaBusy) return
    val session = boundSession?.takeIf { it.isWritableNow() } ?: return
    val epoch = current.sessionEpoch
    jobs["quota"]?.cancel()
    jobs["antigravityRefresh"]?.cancel()
    _state.value = current.copy(antigravityRefreshing = true, quotaError = null)
    jobs["antigravityRefresh"] = scope.launch {
      try {
        val refreshResp = port.refreshAntigravityQuota(session)
        if (refreshResp.status !in 200..299) {
          throw IllegalStateException("HTTP ${refreshResp.status}")
        }
        if (!isCurrent(epoch, session)) return@launch
        val summaryResp = port.getQuotaSummary(session, force = false)
        val decoded = SettingsConsoleExtrasCodec.decodeQuotaSummary(summaryResp.status, summaryResp.body)
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          quotaSummary = decoded,
          antigravityRefreshing = false,
          quotaError = null,
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          antigravityRefreshing = false,
          quotaError = error.message ?: "antigravity_refresh_failed",
        )
      }
    }
  }

  fun selectCodexAccount(accountId: String) {
    val current = _state.value
    if (current.quotaBusy) return
    val summary = current.quotaSummary ?: return
    val target = summary.codexAccounts.firstOrNull { it.id == accountId } ?: return
    if (target.id == summary.codexSelectedId || target.needsLogin) return
    val session = boundSession?.takeIf { it.isWritableNow() } ?: return
    val epoch = current.sessionEpoch
    jobs["quota"]?.cancel()
    jobs["codexSelect"]?.cancel()
    _state.value = current.copy(selectingCodexAccountId = accountId, codexSelectError = null)
    jobs["codexSelect"] = scope.launch {
      try {
        val response = port.selectCodexAccount(session, accountId)
        val decoded = SettingsConsoleExtrasCodec.decodeCodexSelectResponse(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        jobs["quota"]?.cancel()
        _state.value = _state.value.copy(
          quotaSummary = decoded.summary,
          quotaLoading = false,
          quotaError = null,
          selectingCodexAccountId = null,
          codexSelectError = null,
        )
        if (decoded.revalidating) {
          refreshQuotaSummarySilently(epoch, session)
        }
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        val selectError = when ((error as? SettingsConsoleExtrasCodec.CodexAccountSelectException)?.errorCode) {
          "account_conflict", "account_not_found" -> CodexAccountSelectError.ACCOUNTS_CHANGED
          else -> CodexAccountSelectError.FAILED
        }
        _state.value = _state.value.copy(
          selectingCodexAccountId = null,
          codexSelectError = selectError,
        )
        refreshQuotaSummarySilently(epoch, session)
      }
    }
  }

  private fun refreshQuotaSummarySilently(epoch: Long, session: SettingsSessionBinding) {
    jobs["quota"]?.cancel()
    if (_state.value.quotaLoading) {
      _state.value = _state.value.copy(quotaLoading = false)
    }
    jobs["quota"] = scope.launch {
      try {
        val response = port.getQuotaSummary(session, force = false)
        val decoded = SettingsConsoleExtrasCodec.decodeQuotaSummary(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          quotaSummary = decoded,
          quotaLoading = false,
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Throwable) {
        // Silent re-fetch preserves the current summary and any selection error banner.
      }
    }
  }

  fun loadModelRoster(force: Boolean = false) {
    val current = _state.value
    if (!force && (current.modelsLoaded || current.modelsLoading)) return
    val session = boundSession?.takeIf { it.isReadableNow() } ?: return
    val epoch = current.sessionEpoch
    jobs["models"]?.cancel()
    _state.value = current.copy(modelsLoading = true, modelsError = null)
    jobs["models"] = scope.launch {
      try {
        val response = port.getModelRoster(session, target = "launch")
        val decoded = SettingsConsoleExtrasCodec.decodeModelRoster(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          modelGroups = decoded,
          modelsLoaded = true,
          modelsLoading = false,
          modelsError = null,
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          modelsLoading = false,
          modelsError = error.message ?: "models_failed",
        )
      }
    }
  }

  fun loadAgentSettings(force: Boolean = false) {
    val current = _state.value
    if (!force && (current.agentSettingsLoaded || current.agentSettingsLoading)) return
    val session = boundSession?.takeIf { it.isReadableNow() } ?: return
    val epoch = current.sessionEpoch
    jobs["agentSettings"]?.cancel()
    _state.value = current.copy(agentSettingsLoading = true, agentSettingsError = null)
    jobs["agentSettings"] = scope.launch {
      try {
        val response = port.getAgentSettings(session)
        val decoded = SettingsRoutingPoolCodec.decodeAgentSettings(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          agentSettings = decoded,
          agentSettingsLoaded = true,
          agentSettingsLoading = false,
          agentSettingsError = null,
          routingPoolSaveError = null,
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          agentSettingsLoading = false,
          agentSettingsError = error.message ?: "agent_settings_failed",
        )
      }
    }
  }

  fun addPoolModel(modelId: String) {
    updateRoutingPool { settings ->
      val model = settings.findCatalogModel(modelId)?.second ?: return@updateRoutingPool settings.modelPool
      RoutingPoolMutator.addModel(settings.modelPool, model)
    }
  }

  fun removePoolModel(modelId: String) {
    updateRoutingPool { settings ->
      RoutingPoolMutator.removeModel(settings.modelPool, modelId, settings::providerIdForModel)
    }
  }

  fun togglePoolEffort(modelId: String, level: String) {
    updateRoutingPool { settings ->
      val ladder = settings.findCatalogModel(modelId)?.second?.effortLevels ?: emptyList()
      RoutingPoolMutator.toggleEffort(settings.modelPool, modelId, level, ladder)
    }
  }

  fun selectPoolSpeed(modelId: String, speed: RoutingPoolSpeed) {
    updateRoutingPool { settings ->
      val model = settings.findCatalogModel(modelId)?.second
      RoutingPoolMutator.selectSpeed(
        selection = settings.modelPool,
        modelId = modelId,
        speed = speed,
        fastSupported = model?.fastSupported == true,
        ultrafastSupported = model?.ultrafastSupported == true,
      )
    }
  }

  fun togglePoolProviderPriority(providerId: String) {
    updateRoutingPool { settings ->
      val inPool = settings.modelPool.models.any { settings.providerIdForModel(it.id) == providerId }
      val alreadyPrioritized = providerId in settings.modelPool.providerPriority
      if (!inPool && !alreadyPrioritized) return@updateRoutingPool settings.modelPool
      RoutingPoolMutator.toggleProviderPriority(settings.modelPool, providerId)
    }
  }

  fun movePoolModel(modelId: String, direction: RoutingPoolMoveDirection) {
    updateRoutingPool { settings ->
      RoutingPoolMutator.moveModelWithinProvider(
        selection = settings.modelPool,
        modelId = modelId,
        direction = direction,
        providerForModel = settings::providerIdForModel,
      )
    }
  }

  private fun updateRoutingPool(transform: (SettingsAgentSettings) -> RoutingPoolSelection) {
    val current = _state.value
    if (current.routingPoolSaving) return
    val settings = current.agentSettings ?: return
    val session = boundSession?.takeIf { it.isWritableNow() } ?: return
    val nextSelection = transform(settings)
    if (nextSelection == settings.modelPool) return
    val catalogById = settings.catalogProviders.flatMap { it.models }.associateBy { it.id }
    val payload = SettingsRoutingPoolCodec.encodeModelPoolPatch(nextSelection, catalogById)
    val epoch = current.sessionEpoch
    jobs["agentSettings"]?.cancel()
    jobs["routingPoolSave"]?.cancel()
    _state.value = current.copy(routingPoolSaving = true, routingPoolSaveError = null)
    jobs["routingPoolSave"] = scope.launch {
      try {
        val response = port.putModelPoolSettings(session, payload)
        val decoded = SettingsRoutingPoolCodec.decodeAgentSettings(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          agentSettings = decoded,
          agentSettingsLoaded = true,
          agentSettingsLoading = false,
          routingPoolSaving = false,
          routingPoolSaveError = null,
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          routingPoolSaving = false,
          routingPoolSaveError = error.message ?: "routing_pool_save_failed",
        )
      }
    }
  }

  fun loadReleaseNotes(language: ResolvedLanguage, force: Boolean = false) {
    val targetLocale = if (language == ResolvedLanguage.KO) "ko" else "en"
    val current = _state.value
    if (!force && current.releaseNotesLocale == targetLocale && (current.releaseNotes.isNotEmpty() || current.releaseNotesLoading)) {
      return
    }
    val session = boundSession?.takeIf { it.isReadableNow() } ?: return
    val epoch = current.sessionEpoch
    jobs["releaseNotes"]?.cancel()
    _state.value = current.copy(releaseNotesLoading = true, releaseNotesError = null)
    jobs["releaseNotes"] = scope.launch {
      try {
        val response = port.getReleaseNotes(session, locale = targetLocale)
        val decoded = SettingsConsoleExtrasCodec.decodeReleaseNotes(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          releaseNotes = decoded,
          releaseNotesLocale = targetLocale,
          releaseNotesLoading = false,
          releaseNotesError = null,
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          releaseNotesLoading = false,
          releaseNotesError = error.message ?: "release_notes_failed",
        )
      }
    }
  }

  private fun isCurrent(epoch: Long, session: SettingsSessionBinding): Boolean =
    _state.value.sessionEpoch == epoch &&
      boundSession?.consoleId == session.consoleId &&
      boundSession?.accountKey == session.accountKey &&
      boundSession?.sessionGeneration == session.sessionGeneration &&
      session.isReadableNow()

  companion object {
    fun windowTitle(window: SettingsQuotaWindow, strings: SettingsStrings): String {
      if (!window.label.isNullOrBlank()) return window.label
      return when (window.windowId) {
        "session" -> strings.usageSessionWindow
        "weekly" -> strings.usageWeeklyWindow
        "daily" -> strings.usageDailyWindow
        "monthly" -> strings.usageMonthlyWindow
        "cycle" -> strings.usageCycleWindow
        else -> window.scope ?: window.windowId
      }
    }
  }
}

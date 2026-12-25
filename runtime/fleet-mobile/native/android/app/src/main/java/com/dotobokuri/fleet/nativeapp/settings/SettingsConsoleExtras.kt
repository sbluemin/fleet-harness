package com.dotobokuri.fleet.nativeapp.settings

import com.dotobokuri.fleet.nativeapp.presence.PresenceDevicesPayload
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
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
  val updatePolicy: ConsoleUpdatePolicy? = null,
)

data class SettingsUpdateCheckResult(
  val updateAvailable: Boolean,
  val latestVersion: String?,
  val shellUpdateRequired: Boolean,
  val updatePolicy: ConsoleUpdatePolicy? = null,
)

data class SettingsQuotaWindow(
  val id: String,
  val windowId: String,
  val scope: String?,
  val label: String?,
  val usedPercent: Double?,
  val resetsAt: Long?,
  val pressure: String?,
  val isAggregate: Boolean = false,
  val elapsedFraction: Double? = null,
  val paceRatio: Double? = null,
  val projectedExhaustionAt: Long? = null,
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

data class SettingsResetCredits(
  val available: Int,
  val nextExpiresAt: Long?,
)

data class SettingsQuotaProvider(
  val id: String,
  val status: String,
  val plan: String? = null,
  val windows: List<SettingsQuotaWindow> = emptyList(),
  val spend: SettingsQuotaSpend? = null,
  val creditBalance: SettingsQuotaCreditBalance? = null,
  val credits: SettingsResetCredits? = null,
  /** Why the provider refused the last request: `balance_depleted`, `spend_limit` or `rate_limited`. */
  val blockReason: String? = null,
  val fetchedAt: Long? = null,
  val message: String? = null,
) {
  val hasReadableWindows: Boolean
    get() = (status == "ok" || status == "stale") &&
      (windows.isNotEmpty() || spend != null || creditBalance != null || credits != null)
}

data class SettingsAccountRow(
  val id: String,
  val primary: Boolean,
  val shortTag: String,
  val email: String?,
  val workspace: String?,
  val quota: SettingsQuotaProvider,
  val refreshing: Boolean,
) {
  /** A Claude row reads `not_connected` when usage checks are off, which says nothing about its sign-in. */
  val needsLogin: Boolean
    get() = quota.status == "expired" || quota.status == "signed_out" ||
      (quota.id == "codex" && quota.status == "not_connected")
}

/** Console-local handles for one provider's accounts. `selectedId` is null until a person picks one. */
data class SettingsProviderAccounts(
  val revision: Long,
  val snapshotSeq: Long,
  val selectedId: String?,
  val rows: List<SettingsAccountRow>,
) {
  val selected: SettingsAccountRow? get() = rows.firstOrNull { it.id == selectedId }
}

enum class CodexAccountSelectError {
  ACCOUNTS_CHANGED,
  FAILED,
}

enum class ClaudeUsageError { MIGRATION_PENDING, ACCOUNTS_CHANGED, FAILED }

enum class BudgetError { INVALID, FAILED }

data class SettingsQuotaSummary(
  val providers: List<SettingsQuotaProvider>,
  val claudeAccounts: SettingsProviderAccounts? = null,
  val codexAccounts: SettingsProviderAccounts? = null,
  /** False when an older Console left Antigravity out and [providers] holds a placeholder. */
  val antigravityReported: Boolean = true,
  /** Console answered from an expired cache and is still reading the providers. */
  val revalidating: Boolean = false,
) {
  val codexSelectedId: String? get() = codexAccounts?.selectedId

  val fetchedAt: Long? get() = providers.mapNotNull { it.fetchedAt }.maxOrNull()?.takeIf { it > 0L }

  fun provider(id: String): SettingsQuotaProvider? = providers.firstOrNull { it.id == id }

  fun accounts(id: String): SettingsProviderAccounts? = when (id) {
    "claude" -> claudeAccounts
    "codex" -> codexAccounts
    else -> null
  }

  internal fun withProvider(provider: SettingsQuotaProvider): SettingsQuotaSummary =
    copy(providers = providers.map { if (it.id == provider.id) provider else it })

  internal fun withAccounts(
    id: String,
    accounts: SettingsProviderAccounts,
    provider: SettingsQuotaProvider?,
  ): SettingsQuotaSummary {
    val next = if (id == "claude") copy(claudeAccounts = accounts) else copy(codexAccounts = accounts)
    return if (provider != null) next.withProvider(provider) else next
  }
}

data class SettingsModelRow(
  val id: String,
  val label: String,
  val launchModel: String?,
  val contextWindow: Int?,
  val efforts: List<String>,
  val quotaScopes: List<String> = emptyList(),
)

data class SettingsModelGroup(
  val id: String,
  val label: String,
  val rows: List<SettingsModelRow>,
)

data class SettingsReleaseItem(val text: String, val product: String? = null)

internal data class ReleaseNotesResult(val notes: List<SettingsReleaseNote>, val stale: Boolean)

data class SettingsReleaseNoteSection(
  val id: String,
  val heading: String,
  val items: List<SettingsReleaseItem>,
)

data class SettingsReleaseNote(
  val id: String,
  val version: String,
  val date: String?,
  val sections: List<SettingsReleaseNoteSection>,
  val localizationFallback: Boolean,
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

  /** Answers from Console's expired cache at once instead of waiting for every provider. */
  suspend fun getCachedQuotaSummary(session: SettingsSessionBinding): DisplaySettingsHttpResponse =
    getQuotaSummary(session, force = false)

  suspend fun sendProviderRequest(
    session: SettingsSessionBinding,
    request: SettingsProviderRequest,
  ): DisplaySettingsHttpResponse = throw UnsupportedOperationException("Provider requests are unavailable")

  /** Devices on this Console, from the event stream that is already open. Null when the session has none. */
  fun connectedDevices(session: SettingsSessionBinding): StateFlow<PresenceDevicesPayload?>? = null
}

internal object SettingsConsoleExtrasCodec {
  private val defaultProviderOrder = listOf("claude", "codex", "antigravity", "anthropic")
  private val PROVIDER_STATUSES =
    setOf("ok", "not_connected", "signed_out", "expired", "no_subscription", "stale", "error")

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
      updatePolicy = ConsoleUpdatePolicy.decode(obj.optJSONObject("updatePolicy")),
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
      updatePolicy = ConsoleUpdatePolicy.decode(obj.optJSONObject("updatePolicy")),
    )
  }

  /** [errorCode] is Console's machine code. Callers map it to their own copy and never show it. */
  internal class ConsoleRequestException(
    val status: Int,
    val errorCode: String?,
    /** The API key check's own `status` word, such as `unauthorized` or `timeout`. */
    val reason: String? = null,
  ) : IllegalStateException(errorCode ?: "HTTP $status")

  fun decodeQuotaSummary(status: Int, body: ByteArray): SettingsQuotaSummary =
    decodeQuotaSummaryObject(parseSuccessObject(status, body))

  /** An account change must answer with that provider's new account list, not a partial summary. */
  fun decodeAccountChange(status: Int, body: ByteArray, providerId: String): SettingsQuotaSummary {
    val obj = parseSuccessObject(status, body)
    if (obj.optJSONObject("providers")?.optJSONObject(providerId) == null || obj.optJSONObject("${providerId}Accounts") == null) {
      throw ConsoleRequestException(status, "invalid_summary")
    }
    return decodeQuotaSummaryObject(obj)
  }

  fun decodeAntigravity(status: Int, body: ByteArray): SettingsQuotaProvider {
    val obj = parseSuccessObject(status, body)
    require(obj.optStringOrNull("status") in PROVIDER_STATUSES) { "Invalid provider" }
    return decodeProvider("antigravity", obj)
  }

  private fun decodeQuotaSummaryObject(obj: JSONObject): SettingsQuotaSummary {
    val providersObj = obj.optJSONObject("providers") ?: throw IllegalArgumentException("Missing providers")
    val providers = mutableListOf<SettingsQuotaProvider>()
    for (id in defaultProviderOrder) {
      val raw = providersObj.optJSONObject(id)
      if (raw != null) {
        providers.add(decodeProvider(id, raw))
      } else if (id == "antigravity") {
        providers.add(SettingsQuotaProvider(id = id, status = "not_connected"))
      }
    }

    return SettingsQuotaSummary(
      providers = providers,
      claudeAccounts = decodeAccounts("claude", obj.optJSONObject("claudeAccounts")),
      codexAccounts = decodeAccounts("codex", obj.optJSONObject("codexAccounts")),
      antigravityReported = providersObj.optJSONObject("antigravity") != null,
      revalidating = obj.optBoolean("revalidating", false),
    )
  }

  private fun decodeAccounts(providerId: String, obj: JSONObject?): SettingsProviderAccounts? {
    if (obj == null) return null
    val rawRows = obj.optJSONArray("rows") ?: JSONArray()
    val rows = mutableListOf<SettingsAccountRow>()
    for (i in 0 until rawRows.length()) {
      val row = rawRows.optJSONObject(i) ?: continue
      val id = row.optStringOrNull("id") ?: continue
      val quotaObj = row.optJSONObject("quota") ?: continue
      rows.add(
        SettingsAccountRow(
          id = id,
          primary = row.optBoolean("primary", false),
          shortTag = row.optStringOrNull("shortTag") ?: id,
          email = row.optStringOrNull("email"),
          workspace = row.optStringOrNull("workspace"),
          quota = decodeProvider(providerId, quotaObj),
          refreshing = row.optBoolean("refreshing", false),
        ),
      )
    }
    return SettingsProviderAccounts(
      revision = obj.optLong("revision", 0L),
      snapshotSeq = obj.optLong("snapshotSeq", 0L),
      selectedId = obj.optStringOrNull("selectedId"),
      rows = rows,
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
        val quotaScopes = mutableListOf<String>()
        val rawScopes = rowObj.optJSONArray("quotaScopes")
        if (rawScopes != null) {
          for (k in 0 until rawScopes.length()) {
            val scope = rawScopes.optString(k, "").trim()
            if (scope.isNotEmpty()) quotaScopes.add(scope)
          }
        }
        rows.add(
          SettingsModelRow(
            id = rowId,
            label = rowLabel,
            launchModel = launchModel,
            contextWindow = contextWindow,
            efforts = efforts,
            quotaScopes = quotaScopes,
          ),
        )
      }
      if (rows.isNotEmpty()) {
        groups.add(SettingsModelGroup(id = id, label = label, rows = rows))
      }
    }
    return groups
  }

  fun decodeReleaseNotes(status: Int, body: ByteArray): ReleaseNotesResult {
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
        val items = mutableListOf<SettingsReleaseItem>()
        for (k in 0 until rawItems.length()) {
          val rawItem = rawItems.opt(k)
          when (rawItem) {
            is String -> if (rawItem.isNotBlank()) items.add(SettingsReleaseItem(rawItem))
            is JSONObject -> rawItem.optStringOrNull("text")?.let {
              items.add(SettingsReleaseItem(it, rawItem.optStringOrNull("product")))
            }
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
          localizationFallback = noteObj.optBoolean("localizationFallback", false),
        ),
      )
    }
    return ReleaseNotesResult(notes, obj.optBoolean("stale", false))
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
        val risk = win.optJSONObject("risk")
        windows.add(
          SettingsQuotaWindow(
            id = "$id-$winId-${scope ?: label ?: i}-$i",
            windowId = winId,
            scope = scope,
            label = label,
            usedPercent = usedPercent,
            resetsAt = resetsAt,
            pressure = risk?.optStringOrNull("pressure"),
            isAggregate = win.optBoolean("isAggregate", false),
            elapsedFraction = risk?.optFiniteOrNull("elapsedFraction"),
            paceRatio = risk?.optFiniteOrNull("paceRatio"),
            projectedExhaustionAt = risk?.optFiniteOrNull("projectedExhaustionAt")?.toLong(),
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

    // Codex reports credits even at zero, which is nothing to tell a person.
    val credits = obj.optJSONObject("credits")?.let { raw ->
      raw.optInt("available", 0).takeIf { it > 0 }?.let { available ->
        SettingsResetCredits(available, raw.optFiniteOrNull("nextExpiresAt")?.toLong())
      }
    }

    return SettingsQuotaProvider(
      id = id,
      status = status,
      plan = plan,
      windows = windows,
      spend = spend,
      creditBalance = creditBalance,
      credits = credits,
      blockReason = obj.optJSONObject("block")?.optStringOrNull("reason"),
      fetchedAt = fetchedAt,
      message = message,
    )
  }

  internal fun parseSuccessObject(status: Int, body: ByteArray): JSONObject {
    val text = body.decodeToString()
    if (status !in 200..299) {
      val error = runCatching { JSONObject(text) }.getOrNull()
      throw ConsoleRequestException(status, error?.optStringOrNull("error"), error?.optStringOrNull("status"))
    }
    return JSONObject(text)
  }

  private fun JSONObject.optFiniteOrNull(key: String): Double? =
    if (!has(key) || isNull(key)) null else optDouble(key).takeIf { it.isFinite() }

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
  val updateProgress: ConsoleUpdateProgress? = null,
  val updateChecking: Boolean = false,
  val updateCheckResult: SettingsUpdateCheckResult? = null,
  val updateCheckError: String? = null,
  val quotaSummary: SettingsQuotaSummary? = null,
  val quotaLoading: Boolean = false,
  val quotaError: String? = null,
  /** When a summary was last read in full. Zero until then. */
  val quotaCheckedAt: Long = 0L,
  val antigravityRefreshing: Boolean = false,
  val selectingCodexAccountId: String? = null,
  val codexSelectError: CodexAccountSelectError? = null,
  val selectingClaudeAccountId: String? = null,
  val claudeSelectError: CodexAccountSelectError? = null,
  val claudeUsageSaving: Boolean = false,
  val claudeUsageError: ClaudeUsageError? = null,
  val budgetSaving: Boolean = false,
  val budgetError: BudgetError? = null,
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
  val routingPoolUndo: RoutingPoolRemoval? = null,
  val compactSaving: Boolean = false,
  val compactSaveFailed: Boolean = false,
  val releaseNotes: List<SettingsReleaseNote> = emptyList(),
  val releaseNotesLocale: String? = null,
  val releaseNotesStale: Boolean = false,
  val releaseNotesLoading: Boolean = false,
  val releaseNotesError: String? = null,
) {
  val effectiveUpdateAvailable: Boolean
    get() = updateCheckResult?.updateAvailable ?: consoleStatus?.updateAvailable ?: false

  val effectiveLatestVersion: String?
    get() = if (updateCheckResult != null) updateCheckResult.latestVersion else consoleStatus?.latestVersion

  val quotaBusy: Boolean
    get() = quotaLoading || antigravityRefreshing || selectingCodexAccountId != null ||
      selectingClaudeAccountId != null || claudeUsageSaving || budgetSaving

  fun selectingAccountId(provider: SettingsAccountProvider): String? = when (provider) {
    SettingsAccountProvider.CLAUDE -> selectingClaudeAccountId
    SettingsAccountProvider.CODEX -> selectingCodexAccountId
  }

  fun accountSelectError(provider: SettingsAccountProvider): CodexAccountSelectError? = when (provider) {
    SettingsAccountProvider.CLAUDE -> claudeSelectError
    SettingsAccountProvider.CODEX -> codexSelectError
  }

  /**
   * Whether Console may read the selected Claude account's usage. Null until a summary says so, because
   * Console keeps the CLI's own sign-in state on its computer.
   */
  val claudeUsageAllowed: Boolean?
    get() {
      if (quotaSummary?.claudeAccounts?.selectedId == null) return null
      return when (quotaSummary.provider("claude")?.status) {
        "not_connected" -> false
        "ok", "stale", "expired" -> true
        else -> null
      }
    }
}

/** Console-wide changes that make a loaded usage or model screen out of date. */
enum class SettingsModelsSignal { ROSTER_CHANGED, CLI_AUTH_CHANGED, RUNTIMES_CHANGED, RECONNECTED }

class SettingsConsoleExtrasController(
  private val scope: CoroutineScope,
  private val port: SettingsConsoleExtrasPort,
  private val now: () -> Long = System::currentTimeMillis,
) {
  private val _state = MutableStateFlow(SettingsConsoleExtrasState())
  val state: StateFlow<SettingsConsoleExtrasState> = _state.asStateFlow()

  private var updateWatch: UpdateWatch? = null
  private var boundSession: SettingsSessionBinding? = null
  private val jobs = mutableMapOf<String, Job>()
  private var reconciler = QuotaSummaryReconciler()
  /** Open usage and model screens. Nothing polls or reacts to events while this is zero. */
  private var liveScreens = 0
  /** The pool Console last confirmed while optimistic edits are still being saved. */
  private var confirmedPool: RoutingPoolSelection? = null
  private var poolDirty = false

  val connections = SettingsProviderConnectionsController(scope, port, now, onProvidersChanged = ::refreshAfterProviderChange)

  fun syncSession(session: SettingsSessionBinding?) {
    val validSession = session?.takeIf { it.isReadableNow() }
    val same = validSession?.consoleId == boundSession?.consoleId &&
      validSession?.accountKey == boundSession?.accountKey &&
      validSession?.sessionGeneration == boundSession?.sessionGeneration &&
      validSession?.isReadOnly == boundSession?.isReadOnly &&
      (validSession != null) == (boundSession != null)
    if (same) return
    // Never restore consent when the connection changes before the request was sent.
    if (updateWatch?.canResume == false) updateWatch = null

    jobs.values.forEach { it.cancel() }
    jobs.clear()
    reconciler = QuotaSummaryReconciler()
    confirmedPool = null
    poolDirty = false
    boundSession = validSession
    connections.syncSession(validSession)
    val nextEpoch = _state.value.sessionEpoch + 1L
    val writable = validSession?.isWritableNow() == true
    _state.value = SettingsConsoleExtrasState(
      sessionEpoch = nextEpoch,
      isReadOnlySession = validSession != null && !writable,
      canWriteSession = writable,
    )

    if (validSession != null) {
      val watch = updateWatch?.takeIf { it.consoleId == validSession.consoleId && it.accountKey == validSession.accountKey }
      updateWatch = watch
      if (watch != null) startUpdateWatch(validSession, watch) else loadConsoleStatus(force = false)
      loadQuotaSummary(force = false)
    }
  }

  internal fun connectedDevices(): StateFlow<PresenceDevicesPayload?>? =
    boundSession?.takeIf { it.isReadableNow() }?.let(port::connectedDevices)

  fun quotaSummaryLine(strings: SettingsStrings): String? {
    val summary = _state.value.quotaSummary ?: return null
    for (stored in summary.providers) {
      val provider = SettingsQuotaRules.displayed(stored)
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
    if (current.updateProgress?.busy == true || current.updateChecking) return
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
          updateCheckResult = null,
          updateCheckError = null,
          statusLoading = false,
          statusError = null,
        )
        joinActiveUpdate(session, decoded.updatePolicy)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          statusLoading = false,
          statusError = error.message ?: "status_failed",
          updateCheckError = error.updateError(),
        )
      }
    }
  }

  fun checkForUpdates() {
    val current = _state.value
    if (current.updateChecking || current.statusLoading || current.updateProgress?.busy == true) return
    val session = boundSession?.takeIf { it.isWritableNow() } ?: return
    val epoch = current.sessionEpoch
    if (current.updateProgress?.step == "unconfirmed") {
      updateWatch?.let {
        startUpdateWatch(session, it, recheck = true)
        return
      }
    }
    if (current.consoleStatus == null) {
      loadConsoleStatus(force = true)
      return
    }
    jobs["updateCheck"]?.cancel()
    _state.value = current.copy(updateChecking = true, updateCheckError = null, updateProgress = null)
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
        joinActiveUpdate(session, decoded.updatePolicy)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          updateChecking = false,
          updateCheckError = error.updateError(),
        )
      }
    }
  }

  internal fun applyUpdate(confirmed: UpdateOffer) {
    val session = boundSession?.takeIf { it.isWritableNow() } ?: return
    if (_state.value.offer != confirmed) return
    startUpdateWatch(session, UpdateWatch(session.consoleId, session.accountKey, null, confirmed.target), confirmed)
  }

  private fun joinActiveUpdate(session: SettingsSessionBinding, policy: ConsoleUpdatePolicy?) {
    val id = policy?.operationId ?: return
    startUpdateWatch(session, UpdateWatch(session.consoleId, session.accountKey, id))
  }

  private fun startUpdateWatch(
    session: SettingsSessionBinding,
    watch: UpdateWatch,
    offer: UpdateOffer? = null,
    recheck: Boolean = false,
  ) {
    val epoch = _state.value.sessionEpoch
    jobs["update"]?.cancel()
    updateWatch = watch
    _state.value = _state.value.copy(
      updateProgress = ConsoleUpdateProgress("preparing", offer?.target),
      updateCheckError = null,
      statusError = null,
    )
    jobs["update"] = scope.launch {
      watch.follow(session, port, offer, recheck) { progress, status ->
        if (isCurrent(epoch, session) && updateWatch === watch) {
          if (!progress.busy && progress.step != "unconfirmed") updateWatch = null
          _state.value = _state.value.copy(
            updateProgress = progress.takeUnless { it.step == "idle" },
            consoleStatus = status ?: _state.value.consoleStatus,
            updateCheckResult = if (status == null) _state.value.updateCheckResult else null,
          )
        }
      }
    }
  }

  /** Keeps an open usage or model screen current: every minute, and on Console's change events. */
  suspend fun watchLive() {
    liveScreens += 1
    try {
      if (_state.value.quotaSummary == null) {
        loadQuotaSummary()
      } else if (now() - _state.value.quotaCheckedAt >= QUOTA_POLL_MS) {
        pollQuota()
      }
      while (true) {
        delay(QUOTA_POLL_MS)
        pollQuota()
      }
    } finally {
      liveScreens -= 1
    }
  }

  private fun pollQuota() {
    val current = _state.value
    if (current.quotaBusy || jobs["quota"]?.isActive == true) return
    if (current.quotaSummary == null) {
      loadQuotaSummary()
      return
    }
    val session = boundSession?.takeIf { it.isReadableNow() } ?: return
    refreshQuotaSummarySilently(current.sessionEpoch, session)
  }

  fun onModelsSignal(signal: SettingsModelsSignal) {
    if (signal == SettingsModelsSignal.RUNTIMES_CHANGED) {
      connections.refreshLoadedRuntimes()
      return
    }
    when (signal) {
      SettingsModelsSignal.RECONNECTED -> reconciler.reconnected()
      SettingsModelsSignal.CLI_AUTH_CHANGED -> reconciler.invalidate()
      else -> Unit
    }
    if (signal != SettingsModelsSignal.ROSTER_CHANGED) dropAntigravityRefresh()
    if (liveScreens == 0) return
    if (_state.value.agentSettingsLoaded) reloadAgentSettingsSilently()
    // An account change in flight reads the summary again by itself when its own answer is out of date.
    if (_state.value.quotaBusy && signal == SettingsModelsSignal.ROSTER_CHANGED) return
    val session = boundSession?.takeIf { it.isReadableNow() } ?: return
    if (_state.value.quotaSummary != null) refreshQuotaSummarySilently(_state.value.sessionEpoch, session)
  }

  private fun refreshAfterProviderChange() {
    val session = boundSession?.takeIf { it.isReadableNow() } ?: return
    reconciler.invalidate()
    dropAntigravityRefresh()
    refreshQuotaSummarySilently(_state.value.sessionEpoch, session)
    reloadAgentSettingsSilently()
  }

  /** A manual Antigravity read started before an account change can no longer be adopted. */
  private fun dropAntigravityRefresh() {
    jobs.remove("antigravityRefresh")?.cancel()
    _state.value = _state.value.copy(antigravityRefreshing = false, quotaCheckedAt = 0L)
  }

  fun loadQuotaSummary(force: Boolean = false) {
    val current = _state.value
    if (current.quotaBusy || (!force && current.quotaSummary != null)) return
    val session = boundSession?.takeIf { it.isReadableNow() } ?: return
    startSummaryLoad(session, force)
  }

  /** The one refresh a person sees: every provider at once, Antigravity's own read included. */
  fun refreshUsage() {
    if (_state.value.quotaBusy) return
    val session = boundSession?.takeIf { it.isReadableNow() } ?: return
    // Both start from the same revision, so a slow summary cannot replace a newer Antigravity read.
    val startedAt = reconciler.revision
    if (session.isWritableNow()) startAntigravityRefresh(session)
    startSummaryLoad(session, force = true, startedAt = startedAt)
  }

  private fun startSummaryLoad(session: SettingsSessionBinding, force: Boolean, startedAt: Long = reconciler.revision) {
    val current = _state.value
    val epoch = current.sessionEpoch
    jobs["quota"]?.cancel()
    _state.value = current.copy(
      quotaLoading = true,
      quotaError = null,
      codexSelectError = if (force) null else current.codexSelectError,
      claudeSelectError = if (force) null else current.claudeSelectError,
      claudeUsageError = if (force) null else current.claudeUsageError,
    )
    jobs["quota"] = scope.launch {
      try {
        val response = if (force) port.getQuotaSummary(session, force = true) else port.getCachedQuotaSummary(session)
        val decoded = SettingsConsoleExtrasCodec.decodeQuotaSummary(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        val adopted = adoptSummary(decoded, startedAt)
        _state.value = _state.value.copy(quotaLoading = false)
        if (!adopted || decoded.revalidating) refreshQuotaSummarySilently(epoch, session)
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

  private fun adoptSummary(incoming: SettingsQuotaSummary, startedAt: Long): Boolean {
    val current = _state.value
    val next = reconciler.reconcile(incoming, startedAt, current.quotaSummary) ?: return false
    _state.value = current.copy(
      quotaSummary = next,
      quotaCheckedAt = if (incoming.revalidating) current.quotaCheckedAt else now(),
      quotaError = null,
    )
    return true
  }

  fun refreshAntigravityQuota() {
    if (_state.value.quotaBusy) return
    val session = boundSession?.takeIf { it.isWritableNow() } ?: return
    startAntigravityRefresh(session)
  }

  private fun startAntigravityRefresh(session: SettingsSessionBinding) {
    val epoch = _state.value.sessionEpoch
    val startedAt = reconciler.revision
    jobs["antigravityRefresh"]?.cancel()
    _state.value = _state.value.copy(antigravityRefreshing = true)
    jobs["antigravityRefresh"] = scope.launch {
      val read = try {
        val response = port.refreshAntigravityQuota(session)
        SettingsConsoleExtrasCodec.decodeAntigravity(response.status, response.body)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Throwable) {
        // The Antigravity card itself says the read failed, and keeps windows that are still valid.
        null
      }
      if (!isCurrent(epoch, session) || !reconciler.isCurrent(startedAt)) return@launch
      val summary = _state.value.quotaSummary
      val merged = QuotaSummaryReconciler.mergeAntigravity(summary?.provider("antigravity"), read, now())
      reconciler.recordAntigravity(merged)
      _state.value = _state.value.copy(
        quotaSummary = summary?.withProvider(merged),
        antigravityRefreshing = false,
      )
    }
  }

  fun selectCodexAccount(accountId: String) = selectAccount(SettingsAccountProvider.CODEX, accountId)

  fun selectAccount(provider: SettingsAccountProvider, accountId: String) {
    val accounts = _state.value.quotaSummary?.accounts(provider.wireId) ?: return
    val target = accounts.rows.firstOrNull { it.id == accountId } ?: return
    if (target.id == accounts.selectedId || target.needsLogin) return
    changeAccounts(
      provider = provider,
      begin = { it.withAccountSelection(provider, accountId, null) },
      send = { session ->
        when (provider) {
          SettingsAccountProvider.CODEX -> port.selectCodexAccount(session, accountId)
          SettingsAccountProvider.CLAUDE ->
            port.sendProviderRequest(session, SettingsProviderRequest.selectAccount(provider, accountId))
        }
      },
      finish = { state, error -> state.withAccountSelection(provider, null, error?.let(::accountError)) },
    )
  }

  /** Allows or stops Console reading the selected Claude account's usage. */
  fun setClaudeUsageAllowed(allowed: Boolean) {
    val current = _state.value
    val selectedId = current.quotaSummary?.claudeAccounts?.selectedId ?: return
    if (current.claudeUsageAllowed == null || current.claudeUsageAllowed == allowed) return
    changeAccounts(
      provider = SettingsAccountProvider.CLAUDE,
      begin = { it.copy(claudeUsageSaving = true, claudeUsageError = null) },
      send = { session -> port.sendProviderRequest(session, SettingsProviderRequest.setClaudeUsage(selectedId, allowed)) },
      finish = { state, error ->
        state.copy(
          claudeUsageSaving = false,
          claudeUsageError = when {
            error == null -> null
            error.consoleCode() == "quota_migration_pending" -> ClaudeUsageError.MIGRATION_PENDING
            error.consoleCode() == "account_conflict" -> ClaudeUsageError.ACCOUNTS_CHANGED
            else -> ClaudeUsageError.FAILED
          },
        )
      },
    )
  }

  /** One account mutation at a time. Its answer is the new summary, and a failure reads the list again. */
  private fun changeAccounts(
    provider: SettingsAccountProvider,
    begin: (SettingsConsoleExtrasState) -> SettingsConsoleExtrasState,
    send: suspend (SettingsSessionBinding) -> DisplaySettingsHttpResponse,
    finish: (SettingsConsoleExtrasState, Throwable?) -> SettingsConsoleExtrasState,
  ) {
    val current = _state.value
    if (current.quotaBusy) return
    val session = boundSession?.takeIf { it.isWritableNow() } ?: return
    val epoch = current.sessionEpoch
    val startedAt = reconciler.revision
    jobs["quota"]?.cancel()
    jobs["accountChange"]?.cancel()
    _state.value = begin(current)
    jobs["accountChange"] = scope.launch {
      try {
        val response = send(session)
        val decoded = SettingsConsoleExtrasCodec.decodeAccountChange(response.status, response.body, provider.wireId)
        if (!isCurrent(epoch, session)) return@launch
        jobs["quota"]?.cancel()
        val adopted = adoptSummary(decoded, startedAt)
        _state.value = finish(_state.value.copy(quotaLoading = false), null)
        if (!adopted || decoded.revalidating) refreshQuotaSummarySilently(epoch, session)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        _state.value = finish(_state.value, error)
        refreshQuotaSummarySilently(epoch, session)
      }
    }
  }

  fun clearBudgetError() {
    if (_state.value.budgetError != null) _state.value = _state.value.copy(budgetError = null)
  }

  /** Saves a typed USD budget. [onSaved] runs only when Console accepted it. */
  fun saveBudget(input: String, onSaved: () -> Unit) {
    val usd = SettingsQuotaRules.parseBudget(input)
    if (usd == null) {
      _state.value = _state.value.copy(budgetError = BudgetError.INVALID)
      return
    }
    putBudget(usd, onSaved)
  }

  fun removeBudget(onSaved: () -> Unit) = putBudget(null, onSaved)

  private fun putBudget(usd: String?, onSaved: () -> Unit) {
    val current = _state.value
    if (current.quotaBusy) return
    val session = boundSession?.takeIf { it.isWritableNow() } ?: return
    val epoch = current.sessionEpoch
    val startedAt = reconciler.revision
    jobs["quota"]?.cancel()
    _state.value = current.copy(budgetSaving = true, budgetError = null)
    jobs["budget"] = scope.launch {
      try {
        val response = port.sendProviderRequest(session, SettingsProviderRequest.setAnthropicBudget(usd))
        val decoded = SettingsConsoleExtrasCodec.decodeQuotaSummary(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        val adopted = adoptSummary(decoded, startedAt)
        _state.value = _state.value.copy(budgetSaving = false)
        if (!adopted) refreshQuotaSummarySilently(epoch, session)
        onSaved()
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(budgetSaving = false, budgetError = BudgetError.FAILED)
      }
    }
  }

  private fun SettingsConsoleExtrasState.withAccountSelection(
    provider: SettingsAccountProvider,
    accountId: String?,
    error: CodexAccountSelectError?,
  ): SettingsConsoleExtrasState = when (provider) {
    SettingsAccountProvider.CLAUDE -> copy(selectingClaudeAccountId = accountId, claudeSelectError = error)
    SettingsAccountProvider.CODEX -> copy(selectingCodexAccountId = accountId, codexSelectError = error)
  }

  private fun refreshQuotaSummarySilently(epoch: Long, session: SettingsSessionBinding) {
    val startedAt = reconciler.revision
    jobs["quota"]?.cancel()
    if (_state.value.quotaLoading) {
      _state.value = _state.value.copy(quotaLoading = false)
    }
    jobs["quota"] = scope.launch {
      try {
        val response = port.getQuotaSummary(session, force = false)
        val decoded = SettingsConsoleExtrasCodec.decodeQuotaSummary(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        adoptSummary(decoded, startedAt)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Throwable) {
        // The current summary, its age and any selection error stay on screen. The next poll retries.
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
    _state.value = current.copy(agentSettingsLoading = true, agentSettingsError = null)
    startAgentSettingsRead(session) { error ->
      _state.value = _state.value.copy(
        agentSettingsLoading = false,
        agentSettingsError = error.message ?: "agent_settings_failed",
      )
    }
  }

  private fun reloadAgentSettingsSilently() {
    val current = _state.value
    // A save answers with the full settings, and a visible load already reads them.
    if (current.routingPoolSaving || current.compactSaving || current.agentSettingsLoading) return
    val session = boundSession?.takeIf { it.isReadableNow() } ?: return
    startAgentSettingsRead(session) { }
  }

  private fun startAgentSettingsRead(session: SettingsSessionBinding, onFailure: (Throwable) -> Unit) {
    val epoch = _state.value.sessionEpoch
    jobs["agentSettings"]?.cancel()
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
        if (isCurrent(epoch, session)) onFailure(error)
      }
    }
  }

  fun addPoolModel(modelId: String) {
    updateRoutingPool { settings ->
      val model = settings.findCatalogModel(modelId)?.second ?: return@updateRoutingPool settings.modelPool
      RoutingPoolMutator.addModel(settings.modelPool, model)
    }
  }

  /** Removes at once and offers an undo for five seconds. */
  fun removePoolModel(modelId: String) {
    val settings = _state.value.agentSettings ?: return
    val removal = RoutingPoolMutator.captureRemoval(
      selection = settings.modelPool,
      modelId = modelId,
      modelName = settings.findCatalogModel(modelId)?.second?.name ?: modelId,
      providerForModel = settings::providerIdForModel,
    ) ?: return
    val accepted = updateRoutingPool(undo = removal) {
      RoutingPoolMutator.removeModel(it.modelPool, modelId, it::providerIdForModel)
    }
    if (!accepted) return
    jobs["poolUndo"]?.cancel()
    jobs["poolUndo"] = scope.launch {
      delay(POOL_UNDO_MS)
      if (_state.value.routingPoolUndo === removal) _state.value = _state.value.copy(routingPoolUndo = null)
    }
  }

  fun undoPoolRemoval() {
    val removal = _state.value.routingPoolUndo ?: return
    jobs.remove("poolUndo")?.cancel()
    _state.value = _state.value.copy(routingPoolUndo = null)
    updateRoutingPool { RoutingPoolMutator.restoreModel(it.modelPool, removal) }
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

  /**
   * Shows the edit at once and saves it. Edits made during a save are sent together afterwards, and a
   * failed save returns to the last pool Console confirmed.
   */
  private fun updateRoutingPool(
    undo: RoutingPoolRemoval? = null,
    transform: (SettingsAgentSettings) -> RoutingPoolSelection,
  ): Boolean {
    val current = _state.value
    val settings = current.agentSettings ?: return false
    val session = boundSession?.takeIf { it.isWritableNow() } ?: return false
    val nextSelection = transform(settings)
    if (nextSelection == settings.modelPool) return false
    val saving = jobs["routingPoolSave"]?.isActive == true
    if (!saving) confirmedPool = settings.modelPool
    poolDirty = true
    jobs["agentSettings"]?.cancel()
    _state.value = current.copy(
      agentSettings = settings.copy(modelPool = nextSelection),
      agentSettingsLoading = false,
      routingPoolSaving = true,
      routingPoolSaveError = null,
      routingPoolUndo = undo ?: current.routingPoolUndo,
    )
    if (!saving) startPoolSave(session, current.sessionEpoch)
    return true
  }

  private fun startPoolSave(session: SettingsSessionBinding, epoch: Long) {
    jobs["routingPoolSave"] = scope.launch {
      try {
        while (poolDirty) {
          poolDirty = false
          val settings = _state.value.agentSettings ?: return@launch
          val catalogById = settings.catalogProviders.flatMap { it.models }.associateBy { it.id }
          val payload = SettingsRoutingPoolCodec.encodeModelPoolPatch(settings.modelPool, catalogById)
          val response = port.putModelPoolSettings(session, payload)
          val decoded = SettingsRoutingPoolCodec.decodeAgentSettings(response.status, response.body)
          if (!isCurrent(epoch, session)) return@launch
          confirmedPool = decoded.modelPool
          val latest = _state.value
          _state.value = latest.copy(
            agentSettings = decoded.copy(
              modelPool = if (poolDirty) latest.agentSettings?.modelPool ?: decoded.modelPool else decoded.modelPool,
              compactCeiling = if (latest.compactSaving) {
                latest.agentSettings?.compactCeiling ?: decoded.compactCeiling
              } else {
                decoded.compactCeiling
              },
            ),
            agentSettingsLoaded = true,
            routingPoolSaving = poolDirty,
          )
        }
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isCurrent(epoch, session)) return@launch
        poolDirty = false
        val latest = _state.value
        _state.value = latest.copy(
          agentSettings = latest.agentSettings?.let { it.copy(modelPool = confirmedPool ?: it.modelPool) },
          routingPoolSaving = false,
          routingPoolSaveError = error.message ?: "routing_pool_save_failed",
          routingPoolUndo = null,
        )
      }
    }
  }

  fun saveCompactCeiling(ceiling: CompactCeiling) {
    val current = _state.value
    val settings = current.agentSettings ?: return
    if (current.compactSaving || settings.compactCeiling == ceiling) return
    val session = boundSession?.takeIf { it.isWritableNow() } ?: return
    val epoch = current.sessionEpoch
    val previous = settings.compactCeiling
    jobs["agentSettings"]?.cancel()
    _state.value = current.copy(
      agentSettings = settings.copy(compactCeiling = ceiling),
      agentSettingsLoading = false,
      compactSaving = true,
      compactSaveFailed = false,
    )
    jobs["compactSave"] = scope.launch {
      val confirmed = try {
        val response = port.sendProviderRequest(session, SettingsProviderRequest.setCompactCeiling(ceiling))
        SettingsRoutingPoolCodec.decodeAgentSettings(response.status, response.body).compactCeiling
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Throwable) {
        null
      }
      if (!isCurrent(epoch, session)) return@launch
      _state.value = _state.value.copy(
        agentSettings = _state.value.agentSettings?.copy(compactCeiling = confirmed ?: previous),
        compactSaving = false,
        compactSaveFailed = confirmed == null,
      )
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
    _state.value = current.copy(
      releaseNotesLoading = true,
      releaseNotesError = null,
      releaseNotesLocale = targetLocale,
      releaseNotes = if (targetLocale == current.releaseNotesLocale) current.releaseNotes else emptyList(),
    )
    jobs["releaseNotes"] = scope.launch {
      try {
        val response = if (force) {
          port.sendProviderRequest(session, SettingsProviderRequest.refreshReleaseNotes(targetLocale))
        } else port.getReleaseNotes(session, locale = targetLocale)
        val decoded = SettingsConsoleExtrasCodec.decodeReleaseNotes(response.status, response.body)
        if (!isCurrent(epoch, session)) return@launch
        _state.value = _state.value.copy(
          releaseNotes = decoded.notes,
          releaseNotesStale = decoded.stale,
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

  private fun Throwable.consoleCode(): String? =
    (this as? SettingsConsoleExtrasCodec.ConsoleRequestException)?.errorCode

  private fun accountError(error: Throwable): CodexAccountSelectError = when (error.consoleCode()) {
    "account_conflict", "account_not_found" -> CodexAccountSelectError.ACCOUNTS_CHANGED
    else -> CodexAccountSelectError.FAILED
  }

  companion object {
    private const val QUOTA_POLL_MS = 60_000L
    private const val POOL_UNDO_MS = 5_000L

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

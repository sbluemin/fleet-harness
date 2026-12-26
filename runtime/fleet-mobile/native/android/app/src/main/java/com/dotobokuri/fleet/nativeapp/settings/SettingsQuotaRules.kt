package com.dotobokuri.fleet.nativeapp.settings

import java.text.NumberFormat
import java.util.Currency
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

enum class QuotaSeverity { NORMAL, WARNING, CRITICAL }

/** One representative reading for a provider badge. */
data class ProviderQuotaBadge(val usedPercent: Int, val severity: QuotaSeverity)

/** Display rules shared by the usage and model screens. Mirrors Console's quota panel. */
internal object SettingsQuotaRules {
  private const val PACE_ELEVATED = 1.1
  private const val HIDDEN_ANTIGRAVITY_SCOPE = "pool:claude-and-gpt-models"
  private val HIDDEN_ANTIGRAVITY_LABEL = Regex("^Claude and GPT models(?:$| - )", RegexOption.IGNORE_CASE)
  private val BUDGET = Regex("^\\d{1,9}(?:\\.\\d{1,12})?$")
  private val PLAN_LEAD = Regex("^[\\s\\-–—:·|/()\\[\\]{}]+")

  fun severityOf(usedPercent: Double?): QuotaSeverity = when {
    usedPercent == null -> QuotaSeverity.NORMAL
    usedPercent >= 90.0 -> QuotaSeverity.CRITICAL
    usedPercent >= 70.0 -> QuotaSeverity.WARNING
    else -> QuotaSeverity.NORMAL
  }

  /** Console's own verdict wins; percentage bands only cover a reading that arrived without one. */
  fun severityOf(window: SettingsQuotaWindow): QuotaSeverity = when (window.pressure) {
    "critical" -> QuotaSeverity.CRITICAL
    "elevated" -> QuotaSeverity.WARNING
    "ok" -> QuotaSeverity.NORMAL
    else -> severityOf(window.usedPercent)
  }

  private val CLAUDE_NATIVE_FAMILIES = setOf("fable", "opus", "sonnet", "haiku")

  /** Mirrors Console `commodore-routing-pool.tsx` (`modelQuotaStatus`): model-level resting check. */
  fun isModelResting(provider: SettingsQuotaProvider?, quotaScopes: List<String>?, useFirst: Boolean = false): Boolean {
    if (provider == null || (provider.status != "ok" && provider.status != "stale")) return false
    val now = System.currentTimeMillis()
    if (useFirst) {
      val maxAge = (if (provider.id == "antigravity") 16L else 6L) * 60_000
      val at = provider.fetchedAt ?: return false
      if (provider.status != "ok" || now - at !in 0L..maxAge) return false
    }
    return provider.windows.any { window ->
      if (window.isAggregate) return@any false
      val used = window.usedPercent
      if (used == null || !used.isFinite()) return@any false
      if (window.scope != null && quotaScopes?.contains(window.scope) != true) return@any false
      if (useFirst) used == 100.0 && (window.resetsAt == null || window.resetsAt > now)
      else severityOf(window) == QuotaSeverity.CRITICAL
    }
  }

  fun canonicalModelId(id: String): String {
    var value = id.trim()
    val legacyPrefix = "claude-gateway--"
    val claudeScope = "claude--"
    val oneMillionMarker = "[1m]"
    val claudeOneMillionSuffix = "-1m"
    if (value.startsWith(legacyPrefix)) {
      val scoped = value.removePrefix(legacyPrefix)
      if (!scoped.contains("--") || scoped.startsWith(claudeScope)) return value
      value = scoped.removeSuffix(oneMillionMarker)
    }
    if (value.startsWith(claudeScope)) {
      val alias = value.removePrefix(claudeScope)
      val family = alias.removeSuffix(claudeOneMillionSuffix)
      return if (alias.endsWith(claudeOneMillionSuffix) || family in CLAUDE_NATIVE_FAMILIES) {
        "$family$oneMillionMarker"
      } else {
        value
      }
    }
    if (value in CLAUDE_NATIVE_FAMILIES) return "$value$oneMillionMarker"
    return value
  }

  fun quotaScopesForModel(modelId: String, groups: List<SettingsModelGroup>): List<String>? {
    val wanted = canonicalModelId(modelId)
    for (group in groups) {
      for (row in group.rows) {
        val candidate = canonicalModelId(row.launchModel ?: row.id)
        if (candidate == wanted || canonicalModelId(row.id) == wanted) {
          return row.quotaScopes
        }
      }
    }
    return null
  }

  /** Hides the Antigravity windows Console hides. The stored reading keeps every window. */
  fun displayed(provider: SettingsQuotaProvider): SettingsQuotaProvider {
    if (provider.id != "antigravity") return provider
    val windows = provider.windows.filterNot { window ->
      if (window.scope?.startsWith("pool:") == true) {
        window.scope == HIDDEN_ANTIGRAVITY_SCOPE
      } else {
        HIDDEN_ANTIGRAVITY_LABEL.containsMatchIn(window.label.orEmpty())
      }
    }
    return if (windows.size == provider.windows.size) provider else provider.copy(windows = windows)
  }

  /** A cached reading can outlive its own forecast, so a lapsed one is dropped. */
  fun liveProjectionAt(window: SettingsQuotaWindow, now: Long): Long? =
    window.projectedExhaustionAt?.takeIf { it > now }

  fun showsProjection(window: SettingsQuotaWindow, now: Long): Boolean =
    liveProjectionAt(window, now) != null && window.usedPercent != null && window.usedPercent < 100.0

  fun elapsedFraction(window: SettingsQuotaWindow): Float? =
    window.elapsedFraction?.takeIf { it.isFinite() }?.coerceIn(0.0, 1.0)?.toFloat()

  /** The pace ratio to warn about, when no exhaustion forecast already says it. */
  fun elevatedPace(window: SettingsQuotaWindow): Double? =
    window.paceRatio?.takeIf { it >= PACE_ELEVATED && window.pressure != null && window.pressure != "ok" }

  fun badge(provider: SettingsQuotaProvider?): ProviderQuotaBadge? {
    if (provider == null || !provider.hasReadableWindows) return null
    val measured = displayed(provider).windows.filter { it.usedPercent != null }
    // An aggregate sums sibling pools and can look calm while one of them is empty.
    val pools = measured.filterNot { it.isAggregate }.ifEmpty { measured }
    val worst = pools.maxWithOrNull(compareBy({ severityOf(it).ordinal }, { it.usedPercent })) ?: return null
    return ProviderQuotaBadge(worst.usedPercent!!.coerceIn(0.0, 100.0).roundToInt(), severityOf(worst))
  }

  /** Drops a leading provider name the card header already shows, e.g. `Codex Pro` → `Pro`. */
  fun displayPlan(providerName: String, plan: String): String {
    if (!plan.startsWith(providerName, ignoreCase = true)) return plan
    val rest = plan.substring(providerName.length)
    val lead = PLAN_LEAD.find(rest)?.value ?: return plan
    var stripped = rest.substring(lead.length)
    val close = when (lead.last()) { '(' -> ")"; '[' -> "]"; '{' -> "}"; else -> null }
    if (close != null) stripped = stripped.removeSuffix(close)
    return stripped.trim().ifEmpty { plan }
  }

  /** A positive USD amount as Console's ledger accepts it, or null. */
  fun parseBudget(raw: String): String? {
    val text = raw.trim().removePrefix("$").replace(",", "")
    return text.takeIf { BUDGET.matches(it) && (it.toBigDecimalOrNull()?.signum() ?: 0) > 0 }
  }

  /** Formatting only. Console's ledger owns the arithmetic. */
  fun formatUsd(language: ResolvedLanguage, value: String): String {
    val amount = value.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return value
    val magnitude = abs(amount)
    return NumberFormat.getCurrencyInstance(if (language == ResolvedLanguage.KO) Locale.KOREA else Locale.US).run {
      currency = Currency.getInstance("USD")
      minimumFractionDigits = 2
      maximumFractionDigits = when {
        magnitude == 0.0 || magnitude >= 0.01 -> 2
        magnitude < 0.0001 -> 8
        else -> 6
      }
      format(amount).replace("US$", "$")
    }
  }
}

/**
 * Orders quota responses that overlap: a manual Antigravity read against a summary that started earlier,
 * and account lists that arrive out of order.
 */
internal class QuotaSummaryReconciler {
  var revision: Long = 0L
    private set
  private var invalidatedAt = 0L
  private var antigravity: Pair<Long, SettingsQuotaProvider>? = null
  private val awaitingBaseline = mutableSetOf<String>()

  /** The CLI account changed. Every response already in flight describes the old one. */
  fun invalidate() {
    invalidatedAt = ++revision
    antigravity = null
  }

  /** A restarted Console counts revisions from the start, so the next account list is the new baseline. */
  fun reconnected() {
    invalidate()
    awaitingBaseline.addAll(listOf("claude", "codex"))
  }

  fun isCurrent(startedAt: Long): Boolean = startedAt >= invalidatedAt

  fun recordAntigravity(provider: SettingsQuotaProvider) {
    antigravity = ++revision to provider
  }

  /** Null means the response belongs to an earlier connection or account and must be dropped. */
  fun reconcile(incoming: SettingsQuotaSummary, startedAt: Long, current: SettingsQuotaSummary?): SettingsQuotaSummary? {
    if (!isCurrent(startedAt)) return null
    var next = incoming
    for (id in listOf("claude", "codex")) {
      val previous = if (id in awaitingBaseline) null else current?.accounts(id)
      val accounts = incoming.accounts(id)
      if (accounts != null) awaitingBaseline.remove(id)
      if (previous != null && (accounts == null || accounts.isOlderThan(previous))) {
        next = next.withAccounts(id, previous, current?.provider(id))
      }
    }
    val latest = antigravity ?: return next
    if (startedAt < latest.first || !incoming.antigravityReported) return next.withProvider(latest.second)
    antigravity = null
    return next
  }

  private fun SettingsProviderAccounts.isOlderThan(other: SettingsProviderAccounts): Boolean =
    revision < other.revision || (revision == other.revision && snapshotSeq < other.snapshotSeq)

  companion object {
    /** A failed manual read keeps windows that have not reset yet, marked stale. */
    fun mergeAntigravity(previous: SettingsQuotaProvider?, incoming: SettingsQuotaProvider?, now: Long): SettingsQuotaProvider {
      val failed = incoming == null ||
        (incoming.status == "error" && incoming.windows.isEmpty() && incoming.fetchedAt == null)
      if (!failed) return incoming!!
      val remaining = previous?.windows.orEmpty().filter { it.resetsAt == null || it.resetsAt > now }
      return if (previous != null && remaining.isNotEmpty()) {
        previous.copy(status = "stale", windows = remaining, message = incoming?.message ?: previous.message)
      } else {
        SettingsQuotaProvider(id = "antigravity", status = "error", message = incoming?.message)
      }
    }
  }
}

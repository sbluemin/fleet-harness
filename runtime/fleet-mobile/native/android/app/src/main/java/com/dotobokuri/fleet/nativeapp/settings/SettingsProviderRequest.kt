package com.dotobokuri.fleet.nativeapp.settings

import java.net.URI
import java.net.URLEncoder
import org.json.JSONObject

/** Account providers a phone may sign in to. Antigravity is absent: Console refuses it with `local_only`. */
enum class SettingsAccountProvider(val wireId: String) {
  CLAUDE("claude"),
  CODEX("codex"),
}

sealed interface SettingsLoginIntent {
  data object Primary : SettingsLoginIntent
  data object Add : SettingsLoginIntent
  data class Reauth(val accountId: String) : SettingsLoginIntent
}

/**
 * The fixed set of provider requests a phone may send. The constructor is private, so routes Console
 * keeps for its own computer (`claude/auth`, `claude/logout`, `antigravity` sign-in, CLI install) cannot be built.
 * [toString] never includes the body, which may carry an API key or a pasted sign-in code.
 */
class SettingsProviderRequest private constructor(
  val method: String,
  val path: String,
  internal val body: ByteArray? = null,
  internal val readTimeoutMs: Int? = null,
) {
  val isRead: Boolean get() = method == "GET"

  /** Drops the encoded secret as soon as the transport is done with it. */
  internal fun wipe() {
    body?.fill(0)
  }

  override fun toString(): String = "SettingsProviderRequest($method ${path.substringBefore('?')})"

  companion object {
    // Console verifies keys, starts CLIs and re-reads providers within these requests.
    private const val SLOW_READ_TIMEOUT_MS = 45_000
    private val ACCOUNT_ID = Regex("^[A-Za-z0-9_-]{1,128}$")
    private const val LOGIN_ID_MAX = 128

    internal fun refreshReleaseNotes(locale: String) = SettingsProviderRequest(
      "GET", "/api/v1/updates/release-notes?locale=${if (locale == "ko") "ko" else "en"}&force=true",
      readTimeoutMs = SLOW_READ_TIMEOUT_MS,
    )

    internal fun updateContract() = SettingsProviderRequest("GET", "/api/v1/contract")

    internal fun applyUpdate(offerId: String, requestId: String) = SettingsProviderRequest(
      "POST", "/api/v1/updates/apply",
      json(JSONObject().put("offerId", offerId).put("requestId", requestId).put("acknowledgeHostRestart", true)),
      SLOW_READ_TIMEOUT_MS,
    )

    internal fun updateProgress(operationId: String?, requestId: String?): SettingsProviderRequest {
      val query = if (operationId != null) "operationId=$operationId" else "requestId=${requireNotNull(requestId)}"
      require(isUpdateId(query.substringAfter('=')))
      return SettingsProviderRequest("GET", "/api/v1/updates/progress?$query", readTimeoutMs = 5_000)
    }

    fun modelAuthState() = SettingsProviderRequest("GET", "/api/v1/model-auth/state")

    fun saveAnthropicKey(apiKey: String) = SettingsProviderRequest(
      "PUT", ANTHROPIC_KEY_PATH, json(JSONObject().put("apiKey", apiKey)), SLOW_READ_TIMEOUT_MS,
    )

    fun deleteAnthropicKey() =
      SettingsProviderRequest("DELETE", ANTHROPIC_KEY_PATH, readTimeoutMs = SLOW_READ_TIMEOUT_MS)

    fun setClaudeUsage(accountId: String, connected: Boolean) = SettingsProviderRequest(
      "POST", "/api/v1/quota/connect",
      json(JSONObject().put("provider", "claude").put("connected", connected).put("id", accountId(accountId))),
      SLOW_READ_TIMEOUT_MS,
    )

    /** `null` removes the budget. */
    fun setAnthropicBudget(usd: String?) = SettingsProviderRequest(
      "POST", "/api/v1/quota/anthropic-budget", json(JSONObject().put("usd", usd ?: JSONObject.NULL)), SLOW_READ_TIMEOUT_MS,
    )

    fun selectAccount(provider: SettingsAccountProvider, id: String) =
      quota(provider, "select", JSONObject().put("id", accountId(id)))

    fun logoutCodex(id: String) =
      quota(SettingsAccountProvider.CODEX, "logout", JSONObject().put("id", accountId(id)))

    fun startLogin(provider: SettingsAccountProvider, intent: SettingsLoginIntent) = quota(
      provider, "start",
      when (intent) {
        SettingsLoginIntent.Primary -> JSONObject().put("mode", "primary")
        SettingsLoginIntent.Add -> JSONObject().put("mode", "add")
        is SettingsLoginIntent.Reauth -> JSONObject().put("mode", "reauth").put("id", accountId(intent.accountId))
      },
    )

    fun cancelLogin(provider: SettingsAccountProvider, loginId: String) =
      quota(provider, "cancel", JSONObject().put("loginId", loginId(loginId)))

    fun pasteClaudeCode(loginId: String, code: String) = quota(
      SettingsAccountProvider.CLAUDE, "paste", JSONObject().put("loginId", loginId(loginId)).put("code", code),
    )

    fun loginStatus(provider: SettingsAccountProvider, loginId: String) = SettingsProviderRequest(
      "GET", "/api/v1/quota/${provider.wireId}/status?loginId=${URLEncoder.encode(loginId(loginId), "UTF-8")}",
    )

    fun cliRuntimes(refresh: Boolean) = SettingsProviderRequest(
      "GET", if (refresh) "/api/v1/models/cli-runtimes?refresh=1" else "/api/v1/models/cli-runtimes",
      readTimeoutMs = SLOW_READ_TIMEOUT_MS,
    )

    fun setCompactCeiling(ceiling: CompactCeiling) = SettingsProviderRequest(
      "PUT", "/api/v1/agent/settings", json(JSONObject().put("compactCeiling", ceiling.wireValue ?: JSONObject.NULL)),
    )

    private const val ANTHROPIC_KEY_PATH = "/api/v1/model-auth/providers/anthropic"

    private fun quota(provider: SettingsAccountProvider, action: String, body: JSONObject) = SettingsProviderRequest(
      "POST", "/api/v1/quota/${provider.wireId}/$action", json(body), SLOW_READ_TIMEOUT_MS,
    )

    private fun json(value: JSONObject): ByteArray = value.toString().encodeToByteArray()

    private fun accountId(value: String): String =
      value.also { require(ACCOUNT_ID.matches(it)) { "Invalid account" } }

    private fun loginId(value: String): String =
      value.also { require(it.isNotEmpty() && it.length <= LOGIN_ID_MAX) { "Invalid login" } }
  }
}

/** Sign-in pages come from a provider through Console. Only an absolute https address may leave the app. */
internal fun safeHttpsUrl(raw: String?): String? {
  val uri = raw?.let { runCatching { URI(it) }.getOrNull() } ?: return null
  return raw.takeIf { uri.scheme.equals("https", ignoreCase = true) && !uri.host.isNullOrBlank() && uri.rawUserInfo == null }
}

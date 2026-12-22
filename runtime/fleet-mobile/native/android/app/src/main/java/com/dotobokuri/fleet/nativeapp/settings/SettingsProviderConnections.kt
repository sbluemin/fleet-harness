package com.dotobokuri.fleet.nativeapp.settings

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject

enum class SettingsApiKeyError { REJECTED, FORBIDDEN, TIMEOUT, NETWORK, PROVIDER, FAILED, DELETE_FAILED }

enum class SettingsLoginFailure {
  DENIED, EXPIRED, DUPLICATE_ACCOUNT, ACCOUNT_MISMATCH, ACCOUNTS_CHANGED, CLI_MISSING, CLI_UNSUPPORTED, FAILED
}

enum class SettingsPasteError { INVALID, FAILED }

sealed interface SettingsLoginState {
  data object Idle : SettingsLoginState
  data object Starting : SettingsLoginState

  class Pending(
    val intent: SettingsLoginIntent,
    val loginId: String,
    /** Blank when the provider needs approval only. */
    val userCode: String,
    /** The page already carries the code, so a person only confirms it. */
    val codeInUrl: Boolean,
    val url: String,
    val pasteSupported: Boolean,
    val expiresAt: Long,
  ) : SettingsLoginState

  data class Failed(val reason: SettingsLoginFailure, val intent: SettingsLoginIntent) : SettingsLoginState
  data object SignedIn : SettingsLoginState

  val isActive: Boolean get() = this is Starting || this is Pending
}

data class SettingsCliRuntime(
  val id: String,
  val command: String,
  val status: String,
  val installedVersion: String?,
  val latestVersion: String?,
  /** `starting`, `downloading`, `installing` or `verifying` while Console's own computer runs an install. */
  val activePhase: String?,
  val manualCommands: Map<String, String>,
)

data class SettingsCliRuntimes(
  val canManage: Boolean,
  val checkedAt: Long,
  val runtimes: List<SettingsCliRuntime>,
)

/** Never holds an API key or a pasted code. Both live only in the input field until they are sent. */
data class SettingsProviderConnectionsState(
  /** Null until Console answers. */
  val anthropicSignedIn: Boolean? = null,
  val apiKeyLoadFailed: Boolean = false,
  val apiKeyBusy: Boolean = false,
  val apiKeyError: SettingsApiKeyError? = null,
  val logins: Map<SettingsAccountProvider, SettingsLoginState> = emptyMap(),
  val pasteBusy: Boolean = false,
  val pasteError: SettingsPasteError? = null,
  /** The code reached Console, which is still waiting for the provider to confirm it. */
  val pasteAccepted: Boolean = false,
  val loggingOutAccountId: String? = null,
  val logoutError: CodexAccountSelectError? = null,
  val runtimes: SettingsCliRuntimes? = null,
  val runtimesLoading: Boolean = false,
  val runtimesFailed: Boolean = false,
) {
  fun login(provider: SettingsAccountProvider): SettingsLoginState = logins[provider] ?: SettingsLoginState.Idle
}

internal object SettingsProviderConnectionsCodec {
  private val PHASES = setOf("starting", "downloading", "installing", "verifying")
  private val COMMANDS = listOf("install", "update", "altInstall")

  fun decodeAnthropicSignedIn(state: JSONObject): Boolean {
    val providers = requireNotNull(state.optJSONArray("providers")) { "Missing providers" }
    for (i in 0 until providers.length()) {
      val entry = providers.optJSONObject(i) ?: continue
      if (entry.optString("provider") == "anthropic") return entry.getBoolean("signedIn")
    }
    throw IllegalArgumentException("Missing anthropic")
  }

  fun decodeLoginStart(obj: JSONObject, intent: SettingsLoginIntent, now: Long): SettingsLoginState.Pending {
    val complete = safeHttpsUrl(obj.optText("verificationUriComplete"))
    val url = requireNotNull(complete ?: safeHttpsUrl(obj.optText("verificationUri"))) { "Unsafe sign-in page" }
    val loginId = requireNotNull(obj.optText("loginId")) { "Missing login" }
    val expiresAt = obj.getLong("expiresAt")
    require(expiresAt > now) { "Expired login" }
    return SettingsLoginState.Pending(
      intent = intent,
      loginId = loginId,
      userCode = obj.optText("userCode").orEmpty(),
      codeInUrl = complete != null,
      url = url,
      pasteSupported = obj.optBoolean("pasteSupported", true),
      expiresAt = expiresAt,
    )
  }

  fun decodeRuntimes(obj: JSONObject): SettingsCliRuntimes {
    val rows = requireNotNull(obj.optJSONArray("runtimes")) { "Missing runtimes" }
    return SettingsCliRuntimes(
      canManage = obj.optBoolean("canManage", false),
      checkedAt = obj.optLong("checkedAt", 0L),
      runtimes = (0 until rows.length()).mapNotNull { rows.optJSONObject(it) }.mapNotNull { row ->
        val commands = row.optJSONObject("manualCommands")
        SettingsCliRuntime(
          id = row.optText("id") ?: return@mapNotNull null,
          command = row.optText("command").orEmpty(),
          status = row.optText("status") ?: return@mapNotNull null,
          installedVersion = row.optText("installedVersion"),
          latestVersion = row.optText("latestVersion"),
          activePhase = row.optJSONObject("action")?.optText("phase")?.takeIf { it in PHASES },
          manualCommands = COMMANDS.mapNotNull { key -> commands?.optText(key)?.let { key to it } }.toMap(),
        )
      },
    )
  }

  private fun JSONObject.optText(key: String): String? =
    (opt(key) as? String)?.takeIf { it.isNotBlank() }
}

/**
 * Provider sign-in, the Anthropic API key and CLI versions for one Console session. Console owns every
 * credential: this sends what a person typed once, keeps none of it, and reports failures by reason only.
 */
class SettingsProviderConnectionsController(
  private val scope: CoroutineScope,
  private val port: SettingsConsoleExtrasPort,
  private val now: () -> Long,
  private val onProvidersChanged: () -> Unit,
) {
  private val _state = MutableStateFlow(SettingsProviderConnectionsState())
  val state: StateFlow<SettingsProviderConnectionsState> = _state.asStateFlow()

  private var session: SettingsSessionBinding? = null
  private val jobs = mutableMapOf<String, Job>()

  internal fun syncSession(next: SettingsSessionBinding?) {
    jobs.values.forEach { it.cancel() }
    jobs.clear()
    session = next
    _state.value = SettingsProviderConnectionsState()
  }

  fun loadApiKeyState() {
    if (_state.value.apiKeyBusy) return
    launchFor("apiKeyState", readable()) { bound ->
      try {
        val signedIn = SettingsProviderConnectionsCodec.decodeAnthropicSignedIn(
          send(bound, SettingsProviderRequest.modelAuthState()),
        )
        update { it.copy(anthropicSignedIn = signedIn, apiKeyLoadFailed = false) }
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Throwable) {
        update { it.copy(apiKeyLoadFailed = true) }
      }
    }
  }

  fun saveAnthropicKey(apiKey: String) {
    val trimmed = apiKey.trim()
    if (trimmed.isEmpty()) return
    changeApiKey(SettingsProviderRequest.saveAnthropicKey(trimmed), ::apiKeyError)
  }

  fun deleteAnthropicKey() =
    changeApiKey(SettingsProviderRequest.deleteAnthropicKey()) { SettingsApiKeyError.DELETE_FAILED }

  private fun changeApiKey(request: SettingsProviderRequest, reason: (Throwable) -> SettingsApiKeyError) {
    val bound = writable()
    if (bound == null || _state.value.apiKeyBusy) {
      request.wipe()
      return
    }
    jobs["apiKeyState"]?.cancel()
    update { it.copy(apiKeyBusy = true, apiKeyError = null) }
    launchFor("apiKey", bound) {
      try {
        val signedIn = SettingsProviderConnectionsCodec.decodeAnthropicSignedIn(send(bound, request).getJSONObject("state"))
        update { it.copy(anthropicSignedIn = signedIn, apiKeyLoadFailed = false, apiKeyBusy = false) }
        onProvidersChanged()
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        update { it.copy(apiKeyBusy = false, apiKeyError = reason(error)) }
      } finally {
        request.wipe()
      }
    }
  }

  fun startLogin(provider: SettingsAccountProvider, intent: SettingsLoginIntent) {
    if (_state.value.login(provider).isActive) return
    val bound = writable() ?: return
    setLogin(provider, SettingsLoginState.Starting)
    if (provider == SettingsAccountProvider.CLAUDE) resetPaste()
    launchFor(loginJob(provider), bound) {
      val pending = try {
        SettingsProviderConnectionsCodec.decodeLoginStart(
          send(bound, SettingsProviderRequest.startLogin(provider, intent)), intent, now(),
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        setLogin(provider, SettingsLoginState.Failed(startFailure(error), intent))
        return@launchFor
      }
      setLogin(provider, pending)
      awaitLogin(bound, provider, pending)
    }
  }

  /** Console asks the provider. This only reads Console's answer, so leaving the screen loses nothing. */
  private suspend fun awaitLogin(
    bound: SettingsSessionBinding,
    provider: SettingsAccountProvider,
    pending: SettingsLoginState.Pending,
  ) {
    while (true) {
      delay(LOGIN_POLL_MS)
      var missing = false
      val status = try {
        send(bound, SettingsProviderRequest.loginStatus(provider, pending.loginId))
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        missing = (error as? SettingsConsoleExtrasCodec.ConsoleRequestException)?.status == 404
        null
      }
      val failure = when (status?.optString("state")) {
        "signed_in" -> {
          setLogin(provider, SettingsLoginState.SignedIn)
          onProvidersChanged()
          return
        }
        "cancelled" -> {
          setLogin(provider, SettingsLoginState.Idle)
          return
        }
        "denied" -> SettingsLoginFailure.DENIED
        "expired" -> SettingsLoginFailure.EXPIRED
        "failed" -> when (status.optString("code")) {
          "duplicate_account" -> SettingsLoginFailure.DUPLICATE_ACCOUNT
          "account_mismatch" -> SettingsLoginFailure.ACCOUNT_MISMATCH
          else -> SettingsLoginFailure.FAILED
        }
        // A dropped request is retried. A login Console no longer knows can never finish.
        else -> when {
          missing -> SettingsLoginFailure.FAILED
          now() >= pending.expiresAt -> SettingsLoginFailure.EXPIRED
          else -> null
        }
      }
      if (failure != null) {
        setLogin(provider, SettingsLoginState.Failed(failure, pending.intent))
        return
      }
    }
  }

  fun cancelLogin(provider: SettingsAccountProvider) {
    val current = _state.value.login(provider)
    jobs.remove(loginJob(provider))?.cancel()
    setLogin(provider, SettingsLoginState.Idle)
    if (provider == SettingsAccountProvider.CLAUDE) resetPaste()
    if (current !is SettingsLoginState.Pending) return
    launchFor("cancel:${provider.wireId}", writable()) { bound ->
      try {
        send(bound, SettingsProviderRequest.cancelLogin(provider, current.loginId))
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Throwable) {
        // Console ends an abandoned login by itself when it expires.
      }
    }
  }

  /** Clears a finished result. A login in progress is left alone. */
  fun dismissLogin(provider: SettingsAccountProvider) {
    if (!_state.value.login(provider).isActive) setLogin(provider, SettingsLoginState.Idle)
  }

  /** Hands the code from the browser to the waiting Claude login. */
  fun submitClaudeCode(code: String) {
    val pending = _state.value.login(SettingsAccountProvider.CLAUDE) as? SettingsLoginState.Pending ?: return
    val trimmed = code.trim()
    if (trimmed.isEmpty() || !pending.pasteSupported || _state.value.pasteBusy) return
    val bound = writable() ?: return
    val request = SettingsProviderRequest.pasteClaudeCode(pending.loginId, trimmed)
    update { it.copy(pasteBusy = true, pasteError = null, pasteAccepted = false) }
    launchFor("paste", bound) {
      val error = try {
        send(bound, request)
        null
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        val status = (error as? SettingsConsoleExtrasCodec.ConsoleRequestException)?.status
        if (status == 400) SettingsPasteError.INVALID else SettingsPasteError.FAILED
      } finally {
        request.wipe()
      }
      update { it.copy(pasteBusy = false, pasteError = error, pasteAccepted = error == null) }
    }
  }

  fun logoutCodexAccount(accountId: String) {
    if (_state.value.loggingOutAccountId != null || _state.value.login(SettingsAccountProvider.CODEX).isActive) return
    val bound = writable() ?: return
    update { it.copy(loggingOutAccountId = accountId, logoutError = null) }
    launchFor("logout", bound) {
      val error = try {
        send(bound, SettingsProviderRequest.logoutCodex(accountId))
        null
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        when ((error as? SettingsConsoleExtrasCodec.ConsoleRequestException)?.errorCode) {
          "account_conflict", "account_not_found" -> CodexAccountSelectError.ACCOUNTS_CHANGED
          else -> CodexAccountSelectError.FAILED
        }
      }
      update { it.copy(loggingOutAccountId = null, logoutError = error) }
      onProvidersChanged()
    }
  }

  fun loadRuntimes(refresh: Boolean = false) {
    val current = _state.value
    if (current.runtimesLoading || (!refresh && current.runtimes != null)) return
    val bound = readable() ?: return
    update { it.copy(runtimesLoading = true, runtimesFailed = false) }
    readRuntimes(bound, refresh)
  }

  internal fun refreshLoadedRuntimes() {
    if (_state.value.runtimes == null || _state.value.runtimesLoading) return
    readRuntimes(readable() ?: return, refresh = false)
  }

  private fun readRuntimes(bound: SettingsSessionBinding, refresh: Boolean) {
    launchFor("runtimes", bound) {
      try {
        val decoded = SettingsProviderConnectionsCodec.decodeRuntimes(
          send(bound, SettingsProviderRequest.cliRuntimes(refresh)),
        )
        update { it.copy(runtimes = decoded, runtimesLoading = false, runtimesFailed = false) }
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Throwable) {
        update { it.copy(runtimesLoading = false, runtimesFailed = true) }
      }
    }
  }

  private suspend fun send(bound: SettingsSessionBinding, request: SettingsProviderRequest): JSONObject {
    val response = port.sendProviderRequest(bound, request)
    // A late answer for a session that has ended must not reach the next one's screen.
    if (session !== bound) throw CancellationException("Console session changed")
    return SettingsConsoleExtrasCodec.parseSuccessObject(response.status, response.body)
  }

  private fun launchFor(key: String, bound: SettingsSessionBinding?, block: suspend (SettingsSessionBinding) -> Unit) {
    if (bound == null) return
    jobs[key]?.cancel()
    jobs[key] = scope.launch { block(bound) }
  }

  private fun readable() = session?.takeIf { it.isReadableNow() }
  private fun writable() = session?.takeIf { it.isWritableNow() }
  private fun loginJob(provider: SettingsAccountProvider) = "login:${provider.wireId}"

  private fun update(change: (SettingsProviderConnectionsState) -> SettingsProviderConnectionsState) {
    _state.value = change(_state.value)
  }

  private fun setLogin(provider: SettingsAccountProvider, login: SettingsLoginState) =
    update { it.copy(logins = it.logins + (provider to login)) }

  private fun resetPaste() {
    jobs.remove("paste")?.cancel()
    update { it.copy(pasteBusy = false, pasteError = null, pasteAccepted = false) }
  }

  private fun apiKeyError(error: Throwable): SettingsApiKeyError =
    when ((error as? SettingsConsoleExtrasCodec.ConsoleRequestException)?.reason) {
      "unauthorized" -> SettingsApiKeyError.REJECTED
      "forbidden" -> SettingsApiKeyError.FORBIDDEN
      "timeout" -> SettingsApiKeyError.TIMEOUT
      "network" -> SettingsApiKeyError.NETWORK
      "server" -> SettingsApiKeyError.PROVIDER
      else -> SettingsApiKeyError.FAILED
    }

  private fun startFailure(error: Throwable): SettingsLoginFailure =
    when ((error as? SettingsConsoleExtrasCodec.ConsoleRequestException)?.errorCode) {
      "missing" -> SettingsLoginFailure.CLI_MISSING
      "unsupported" -> SettingsLoginFailure.CLI_UNSUPPORTED
      "duplicate_account" -> SettingsLoginFailure.DUPLICATE_ACCOUNT
      "account_mismatch" -> SettingsLoginFailure.ACCOUNT_MISMATCH
      "account_conflict", "account_not_found" -> SettingsLoginFailure.ACCOUNTS_CHANGED
      else -> SettingsLoginFailure.FAILED
    }

  private companion object {
    const val LOGIN_POLL_MS = 2_000L
  }
}

package com.dotobokuri.fleet.nativeapp.settings

import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject

private const val NUMBER = "(?:0|[1-9][0-9]{0,8})"
private val updateVersion = Regex("$NUMBER[.]$NUMBER[.]$NUMBER(?:-exp[.]$NUMBER)?")
private val updateId = Regex("[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}")
internal fun isUpdateId(value: String) = updateId.matches(value)
private fun JSONObject.field(key: String) = (opt(key) as? String)?.takeIf { it.isNotBlank() }

data class ConsoleUpdatePolicy(
  val offerId: String?,
  val requiresHostRestartAck: Boolean,
  val block: String?,
  val operationId: String?,
  val installation: String,
  val manager: String,
) {
  companion object {
    internal fun decode(obj: JSONObject?): ConsoleUpdatePolicy? {
      obj ?: return null
      val installation = obj.field("installation") ?: return null
      val manager = obj.field("manager") ?: return null
      if (installation !in setOf("standalone", "desktop-home", "desktop-wsl", "desktop-unknown", "unknown") ||
        manager !in setOf("ready", "unavailable", "unsupported", "not-required")) return null
      val offer = obj.field("offerId")
      val operation = obj.field("operationId")
      if (offer != null && !isUpdateId(offer) || operation != null && !isUpdateId(operation)) return null
      if (!obj.has("block") || !obj.isNull("block") && obj.field("block") == null) return null
      return ConsoleUpdatePolicy(
        offer, obj.opt("requiresHostRestartAck") as? Boolean ?: return null,
        obj.field("block"), operation, installation, manager,
      )
    }
  }
}

internal data class UpdateOffer(
  val epoch: Long,
  val version: String,
  val target: String,
  val policy: ConsoleUpdatePolicy,
)

internal val SettingsConsoleExtrasState.updatePolicy: ConsoleUpdatePolicy?
  get() = if (updateCheckResult != null) updateCheckResult.updatePolicy else consoleStatus?.updatePolicy

internal val SettingsConsoleExtrasState.updateBlock: String?
  get() = when {
    isReadOnlySession -> "monitoring_read_only"
    consoleStatus?.channel == "local" -> "local_channel"
    updateCheckResult?.shellUpdateRequired ?: (consoleStatus?.shellUpdateRequired == true) -> "shell_update_required"
    updatePolicy?.block != null -> updatePolicy?.block
    updatePolicy?.manager == "unavailable" -> "manager_unavailable"
    updatePolicy?.manager == "unsupported" -> "shell_update_required"
    effectiveUpdateAvailable && updatePolicy?.offerId == null -> "invalid_update_response"
    else -> null
  }

internal val SettingsConsoleExtrasState.offer: UpdateOffer?
  get() {
    val status = consoleStatus ?: return null
    val policy = updatePolicy ?: return null
    val target = effectiveLatestVersion ?: return null
    if (!canWriteSession || statusLoading || updateChecking || updateCheckError != null || updateProgress != null ||
      !effectiveUpdateAvailable || updateBlock != null || policy.operationId != null || policy.offerId == null ||
      target == status.version || !updateVersion.matches(target) || !updateVersion.matches(status.version)) return null
    return UpdateOffer(sessionEpoch, status.version, target, policy)
  }

data class ConsoleUpdateProgress(
  val step: String,
  val target: String?,
  val reason: String? = null,
) {
  val busy get() = step !in setOf("idle", "failed", "completed", "unconfirmed")
}

internal fun Throwable.updateError(): String = when (this) {
  is SettingsConsoleExtrasCodec.ConsoleRequestException -> when (status) {
    401 -> "unauthorized"
    403 -> errorCode ?: "monitoring_read_only"
    else -> errorCode ?: if (status >= 500) "network_error" else "invalid_update_response"
  }
  is FleetException -> when (code) {
    FleetErrorCode.UNAUTHORIZED, FleetErrorCode.SESSION_ENDED -> "unauthorized"
    FleetErrorCode.ACCESS_DENIED -> "monitoring_read_only"
    FleetErrorCode.UNREACHABLE, FleetErrorCode.SERVER_BUSY -> "network_error"
    else -> "invalid_update_response"
  }
  is IOException -> "network_error"
  else -> "invalid_update_response"
}

/** Only identifiers and observations survive a reconnect. A watch never holds permission to POST again. */
internal class UpdateWatch(
  val consoleId: String,
  val accountKey: String,
  private var operationId: String?,
  private var target: String? = null,
) {
  private var requestId: String? = null
  val canResume get() = operationId != null || requestId != null
  private var serverId: String? = null
  private var generation: String? = null
  private var executor: String? = null
  private var fromVersion: String? = null
  private var revision = -1L
  private var lastStep: String? = null

  private fun bind(op: JSONObject): Boolean {
    val id = op.field("operationId")?.takeIf(::isUpdateId) ?: return false
    val server = op.field("serverId")?.takeIf(::isUpdateId) ?: return false
    val before = op.field("generation")?.takeIf(::isUpdateId) ?: return false
    val actor = op.field("executor")?.takeIf { it == "worker" || it == "manager" } ?: return false
    val from = op.field("fromVersion")?.takeIf(updateVersion::matches) ?: return false
    val to = op.field("targetVersion")?.takeIf(updateVersion::matches) ?: return false
    if (operationId != null && operationId != id || serverId != null && serverId != server ||
      generation != null && generation != before || fromVersion != null && fromVersion != from ||
      target != null && target != to || executor != null && executor != actor) return false
    operationId = id
    serverId = server
    generation = before
    executor = actor
    fromVersion = from
    target = to
    return true
  }

  suspend fun follow(
    session: SettingsSessionBinding,
    port: SettingsConsoleExtrasPort,
    offer: UpdateOffer?,
    recheck: Boolean,
    publish: (ConsoleUpdateProgress, SettingsConsoleStatusInfo?) -> Unit,
  ) {
    fun report(step: String, reason: String? = null, status: SettingsConsoleStatusInfo? = null) =
      publish(ConsoleUpdateProgress(step, target, reason), status)
    suspend fun read(request: SettingsProviderRequest): JSONObject {
      val response = port.sendProviderRequest(session, request)
      return SettingsConsoleExtrasCodec.parseSuccessObject(response.status, response.body)
    }
    suspend fun contract(): JSONObject {
      val response = read(SettingsProviderRequest.updateContract())
      val contract = response.getJSONObject("contract")
      val capabilities = response.getJSONArray("capabilities")
      require(contract.getInt("major") == 2 && contract.getInt("minor") >= 2 &&
        (0 until capabilities.length()).any { capabilities.optString(it) == "console-update-v1" })
      return response.getJSONObject("server")
    }
    suspend fun freshStatus(): SettingsConsoleStatusInfo {
      val response = port.getConsoleStatus(session)
      return SettingsConsoleExtrasCodec.decodeConsoleStatus(response.status, response.body)
    }
    if (offer != null) {
      try {
        val server = contract()
        serverId = server.field("id")?.takeIf(::isUpdateId)
        fromVersion = offer.version
        if (serverId == null || server.field("version") != offer.version || !session.isWritableNow()) {
          return report("failed", "target_changed")
        }
        val id = UUID.randomUUID().toString()
        requestId = id
        val response = port.sendProviderRequest(session, SettingsProviderRequest.applyUpdate(requireNotNull(offer.policy.offerId), id))
        val data = runCatching { JSONObject(response.body.decodeToString()) }.getOrNull()
        val error = data?.field("error")
        val join = response.status == 409 && error == "update_already_in_progress"
        if (response.status != 202 && !join && !(response.status >= 500 && error == null)) {
          return report("failed", if (response.status == 401) "unauthorized" else error ?: "invalid_update_response")
        }
        val op = data?.optJSONObject("operation")
        if (op != null && !bind(op)) return report("unconfirmed", "target_changed")
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Exception) {
        if (requestId == null || error.updateError() != "network_error") return report("failed", error.updateError())
        // A missing response may mean the restart already began. Recover by request ID.
        report("reconnecting")
      }
    }
    var idleReports = 0
    var silentSince: Long? = null
    while (session.isReadableNow()) {
      try {
        val result = read(SettingsProviderRequest.updateProgress(operationId, requestId))
        val op = result.optJSONObject("operation")
        if (op != null && !bind(op)) return report("unconfirmed", "target_changed")
        val step = op?.field("step")
        val nextRevision = op?.optLong("revision", -1L) ?: -1L
        if (op != null && (nextRevision < 0 ||
            result.field("targetVersion")?.let { it != target } == true ||
            result.field("fromVersion")?.let { it != fromVersion } == true)) {
          return report("unconfirmed", "invalid_update_response")
        }
        if (op != null && (nextRevision < revision || nextRevision == revision && lastStep != null && lastStep != step)) {
          delay(POLL_MS)
          continue
        }
        revision = nextRevision
        lastStep = step
        val reason = result.field("reason") ?: op?.field("reason")
        when (result.field("state")) {
          "running" -> {
            if (step !in setOf("preparing", "claimed", "awaiting-manager", "downloading", "stopping", "installing", "starting", "verifying")) {
              return report("unconfirmed", "invalid_update_response")
            }
            silentSince = null
            idleReports = 0
            report(requireNotNull(step))
          }
          "failed" -> return report("failed", reason)
          "idle" -> {
            if (recheck && session.isWritableNow()) {
              // Never repeat an ambiguous POST. Re-arm only after checking the same host and a
              // fresh, idle candidate from both endpoints, with new consent still required.
              val server = contract()
              if (serverId == null || server.field("id") != serverId) return report("unconfirmed", "target_changed")
              val response = port.checkConsoleUpdates(session)
              val check = SettingsConsoleExtrasCodec.decodeUpdateCheck(response.status, response.body)
              val status = freshStatus()
              val policy = status.updatePolicy
              val checked = check.updatePolicy
              if (status.version != server.field("version") || status.channel == "local" ||
                policy == null || checked == null || policy.operationId != null || checked.operationId != null ||
                policy.block != null || checked.block != null || status.shellUpdateRequired || check.shellUpdateRequired ||
                !status.updateAvailable || !check.updateAvailable || status.latestVersion != check.latestVersion ||
                policy.offerId == null || policy.offerId != checked.offerId ||
                op != null && (op.field("observedVersion") != status.version ||
                  op.field("observedGeneration")?.takeIf(::isUpdateId) == null || op.field("observedGeneration") == generation)) {
                return report("unconfirmed", policy?.block ?: checked?.block ?: reason)
              }
              return report("idle", status = status)
            }
            // A managed Console can return just before Desktop reports the final result.
            if (++idleReports > 3) return report("unconfirmed", reason)
            report("verifying")
          }
          "completed" -> {
            if (op == null || step != "completed" || op.field("stop") != "confirmed" || reason != null ||
              op.field("observedVersion") != target ||
              op.field("observedGeneration")?.takeIf(::isUpdateId) == null || op.field("observedGeneration") == generation) {
              return report("unconfirmed")
            }
            report("verifying")
            val server = contract()
            val status = freshStatus()
            if (server.field("id") != serverId) return report("unconfirmed", "target_changed")
            if (status.version != target || server.field("version") != target || status.updatePolicy == null) {
              return report("unconfirmed", "version_mismatch")
            }
            return report("completed", status = status)
          }
          else -> return report("unconfirmed", "invalid_update_response")
        }
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Exception) {
        val code = error.updateError()
        if (code != "network_error" && code != "console_not_ready") return report("unconfirmed", code)
        val started = silentSince ?: System.nanoTime().also { silentSince = it }
        report(if ((System.nanoTime() - started) / 1_000_000 >= RETURN_BUDGET_MS) "silent" else "reconnecting")
      }
      delay(POLL_MS)
    }
  }

  private companion object {
    const val POLL_MS = 1_500L
    // Console's stop conclusion (25s) plus startup (60s). Installation itself has no deadline.
    const val RETURN_BUDGET_MS = 85_000L
  }
}

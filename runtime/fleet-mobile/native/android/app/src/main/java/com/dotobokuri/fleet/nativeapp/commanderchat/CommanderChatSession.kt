package com.dotobokuri.fleet.nativeapp.commanderchat

import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import kotlinx.coroutines.flow.Flow
import org.json.JSONArray
import org.json.JSONObject

sealed interface CommanderChatFrame {
  data object Opened : CommanderChatFrame
  data class Text(val rawJson: String) : CommanderChatFrame
  data class Closed(val code: Int, val reason: String? = null) : CommanderChatFrame
}

data class CommanderChatHistoryResponse(
  val entries: List<String>,
  val truncated: Boolean,
)

/**
 * Injected session boundary for objective commander chat.
 * Implementations bind exclusively to fixed Console routes on the existing pinned/authenticated
 * session handle and never expose raw URLs, cookies, or tokens to callers.
 */
interface CommanderChatSession {
  val consoleId: String
  val accountKey: String
  val sessionKey: String
  val accessGrade: String
  val isValid: Boolean

  fun onInvalidate(callback: () -> Unit): () -> Unit

  /** `GET /api/v1/agent/sessions` */
  suspend fun getSessions(): List<AgentSessionSnapshot>

  /** `GET /api/v1/agent/sessions/{objectiveId}/chat-history` (read-only; never wakes dormant sessions) */
  suspend fun getChatHistory(objectiveId: String): CommanderChatHistoryResponse

  /** `POST /api/v1/agent/ticket` (`channel: "chat"`) + pinned chat WebSocket */
  fun chatFrames(objectiveId: String): Flow<CommanderChatFrame>

  /** `POST /api/v1/objectives/commander/message` (`memberId == null` targets Commander) */
  suspend fun sendToCommanderOrMember(
    rootObjectiveId: String,
    memberId: String?,
    text: String,
    attachmentIds: List<String>,
    clientSendId: String,
    language: String,
  ): CommanderSendWireResult

  /** `POST /api/v1/objectives/conversation/broadcast` (no attachments allowed) */
  suspend fun broadcast(
    rootObjectiveId: String,
    text: String,
    clientSendId: String,
    language: String,
  ): CommanderSendWireResult

  /** `POST /api/v1/commodore/message` (invoked only when user explicitly selects the Commodore) */
  suspend fun sendToExplicitCommodore(
    commodoreId: String,
    rootObjectiveId: String,
    text: String,
    attachmentIds: List<String>,
    clientSendId: String,
    language: String,
  ): CommanderSendWireResult

  /** `POST /api/v1/objectives/commander/stop` */
  suspend fun stopAll(
    rootObjectiveId: String,
    language: String,
  ): CommanderSendWireResult
}

/**
 * Strict wire parsers for the fixed commander-chat endpoints so the integration adapter
 * (`ConsoleSessionHandle`) and unit tests share one canonical JSON decoding path.
 */
object CommanderChatWireParser {
  fun parseSessionsResponse(rawBody: String?): List<AgentSessionSnapshot> {
    val root = parseObject(rawBody)
    val array = root.optJSONArray("sessions")
      ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val result = ArrayList<AgentSessionSnapshot>(array.length())
    for (i in 0 until array.length()) {
      val item = array.optJSONObject(i) ?: continue
      val sessionId = item.optStringNonBlank("sessionId") ?: continue
      val status = item.optStringNonBlank("status") ?: continue
      val turnState = item.optStringNonBlank("turnState") ?: "none"
      result.add(
        AgentSessionSnapshot(
          sessionId = sessionId,
          status = status,
          turnState = turnState,
          chatActive = item.optBoolean("chatActive", false),
          modelActivity = item.optStringNonBlank("modelActivity"),
          attentionPending = item.optBoolean("attentionPending", false),
          backgroundPending = item.optBoolean("backgroundPending", false),
          generation = item.optStringNonBlank("generation"),
          resumeAvailable = item.optBoolean("resumeAvailable", false),
          step = item.optStringNonBlank("step"),
          stepDetail = item.optStringNonBlank("stepDetail"),
        ),
      )
    }
    return result
  }

  fun parseChatHistoryResponse(rawBody: String?): CommanderChatHistoryResponse {
    val root = parseObject(rawBody)
    val array = root.optJSONArray("entries")
      ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val entries = ArrayList<String>(array.length())
    for (i in 0 until array.length()) {
      val item = array.optJSONObject(i) ?: continue
      entries.add(item.toString())
    }
    return CommanderChatHistoryResponse(
      entries = entries,
      truncated = root.optBoolean("truncated", false),
    )
  }

  fun parseCommanderMessageResponse(rawBody: String?, targetId: String): CommanderSendWireResult {
    val root = parseObject(rawBody)
    val humanId = root.optStringNonBlank("humanId")
    val notified = if (root.has("notified") && !root.isNull("notified")) {
      root.optBoolean("notified")
    } else {
      null
    }
    return CommanderSendWireResult(
      targets = listOf(CommanderTargetWriteResult(targetId = targetId, outcome = CommanderTargetOutcome.SENT)),
      humanId = humanId,
      commanderNotified = notified,
    )
  }

  fun parseBroadcastResponse(rawBody: String?): CommanderSendWireResult {
    val root = parseObject(rawBody)
    val targets = parseTargets(
      array = root.optJSONArray("targets"),
      idKey = "targetId",
      allowedOutcomes = setOf(
        CommanderTargetOutcome.SENT,
        CommanderTargetOutcome.SKIPPED,
        CommanderTargetOutcome.FAILED,
      ),
    )
    val humanId = root.optStringNonBlank("humanId")
    val notified = if (root.has("commanderNotified") && !root.isNull("commanderNotified")) {
      root.optBoolean("commanderNotified")
    } else {
      null
    }
    return CommanderSendWireResult(
      targets = targets,
      humanId = humanId,
      commanderNotified = notified,
    )
  }

  fun parseStopAllResponse(rawBody: String?): CommanderSendWireResult {
    val root = parseObject(rawBody)
    val targets = parseTargets(
      array = root.optJSONArray("targets"),
      idKey = "objectiveId",
      allowedOutcomes = setOf(
        CommanderTargetOutcome.STOPPED,
        CommanderTargetOutcome.SKIPPED,
        CommanderTargetOutcome.FAILED,
      ),
    )
    return CommanderSendWireResult(targets = targets)
  }

  private fun parseTargets(
    array: JSONArray?,
    idKey: String,
    allowedOutcomes: Set<CommanderTargetOutcome>,
  ): List<CommanderTargetWriteResult> {
    if (array == null || array.length() == 0) throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val out = ArrayList<CommanderTargetWriteResult>(array.length())
    for (i in 0 until array.length()) {
      val obj = array.optJSONObject(i) ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
      val targetId = obj.optStringNonBlank(idKey) ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
      val outcome = when (obj.optStringNonBlank("outcome")) {
        "sent" -> CommanderTargetOutcome.SENT
        "stopped", "interrupted" -> CommanderTargetOutcome.STOPPED
        "skipped" -> CommanderTargetOutcome.SKIPPED
        "failed" -> CommanderTargetOutcome.FAILED
        else -> throw FleetException(FleetErrorCode.INVALID_RESPONSE)
      }
      if (outcome !in allowedOutcomes) throw FleetException(FleetErrorCode.INVALID_RESPONSE)
      out.add(
        CommanderTargetWriteResult(
          targetId = targetId,
          outcome = outcome,
          reason = obj.optStringNonBlank("reason"),
        ),
      )
    }
    return out
  }

  private fun parseObject(rawBody: String?): JSONObject {
    return try {
      JSONObject(rawBody ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE))
    } catch (e: FleetException) {
      throw e
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
  }

  private fun JSONObject.optStringNonBlank(key: String): String? {
    if (!has(key) || isNull(key)) return null
    val raw = opt(key) as? String ?: return null
    return raw.trim().takeIf(String::isNotEmpty)
  }
}

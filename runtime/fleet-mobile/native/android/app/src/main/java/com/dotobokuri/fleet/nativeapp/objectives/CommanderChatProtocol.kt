package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreOutgoingReference
import com.dotobokuri.fleet.nativeapp.conversation.sendMessage
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * Protocol models, parsers, error mappings, and HTTP/WS helpers for B-21 Commander & Member
 * session chat, B-04 inline AgentChatAsk (question/plan), and B-17 session context compaction.
 */

internal data class AgentChatQuestionOption(
  val label: String,
  val description: String,
)

internal data class AgentChatQuestion(
  val header: String,
  val question: String,
  val multiSelect: Boolean,
  val options: List<AgentChatQuestionOption>,
)

internal data class AgentChatAskAnswerPair(
  val header: String,
  val value: String,
)

internal data class AgentChatAsk(
  val id: String,
  val form: String, // "question" | "plan"
  val questions: List<AgentChatQuestion>,
  val plan: String?,
  val truncated: Boolean,
  val outcome: String? = null, // "answered" | "dismissed" | "approved" | "revised"
  val answers: List<AgentChatAskAnswerPair> = emptyList(),
  val sessionId: String,
  val speakerName: String,
  val isCommander: Boolean,
)

internal sealed interface AgentChatOrigin {
  data class Human(val targetObjectiveId: String? = null, val isCopy: Boolean = false) : AgentChatOrigin
  data class Commodore(val targetObjectiveId: String? = null) : AgentChatOrigin
  data class ObjectiveRecord(val objectiveId: String?, val title: String?, val roster: Boolean = false) : AgentChatOrigin
  data class Plugin(val pluginId: String, val label: String?) : AgentChatOrigin
}

internal sealed interface AgentChatEvent {
  data class TextDelta(val text: String) : AgentChatEvent
  data class Text(val text: String) : AgentChatEvent
  data class Dispatch(
    val text: String,
    val at: Long?,
    val origin: AgentChatOrigin = AgentChatOrigin.Human(),
    val attachmentCount: Int = 0,
  ) : AgentChatEvent
  data class TurnInject(
    val text: String,
    val at: Long?,
    val origin: AgentChatOrigin = AgentChatOrigin.Human(),
    val attachmentCount: Int = 0,
  ) : AgentChatEvent
  data class Tool(val id: String?, val name: String, val detail: String) : AgentChatEvent
  data class ToolResult(val id: String, val ok: Boolean, val summary: String) : AgentChatEvent
  data class ReadMedia(val id: String, val recording: Boolean) : AgentChatEvent
  data class Received(
    val id: String,
    val from: String,
    val senderObjectiveId: String?,
    val text: String,
    val at: Long?,
  ) : AgentChatEvent
  data class Ask(
    val id: String,
    val form: String,
    val questions: List<AgentChatQuestion>,
    val plan: String?,
    val truncated: Boolean,
  ) : AgentChatEvent
  data class AskSettled(
    val id: String,
    val outcome: String,
    val answers: List<AgentChatAskAnswerPair>,
  ) : AgentChatEvent
  data class TurnStart(val at: Long?) : AgentChatEvent
  data class TurnEnd(val ok: Boolean, val stopped: Boolean, val answer: String?) : AgentChatEvent
  data class Command(val name: String, val at: Long?) : AgentChatEvent
  data class CommandProgress(val phase: String) : AgentChatEvent
  data class CommandEnd(val ok: Boolean, val summary: String?) : AgentChatEvent
  data object Cleared : AgentChatEvent
  data class Error(val code: String) : AgentChatEvent
  data object SnapshotEnd : AgentChatEvent
  data object Ignored : AgentChatEvent
}

internal data class AgentChatJournalEntry(
  val seq: Long,
  val at: Long,
  val sessionId: String,
  val event: AgentChatEvent,
)

internal data class CompactSessionsResult(
  val requested: Int,
  val woken: Int,
  val rejected: Int,
  val excluded: Int,
)

internal data class BroadcastTargetOutcome(
  val targetId: String,
  val outcome: String,
  val reason: String? = null,
)

internal data class BroadcastDeliveryResult(
  val targets: List<BroadcastTargetOutcome>,
) {
  val sentCount: Int get() = targets.count { it.outcome == "sent" }
  val missed: List<BroadcastTargetOutcome> get() = targets.filter { it.outcome != "sent" }
  val allMissed: Boolean get() = targets.isNotEmpty() && sentCount == 0
}

internal sealed interface AgentChatTicketResult {
  data class Ready(val ticket: String) : AgentChatTicketResult
  data object NotActive : AgentChatTicketResult
  data class Failed(val serverCode: String?, val status: Int?) : AgentChatTicketResult
}

internal enum class CommanderChatFallbackError { SEND, ANSWER, STOP, COMPACT, LOAD }

internal class CommanderChatApiException(
  val serverCode: String? = null,
  val httpStatus: Int? = null,
  cause: Throwable? = null,
) : Exception(serverCode ?: "commander_chat_error", cause)

internal object CommanderChatProtocol {
  fun parseHistory(rawBody: String, sessionId: String): List<AgentChatJournalEntry> {
    val root = runCatching { JSONObject(rawBody) }.getOrNull() ?: return emptyList()
    val entries = root.optJSONArray("entries") ?: return emptyList()
    val out = ArrayList<AgentChatJournalEntry>(entries.length())
    for (i in 0 until entries.length()) {
      val item = entries.optJSONObject(i) ?: continue
      parseJournalEntry(item, sessionId)?.let(out::add)
    }
    return out
  }

  fun parseSocketFrame(rawJson: String, sessionId: String): AgentChatJournalEntry? {
    val obj = runCatching { JSONObject(rawJson) }.getOrNull() ?: return null
    // Ignore ack/nack control replies on the journal stream.
    if (obj.has("type") && !obj.has("event")) return null
    return parseJournalEntry(obj, sessionId)
  }

  fun parseJournalEntry(obj: JSONObject, sessionId: String): AgentChatJournalEntry? {
    val eventObj = obj.optJSONObject("event") ?: return null
    val kind = eventObj.optString("kind").trim()
    if (kind.isEmpty()) return null
    val seq = (obj.opt("seq") as? Number)?.toLong() ?: 0L
    val at = (obj.opt("at") as? Number)?.toLong()
      ?: (eventObj.opt("at") as? Number)?.toLong()
      ?: System.currentTimeMillis()
    val event: AgentChatEvent = when (kind) {
      "text-delta" -> {
        val text = eventObj.optString("text", "")
        if (text.isEmpty()) AgentChatEvent.Ignored else AgentChatEvent.TextDelta(text)
      }
      "text" -> AgentChatEvent.Text(eventObj.optString("text", ""))
      "dispatch" -> AgentChatEvent.Dispatch(
        text = eventObj.optString("text", ""),
        at = (eventObj.opt("at") as? Number)?.toLong(),
        origin = parseOrigin(eventObj.optJSONObject("by")),
        attachmentCount = eventObj.optJSONArray("attachments")?.length() ?: 0,
      )
      "turn-inject" -> AgentChatEvent.TurnInject(
        text = eventObj.optString("text", ""),
        at = (eventObj.opt("at") as? Number)?.toLong(),
        origin = parseOrigin(eventObj.optJSONObject("by")),
        attachmentCount = eventObj.optJSONArray("attachments")?.length() ?: 0,
      )
      "tool" -> AgentChatEvent.Tool(
        id = eventObj.optStringNonBlank("id"),
        name = eventObj.optString("name", "").trim(),
        detail = eventObj.optString("detail", "").trim(),
      )
      "tool-result" -> AgentChatEvent.ToolResult(
        id = eventObj.optString("id", ""),
        ok = eventObj.optBoolean("ok", true),
        summary = eventObj.optString("summary", "").trim(),
      )
      "read-media" -> {
        val id = eventObj.optStringNonBlank("id") ?: return null
        AgentChatEvent.ReadMedia(id = id, recording = eventObj.optBoolean("recording", false))
      }
      "received" -> AgentChatEvent.Received(
        id = eventObj.optString("id", ""),
        from = eventObj.optString("from", "").trim(),
        senderObjectiveId = eventObj.optStringNonBlank("senderObjectiveId"),
        text = eventObj.optString("text", ""),
        at = (eventObj.opt("at") as? Number)?.toLong(),
      )
      "ask" -> {
        val id = eventObj.optStringNonBlank("id") ?: return null
        val form = eventObj.optStringNonBlank("form") ?: "question"
        val questions = parseQuestions(eventObj.optJSONArray("questions"))
        val plan = if (eventObj.has("plan") && !eventObj.isNull("plan")) eventObj.optString("plan") else null
        val truncated = eventObj.optBoolean("truncated", false)
        AgentChatEvent.Ask(
          id = id,
          form = form,
          questions = questions,
          plan = plan,
          truncated = truncated,
        )
      }
      "ask-settled" -> {
        val id = eventObj.optStringNonBlank("id") ?: return null
        val outcome = eventObj.optStringNonBlank("outcome") ?: "answered"
        val answersArr = eventObj.optJSONArray("answers")
        val answers = buildList {
          if (answersArr != null) {
            for (i in 0 until answersArr.length()) {
              val item = answersArr.optJSONObject(i) ?: continue
              val header = item.optString("header", "").trim()
              val value = item.optString("value", "").trim()
              if (header.isNotEmpty() || value.isNotEmpty()) {
                add(AgentChatAskAnswerPair(header, value))
              }
            }
          }
        }
        AgentChatEvent.AskSettled(id = id, outcome = outcome, answers = answers)
      }
      "turn-start" -> AgentChatEvent.TurnStart((eventObj.opt("at") as? Number)?.toLong())
      "turn-end" -> AgentChatEvent.TurnEnd(
        ok = eventObj.optBoolean("ok", true),
        stopped = eventObj.optBoolean("stopped", false),
        answer = eventObj.optStringNonBlank("answer"),
      )
      "command" -> AgentChatEvent.Command(
        name = eventObj.optString("name", "").trim(),
        at = (eventObj.opt("at") as? Number)?.toLong(),
      )
      "command-progress" -> AgentChatEvent.CommandProgress(
        phase = eventObj.optString("phase", "compacting").trim(),
      )
      "command-end" -> AgentChatEvent.CommandEnd(
        ok = eventObj.optBoolean("ok", true),
        summary = eventObj.optStringNonBlank("summary"),
      )
      "cleared" -> AgentChatEvent.Cleared
      "error" -> AgentChatEvent.Error(code = eventObj.optString("code", "error").trim())
      "snapshot-end" -> AgentChatEvent.SnapshotEnd
      else -> AgentChatEvent.Ignored
    }
    return AgentChatJournalEntry(seq = seq, at = at, sessionId = sessionId, event = event)
  }

  private fun parseQuestions(array: JSONArray?): List<AgentChatQuestion> {
    if (array == null) return emptyList()
    return buildList {
      for (i in 0 until array.length()) {
        val q = array.optJSONObject(i) ?: continue
        val header = q.optString("header", "").trim()
        val question = q.optString("question", "").trim()
        val multiSelect = q.optBoolean("multiSelect", false)
        val optsArr = q.optJSONArray("options")
        val options = buildList {
          if (optsArr != null) {
            for (j in 0 until optsArr.length()) {
              val o = optsArr.optJSONObject(j) ?: continue
              val label = o.optString("label", "").trim()
              val desc = o.optString("description", "").trim()
              if (label.isNotEmpty()) add(AgentChatQuestionOption(label = label, description = desc))
            }
          }
        }
        if (question.isNotEmpty() || header.isNotEmpty()) {
          add(AgentChatQuestion(header = header, question = question, multiSelect = multiSelect, options = options))
        }
      }
    }
  }

  private fun parseOrigin(by: JSONObject?): AgentChatOrigin {
    if (by == null) return AgentChatOrigin.Human()
    return when (by.optString("kind")) {
      "objectiveRecord" -> AgentChatOrigin.ObjectiveRecord(
        objectiveId = by.optStringNonBlank("objectiveId"),
        title = by.optStringNonBlank("title"),
        roster = by.optBoolean("roster", false),
      )
      "plugin" -> {
        val human = by.optJSONObject("humanInput")
        if (human != null) {
          val targetId = human.optStringNonBlank("targetObjectiveId")
          if (human.optStringNonBlank("author") == "commodore") {
            AgentChatOrigin.Commodore(targetObjectiveId = targetId)
          } else {
            AgentChatOrigin.Human(
              targetObjectiveId = targetId,
              isCopy = human.optBoolean("copy", false),
            )
          }
        } else {
          AgentChatOrigin.Plugin(
            pluginId = by.optString("pluginId", "").trim(),
            label = by.optStringNonBlank("label"),
          )
        }
      }
      else -> AgentChatOrigin.Human()
    }
  }

  fun parseCompactResult(rawBody: ByteArray): CompactSessionsResult {
    val obj = runCatching { JSONObject(rawBody.decodeToString()) }.getOrNull()
    return CompactSessionsResult(
      requested = obj?.optInt("requested", 0) ?: 0,
      woken = obj?.optInt("woken", 0) ?: 0,
      rejected = obj?.optInt("rejected", 0) ?: 0,
      excluded = obj?.optInt("excluded", 0) ?: 0,
    )
  }

  fun parseBroadcastResult(rawBody: ByteArray): BroadcastDeliveryResult {
    val arr = runCatching { JSONObject(rawBody.decodeToString()).optJSONArray("targets") }.getOrNull()
      ?: return BroadcastDeliveryResult(emptyList())
    val targets = buildList {
      for (i in 0 until arr.length()) {
        val item = arr.optJSONObject(i) ?: continue
        val targetId = item.optStringNonBlank("targetId") ?: continue
        val outcome = item.optStringNonBlank("outcome") ?: continue
        add(BroadcastTargetOutcome(targetId = targetId, outcome = outcome, reason = item.optStringNonBlank("reason")))
      }
    }
    return BroadcastDeliveryResult(targets)
  }

  /** Formats `objectives.compact.*` verbatim per contract table. */
  fun formatCompactResult(result: CompactSessionsResult, korean: Boolean): String {
    if (result.requested == 0) {
      return if (korean) "압축 요청을 받은 세션이 없어요" else "No session accepted the compaction request"
    }
    val parts = buildList {
      if (result.requested > 0) {
        add(if (korean) "${result.requested}곳 압축 요청" else "Compaction requested for ${result.requested}")
      }
      if (result.woken > 0) {
        add(if (korean) "${result.woken}곳 깨움" else "${result.woken} woken")
      }
      if (result.rejected > 0) {
        add(if (korean) "${result.rejected}곳 거절" else "${result.rejected} declined")
      }
      if (result.excluded > 0) {
        add(if (korean) "${result.excluded}곳 제외" else "${result.excluded} excluded")
      }
    }
    return parts.joinToString(" · ")
  }

  /** Unified error mapping matching the M4 parity contract table verbatim. */
  fun describeError(
    serverCode: String?,
    httpStatus: Int?,
    korean: Boolean,
    fallback: CommanderChatFallbackError,
  ): String {
    val code = serverCode?.trim().orEmpty()
    return when {
      code == "plan_truncated" || (code.isEmpty() && httpStatus == 409 && fallback == CommanderChatFallbackError.ANSWER) ->
        if (korean) "계획이 너무 길어 전문을 보여 줄 수 없어서 여기서는 승인할 수 없어요. 더 짧게 다시 요청해 주세요."
        else "The plan is too long to show in full, so it cannot be approved here. Ask for a shorter one."
      code == "ask_not_found" || (code.isEmpty() && httpStatus == 404 && fallback == CommanderChatFallbackError.ANSWER) ->
        if (korean) "이미 처리되었거나 닫힌 요청이에요."
        else "This request was already answered or closed."
      code == "chat_not_active" ->
        if (korean) "세션이 아직 열리지 않았어요. 메시지를 보내면 대화가 시작돼요."
        else "The session is not active yet. Send a message to start."
      code == "objective_done" ->
        if (korean) "완료된 목표의 구성원에게는 보낼 수 없어요. 지휘관에게 보내 주세요."
        else "Completed objectives can only message the Commander."
      code == "monitoring_read_only" || httpStatus == 403 ->
        if (korean) "보기 전용 연결에서는 보낼 수 없어요."
        else "Read-only connections cannot send messages."
      fallback == CommanderChatFallbackError.ANSWER ->
        if (korean) "답이 세션에 닿지 않았어요. 다시 시도해 주세요."
        else "The answer didn’t reach the session. Try again."
      fallback == CommanderChatFallbackError.STOP ->
        if (korean) "멈추지 못했어요. 다시 시도해 주세요."
        else "Couldn't stop. Try again."
      else ->
        if (korean) "보내지 못했어요. 쓴 말은 그대로 남아 있어요."
        else "Couldn't send. Your message is still here."
    }
  }

  fun parseErrorCode(body: ByteArray): String? = runCatching {
    JSONObject(body.decodeToString()).optString("error").trim().takeIf(String::isNotEmpty)
  }.getOrNull()

  fun buildStopWsCommand(id: String): String =
    JSONObject().put("type", "stop").put("id", id).toString()

  fun buildAnswerWsCommand(
    id: String,
    askId: String,
    answers: List<String>? = null,
    approve: Boolean = false,
    message: String? = null,
  ): String = JSONObject().apply {
    put("type", "answer")
    put("id", id)
    put("askId", askId)
    if (answers != null) put("answers", JSONArray(answers))
    if (approve) put("approve", true)
    if (message != null) put("message", message)
  }.toString()

  private fun JSONObject.optStringNonBlank(key: String): String? {
    if (!has(key) || isNull(key)) return null
    val raw = opt(key) as? String ?: return null
    return raw.trim().takeIf(String::isNotEmpty)
  }
}

internal object CommanderChatApi {
  suspend fun fetchHistory(session: ConsoleSessionHandle, sessionId: String): List<AgentChatJournalEntry> {
    val uuid = ObjectiveWaitingRules.canonicalId(sessionId) ?: return emptyList()
    val res = session.agentRead(AgentReadRoute.History(uuid))
    if (res.status !in 200..299) return emptyList()
    return withContext(Dispatchers.Default) {
      CommanderChatProtocol.parseHistory(res.body.decodeToString(), sessionId)
    }
  }

  suspend fun issueTicket(session: ConsoleSessionHandle, objectiveId: String): AgentChatTicketResult {
    val payload = JSONObject()
      .put("objectiveId", objectiveId)
      .put("channel", "chat")
      .toString()
      .toByteArray(Charsets.UTF_8)
    val res = session.post(ConsoleRoute.AGENT_TICKET, payload)
    if (res.status in 200..299) {
      val ticket = runCatching { JSONObject(res.body.decodeToString()).optString("ticket").trim() }.getOrNull()
      return if (!ticket.isNullOrEmpty()) AgentChatTicketResult.Ready(ticket)
      else AgentChatTicketResult.Failed("invalid_response", res.status)
    }
    val code = CommanderChatProtocol.parseErrorCode(res.body)
    if (res.status == 409 && code == "chat_not_active") return AgentChatTicketResult.NotActive
    return AgentChatTicketResult.Failed(code, res.status)
  }

  suspend fun sendCommanderMessage(
    session: ConsoleSessionHandle,
    objectiveId: String,
    memberId: String?,
    text: String,
    attachmentIds: List<String>,
    pluginIds: List<String>,
    language: String,
    clientSendId: UUID = UUID.randomUUID(),
  ) {
    val payload = JSONObject()
      .put("objectiveId", objectiveId)
      .put("memberId", memberId ?: JSONObject.NULL)
      .put("text", text)
      .put("language", language)
    if (attachmentIds.isNotEmpty()) payload.put("attachmentIds", JSONArray(attachmentIds))
    if (pluginIds.isNotEmpty()) {
      payload.put("contextReferences", buildPluginContextReferences(pluginIds))
    }
    val res = session.post(ConsoleRoute.COMMANDER_MESSAGE, payload.toString().toByteArray(Charsets.UTF_8), clientSendId)
    requireOk(res)
  }

  suspend fun sendBroadcast(
    session: ConsoleSessionHandle,
    objectiveId: String,
    text: String,
    pluginIds: List<String>,
    language: String,
    clientSendId: UUID = UUID.randomUUID(),
  ): BroadcastDeliveryResult {
    val payload = JSONObject()
      .put("objectiveId", objectiveId)
      .put("text", text)
      .put("language", language)
    if (pluginIds.isNotEmpty()) {
      payload.put("contextReferences", buildPluginContextReferences(pluginIds))
    }
    val res = session.post(ConsoleRoute.OBJECTIVE_BROADCAST, payload.toString().toByteArray(Charsets.UTF_8), clientSendId)
    requireOk(res)
    return CommanderChatProtocol.parseBroadcastResult(res.body)
  }

  suspend fun sendCommodoreTagged(
    session: ConsoleSessionHandle,
    commodoreId: String,
    objectiveId: String,
    text: String,
    attachmentIds: List<String>,
    pluginIds: List<String>,
    language: String,
    clientSendId: UUID = UUID.randomUUID(),
  ) {
    val refs = pluginIds.map { CommodoreOutgoingReference.Plugin(it) }
    val finalText = if (refs.isNotEmpty()) {
      val marks = refs.joinToString(" ") { "\uFFFC" }
      if (text.isBlank()) marks else "$text\n$marks"
    } else text
    session.sendMessage(
      commodoreId = commodoreId,
      text = finalText,
      clientSendId = clientSendId.toString(),
      attachmentIds = attachmentIds,
      references = refs,
      objectiveId = objectiveId,
      language = language,
    )
  }

  suspend fun stopAll(session: ConsoleSessionHandle, objectiveId: String, language: String) {
    val payload = JSONObject()
      .put("objectiveId", objectiveId)
      .put("language", language)
      .toString()
      .toByteArray(Charsets.UTF_8)
    val res = session.post(ConsoleRoute.COMMANDER_STOP, payload)
    requireOk(res)
  }

  suspend fun stopSession(session: ConsoleSessionHandle, sessionId: String) {
    val uuid = ObjectiveWaitingRules.canonicalId(sessionId)
      ?: throw CommanderChatApiException(serverCode = "invalid_session_id", httpStatus = 400)
    val res = session.agentWrite(AgentWriteRoute.ChatStop(uuid), "{}".toByteArray(Charsets.UTF_8))
    if (res.status == 409 && CommanderChatProtocol.parseErrorCode(res.body) == "chat_idle") return
    requireOk(res)
  }

  suspend fun answerAsk(
    session: ConsoleSessionHandle,
    sessionId: String,
    askId: String,
    answers: List<String>? = null,
    approve: Boolean = false,
    message: String? = null,
  ) {
    val uuid = ObjectiveWaitingRules.canonicalId(sessionId)
      ?: throw CommanderChatApiException(serverCode = "invalid_session_id", httpStatus = 400)
    val payload = JSONObject().put("askId", askId).apply {
      if (answers != null) put("answers", JSONArray(answers))
      if (approve) put("approve", true)
      if (message != null) put("message", message)
    }
    val res = session.agentWrite(AgentWriteRoute.ChatAnswer(uuid), payload.toString().toByteArray(Charsets.UTF_8))
    requireOk(res)
  }

  suspend fun compact(
    session: ConsoleSessionHandle,
    objectiveId: String,
    language: String,
  ): CompactSessionsResult {
    val payload = JSONObject()
      .put("objectiveId", objectiveId)
      .put("language", language)
      .toString()
      .toByteArray(Charsets.UTF_8)
    val res = session.post(ConsoleRoute.COMMANDER_COMPACT, payload)
    requireOk(res)
    return CommanderChatProtocol.parseCompactResult(res.body)
  }

  private fun buildPluginContextReferences(pluginIds: List<String>): JSONArray {
    val arr = JSONArray()
    for (id in pluginIds.distinct()) {
      // Strictly exclude desktop-only tool:computer or browser tab candidates.
      if (id.startsWith("tool:") || id.startsWith("tab:")) continue
      arr.put(JSONObject().put("kind", "plugin").put("id", id))
    }
    return arr
  }

  private fun requireOk(res: ConsoleJSONResponse) {
    if (res.status in 200..299) return
    val code = CommanderChatProtocol.parseErrorCode(res.body)
    throw CommanderChatApiException(serverCode = code, httpStatus = res.status)
  }
}

internal fun Throwable.toCommanderChatError(korean: Boolean, fallback: CommanderChatFallbackError): String = when (this) {
  is CommanderChatApiException -> CommanderChatProtocol.describeError(serverCode, httpStatus, korean, fallback)
  is FleetException -> when (code) {
    FleetErrorCode.ACCESS_DENIED -> CommanderChatProtocol.describeError("monitoring_read_only", 403, korean, fallback)
    else -> CommanderChatProtocol.describeError(null, httpStatus, korean, fallback)
  }
  else -> CommanderChatProtocol.describeError(null, null, korean, fallback)
}

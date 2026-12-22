package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** Only the pinned client can issue a read. No title, URL or path fragment reaches the HTTP request. */
internal sealed class AgentReadRoute(val path: String) {
  data object Sessions : AgentReadRoute("/api/v1/agent/sessions")
  /** Read-only history of one session; the objective details read it to show what a waiting session asked. */
  class History(id: UUID) : AgentReadRoute("/api/v1/agent/sessions/$id/chat-history")
}

/** Only the pinned client can issue an agent session write; session IDs are validated UUIDs. */
internal sealed class AgentWriteRoute(val path: String) {
  class ChatAnswer(id: UUID) : AgentWriteRoute("/api/v1/agent/sessions/$id/chat-answer")
  class ChatStop(id: UUID) : AgentWriteRoute("/api/v1/agent/sessions/$id/chat-stop")
}

/** One agent session from `GET /api/v1/agent/sessions`. */
data class AgentSessionSnapshot(
  val sessionId: String,
  val status: String,
  val turnState: String,
  val chatActive: Boolean,
  val attentionPending: Boolean = false,
  val backgroundPending: Boolean = false,
  val modelActivity: String? = null,
) {
  val live get() = chatActive || status != "dormant"
  val busy get() = live && !attentionPending && (
    backgroundPending || modelActivity == "working" || (modelActivity != "not-working" && turnState == "running")
  )
}

internal object AgentSessionsParser {
  /** Strict: a body without a `sessions` array is rejected; rows without an id or status are skipped. */
  fun parse(rawBody: String?): List<AgentSessionSnapshot> {
    val root = try {
      JSONObject(rawBody ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE))
    } catch (e: FleetException) {
      throw e
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    val array = root.optJSONArray("sessions") ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return (0 until array.length()).mapNotNull { i ->
      val item = array.optJSONObject(i) ?: return@mapNotNull null
      AgentSessionSnapshot(
        sessionId = item.optStringNonBlank("sessionId") ?: return@mapNotNull null,
        status = item.optStringNonBlank("status") ?: return@mapNotNull null,
        turnState = item.optStringNonBlank("turnState") ?: "none",
        chatActive = item.optBoolean("chatActive", false),
        attentionPending = item.optBoolean("attentionPending", false),
        backgroundPending = item.optBoolean("backgroundPending", false),
        modelActivity = item.optStringNonBlank("modelActivity"),
      )
    }
  }

  private fun JSONObject.optStringNonBlank(key: String): String? {
    if (!has(key) || isNull(key)) return null
    val raw = opt(key) as? String ?: return null
    return raw.trim().takeIf(String::isNotEmpty)
  }
}

/** The session list read through the login's pinned client. */
internal class ConsoleAgentSessions(private val handle: ConsoleSessionHandle) {
  suspend fun getSessions(): List<AgentSessionSnapshot> = withContext(Dispatchers.Default) {
    AgentSessionsParser.parse(handle.agentRead(AgentReadRoute.Sessions).checked())
  }

  private fun ConsoleJSONResponse.checked(): String {
    if (status != 200) throw FleetException(FleetErrorCode.UNREACHABLE, status)
    return body.decodeToString(throwOnInvalidSequence = true)
  }
}

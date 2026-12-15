package com.dotobokuri.fleet.nativeapp.commanderchat

import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.ConsoleEventFrame
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** Only the pinned client can issue a read. No title, URL or path fragment reaches the HTTP request. */
internal sealed class AgentReadRoute(val path: String) {
  data object Sessions : AgentReadRoute("/api/v1/agent/sessions")
  class History(id: UUID) : AgentReadRoute("/api/v1/agent/sessions/$id/chat-history")
}

internal class ConsoleCommanderChat(private val handle: ConsoleSessionHandle) : CommanderChatSession {
  override val consoleId get() = handle.activeConsoleId
  override val accountKey get() = handle.accountKey
  override val sessionKey get() = handle.sessionKey
  override val accessGrade get() = handle.accessGrade
  override val isValid get() = handle.isValid
  override fun onInvalidate(callback: () -> Unit) = handle.onInvalidate(callback)

  override suspend fun getSessions() = withContext(Dispatchers.Default) {
    CommanderChatWireParser.parseSessionsResponse(handle.agentRead(AgentReadRoute.Sessions).checked())
  }

  override suspend fun getChatHistory(objectiveId: String) = withContext(Dispatchers.Default) {
    val route = AgentReadRoute.History(parseId(objectiveId))
    CommanderChatWireParser.parseChatHistoryResponse(handle.agentRead(route).checked())
  }

  override fun chatFrames(objectiveId: String): Flow<CommanderChatFrame> = flow {
    val body = JSONObject().put("objectiveId", parseId(objectiveId).toString()).put("channel", "chat")
    val ticket = JSONObject(post(ConsoleRoute.AGENT_TICKET, body)).getString("ticket")
    handle.eventFrames(ticket, chat = true).collect { frame ->
      when (frame) {
        ConsoleEventFrame.Opened -> emit(CommanderChatFrame.Opened)
        is ConsoleEventFrame.Text -> emit(CommanderChatFrame.Text(frame.value))
      }
    }
  }.flowOn(Dispatchers.IO)

  override suspend fun sendToCommanderOrMember(
    rootObjectiveId: String, memberId: String?, text: String, attachmentIds: List<String>,
    clientSendId: String, language: String,
  ): CommanderSendWireResult {
    val body = objective(rootObjectiveId, language).put("memberId", memberId ?: JSONObject.NULL)
      .put("text", text).withAttachments(attachmentIds)
    val result = post(ConsoleRoute.COMMANDER_MESSAGE, body, clientSendId)
    val receipt = JSONObject(result)
    if (receipt.optJSONObject("objective")?.optString("id") != rootObjectiveId) invalid()
    return CommanderChatWireParser.parseCommanderMessageResponse(result, memberId ?: rootObjectiveId)
  }

  override suspend fun broadcast(
    rootObjectiveId: String, text: String, clientSendId: String, language: String,
  ): CommanderSendWireResult {
    val body = objective(rootObjectiveId, language).put("text", text)
    return CommanderChatWireParser.parseBroadcastResponse(post(ConsoleRoute.CONVERSATION_BROADCAST, body, clientSendId))
      .checkedTargets(rootObjectiveId, forbidden = CommanderTargetOutcome.STOPPED)
  }

  override suspend fun sendToExplicitCommodore(
    commodoreId: String, rootObjectiveId: String, text: String, attachmentIds: List<String>,
    clientSendId: String, language: String,
  ): CommanderSendWireResult {
    val body = objective(rootObjectiveId, language).put("commodoreId", commodoreId)
      .put("text", text).withAttachments(attachmentIds)
    val result = JSONObject(post(ConsoleRoute.MESSAGE, body, clientSendId))
    if (result.optString("commodoreId") != commodoreId || result.optJSONObject("entry")?.optString("kind") != "message") invalid()
    return CommanderSendWireResult(listOf(CommanderTargetWriteResult(commodoreId, CommanderTargetOutcome.SENT)))
  }

  override suspend fun stopAll(rootObjectiveId: String, language: String): CommanderSendWireResult {
    val result = post(ConsoleRoute.COMMANDER_STOP, objective(rootObjectiveId, language))
    if (JSONObject(result).optJSONObject("objective")?.optString("id") != rootObjectiveId) invalid()
    return CommanderChatWireParser.parseStopAllResponse(result)
      .checkedTargets(rootObjectiveId, forbidden = CommanderTargetOutcome.SENT)
  }

  private fun CommanderSendWireResult.checkedTargets(root: String, forbidden: CommanderTargetOutcome): CommanderSendWireResult {
    val ids = targets.map { it.targetId }.toSet()
    if (root !in ids || ids.size != targets.size || targets.any { it.outcome == forbidden }) invalid()
    return this
  }

  private suspend fun post(route: ConsoleRoute, body: JSONObject, clientSendId: String? = null): String =
    handle.post(route, body.toString().toByteArray(), clientSendId?.let(::parseId)).checked()

  private fun objective(id: String, language: String) = JSONObject().put("objectiveId", id)
    .put("language", if (language.startsWith("ko")) "ko" else "en")

  private fun JSONObject.withAttachments(ids: List<String>) = apply {
    if (ids.isNotEmpty()) put("attachmentIds", JSONArray(ids))
  }

  private fun ConsoleJSONResponse.checked(): String {
    if (status != 200) throw FleetException(FleetErrorCode.UNREACHABLE, status)
    return body.decodeToString(throwOnInvalidSequence = true)
  }

  private fun parseId(value: String): UUID {
    val id = runCatching { UUID.fromString(value) }.getOrNull() ?: invalid()
    if (!id.toString().equals(value, ignoreCase = true)) invalid()
    return id
  }

  private fun invalid(): Nothing = throw FleetException(FleetErrorCode.INVALID_RESPONSE)
}

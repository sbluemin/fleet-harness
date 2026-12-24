package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.attachments.putAttachmentIds
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.ConsoleEventFrame
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.handoff.ObjectiveHandoff
import com.dotobokuri.fleet.nativeapp.handoff.ObjectiveHandoffProtocol
import com.dotobokuri.fleet.nativeapp.presence.PresenceProtocol
import com.dotobokuri.fleet.nativeapp.settings.SettingsModelsSignal
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceEvent
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceException
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.remote.RemoteFeed
import com.dotobokuri.fleet.nativeapp.remote.RemoteState
import com.dotobokuri.fleet.nativeapp.remote.decode
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import org.json.JSONArray
import org.json.JSONObject

internal suspend fun ConsoleSessionHandle.transcript(commodoreId: String, before: Long?, limit: Int): String {
  val payload = JSONObject().put("commodoreId", commodoreId).put("limit", limit)
  if (before != null) payload.put("before", before)
  return post(ConsoleRoute.TRANSCRIPT, payload.toString().encodeToByteArray()).checkedBody()
}

internal fun JSONObject.putCommodoreReferences(references: List<CommodoreOutgoingReference>): JSONObject {
  if (references.isEmpty()) return this
  val array = JSONArray()
  for (ref in references) {
    when (ref) {
      is CommodoreOutgoingReference.OwnedObjective -> array.put(ref.id)
      is CommodoreOutgoingReference.PeerObjective -> array.put(
        JSONObject().put("kind", "peerObjective").put("id", ref.id).put("commodoreId", ref.commodoreId),
      )
      is CommodoreOutgoingReference.Commodore -> array.put(
        JSONObject().put("kind", "commodore").put("id", ref.id),
      )
      is CommodoreOutgoingReference.Operation -> array.put(
        JSONObject().put("kind", "operation").put("id", ref.id),
      )
      is CommodoreOutgoingReference.Plugin -> array.put(
        JSONObject().put("kind", "plugin").put("id", ref.id),
      )
    }
  }
  return put("references", array)
}

internal suspend fun ConsoleSessionHandle.sendMessage(
  commodoreId: String,
  text: String,
  clientSendId: String,
  attachmentIds: List<String> = emptyList(),
  references: List<CommodoreOutgoingReference> = emptyList(),
  objectiveId: String? = null,
  threadObjectiveId: String? = null,
  language: String? = null,
): String {
  val payload = JSONObject()
    .put("commodoreId", commodoreId)
    .put("text", text)
    .putAttachmentIds(attachmentIds)
    .putCommodoreReferences(references)
  if (!objectiveId.isNullOrBlank()) payload.put("objectiveId", objectiveId)
  if (!threadObjectiveId.isNullOrBlank()) payload.put("threadObjectiveId", threadObjectiveId)
  if (!language.isNullOrBlank()) payload.put("language", language)
  return post(ConsoleRoute.MESSAGE, payload.toString().encodeToByteArray(), UUID.fromString(clientSendId)).checkedMessageBody()
}

internal suspend fun ConsoleSessionHandle.listGlobalInstalledPlugins(): List<String> {
  return try {
    val resp = post(ConsoleRoute.COMMODORE_PLUGINS_GLOBAL_LIST, "{}".encodeToByteArray())
    if (resp.status !in 200..299) return emptyList()
    val root = JSONObject(resp.body.decodeToString())
    val arr = root.optJSONArray("plugins") ?: return emptyList()
    (0 until arr.length()).mapNotNull { i -> arr.optString(i).trim().takeIf(String::isNotEmpty) }
  } catch (_: Exception) {
    emptyList()
  }
}

internal suspend fun ConsoleSessionHandle.stopCommodoreTurn(commodoreId: String): String {
  val payload = JSONObject().put("commodoreId", commodoreId)
  return post(ConsoleRoute.COMMODORE_STOP, payload.toString().encodeToByteArray()).checkedBody()
}

internal suspend fun ConsoleSessionHandle.retryCommodore(commodoreId: String): String {
  val payload = JSONObject().put("commodoreId", commodoreId)
  return post(ConsoleRoute.COMMODORE_RETRY, payload.toString().encodeToByteArray()).checkedBody()
}

internal suspend fun ConsoleSessionHandle.retryCommodoreNewSession(commodoreId: String): String {
  val payload = JSONObject().put("commodoreId", commodoreId)
  return post(ConsoleRoute.COMMODORE_RETRY_NEW_SESSION, payload.toString().encodeToByteArray()).checkedBody()
}

internal suspend fun ConsoleSessionHandle.skipCommodoreFailed(commodoreId: String): String {
  val payload = JSONObject().put("commodoreId", commodoreId)
  return post(ConsoleRoute.COMMODORE_SKIP_FAILED, payload.toString().encodeToByteArray()).checkedBody()
}

internal suspend fun ConsoleSessionHandle.clearCommodoreTranscript(commodoreId: String): String {
  val payload = JSONObject().put("commodoreId", commodoreId).put("confirm", true)
  return post(ConsoleRoute.COMMODORE_CLEAR, payload.toString().encodeToByteArray()).checkedBody()
}

internal class ConversationSendRejected : Exception()

// Only allowlisted errors from before transcriptAppend prove the attempt was refused.
internal fun ConsoleJSONResponse.checkedMessageBody(): String {
  if (status == 400 || status == 409 || status == 413) {
    val reason = try { JSONObject(body.decodeToString()).opt("error") as? String } catch (_: org.json.JSONException) { null }
    if ((status == 400 && reason == "invalid_request") ||
      (status == 409 && (reason == "commodore_disabled" || reason == "commodore_inactive")) ||
      (reason != null && reason.startsWith("attachment_"))
    ) throw ConversationSendRejected()
  }
  return checkedBody()
}

internal sealed interface ArchiveSocketSignal {
  data class ArchiveChanged(val revision: Long, val total: Int) : ArchiveSocketSignal
  data object ClusterChanged : ArchiveSocketSignal
  data object ConnectionGap : ArchiveSocketSignal
  data object Reconnected : ArchiveSocketSignal
}

internal data class ArchiveFrame(val signal: ArchiveSocketSignal) : ConversationEvent

// Drop invalid counters rather than coercing null, strings, fractions or overflow to zero.
internal fun archiveChange(data: JSONObject?): ArchiveFrame? {
  fun count(value: Any?): Long? = when (value) {
    is Int -> value.toLong()
    is Long -> value
    else -> null
  }?.takeIf { it >= 0L }
  val revision = count(data?.opt("revision")) ?: return null
  val total = count(data?.opt("total"))?.takeIf { it <= Int.MAX_VALUE } ?: return null
  return ArchiveFrame(ArchiveSocketSignal.ArchiveChanged(revision, total.toInt()))
}

internal class RemoteFrame(val feed: RemoteFeed, val state: RemoteState) : ConversationEvent

internal class PhoneHandoffFrame(val handoff: ObjectiveHandoff) : ConversationEvent

internal class AdmiralFrame(val data: JSONObject?, val enabled: Boolean? = null) : ConversationEvent

internal data class ModelsFrame(val signal: SettingsModelsSignal) : ConversationEvent

internal data class TaskForceFrame(val event: TaskForceEvent) : ConversationEvent

internal fun commodoreFrame(data: JSONObject): ConversationEvent? {
  if (!data.optString("op").startsWith("taskforce-")) return ConversationEvent.Data(data.toString())
  return try { TaskForceFrame(TaskForceEvent.decode(data)) } catch (_: TaskForceException) { null }
}

// The session hub is the only collector. Every attempt requires a new ticket.
internal fun ConsoleSessionHandle.commodoreEvents(): Flow<ConversationEvent> = flow {
  if (!RemoteFeed.USE.allowed(accessGrade)) throw FleetException(FleetErrorCode.ACCESS_DENIED)
  val result = post(ConsoleRoute.EVENTS_TICKET, "{}".encodeToByteArray()).checkedBody()
  val ticket = JSONObject(result).getString("ticket")
  eventFrames(ticket).collect { frame ->
    if (!isValid) throw CancellationException("Console session closed")
    when (frame) {
      ConsoleEventFrame.Opened -> emit(ConversationEvent.Opened)
      is ConsoleEventFrame.Text -> {
        val envelope = JSONObject(frame.value)
        val event = envelope.optString("event")
        val feed = RemoteFeed.entries.find { it.event == event && it.allowed(accessGrade) }
        if (feed != null) {
          val data = envelope.optJSONObject("data") ?: return@collect
          feed.decode(data, streamed = true)?.let { emit(RemoteFrame(feed, it)) }
        }
        if (accessGrade != ConsoleEntry.ACCESS_FULL) return@collect
        when (event) {
          "admiral" -> envelope.optJSONObject("data")?.let { emit(AdmiralFrame(it)) }
          "settings:experiments" -> {
            val enabled = envelope.optJSONObject("data")?.optJSONObject("experiments")?.opt("admiral")
            if (enabled is Boolean) emit(AdmiralFrame(null, enabled))
          }
          "commodore" -> commodoreFrame(envelope.getJSONObject("data"))?.let { emit(it) }
          "session:updated", "session:attention" -> {
            val id = envelope.optJSONObject("data")?.optJSONObject("session")?.opt("sessionId") as? String
            if (!id.isNullOrBlank()) emit(ConversationEvent.AgentChanged(id))
          }
          // These carry no payload. Listeners read the current state again.
          "models:roster-changed" -> emit(ModelsFrame(SettingsModelsSignal.ROSTER_CHANGED))
          "cli-auth-changed" -> emit(ModelsFrame(SettingsModelsSignal.CLI_AUTH_CHANGED))
          "models:cli-runtimes:changed" -> emit(ModelsFrame(SettingsModelsSignal.RUNTIMES_CHANGED))
          "objective:archive-changed" -> archiveChange(envelope.optJSONObject("data"))?.let { emit(it) }
          "objective:cluster-changed" -> if (envelope.optJSONObject("data") != null) {
            // Only signal invalidation, never forward another owner's record payload.
            emit(ArchiveFrame(ArchiveSocketSignal.ClusterChanged))
          }
          "objectives:objective" -> objectiveChange(envelope.getJSONObject("data"))?.let { emit(it) }
          "approval:state" -> envelope.optJSONObject("data")?.let { emit(ConversationEvent.ApprovalState(it.toString())) }
          "objective-use:state" -> envelope.optJSONObject("data")?.let { emit(ConversationEvent.ObjectiveUseState(it.toString())) }
          "approval:notice" -> envelope.optJSONObject("data")?.let { emit(ConversationEvent.ApprovalNotice(it.toString())) }
          ObjectiveHandoffProtocol.EVENT -> {
            val parsed = ObjectiveHandoffProtocol.parse(envelope)
            if (parsed is ObjectiveHandoff) emit(PhoneHandoffFrame(parsed))
          }
          PresenceProtocol.EVENT_DEVICES -> if (envelope.opt("event") is String) {
            emit(ConversationEvent.PresenceDevicesFrame(frame.value))
          }
        }
      }
    }
  }
}.flowOn(Dispatchers.Default)

// Only route invalidations. The owner-scoped snapshot remains the source of content.
internal fun objectiveChange(data: JSONObject): ConversationEvent.Objective? {
  val owner = (data.opt("commodoreId") as? String)?.takeIf { it.isNotBlank() } ?: return null
  val id = (data.opt("objectiveId") as? String)?.takeIf { it.isNotBlank() } ?: return null
  val op = data.opt("op") as? String
  val row = data.optJSONObject("objective")
  val visible = op == "upsert" && row != null &&
    row.opt("id") == id && row.opt("commodoreId") == owner && row.isNull("removed") &&
    (row.isNull("archived") || row.opt("archived") == false) &&
    (row.isNull("recorded") || row.opt("recorded") == true)
  val executionMode = if (op == "remove") {
    null
  } else {
    (row?.opt("executionMode") as? String)?.trim()?.takeIf { it.isNotEmpty() }
  }
  return ConversationEvent.Objective(owner, id, hidden = !visible, executionMode = executionMode)
}

private fun ConsoleJSONResponse.checkedBody(): String {
  return when (status) {
    in 200..299 -> body.decodeToString(throwOnInvalidSequence = true)
    403 -> throw FleetException(FleetErrorCode.ACCESS_DENIED, status)
    429 -> throw FleetException(FleetErrorCode.TOO_MANY_ATTEMPTS, status)
    503 -> throw FleetException(FleetErrorCode.SERVER_BUSY, status)
    else -> throw FleetException(FleetErrorCode.INVALID_RESPONSE, status)
  }
}

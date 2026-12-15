package com.dotobokuri.fleet.nativeapp.taskforce

import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

internal data class TaskForcePreview(val at: Long, val text: String)
internal data class TaskForceSummary(
  val id: String, val name: String, val topic: String, val members: List<String>,
  val createdAt: Long, val lastSeq: Long, val judging: List<String>, val preview: TaskForcePreview?,
)
internal data class TaskForcePostImage(
  val name: String,
  val mime: String,
  val dataBase64: String,
  val localId: String = "",
)
internal data class TaskForceLedgerImage(
  val id: String,
  val mime: String,
  val name: String,
  val size: Long,
)
internal data class TaskForceAction(val objectiveId: String, val title: String)
internal data class TaskForceEntry(
  val seq: Long, val at: Long, val kind: String, val commodoreId: String?, val code: String?,
  val text: String, val mentions: List<String>, val actions: List<TaskForceAction>,
  val images: List<TaskForceLedgerImage> = emptyList(),
) {
  val imageNames: List<String> get() = images.map { it.name }
}
internal data class TaskForcePage(
  val room: TaskForceSummary, val entries: List<TaskForceEntry>, val hasMore: Boolean, val judgingAt: Long,
)
internal data class TaskForceReceipt(val room: TaskForceSummary, val entry: TaskForceEntry)

internal enum class TaskForceFailure { UNAVAILABLE, INVALID, FAILED }
internal class TaskForceException(val reason: TaskForceFailure) : Exception(reason.name)

internal interface TaskForceAPI {
  suspend fun list(): List<TaskForceSummary>
  suspend fun read(id: String, before: Long?): TaskForcePage
  suspend fun post(
    id: String,
    text: String,
    mentions: List<String>,
    clientSendId: UUID,
    images: List<TaskForcePostImage> = emptyList(),
  ): TaskForceReceipt
}

private val roomId = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
private fun invalid(): Nothing = throw TaskForceException(TaskForceFailure.INVALID)
private fun String.checkedId() = takeIf(roomId::matches) ?: invalid()
private fun List<String>.checkedIds(): List<String> {
  if (size > 32 || distinct().size != size || !all(roomId::matches)) invalid()
  return this
}

// org.json getters coerce strings, numbers and null. Keep identity and sequence fields strict.
private fun JSONObject.string(key: String) = opt(key) as? String ?: invalid()
private fun JSONObject.number(key: String): Long {
  val value = opt(key)
  if (value !is Int && value !is Long) invalid()
  return (value as Number).toLong().takeIf { it >= 0 } ?: invalid()
}
private fun JSONObject.ids(key: String): List<String> {
  val values = getJSONArray(key)
  return List(values.length()) { values.get(it) as? String ?: invalid() }.checkedIds()
}
private inline fun <T> JSONArray.objects(parse: (JSONObject) -> T): List<T> = List(length()) { parse(getJSONObject(it)) }
private inline fun <T> parseJSON(block: () -> T): T = try { block() } catch (_: JSONException) { invalid() }

private fun JSONObject.room(): TaskForceSummary {
  // List rows carry an array, while state frames and receipts carry a snapshot.
  val judging = when (val status = opt("judging")) {
    null -> emptyList()
    is JSONArray -> ids("judging")
    is JSONObject -> status.ids("judging")
    else -> invalid()
  }
  val preview = if (has("preview")) getJSONObject("preview").let {
    TaskForcePreview(it.number("at"), it.string("text"))
  } else null
  return TaskForceSummary(
    string("id").checkedId(), string("name").ifEmpty { invalid() }, string("topic"), ids("members"),
    number("createdAt"), number("lastSeq"), judging, preview,
  )
}

private val ALLOWED_TF_IMAGE_MIMES = setOf("image/png", "image/jpeg", "image/gif", "image/webp")
private const val MAX_TF_IMAGES = 15
private const val MAX_TF_IMAGE_BYTES = 10L * 1024L * 1024L

private fun JSONObject.ledgerImages(): List<TaskForceLedgerImage> {
  if (!has("images")) return emptyList()
  val arr = getJSONArray("images")
  if (arr.length() > MAX_TF_IMAGES) invalid()
  val seenIds = HashSet<String>(arr.length())
  return arr.objects { img ->
    val id = img.string("id").trim()
    if (id.isEmpty() || id.length > 128 || id.contains('/') || id.contains('\\') || id.contains("..") || !seenIds.add(id)) {
      invalid()
    }
    val mime = img.string("mime")
    if (mime !in ALLOWED_TF_IMAGE_MIMES) invalid()
    val name = img.string("name").trim()
    if (name.isEmpty()) invalid()
    val size = img.number("size")
    if (size > MAX_TF_IMAGE_BYTES) invalid()
    TaskForceLedgerImage(id = id, mime = mime, name = name, size = size)
  }
}

private fun JSONObject.entry(): TaskForceEntry {
  val speaker = getJSONObject("speaker")
  val kind = speaker.string("kind")
  val owner = if (speaker.has("commodoreId")) speaker.string("commodoreId").checkedId() else null
  val code = if (speaker.has("code")) speaker.string("code") else null
  if (kind !in setOf("person", "system", "commodore") || (kind == "commodore") != (owner != null) ||
    (kind == "system") != (code != null)) invalid()
  return TaskForceEntry(
    number("seq"), number("at"), kind, owner, code, string("text"),
    if (has("mentions")) ids("mentions") else emptyList(),
    if (has("actions")) getJSONArray("actions").objects { TaskForceAction(it.string("objectiveId"), it.string("title")) } else emptyList(),
    ledgerImages(),
  )
}

internal sealed interface TaskForceEvent {
  data class State(val room: TaskForceSummary) : TaskForceEvent
  data class Ledger(val id: String, val entry: TaskForceEntry, val clientSendId: UUID?) : TaskForceEvent
  data class Judging(val id: String, val members: List<String>, val at: Long) : TaskForceEvent
  data class Removed(val id: String) : TaskForceEvent

  companion object {
    // Called only for taskforce payloads on the existing commodore channel.
    fun decode(data: JSONObject): TaskForceEvent = parseJSON {
      val id = data.string("taskforceId").checkedId()
      when (data.string("op")) {
        "taskforce-state" -> State(data.getJSONObject("state").room().takeIf { it.id == id } ?: invalid())
        "taskforce-ledger" -> {
          val send = if (data.has("clientSendId")) UUID.fromString(data.string("clientSendId").lowercase().checkedId()) else null
          Ledger(id, data.getJSONObject("entry").entry(), send)
        }
        "taskforce-judging" -> Judging(id, data.ids("judging"), data.number("at"))
        "taskforce-removed" -> Removed(id)
        else -> invalid()
      }
    }
  }
}

// The injected request belongs to one pinned login. The UUID correlates echoes, not retries.
internal class TaskForceWire(
  private val request: suspend (Route, ByteArray, UUID?) -> Response,
) : TaskForceAPI {
  enum class Route { LIST, READ, POST }
  class Response(val status: Int, val body: ByteArray)

  private suspend fun <T> fetch(route: Route, input: JSONObject, send: UUID? = null, decode: (JSONObject) -> T): T {
    currentCoroutineContext().ensureActive()
    val reply = request(route, input.toString().toByteArray(), send)
    return withContext(Dispatchers.Default) {
      when (reply.status) {
        200 -> parseJSON { decode(JSONObject(reply.body.toString(Charsets.UTF_8))) }
        401, 403, 404 -> throw TaskForceException(TaskForceFailure.UNAVAILABLE)
        400 -> invalid()
        else -> throw TaskForceException(TaskForceFailure.FAILED)
      }
    }
  }

  override suspend fun list(): List<TaskForceSummary> = fetch(Route.LIST, JSONObject()) { reply ->
    val rows = reply.getJSONArray("taskforces").objects { it.room() }
    if (rows.distinctBy { it.id }.size != rows.size) invalid()
    rows
  }

  override suspend fun read(id: String, before: Long?): TaskForcePage {
    val query = JSONObject().put("taskforceId", id.checkedId())
    if (before != null) query.put("before", before.takeIf { it >= 0 } ?: invalid())
    return fetch(Route.READ, query) { reply ->
      val room = reply.getJSONObject("taskforce").room()
      val judging = reply.getJSONObject("judging")
      if (room.id != id || judging.string("taskforceId") != id) invalid()
      val more = reply.opt("hasMore") as? Boolean ?: invalid()
      var previous = -1L
      val entries = reply.getJSONArray("entries").objects {
        val row = it.entry()
        if (row.seq <= previous || row.seq > room.lastSeq || (before != null && row.seq >= before)) invalid()
        previous = row.seq
        row
      }
      if (more && entries.isEmpty()) invalid()
      TaskForcePage(room.copy(judging = judging.ids("judging")), entries, more, judging.number("at"))
    }
  }

  override suspend fun post(
    id: String,
    text: String,
    mentions: List<String>,
    clientSendId: UUID,
    images: List<TaskForcePostImage>,
  ): TaskForceReceipt {
    val body = text.trim()
    if (body.isEmpty() || body.length > 16_000) invalid()
    if (images.size > MAX_TF_IMAGES) invalid()
    val recipients = mentions.toList().checkedIds()
    val message = JSONObject().put("taskforceId", id.checkedId()).put("text", body)
    if (recipients.isNotEmpty()) message.put("mentions", JSONArray(recipients))
    if (images.isNotEmpty()) {
      val imageArr = JSONArray()
      for (img in images) {
        if (img.name.isBlank() || img.mime !in ALLOWED_TF_IMAGE_MIMES || img.dataBase64.isBlank()) invalid()
        imageArr.put(
          JSONObject()
            .put("name", img.name)
            .put("mime", img.mime)
            .put("dataBase64", img.dataBase64),
        )
      }
      message.put("images", imageArr)
    }
    return fetch(Route.POST, message, clientSendId) { reply ->
      val room = reply.getJSONObject("taskforce").room()
      val entry = reply.getJSONObject("entry").entry()
      if (room.id != id || entry.kind != "person" || entry.text != body || entry.seq != room.lastSeq ||
        entry.mentions != recipients || !room.members.containsAll(recipients)) invalid()
      TaskForceReceipt(room, entry)
    }
  }
}

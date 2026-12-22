package com.dotobokuri.fleet.nativeapp.objectives

import org.json.JSONObject

/** A projection of the board snapshot, not a second source of chat messages. */
data class ObjectiveBoardActionItem(
  val id: String,
  val at: Long,
  val kind: String,
  val byCommodore: Boolean,
  val byWhy: String?,
  val proposalText: String?,
  val proposalReason: String?,
  val proposalKind: String? = null,
  val proposalTarget: String? = null,
  val actor: ObjectiveActor = ObjectiveActor("human"),
)

data class ObjectiveMemberHistoryItem(
  val id: String,
  val kind: String,
  val memberId: String,
  val name: String,
  val number: Int,
  val at: Long,
)

data class ObjectiveConsultationReplyItem(val kind: String, val text: String?, val at: Long)

data class ObjectiveConsultationItem(
  val id: String,
  val question: String,
  val at: Long,
  val missionId: String?,
  val reply: ObjectiveConsultationReplyItem?,
)

private fun JSONObject.text(key: String) = (opt(key) as? String)?.takeIf(String::isNotBlank)

// An actor can also be a string (human) or a legacy objective reference.
internal fun JSONObject.commodoreActor(key: String) =
  optJSONObject(key)?.takeIf { it.optString("kind") == "commodore" }

private inline fun <T> JSONObject.readEntries(key: String, parse: (JSONObject, String, Long) -> T?): List<T> {
  val entries = optJSONArray(key) ?: return emptyList()
  return buildList {
    for (index in 0 until entries.length()) {
      val entry = entries.optJSONObject(index) ?: continue
      val id = entry.text("id") ?: continue
      val at = (entry.opt("at") as? Number)?.toLong() ?: continue
      parse(entry, id, at)?.let { add(it) }
    }
  }
}

data class ObjectiveActor(val kind: String, val title: String? = null)

internal fun JSONObject.actor(key: String): ObjectiveActor {
  val structured = optJSONObject(key)
  return if (structured == null) ObjectiveActor(text(key) ?: "human")
  else ObjectiveActor(structured.text("kind") ?: "human", structured.text("title"))
}

internal fun JSONObject.boardActions() = readEntries("actions") { entry, id, at ->
  val actor = entry.commodoreActor("by")
  val proposal = entry.optJSONObject("proposal")
  ObjectiveBoardActionItem(
    id, at, entry.text("kind") ?: return@readEntries null,
    actor != null, actor?.text("why"), proposal?.text("text"), proposal?.text("reason"),
    proposal?.text("kind"), proposal?.text("target"), entry.actor("by"),
  )
}

internal fun JSONObject.boardActionCounts(): Map<String, Int> {
  val counts = optJSONObject("actionCounts") ?: return emptyMap()
  return counts.keys().asSequence().associateWith { counts.optInt(it, 0).coerceAtLeast(0) }
}

internal fun JSONObject.membershipChanges() = readEntries("memberHistory") { entry, id, at ->
  val kind = entry.text("kind")
  if (kind != "joined" && kind != "left") return@readEntries null
  ObjectiveMemberHistoryItem(
    id, kind, entry.text("memberId") ?: return@readEntries null,
    entry.text("name") ?: return@readEntries null, entry.optInt("number"), at,
  )
}

internal fun JSONObject.boardConsultations() = readEntries("consultations") { entry, id, at ->
  val reply = entry.optJSONObject("reply")?.let {
    val kind = it.text("kind") ?: return@let null
    val repliedAt = (it.opt("at") as? Number)?.toLong() ?: return@let null
    ObjectiveConsultationReplyItem(kind, it.text("text"), repliedAt)
  }
  ObjectiveConsultationItem(id, entry.text("question") ?: return@readEntries null, at, entry.text("missionId"), reply)
}

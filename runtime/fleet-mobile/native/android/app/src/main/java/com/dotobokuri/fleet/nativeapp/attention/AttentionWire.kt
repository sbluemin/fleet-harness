package com.dotobokuri.fleet.nativeapp.attention

import org.json.JSONArray
import org.json.JSONObject

/** Pure conversions at the session boundary. No socket, credentials, or transport of its own. */
internal class AttentionWire(
  private val objectiveOwners: Map<String, String>,
  private val descriptions: Map<String, String>,
) {
  // Resolve the owner from the current objective index, never from the selected conversation.
  private fun computer(id: String, payload: JSONObject, deadline: Any?): AttentionRequest? {
    val objective = payload.string("objectiveId") ?: return null
    val owner = objectiveOwners[objective] ?: return null
    val tools = payload.getJSONArray("tools").strings()
    val actors = payload.getJSONArray("requestedBy").strings()
    val end = when (deadline) {
      is Long -> deadline
      is Int -> deadline.toLong()
      else -> return null
    }
    if (owner.isEmpty() || objective.isEmpty() || id.isEmpty() || tools.isEmpty() || actors.isEmpty() ||
      "" in tools || "" in actors) return null
    return AttentionRequest(id, owner, AttentionRequest.Payload.Computer(objective, tools, actors, end))
  }

  fun uses(json: String): List<AttentionRequest> = JSONObject(json).getJSONArray("requests").objects().mapNotNull { row ->
    val id = row.string("id") ?: return@mapNotNull null
    if (row.string("capability") == "computer") computer(id, row, row.opt("expiresAt")) else null
  }

  fun approvals(json: String): List<AttentionRequest> = JSONObject(json).getJSONArray("requests").objects().mapNotNull { row ->
    val id = row.string("id") ?: return@mapNotNull null
    if (row.string("status") != "pending" || id.isEmpty()) return@mapNotNull null
    val p = row.getJSONObject("payload")
    when (row.string("type")) {
      "computer.use" -> if (row.string("retention") == "memory") computer(id, p, row.opt("expiresAt")) else null
      "commodore.description" -> {
        if (row.string("retention") != "disk" || !row.isNull("expiresAt")) return@mapNotNull null
        val target = p.string("targetId")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        val proposer = p.string("proposerId")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        val after = p.string("text") ?: return@mapNotNull null
        AttentionRequest(id, target, AttentionRequest.Payload.Description(proposer, descriptions[target], after, p.opt("replaced") == true))
      }
      else -> null
    }
  }

  sealed interface Submission {
    data class Approval(val body: String) : Submission
    data class Question(val body: String) : Submission
  }

  companion object {
    // Avoid org.json coercing numbers, booleans or JSON null into actor and request IDs.
    private fun JSONObject.string(name: String) = opt(name) as? String
    private fun JSONArray.objects() = List(length()) { getJSONObject(it) }
    private fun JSONArray.strings() = List(length()) { get(it) as String }

    fun questions(json: String, ownerId: String): List<AttentionRequest> {
      val view = JSONObject(json)
      require(ownerId.isNotEmpty() && view.string("commodoreId") == ownerId)
      val state = view.getJSONObject("state")
      if (state.isNull("asks")) return emptyList()
      return state.getJSONArray("asks").objects().mapNotNull { ask ->
        val id = ask.string("id") ?: return@mapNotNull null
        if (!ask.isNull("settled") || id.isEmpty()) return@mapNotNull null
        val questions = ask.getJSONArray("questions").objects().map { q ->
          val options = q.getJSONArray("options").objects().map { o ->
            AttentionQuestion.Option(requireNotNull(o.string("id")), requireNotNull(o.string("label")), o.string("description"))
          }
          AttentionQuestion(requireNotNull(q.string("id")), q.string("header"), requireNotNull(q.string("text")),
            options, q.get("multiSelect") as Boolean)
        }
        if (questions.isEmpty()) return@mapNotNull null
        val objectiveId = ask.string("objectiveId")?.takeIf { it.isNotEmpty() }
        AttentionRequest(
          id,
          ownerId,
          AttentionRequest.Payload.Ask(requireNotNull(ask.string("reason")), questions, objectiveId),
        )
      }
    }

    fun submission(request: AttentionRequest, decision: AttentionDecision, now: Long): Submission {
      require(request.accepts(decision, now))
      val value = when (decision) {
        AttentionDecision.Approve -> "approve"
        AttentionDecision.Reject -> "reject"
        AttentionDecision.Always -> "always"
        AttentionDecision.Declined -> "declined"
        is AttentionDecision.Answers -> {
          val answers = JSONArray()
          for (a in decision.answers) {
            answers.put(JSONObject().put("questionId", a.questionId)
              .put("selectedOptionIds", JSONArray(a.selectedOptionIds)).put("text", a.text))
          }
          return Submission.Question(JSONObject().put("commodoreId", request.ownerId).put("askId", request.id)
            .put("answers", answers).toString())
        }
      }
      return Submission.Approval(JSONObject().put("id", request.id).put("decision", value).toString())
    }
  }
}

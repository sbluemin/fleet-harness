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

    private fun question(q: JSONObject) = AttentionQuestion(
      id = requireNotNull(q.string("id")),
      header = q.string("header"),
      text = requireNotNull(q.string("text")),
      options = q.getJSONArray("options").objects().map { option ->
        AttentionQuestion.Option(requireNotNull(option.string("id")), requireNotNull(option.string("label")),
          option.string("description"))
      },
      multiSelect = q.get("multiSelect") as Boolean,
    )

    private fun AttentionQuestion.uniqueOptions() =
      options.all { it.label.isNotBlank() && it.id.isNotBlank() } &&
        options.distinctBy { it.id }.size == options.size &&
        options.distinctBy { it.label.trim() }.size == options.size

    // Map every choice, even unselected ones. IDs are local to a single ask.
    private fun remap(current: AttentionQuestion, old: AttentionQuestion, selected: List<String>): List<String>? {
      if (current.header != old.header || current.multiSelect != old.multiSelect ||
        current.options.size != old.options.size || !old.uniqueOptions() ||
        selected.size !in 1..4 || (!current.multiSelect && selected.size != 1) ||
        selected.distinct().size != selected.size) return null
      val result = mutableListOf<String>()
      for (option in current.options) {
        val source = old.options.singleOrNull { it.label == option.label && it.description == option.description }
          ?: return null
        if (source.id in selected) result.add(option.id)
      }
      return result.takeIf { it.size == selected.size }
    }

    private fun JSONObject.timestamp() = (opt("at") as? Number)?.toLong()

    private fun askEvidence(
      ask: JSONObject, raw: JSONObject, current: AttentionQuestion, history: List<JSONObject>,
    ): AttentionQuestion.Evidence? {
      val objective = ask.string("objectiveId")?.takeIf { it.isNotBlank() } ?: return null
      val at = ask.timestamp() ?: return null
      val citation = raw.string("previousAskId")
      if ((raw.has("previousAskId") && citation == null) || current.text.isBlank() || !current.uniqueOptions() ||
        ask.getJSONArray("questions").objects().count { it.string("text") == current.text } != 1) return null
      var latest: AttentionQuestion.Evidence? = null
      var cited: AttentionQuestion.Evidence? = null
      for (old in history) {
        val settled = old.optJSONObject("settled") ?: continue
        if (old.string("id") == ask.string("id") || old.string("objectiveId") != objective ||
          settled.string("by") != "human" || settled.string("outcome") != "answered") continue
        val questions = old.getJSONArray("questions").objects()
        val matches = questions.filter { it.string("text") == current.text }
        if (matches.isEmpty()) continue
        val previous = question(matches.singleOrNull() ?: return null)
        val answeredAt = settled.timestamp() ?: return null
        if ((old.timestamp() ?: return null) > answeredAt || answeredAt >= at ||
          questions.count { it.string("id") == previous.id } != 1) return null
        val answer = settled.getJSONArray("answers").objects().singleOrNull {
          it.string("questionId") == previous.id
        } ?: return null
        if (answer.string("text")?.isBlank() != true) return null
        val selected = remap(current, previous, answer.getJSONArray("selectedOptionIds").strings()) ?: return null
        if (latest != null && latest.selected != selected) return null
        val evidence = AttentionQuestion.Evidence(selected, answeredAt, old.string("reason").orEmpty())
        if (citation != null && old.string("id") == citation) cited = evidence
        if (latest == null || latest.at < answeredAt) latest = evidence
      }
      return if (citation == null) latest else cited
    }

    fun questions(json: String, ownerId: String): List<AttentionRequest> {
      val view = JSONObject(json)
      require(ownerId.isNotEmpty() && view.string("commodoreId") == ownerId)
      val state = view.getJSONObject("state")
      if (state.isNull("asks")) return emptyList()
      val history = state.getJSONArray("asks").objects()
      return history.mapNotNull { ask ->
        val id = ask.string("id") ?: return@mapNotNull null
        if (!ask.isNull("settled") || id.isEmpty()) return@mapNotNull null
        val questions = ask.getJSONArray("questions").objects().map { q ->
          val current = question(q)
          // A malformed historical answer disables reuse without hiding an open question.
          current.copy(evidence = runCatching { askEvidence(ask, q, current, history) }.getOrNull())
        }
        if (questions.isEmpty()) return@mapNotNull null
        val objectiveId = ask.string("objectiveId")?.takeIf { it.isNotEmpty() }
        AttentionRequest(
          id,
          ownerId,
          AttentionRequest.Payload.Ask(requireNotNull(ask.string("reason")), questions, objectiveId, ask.timestamp() ?: 0L),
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

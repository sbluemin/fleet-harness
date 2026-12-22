package com.dotobokuri.fleet.nativeapp.admiral

import org.json.JSONObject

internal fun JSONObject.str(key: String) = opt(key) as? String ?: ""
internal fun JSONObject.rows(key: String): List<JSONObject> {
  val items = optJSONArray(key) ?: return emptyList()
  return (0 until items.length()).mapNotNull { items.optJSONObject(it) }
}

internal fun JSONObject.ids(key: String): List<String> {
  val items = optJSONArray(key) ?: return emptyList()
  return (0 until items.length()).mapNotNull { items.opt(it) as? String }.filter { it.isNotEmpty() }
}

internal data class AdmiralLive(
  val turn: String = "",
  val text: String = "",
  val thinking: String = "",
  val reports: List<String> = emptyList(),
  val planId: String = "",
  val tools: Map<String, JSONObject> = emptyMap(),
) {
  /** Reports live in the operation detail and plan talk stays on the planning screen. */
  val chatText get() = if (reports.isEmpty() && planId.isEmpty()) text else ""

  /** Live text belonging to the active operation plan only. */
  fun planText(targetPlanId: String) =
    if (reports.isEmpty() && targetPlanId.isNotEmpty() && planId == targetPlanId) text else ""

  private fun sameTurn(event: JSONObject) = turn.isEmpty() || event.str("turnId").let { it.isEmpty() || it == turn }

  fun delta(event: JSONObject): AdmiralLive {
    val base = (if (sameTurn(event)) this else AdmiralLive()).copy(turn = event.str("turnId").ifEmpty { turn })
    val key = event.str("toolUseId").ifEmpty { event.str("name") }
    return when (event.str("kind")) {
      "text-delta" -> base.copy(
        text = base.text + event.str("text"),
        reports = (base.reports + event.ids("reportDelegationIds")).distinct(),
        planId = event.str("planId").ifEmpty { base.planId },
      )
      "thinking-delta" -> base.copy(thinking = base.thinking + event.str("text"))
      "tool-start" -> base.copy(tools = base.tools + (key to event))
      "tool-end" -> base.copy(tools = base.tools - key)
      else -> this
    }
  }

  fun committed(entry: JSONObject): AdmiralLive {
    if (!sameTurn(entry)) return this
    return when (entry.str("kind")) {
      "thinking" -> copy(thinking = "")
      "tool" -> copy(tools = tools - entry.str("toolUseId").ifEmpty { entry.str("name") })
      "result" -> AdmiralLive()
      "text" -> if (entry.ids("reportDelegationIds").isNotEmpty() && reports.isEmpty() && text.isNotEmpty()) this
        else AdmiralLive()
      else -> this
    }
  }
}

// All wire objects are read-only after decoding. Keep socket deltas separate from durable sequence numbers.
internal data class AdmiralFeed(
  val entries: List<JSONObject> = emptyList(),
  val live: AdmiralLive = AdmiralLive(),
  val boundary: Long = 0,
  val hasMore: Boolean = false,
  val loaded: Boolean = false,
) {
  fun clearThrough(seq: Long): AdmiralFeed = if (seq <= boundary) this else AdmiralFeed(
    entries = entries.filter { it.optLong("seq") > seq },
    boundary = seq,
    loaded = loaded,
  )

  fun page(page: JSONObject, older: Boolean): AdmiralFeed {
    val cut = page.optLong("clearedThrough")
    if (cut < boundary) return this
    val base = clearThrough(cut)
    val incoming = page.rows("entries").filter { it.optLong("seq") > cut && it.str("kind") != "clear" }
    val first = incoming.minOfOrNull { it.optLong("seq") } ?: cut
    // A reconnect can miss more than one page. Never join disjoint pages across an unseen gap.
    val kept = if (older || !page.optBoolean("hasMore")) base.entries else base.entries.filter { it.optLong("seq") >= first }
    return base.copy(
      entries = (incoming + kept).distinctBy { it.optLong("seq") }.sortedBy { it.optLong("seq") },
      hasMore = page.optBoolean("hasMore") && incoming.isNotEmpty(),
      loaded = true,
    )
  }

  fun append(entry: JSONObject): AdmiralFeed {
    val seq = entry.optLong("seq")
    if (entry.str("kind") == "clear") return clearThrough(seq)
    if (seq <= boundary || entries.any { it.optLong("seq") == seq }) return this
    return copy(entries = (entries + entry).sortedBy { it.optLong("seq") }, live = live.committed(entry))
  }
}

internal data class AdmiralState(
  val star: JSONObject = JSONObject(),
  val run: JSONObject = JSONObject(),
  val style: AdmiralStyle = AdmiralStyle.DEFAULT,
  val tasks: List<JSONObject> = emptyList(),
  val delegations: Map<String, JSONObject> = emptyMap(),
  val historyCount: Int = 0,
  val lastAcknowledgedAt: Long = 0,
  val command: String = "ask",
  val approvals: List<JSONObject> = emptyList(),
  val planning: JSONObject? = null,
  val details: JSONObject = JSONObject(),
) {
  val asks by lazy { collectAsks(delegations.values) }
  val plan: AdmiralPlan? by lazy { AdmiralPlan.parse(planning) }
  val tone get() = style.tone
  val fullCommand get() = command == "full"
  val phase get() = run.str("phase")
  val status get() = star.str("state").ifEmpty { "idle" }
  val activityStep get() = run.str("step").ifBlank { null }
  val attentionTone get() = if (phase == "error" || star.str("reason") == "admiral_turn_error") "coral" else "warn"
  val unread get() = tasks.any {
    it.str("status") == "completed" && it.optLong("completedAt", it.optLong("updatedAt")) > lastAcknowledgedAt
  }

  fun snapshot(state: JSONObject) = AdmiralState(
    star = state.optJSONObject("star") ?: star,
    run = state.optJSONObject("run") ?: run,
    style = AdmiralStyle.parse(state.optJSONObject("style"), style),
    tasks = state.rows("tasks"),
    delegations = state.rows("delegations").associateBy { it.str("id") },
    historyCount = state.optInt("historyCount"),
    lastAcknowledgedAt = state.optLong("lastAcknowledgedAt"),
    command = if (state.str("command") == "full") "full" else "ask",
    approvals = state.rows("approvals"),
    planning = state.optJSONObject("planning"),
    details = state,
  )

  fun apply(event: JSONObject): AdmiralState {
    val next = event.optJSONObject("star") ?: star
    return when (event.str("op")) {
      "state" -> event.optJSONObject("state")?.let(::snapshot) ?: this
      "style" -> copy(style = AdmiralStyle.parse(event.optJSONObject("style"), style))
      "tasks" -> {
        val list = event.rows("tasks")
        val ids = list.flatMap { it.ids("delegationIds") }.toSet()
        copy(star = next, tasks = list, historyCount = event.optInt("historyCount"),
          delegations = delegations.filterKeys { it in ids })
      }
      "run" -> copy(star = next, run = event.optJSONObject("run") ?: run)
      "transcript" -> copy(lastAcknowledgedAt = event.optLong("lastAcknowledgedAt", lastAcknowledgedAt))
      "delegation" -> {
        val row = event.optJSONObject("delegation") ?: return this
        copy(star = next, delegations = delegations + (row.str("id") to row))
      }
      "approvals" -> copy(star = next, approvals = event.rows("approvals"))
      "plan" -> copy(planning = event.optJSONObject("plan"))
      "activity", "cleared" -> copy(star = next)
      else -> this
    }
  }
}

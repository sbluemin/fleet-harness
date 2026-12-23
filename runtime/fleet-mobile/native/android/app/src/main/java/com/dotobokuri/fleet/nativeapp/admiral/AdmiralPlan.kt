package com.dotobokuri.fleet.nativeapp.admiral

import com.dotobokuri.fleet.nativeapp.conversation.REFERENCE_MARK
import org.json.JSONObject

/*
 * Operation planning data contracts (#3743), proposal diff projection, waiting-state derivation,
 * ship edit rules, and launch conflict/obscuration guards.
 */

internal data class AdmiralPlanShip(
  val id: String,
  val commodoreId: String? = null,
  val taskforceId: String? = null,
  val theaterId: String? = null,
  val goal: String,
  val items: List<String> = emptyList(),
  val personWords: String? = null,
  val constraints: String? = null,
  val why: String = "",
  val wave: Int = 1,
  val fallback: String? = null,
) {
  /** Target identifier matching AdmiralNavigation / CrewAvatar (`taskforce:<id>` or `<commodoreId>`). */
  val targetId: String
    get() = when {
      !commodoreId.isNullOrEmpty() -> commodoreId
      !taskforceId.isNullOrEmpty() -> TASKFORCE + taskforceId
      else -> id
    }

  /** Raw crew identifier without the `taskforce:` prefix. */
  val crewId: String
    get() = commodoreId ?: taskforceId ?: id

  val isTaskforce: Boolean
    get() = !taskforceId.isNullOrEmpty() && commodoreId.isNullOrEmpty()

  companion object {
    fun parse(json: JSONObject): AdmiralPlanShip = AdmiralPlanShip(
      id = json.str("id"),
      commodoreId = json.str("commodoreId").ifEmpty { null },
      taskforceId = json.str("taskforceId").ifEmpty { null },
      theaterId = json.str("theaterId").ifEmpty { null },
      goal = json.str("goal"),
      items = json.ids("items"),
      personWords = json.str("personWords").trim().ifEmpty { null },
      constraints = json.str("constraints").trim().ifEmpty { null },
      why = json.str("why"),
      wave = json.optInt("wave", 1).coerceAtLeast(1),
      fallback = json.str("fallback").ifEmpty { null },
    )
  }
}

internal data class AdmiralPlanMove(
  val id: String,
  val at: Long = 0L,
  val by: String = "admiral",
  val text: String = "",
) {
  companion object {
    fun parse(json: JSONObject): AdmiralPlanMove = AdmiralPlanMove(
      id = json.str("id"),
      at = json.optLong("at"),
      by = if (json.str("by") == "person") "person" else "admiral",
      text = json.str("text"),
    )
  }
}

internal data class AdmiralPlanOption(
  val id: String,
  val label: String,
  val detail: String? = null,
  val ships: List<AdmiralPlanShip>? = null,
) {
  companion object {
    fun parse(json: JSONObject): AdmiralPlanOption = AdmiralPlanOption(
      id = json.str("id"),
      label = json.str("label"),
      detail = json.str("detail").ifEmpty { null },
      ships = if (json.has("ships") && !json.isNull("ships")) {
        json.rows("ships").map(AdmiralPlanShip::parse)
      } else {
        null
      },
    )
  }
}

internal data class AdmiralPlanProposal(
  val id: String,
  val options: List<AdmiralPlanOption>,
) {
  companion object {
    fun parse(json: JSONObject?): AdmiralPlanProposal? {
      if (json == null) return null
      val id = json.str("id")
      if (id.isEmpty()) return null
      return AdmiralPlanProposal(
        id = id,
        options = json.rows("options").map(AdmiralPlanOption::parse),
      )
    }
  }
}

internal data class AdmiralPlanConsult(
  val id: String,
  val commodoreId: String,
  val question: String = "",
  val status: String = "pending",
  val at: Long = 0L,
  val approach: String? = null,
  val fallback: String? = null,
  val check: String? = null,
) {
  companion object {
    fun parse(json: JSONObject): AdmiralPlanConsult = AdmiralPlanConsult(
      id = json.str("id"),
      commodoreId = json.str("commodoreId"),
      question = json.str("question"),
      status = when (json.str("status")) {
        "answered" -> "answered"
        "failed" -> "failed"
        else -> "pending"
      },
      at = json.optLong("at"),
      approach = json.str("approach").ifEmpty { null },
      fallback = json.str("fallback").ifEmpty { null },
      check = json.str("check").ifEmpty { null },
    )
  }
}

internal data class AdmiralPlan(
  val id: String,
  val rev: Int = 0,
  val name: String = "",
  val aim: String = "",
  val due: String? = null,
  val win: String? = null,
  val ships: List<AdmiralPlanShip> = emptyList(),
  val aside: List<AdmiralPlanShip> = emptyList(),
  val moves: List<AdmiralPlanMove> = emptyList(),
  val proposal: AdmiralPlanProposal? = null,
  val consults: List<AdmiralPlanConsult> = emptyList(),
  val createdAt: Long = 0L,
  val updatedAt: Long = 0L,
) {
  /** Ships grouped by ascending wave number (1..N). */
  val waves: Map<Int, List<AdmiralPlanShip>>
    get() = ships.groupBy { it.wave.coerceAtLeast(1) }.toSortedMap()

  val maxWave: Int
    get() = ships.maxOfOrNull { it.wave.coerceAtLeast(1) } ?: 1

  companion object {
    fun parse(json: JSONObject?): AdmiralPlan? {
      if (json == null) return null
      val id = json.str("id")
      if (id.isEmpty()) return null
      return AdmiralPlan(
        id = id,
        rev = json.optInt("rev", 0).coerceAtLeast(0),
        name = json.str("name"),
        aim = json.str("aim"),
        due = json.str("due").ifEmpty { null },
        win = json.str("win").ifEmpty { null },
        ships = json.rows("ships").map(AdmiralPlanShip::parse),
        aside = json.rows("aside").map(AdmiralPlanShip::parse),
        moves = json.rows("moves").map(AdmiralPlanMove::parse),
        proposal = AdmiralPlanProposal.parse(json.optJSONObject("proposal")),
        consults = json.rows("consults").map(AdmiralPlanConsult::parse),
        createdAt = json.optLong("createdAt"),
        updatedAt = json.optLong("updatedAt"),
      )
    }
  }
}

internal sealed interface AdmiralPlanEdit {
  fun toJson(): JSONObject

  data class Drop(val shipId: String) : AdmiralPlanEdit {
    override fun toJson() = JSONObject().put("op", "drop").put("shipId", shipId)
  }

  data class Hold(val shipId: String) : AdmiralPlanEdit {
    override fun toJson() = JSONObject().put("op", "hold").put("shipId", shipId)
  }

  data class Recall(val shipId: String) : AdmiralPlanEdit {
    override fun toJson() = JSONObject().put("op", "recall").put("shipId", shipId)
  }

  data class Wave(val shipId: String, val wave: Int) : AdmiralPlanEdit {
    override fun toJson() = JSONObject().put("op", "wave").put("shipId", shipId).put("wave", wave.coerceIn(1, 99))
  }

  data class Assign(
    val shipId: String,
    val commodoreId: String? = null,
    val taskforceId: String? = null,
  ) : AdmiralPlanEdit {
    init {
      require((commodoreId != null) xor (taskforceId != null)) {
        "Assign requires exactly one of commodoreId or taskforceId"
      }
    }

    override fun toJson() = JSONObject().put("op", "assign").put("shipId", shipId).apply {
      if (commodoreId != null) put("commodoreId", commodoreId)
      if (taskforceId != null) put("taskforceId", taskforceId)
    }
  }

  data class Option(val proposalId: String, val optionId: String) : AdmiralPlanEdit {
    override fun toJson() = JSONObject()
      .put("op", "option")
      .put("proposalId", proposalId)
      .put("optionId", optionId)
  }
}

internal sealed interface PlanLaunchResult {
  data class Launched(val taskId: String) : PlanLaunchResult
  data class Conflict(val serverRev: Int?) : PlanLaunchResult
  data class Failed(val code: String) : PlanLaunchResult
}

/** Ship edit button enablement matching Console `admiral-stage.tsx`. */
internal fun canSendShipEarlier(ship: AdmiralPlanShip): Boolean = ship.wave > 1

internal fun canSendShipLater(ship: AdmiralPlanShip, ships: List<AdmiralPlanShip>): Boolean {
  val maxWave = ships.maxOfOrNull { it.wave } ?: 1
  val sameWaveCount = ships.count { it.wave == ship.wave }
  return !(ship.wave >= maxWave && sameWaveCount <= 1)
}

internal fun canDropShip(ships: List<AdmiralPlanShip>): Boolean = ships.size >= 2

/** 4-kind proposal diff items matching Console `admiral-stage.tsx` previewDiff. */
internal enum class PlanShipDiffKind { DROPPED, MOVED, CHANGED, JOINED }

internal data class PlanShipDiffItem(
  val kind: PlanShipDiffKind,
  val ship: AdmiralPlanShip,
  val previousWave: Int? = null,
)

internal fun computeOptionDiff(
  currentShips: List<AdmiralPlanShip>,
  optionShips: List<AdmiralPlanShip>,
): List<PlanShipDiffItem> {
  val currentById = currentShips.associateBy { it.id }
  val nextById = optionShips.associateBy { it.id }
  val out = mutableListOf<PlanShipDiffItem>()

  for (cur in currentShips) {
    val next = nextById[cur.id]
    if (next == null) {
      out.add(PlanShipDiffItem(PlanShipDiffKind.DROPPED, cur))
    } else if (next.wave != cur.wave) {
      out.add(PlanShipDiffItem(PlanShipDiffKind.MOVED, next, previousWave = cur.wave))
    } else if (
      next.goal != cur.goal ||
      next.commodoreId != cur.commodoreId ||
      next.taskforceId != cur.taskforceId ||
      next.items != cur.items ||
      next.personWords != cur.personWords ||
      next.constraints != cur.constraints ||
      next.fallback != cur.fallback
    ) {
      out.add(PlanShipDiffItem(PlanShipDiffKind.CHANGED, next))
    }
  }
  for (next in optionShips) {
    if (next.id !in currentById) {
      out.add(PlanShipDiffItem(PlanShipDiffKind.JOINED, next))
    }
  }
  return out
}

internal fun diffBadgeLabel(item: PlanShipDiffItem, crewName: String, ko: Boolean): String = when (item.kind) {
  PlanShipDiffKind.DROPPED -> ko.word("이번에는 빠져요", "Dropped for now")
  PlanShipDiffKind.MOVED -> ko.word("${crewName}, ${item.ship.wave}진으로", "$crewName to Wave ${item.ship.wave}")
  PlanShipDiffKind.CHANGED -> ko.word("임무가 바뀌어요", "Items updated")
  PlanShipDiffKind.JOINED -> ko.word("${crewName} 합류", "$crewName joins")
}

/** Keeps the latest consult per Commodore, ordered newest-first as on Console. */
internal fun latestConsultsByCrew(consults: List<AdmiralPlanConsult>): List<AdmiralPlanConsult> {
  val seen = mutableSetOf<String>()
  val out = mutableListOf<AdmiralPlanConsult>()
  for (i in consults.lastIndex downTo 0) {
    val consult = consults[i]
    if (seen.add(consult.commodoreId)) out.add(consult)
  }
  return out
}

internal const val PLAN_WAIT_SLOW_MS = 60_000L
internal const val PLAN_LAUNCH_CONFLICT_LOCK_MS = 500L
internal const val PLAN_MIN_UNOBSCURED_HEIGHT_DP = 440f

internal enum class PlanWaitKind { CONSULTING, THINKING, BRIEFING, SLOW }

internal data class PlanWaitingState(
  val kind: PlanWaitKind,
  val consultingIds: List<String> = emptyList(),
)

internal data class PlanSpeech(
  val text: String,
  val streaming: Boolean,
)

internal data class PlanDialogState(
  val lastUserText: String?,
  val admiralSpeech: PlanSpeech?,
  val errorMessage: String?,
  val waiting: PlanWaitingState?,
)

internal fun formatPlainMessageText(entry: JSONObject): String {
  val text = entry.str("text")
  val refs = entry.rows("references")
  if (REFERENCE_MARK !in text) return text
  val parts = text.split(REFERENCE_MARK)
  return buildString {
    parts.forEachIndexed { index, part ->
      append(part)
      val ref = refs.getOrNull(index)?.takeIf { index < parts.lastIndex } ?: return@forEachIndexed
      val title = ref.str("title")
      if (title.isNotEmpty()) append("@$title")
    }
  }
}

/**
 * Projects live stream, transcript entries for `plan.id`, 4-stage waiting status (including 60s slow),
 * empty-turn retry prompt, and error messages for the planning screen.
 */
internal fun computePlanDialogState(
  plan: AdmiralPlan,
  feed: AdmiralFeed,
  isTurning: Boolean,
  sending: Boolean,
  planWaitingSince: Long?,
  fallbackWaitStart: Long?,
  nowMs: Long,
  planError: String?,
  crewCount: Int,
  ko: Boolean,
): PlanDialogState {
  var lastMsg: JSONObject? = null
  var lastText: JSONObject? = null
  var lastErr: JSONObject? = null
  for (entry in feed.entries) {
    when (entry.str("kind")) {
      "message" -> if (entry.str("planId") == plan.id) lastMsg = entry
      "text" -> if (
        entry.str("planId") == plan.id &&
        entry.ids("reportDelegationIds").isEmpty() &&
        entry.str("text").isNotBlank()
      ) {
        lastText = entry
      }
      "result" -> if (entry.str("outcome") == "error") lastErr = entry
    }
  }

  val livePlanText = feed.live.planText(plan.id)
  val liveForPlan = livePlanText.isNotEmpty()

  var admiralSpeech: PlanSpeech? = when {
    liveForPlan -> PlanSpeech(livePlanText, streaming = true)
    lastText != null && (
      lastMsg == null ||
      lastText.optLong("seq") > lastMsg.optLong("seq") ||
      (!isTurning && !sending && planWaitingSince == null)
    ) -> PlanSpeech(lastText.str("text"), streaming = false)
    else -> null
  }

  val errorMessage: String? = when {
    !planError.isNullOrBlank() -> localizePlanError(planError, ko)
    !liveForPlan && !isTurning && lastErr != null && lastMsg != null &&
      lastErr.optLong("seq") > lastMsg.optLong("seq") &&
      (lastText == null || lastErr.optLong("seq") > lastText.optLong("seq")) ->
      localizeAdmiralError(lastErr.str("detail").ifEmpty { lastErr.str("error") }.ifEmpty { "admiral_turn_error" }, ko)
    else -> null
  }

  val pendingConsults = plan.consults.filter { it.status == "pending" }
  val waitingActive = pendingConsults.isNotEmpty() || (!liveForPlan && (isTurning || sending || planWaitingSince != null))
  val waitStart = planWaitingSince ?: fallbackWaitStart
  val slow = waitStart != null && waitStart > 0L && (nowMs - waitStart) >= PLAN_WAIT_SLOW_MS

  val waiting: PlanWaitingState? = if (errorMessage == null && waitingActive) {
    when {
      slow -> PlanWaitingState(
        kind = PlanWaitKind.SLOW,
        consultingIds = pendingConsults.map { it.commodoreId }.distinct(),
      )
      pendingConsults.isNotEmpty() -> PlanWaitingState(
        kind = PlanWaitKind.CONSULTING,
        consultingIds = pendingConsults.map { it.commodoreId }.distinct(),
      )
      plan.ships.isEmpty() -> PlanWaitingState(kind = PlanWaitKind.THINKING)
      else -> PlanWaitingState(kind = PlanWaitKind.BRIEFING)
    }
  } else {
    null
  }

  if (admiralSpeech == null && waiting == null && errorMessage == null && plan.ships.isEmpty() && crewCount > 0) {
    admiralSpeech = PlanSpeech(
      text = ko.word(
        "아직 편성이 비어 있어요. 이루고 싶은 내용을 다시 한번 말씀해 주세요.",
        "No ships are drafted yet. Tell me again what you want to achieve.",
      ),
      streaming = false,
    )
  }

  val lastUserText = if (waiting != null && lastMsg != null) {
    formatPlainMessageText(lastMsg).trim().ifEmpty { null }
  } else {
    null
  }

  return PlanDialogState(
    lastUserText = lastUserText,
    admiralSpeech = admiralSpeech,
    errorMessage = errorMessage,
    waiting = waiting,
  )
}

/**
 * Pure launch-confirmation guard:
 * - Pins `seenRev` when the confirmation sheet opens.
 * - On SSE `rev` drift or `409 plan_changed`, updates `seenRev`, raises `changedWarning`,
 *   and enforces a 500ms double-tap lock without ever auto-relaunching.
 */
internal data class PlanLaunchGuard(
  val seenRev: Int,
  val changedWarning: Boolean = false,
  val lockedUntilMs: Long = 0L,
  val errorCode: String? = null,
) {
  fun onRevisionChanged(latestRev: Int, nowMs: Long): PlanLaunchGuard {
    if (latestRev == seenRev) return this
    return copy(
      seenRev = latestRev,
      changedWarning = true,
      lockedUntilMs = nowMs + PLAN_LAUNCH_CONFLICT_LOCK_MS,
      errorCode = null,
    )
  }

  fun onConflict(latestRev: Int?, nowMs: Long): PlanLaunchGuard = copy(
    seenRev = latestRev ?: seenRev,
    changedWarning = true,
    lockedUntilMs = nowMs + PLAN_LAUNCH_CONFLICT_LOCK_MS,
    errorCode = null,
  )

  fun onError(code: String): PlanLaunchGuard = copy(errorCode = code)

  fun isLocked(nowMs: Long): Boolean = nowMs < lockedUntilMs

  fun canConfirmLaunch(shipsCount: Int, isPending: Boolean, nowMs: Long): Boolean =
    shipsCount > 0 && !isPending && !isLocked(nowMs)

  companion object {
    fun open(rev: Int): PlanLaunchGuard = PlanLaunchGuard(seenRev = rev)

    /**
     * Inline pinned Launch button safety gate (E1 IME + E2 short landscape):
     * hides the pinned button whenever the fleet lineup is obscured by the keyboard or a short landscape viewport.
     */
    fun canTriggerInlineLaunch(
      shipsCount: Int,
      isPending: Boolean,
      imeVisible: Boolean,
      availableHeightDp: Float,
    ): Boolean = shipsCount > 0 && !isPending && !imeVisible && availableHeightDp >= PLAN_MIN_UNOBSCURED_HEIGHT_DP

    /**
     * Compact landscape scroll-end Launch gate (parity with iOS):
     * when pinned Launch is hidden due to short landscape height, allow opening the full scrollable
     * confirmation sheet only after scrolling past the fleet with the keyboard closed.
     */
    fun canShowScrollEndLaunch(
      shipsCount: Int,
      isPending: Boolean,
      imeVisible: Boolean,
      availableHeightDp: Float,
    ): Boolean = shipsCount > 0 && !isPending && !imeVisible && availableHeightDp < PLAN_MIN_UNOBSCURED_HEIGHT_DP
  }
}

/** Store-level read-only access guard (E5): rejects write operations unless `accessGrade == "full"`. */
internal fun checkPlanWriteAccess(accessGrade: String): String? =
  if (accessGrade == "full") null else "monitoring_read_only"

internal fun waveDescription(wave: Int, totalWaves: Int, ko: Boolean): String = when {
  totalWaves <= 1 -> ko.word("모두 함께 떠나요", "All ships depart together")
  wave == 1 -> ko.word("먼저 떠나요", "Departs first")
  else -> ko.word("${wave - 1}진이 끝나면 떠나요", "Departs after Wave ${wave - 1}")
}

internal fun waitingHeadline(kind: PlanWaitKind, ko: Boolean): String = when (kind) {
  PlanWaitKind.THINKING -> ko.word(
    "제독이 요청을 읽고 편성을 정리하고 있어요",
    "Admiral is reviewing your request and drafting the fleet",
  )
  PlanWaitKind.BRIEFING -> ko.word(
    "함대를 세우고 제독이 브리핑을 정리하고 있어요",
    "Fleet assembled — Admiral is preparing the briefing",
  )
  PlanWaitKind.CONSULTING -> ko.word(
    "사령관 의견을 듣고 있어요",
    "Waiting on Commodore input",
  )
  PlanWaitKind.SLOW -> ko.word(
    "모델 응답이 평소보다 길어지고 있어요. 항구에서 그대로 기다리고 있어요",
    "The model is taking longer than usual. Holding steady in harbor",
  )
}

internal fun waitingConsultDetail(names: List<String>, ko: Boolean): String? {
  val joined = names.filter(String::isNotBlank).joinToString(", ")
  if (joined.isEmpty()) return null
  return ko.word(
    "${joined} 사령관에게 방법과 확인 시점을 묻고 있어요",
    "Checking approach and milestones with $joined",
  )
}

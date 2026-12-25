package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import org.json.JSONArray
import org.json.JSONObject

/**
 * 4-column board classification aligned with
 * `runtime/fleet-screen/features/workspace/client/command-board/command-board-data.ts` (`classifyObjectiveColumn`).
 */
enum class ObjectiveBoardColumn {
  FRESH,
  ACTIVE,
  REVIEW,
  DONE,
}

/**
 * Owner-scoped objective identifier. Selection always pairs `(commodoreId, objectiveId)`
 * so cross-owner or same-title objectives are never conflated.
 */
data class ObjectiveSelectionKey(
  val commodoreId: String,
  val objectiveId: String,
)

internal const val MAX_BRIEF_IMAGES = 20

enum class ObjectiveStartMode { REGISTER, START }

data class ObjectiveCreation(
  val commodoreId: String,
  val theaterId: String,
  val title: String,
  val note: String,
  val dueDate: String?,
  val mode: ObjectiveStartMode,
)

data class CreationProgress(val id: String, val title: String, val note: String?, val dueDate: String?)

/** A null change omits the field. An explicit change with no date clears it. */
data class DueDateChange(val date: String?)

data class ObjectiveAttachment(val id: String, val number: Int, val name: String, val type: String)

class ObjectiveActionException(
  val serverCode: String? = null,
  val httpStatus: Int? = null,
  val invalidInputMessage: String? = null,
  cause: Throwable? = null,
) : Exception(serverCode ?: invalidInputMessage ?: cause?.message ?: "objective_action_failed", cause)

data class ObjectiveMissionRecordItem(
  val id: String,
  val at: Long,
  val kind: String,
  val lines: List<String>,
)

data class ObjectiveMissionItem(
  val id: String,
  val title: String?,
  val text: String,
  val done: Boolean,
  val memberId: String?,
  val unplaced: Boolean,
  val records: List<ObjectiveMissionRecordItem>,
  val seen: Int,
  val prerequisites: List<String> = emptyList(),
  val why: Map<String, String> = emptyMap(),
  val objectiveId: String? = null,
) {
  val displayTitle: String
    get() = title?.takeIf(String::isNotBlank) ?: abbreviateMissionText(text)

  val unseenRecordCount: Int
    get() = (records.size - seen).coerceAtLeast(0)

  val latestSummaryLine: String?
    get() = records.lastOrNull()?.lines?.firstOrNull()?.trim()?.takeIf(String::isNotEmpty)
}

/** The proof a Voyage criterion asks for. [type] stays a string: later consoles may ask for kinds this app has no name for. */
data class ObjectiveEvidenceNeed(val type: String, val what: String)

/** A sealed video. It lives in the seal, not in `results`, so older apps never meet an unknown result. */
data class ObjectiveSealVideo(
  val id: String,
  val name: String,
  val label: String?,
  val mediaType: String,
  val bytes: Long,
) {
  val displayTitle: String get() = label ?: name
}

data class ObjectiveCriterionSeal(
  val summary: String,
  val resultIds: List<String>,
  val videos: List<ObjectiveSealVideo>,
)

/** The wording a criterion had before the Commodore last changed it, and why it changed. */
data class ObjectiveCriterionRevision(val text: String, val evidence: ObjectiveEvidenceNeed?, val reason: String)

enum class VoyageCriterionState { WAITING, SEALED, RETURNED }

data class ObjectiveCriterionItem(
  val id: String,
  val text: String,
  val metEvidence: String?,
  val by: ObjectiveActor = ObjectiveActor("human"),
  val approvedBy: ObjectiveActor? = null,
  val evidence: ObjectiveEvidenceNeed? = null,
  val seal: ObjectiveCriterionSeal? = null,
  /** Null unless the Commodore returned the seal; blank when it did so without a readable reason. */
  val returnedReason: String? = null,
  val revised: ObjectiveCriterionRevision? = null,
) {
  val isMet: Boolean get() = metEvidence != null

  /** A returned seal is open again, though its evidence stays until the next seal. */
  val voyageState: VoyageCriterionState
    get() = when {
      returnedReason != null -> VoyageCriterionState.RETURNED
      seal != null -> VoyageCriterionState.SEALED
      else -> VoyageCriterionState.WAITING
    }
}

data class ObjectiveProposalItem(
  val id: String,
  val kind: String,
  val targetId: String?,
  val text: String?,
  val reason: String?,
  val annotation: String? = null,
)

data class ObjectiveMemberItem(
  val id: String,
  val role: String,
  val brief: String?,
  val sessionName: String?,
  val model: String?,
  val effort: String?,
  val failed: Boolean,
  val outcomeFailed: Boolean = failed,
  val failure: MemberFailure? = null,
  val noReportTool: Boolean = false,
  val launch: ObjectiveLaunch? = null,
  val next: ObjectiveNextLaunch? = null,
)

data class ObjectiveDecisionOptionItem(
  val id: String,
  val label: String,
  val description: String?,
)

data class ObjectiveDecisionItem(
  val id: String,
  val header: String?,
  val questionText: String,
  val options: List<ObjectiveDecisionOptionItem>,
  val selectedOptionIds: List<String>,
  val answerText: String,
  val declined: Boolean,
  val at: Long,
  val updatedAt: Long?,
  val requestId: String? = null,
  val byCommodore: Boolean = false,
  val byWhy: String? = null,
) {
  fun formattedAnswer(declinedLabel: String): String {
    if (declined) return declinedLabel
    val picked = options
      .filter { it.id in selectedOptionIds }
      .map { it.label.trim() }
      .filter(String::isNotEmpty)
      .joinToString(" · ")
    val freeText = answerText.trim()
    return listOf(picked, freeText).filter(String::isNotEmpty).joinToString("\n")
  }
}

sealed interface ObjectiveResultItem {
  val id: String
  val label: String?
  val note: String?
  val sourceMissionId: String?
  val createdAt: Long
  val updatedAt: Long

  data class PullRequest(
    override val id: String,
    override val label: String?,
    override val note: String?,
    override val sourceMissionId: String?,
    override val createdAt: Long,
    override val updatedAt: Long,
    val url: String,
    val owner: String,
    val repo: String,
    val number: Int,
    val observationState: String,
    val observationTitle: String?,
    val stale: Boolean = false,
    val checkedAt: Long? = null,
    val observationError: String? = null,
    val lastState: String? = null,
    val lastCheckedAt: Long? = null,
  ) : ObjectiveResultItem

  data class Evidence(
    override val id: String,
    override val label: String?,
    override val note: String?,
    override val sourceMissionId: String?,
    override val createdAt: Long,
    override val updatedAt: Long,
    val name: String,
    val mediaType: String,
    val bytes: Long,
    val evidenceId: String? = null,
    val width: Int? = null,
    val height: Int? = null,
    val capturedAt: Long? = null,
  ) : ObjectiveResultItem {
    val isImage: Boolean get() = mediaType.startsWith("image/")
  }

  data class Artifact(
    override val id: String,
    override val label: String?,
    override val note: String?,
    override val sourceMissionId: String?,
    override val createdAt: Long,
    override val updatedAt: Long,
    val url: String,
  ) : ObjectiveResultItem
}

data class ObjectiveHandoffItem(
  val byCommander: Boolean,
  val at: Long,
  val by: ObjectiveActor = ObjectiveActor(if (byCommander) "commander" else "human"),
)

data class ObjectiveDetailActions(
  val showPlan: Boolean,
  val showHandOff: Boolean,
  val showExtend: Boolean,
  val showCommenceOrResume: Boolean,
  val showSteer: Boolean,
  val showComplete: Boolean,
  val showStop: Boolean,
  val showEdit: Boolean,
  val showReopen: Boolean,
)

data class ObjectiveFollowupOrigin(
  val objectiveId: String,
  val title: String?,
  val userImpact: String?,
)

data class ObjectiveFollowupEvidence(
  val kind: String,
  val value: String,
  val line: Int?,
  val note: String?,
)

data class ObjectiveFollowupCandidate(
  val id: String,
  val rev: Int = 0,
  val state: String,
  val title: String,
  val summary: String? = null,
  val userImpact: String? = null,
  val brief: String? = null,
  val evidence: List<ObjectiveFollowupEvidence> = emptyList(),
)

data class ObjectiveFollowupBatchItem(
  val batchId: String,
  val candidateId: String,
  val title: String,
  val state: String,
  val objectiveId: String? = null,
  val error: String? = null,
  val snapshot: ObjectiveFollowupCandidate? = null,
)

data class ObjectiveItem(
  val id: String,
  val commodoreId: String,
  val theaterId: String,
  val title: String,
  val note: String,
  val createdAt: Long,
  val boardUpdatedAt: Long?,
  val dueDate: String?,
  val today: Boolean,
  val archived: Boolean,
  val hasSession: Boolean,
  val commenced: Boolean,
  val planning: Boolean,
  val awaitingHandoff: Boolean,
  val awaitingReview: Boolean,
  val doneAt: Long?,
  val stoppedAt: Long?,
  val commanderStarted: Boolean,
  val commanderModel: String?,
  val commanderEffort: String?,
  val hasLivePersonHold: Boolean,
  val missions: List<ObjectiveMissionItem>,
  val criteria: List<ObjectiveCriterionItem>,
  val criteriaProposals: List<ObjectiveProposalItem>,
  val members: List<ObjectiveMemberItem>,
  val decisions: List<ObjectiveDecisionItem>,
  val results: List<ObjectiveResultItem>,
  val handoff: ObjectiveHandoffItem?,
  val actions: List<ObjectiveBoardActionItem> = emptyList(),
  val actionCounts: Map<String, Int> = emptyMap(),
  val memberHistory: List<ObjectiveMemberHistoryItem> = emptyList(),
  val consultations: List<ObjectiveConsultationItem> = emptyList(),
  val addedByCommodore: Boolean = false,
  val addedByWhy: String? = null,
  val commanderFailed: Boolean = false,
  val commanderNext: ObjectiveNextLaunch? = null,
  val recorded: Boolean = true,
  val editedKinds: List<String> = emptyList(),
  val planRequest: String? = null,
  val livePersonHoldTargets: List<String> = emptyList(),
  val livePersonHoldReasons: Map<String, String> = emptyMap(),
  val followups: List<ObjectiveFollowupCandidate> = emptyList(),
  val followupBatchItems: List<ObjectiveFollowupBatchItem> = emptyList(),
  val followupOrigin: ObjectiveFollowupOrigin? = null,
  val attachments: List<ObjectiveAttachment> = emptyList(),
  /** `solo` objectives have no members, `voyage` seals evidence to criteria. Null on objectives created before the mode was stored. */
  val executionMode: String? = null,
) {
  val isSolo: Boolean get() = executionMode == "solo"
  val isVoyage: Boolean get() = executionMode == VOYAGE_EXECUTION_MODE
  val runsWithoutMissions: Boolean get() = runsWithoutMissions(executionMode)
  val isDone: Boolean get() = doneAt != null
  val isStopped: Boolean get() = !isDone && !awaitingReview && stoppedAt != null

  /**
   * Board action visibility matching web `board-actions.tsx`:
   * Swarm and Voyage objectives omit Plan/Replan, Hand Off, and Extend while preserving all other actions.
   */
  fun allowedDetailActions(): ObjectiveDetailActions = ObjectiveDetailActions(
    showPlan = !isDone && !runsWithoutMissions,
    showHandOff = !isDone && awaitingHandoff && !runsWithoutMissions,
    showExtend = (awaitingReview || isDone) && !runsWithoutMissions,
    showCommenceOrResume = !isDone && !awaitingReview,
    showSteer = !isDone && commanderStarted,
    showComplete = !isDone && awaitingReview,
    showStop = !isDone && commanderStarted,
    showEdit = !isDone,
    showReopen = isDone,
  )
  val hasBrief: Boolean get() = note.isNotBlank() || attachments.isNotEmpty() || followupOrigin != null
  val latestCompletedMission: String? get() = missions.asSequence().filter { it.done }
    .mapNotNull { mission -> mission.records.maxOfOrNull { it.at }?.let { it to mission.displayTitle } }
    .maxByOrNull { it.first }?.second
  val hasPendingEdits: Boolean get() = commanderStarted && editedKinds.isNotEmpty()

  val primaryReviewKind: String?
    get() = when {
      "followup" in livePersonHoldTargets -> "followup"
      "review" in livePersonHoldTargets -> "review"
      "criteria" in livePersonHoldTargets -> "criteria"
      criteriaProposals.isNotEmpty() && hasLivePersonHold -> "criteria"
      awaitingReview && followups.any { it.state == "open" } -> "followup"
      awaitingReview -> "review"
      else -> null
    }

  val primaryReviewReason: String?
    get() = primaryReviewKind?.let { livePersonHoldReasons[it] }
      ?: livePersonHoldReasons.values.firstOrNull()

  /** Matches `isObjectiveStarted` in `@fleet-console/protocol` (`board-state.ts`). */
  val isStarted: Boolean
    get() = commanderStarted || commenced || planning

  /**
   * 4-tab classification matching `classifyObjectiveColumn` in `command-board-data.ts`:
   * - DONE: `done != null`
   * - REVIEW: `awaitingReview || hasLivePersonHold`
   * - FRESH: `!isStarted`
   * - ACTIVE: everything else
   */
  val boardColumn: ObjectiveBoardColumn
    get() = when {
      isDone -> ObjectiveBoardColumn.DONE
      awaitingReview || hasLivePersonHold -> ObjectiveBoardColumn.REVIEW
      !isStarted -> ObjectiveBoardColumn.FRESH
      else -> ObjectiveBoardColumn.ACTIVE
    }

  val selectionKey: ObjectiveSelectionKey
    get() = ObjectiveSelectionKey(commodoreId = commodoreId, objectiveId = id)

  val missionsDoneCount: Int get() = missions.count { it.done }
  val missionsTotalCount: Int get() = missions.size

  val criteriaMetCount: Int
    get() = criteria.count { if (isVoyage) it.voyageState == VoyageCriterionState.SEALED else it.isMet }
  val criteriaTotalCount: Int get() = criteria.size

  /** Mirrors `objectiveProgress` in `types.ts`: a Voyage counts sealed criteria, everything else finished missions. */
  private val progress: Pair<Int, Int>
    get() = if (isVoyage) criteriaMetCount to criteriaTotalCount else missionsDoneCount to missionsTotalCount

  val progressFraction: Float?
    get() = progress.let { (done, total) -> if (total > 0) done.toFloat() / total else null }

  val progressLabel: String?
    get() = progress.let { (done, total) -> if (total > 0) "$done/$total" else null }

  val lastActivityAt: Long
    get() = maxOf(boardUpdatedAt ?: 0L, doneAt ?: 0L, createdAt)

  fun memberRole(memberId: String?): String? =
    if (memberId == null) null else members.firstOrNull { it.id == memberId }?.role
}

data class ObjectivesBoardSnapshot(
  val commodoreId: String,
  val objectives: List<ObjectiveItem>,
  val launchAvailable: Boolean,
  val rejectedForeignCount: Int = 0,
  val filteredDeletedOrUnlistedCount: Int = 0,
) {
  fun findById(objectiveId: String): ObjectiveItem? =
    objectives.firstOrNull { it.id == objectiveId && it.commodoreId == commodoreId }
}

/**
 * Multi-commodore aggregate board holding per-owner snapshots and partial failure metadata.
 * Preserves all active objectives (FRESH / ACTIVE / REVIEW / DONE) without applying home's started-only filter.
 */
data class ObjectivesBoardAggregate(
  val byCommodore: Map<String, ObjectivesBoardSnapshot>,
  val failedCommodoreIds: Set<String> = emptySet(),
) {
  val allObjectives: List<ObjectiveItem> =
    sortBoardObjectives(byCommodore.values.flatMap { it.objectives })

  fun objectivesFor(commodoreFilterId: String?): List<ObjectiveItem> =
    if (commodoreFilterId == null) allObjectives
    else sortBoardObjectives(byCommodore[commodoreFilterId]?.objectives.orEmpty())

  fun find(selection: ObjectiveSelectionKey): ObjectiveItem? =
    byCommodore[selection.commodoreId]?.findById(selection.objectiveId)

  companion object {
    fun sortBoardObjectives(items: List<ObjectiveItem>): List<ObjectiveItem> =
      items.sortedWith(
        compareBy<ObjectiveItem>(
          { if (it.isDone) 1 else 0 },
          { if (it.dueDate != null && !it.isDone) 0 else 1 },
          { if (!it.isDone) it.dueDate ?: "" else "" },
        ).thenByDescending { it.lastActivityAt }.thenBy { it.id },
      )
  }
}

private const val MAX_MISSION_TITLE_CODEPOINTS = 30

private fun abbreviateMissionText(text: String): String {
  val trimmed = text.trim()
  if (trimmed.isEmpty()) return ""
  val codePointCount = trimmed.codePointCount(0, trimmed.length)
  if (codePointCount <= MAX_MISSION_TITLE_CODEPOINTS) return trimmed
  val endOffset = trimmed.offsetByCodePoints(0, MAX_MISSION_TITLE_CODEPOINTS)
  return trimmed.substring(0, endOffset).trimEnd() + "…"
}

/**
 * Strict parser for `POST /api/v1/objectives/state` responses (`{ objectives: Objective[], launch?: { available?: boolean } }`).
 *
 * Security invariants enforced at parse time:
 * - Drops any objective whose `commodoreId` does not exactly match [expectedCommodoreId].
 * - Drops deleted (`removed != null`), unlisted (`recorded == false`), and archived (`archived == true`) items.
 * - Rejects malformed JSON or missing `objectives` array with [FleetException(FleetErrorCode.INVALID_RESPONSE)].
 */
object ObjectivesResponseParser {
  private const val MAX_OBJECTIVES = 500

  fun buildStateRequestBody(commodoreId: String, language: String): ByteArray {
    require(commodoreId.isNotBlank()) { "commodoreId must not be blank" }
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    return JSONObject()
      .put("commodoreId", commodoreId)
      .put("language", normalizedLanguage)
      .toString()
      .toByteArray(Charsets.UTF_8)
  }

  fun parseStateResponse(
    rawBody: ByteArray,
    expectedCommodoreId: String,
  ): ObjectivesBoardSnapshot {
    val text = try {
      rawBody.decodeToString(throwOnInvalidSequence = true)
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    return parseStateResponse(text, expectedCommodoreId)
  }

  fun parseStateResponse(
    rawBody: String?,
    expectedCommodoreId: String,
  ): ObjectivesBoardSnapshot {
    val root = try {
      JSONObject(rawBody ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE))
    } catch (e: FleetException) {
      throw e
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }

    val array = root.optJSONArray("objectives")
      ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val launchAvailable = root.optJSONObject("launch")?.optBoolean("available", false) ?: false

    val items = ArrayList<ObjectiveItem>(minOf(array.length(), MAX_OBJECTIVES))
    val seenIds = HashSet<String>()
    var rejectedForeign = 0
    var filteredDeletedOrUnlisted = 0

    val limit = minOf(array.length(), MAX_OBJECTIVES)
    for (i in 0 until limit) {
      val obj = array.optJSONObject(i) ?: continue
      val id = obj.optStringNonBlank("id") ?: continue
      val itemCommodoreId = obj.optStringNonBlank("commodoreId")
      if (itemCommodoreId != expectedCommodoreId) {
        rejectedForeign += 1
        continue
      }
      if (!obj.isNull("removed") && obj.opt("removed") != null) {
        filteredDeletedOrUnlisted += 1
        continue
      }
      if (obj.has("recorded") && !obj.isNull("recorded") && !obj.optBoolean("recorded", true)) {
        filteredDeletedOrUnlisted += 1
        continue
      }
      if (obj.optBoolean("archived", false)) {
        filteredDeletedOrUnlisted += 1
        continue
      }
      if (!seenIds.add(id)) continue

      items.add(parseObjective(obj, id, itemCommodoreId))
    }

    return ObjectivesBoardSnapshot(
      commodoreId = expectedCommodoreId,
      objectives = items,
      launchAvailable = launchAvailable,
      rejectedForeignCount = rejectedForeign,
      filteredDeletedOrUnlistedCount = filteredDeletedOrUnlisted,
    )
  }

  internal fun parseFinished(body: ByteArray, owner: String): List<ObjectiveItem> {
    val rows = JSONObject(body.decodeToString(throwOnInvalidSequence = true)).getJSONArray("objectives")
    return buildList {
      for (index in 0 until rows.length()) {
        val row = rows.optJSONObject(index) ?: continue
        val id = row.optStringNonBlank("id") ?: continue
        if (!ObjectiveFilesContract.isValidIdentifier(id)) continue
        try {
          add(parseArchivedCompletion(JSONObject().put("objective", row), ObjectiveSelectionKey(owner, id)))
        } catch (_: FleetException) {
          // A restored, removed or foreign row cannot be opened as an archived completion.
        }
      }
    }.distinctBy { it.id }
  }

  /** Separate from parseStateResponse: archived rows never enter an active board snapshot. */
  internal fun parseArchivedCompletion(body: JSONObject, key: ObjectiveSelectionKey): ObjectiveItem {
    val row = body.optJSONObject("objective") ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    if (key.commodoreId.isBlank() || key.objectiveId.isBlank() ||
      row.opt("id") != key.objectiveId || row.opt("commodoreId") != key.commodoreId ||
      row.opt("archived") != true || !row.isNull("removed") ||
      (!row.isNull("recorded") && row.opt("recorded") != true) ||
      row.optJSONObject("done")?.opt("at") !is Number
    ) throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return parseObjective(row, key.objectiveId, key.commodoreId)
  }

  /**
   * Parses a single `POST /api/v1/objectives/objective/get` response for a direct objective link.
   * Accepts both completed and unfinished archived objectives owned by [key.commodoreId].
   * Returns null when the response belongs to another owner, is removed, or is unrecorded.
   */
  internal fun parseDirectObjective(rawBody: ByteArray, key: ObjectiveSelectionKey): ObjectiveItem? {
    val text = try {
      rawBody.decodeToString(throwOnInvalidSequence = true)
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    val root = try {
      JSONObject(text)
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    val row = root.optJSONObject("objective") ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    if (key.commodoreId.isBlank() || key.objectiveId.isBlank()) return null
    if (row.opt("id") != key.objectiveId || row.opt("commodoreId") != key.commodoreId) return null
    if (!row.isNull("removed")) return null
    if (!row.isNull("recorded") && row.opt("recorded") != true) return null
    return parseObjective(row, key.objectiveId, key.commodoreId)
  }

  private fun parseObjective(obj: JSONObject, id: String, commodoreId: String): ObjectiveItem {
    val theaterId = obj.optString("theaterId", "").trim()
    val title = obj.optStringNonBlank("title") ?: id
    val note = if (obj.isNull("note")) "" else obj.optString("note", "")
    val createdAt = obj.optLong("createdAt", 0L)
    val boardUpdatedAt = obj.optNullableLong("boardUpdatedAt")
    val dueDate = obj.optStringNonBlank("dueDate")
    val today = obj.optBoolean("today", false)
    val archived = obj.optBoolean("archived", false)
    val hasSession = obj.optBoolean("hasSession", false)
    val commenced = obj.optBoolean("commenced", false)
    val planning = obj.optBoolean("planning", false)
    val awaitingHandoff = obj.optBoolean("awaitingHandoff", false)
    val awaitingReview = obj.optBoolean("awaitingReview", false)
    val doneObj = obj.optJSONObject("done")
    val doneAt = doneObj?.optNullableLong("at") ?: if (doneObj != null) 0L else null
    val stoppedAt = obj.optNullableLong("stoppedAt")

    val commanderObj = obj.optJSONObject("commander")
    val commanderStarted = commanderObj?.optBoolean("started", false) ?: false
    val commanderModel = commanderObj?.optStringNonBlank("model")
    val commanderEffort = commanderObj?.optStringNonBlank("effort")

    val missions = parseMissions(obj.optJSONArray("missions"))
    val actions = obj.boardActions()
    val criteria = parseCriteria(obj.optJSONArray("criteria"), actions)
    val criteriaProposals = parseProposals(obj.optJSONArray("criteriaProposals"))
    val members = parseMembers(obj.optJSONArray("members"))
    val decisions = parseDecisions(obj.optJSONArray("decisions"))
    val results = parseResults(obj.optJSONArray("results"))
    val handoff = parseHandoff(obj.optJSONObject("handoff"))
    val rawFollowups = obj.optJSONArray("followups")
    val followups = parseFollowups(rawFollowups)
    val followupBatchItems = parseFollowupBatchItems(obj.optJSONArray("followupBatches"))
    val (livePersonHoldTargets, livePersonHoldReasons) = parseLivePersonHolds(
      holds = obj.optJSONArray("personHolds"),
      hasCriteriaProposals = criteriaProposals.isNotEmpty(),
      awaitingReview = awaitingReview,
      isDone = doneAt != null,
      followups = rawFollowups,
    )
    val hasLivePersonHold = livePersonHoldTargets.isNotEmpty()
    val editedKinds = parseStringList(obj.optJSONObject("edited")?.optJSONArray("kinds"))
    val planRequest = obj.optStringNonBlank("planRequest")

    return ObjectiveItem(
      id = id,
      executionMode = obj.optStringNonBlank("executionMode"),
      commodoreId = commodoreId,
      theaterId = theaterId,
      title = title,
      note = note,
      createdAt = createdAt,
      boardUpdatedAt = boardUpdatedAt,
      dueDate = dueDate,
      today = today,
      archived = archived,
      hasSession = hasSession,
      commenced = commenced,
      planning = planning,
      awaitingHandoff = awaitingHandoff,
      awaitingReview = awaitingReview,
      doneAt = doneAt,
      stoppedAt = stoppedAt,
      commanderStarted = commanderStarted,
      commanderModel = commanderModel,
      commanderEffort = commanderEffort,
      hasLivePersonHold = hasLivePersonHold,
      missions = missions,
      criteria = criteria,
      criteriaProposals = criteriaProposals,
      members = members,
      decisions = decisions,
      results = results,
      handoff = handoff,
      actions = actions,
      actionCounts = obj.boardActionCounts(),
      memberHistory = obj.membershipChanges(),
      consultations = obj.boardConsultations(),
      addedByCommodore = obj.commodoreActor("addedBy") != null,
      addedByWhy = obj.commodoreActor("addedBy")?.optStringNonBlank("why"),
      commanderFailed = commanderObj?.optStringNonBlank("outcome") == "failed",
      commanderNext = commanderObj?.nextLaunch(),
      recorded = obj.optBoolean("recorded", true),
      editedKinds = editedKinds,
      planRequest = planRequest,
      livePersonHoldTargets = livePersonHoldTargets,
      livePersonHoldReasons = livePersonHoldReasons,
      followups = followups,
      followupBatchItems = followupBatchItems,
      attachments = parseAttachments(obj.optJSONArray("attachments")),
      followupOrigin = obj.optJSONObject("origin")?.let { origin ->
        origin.optStringNonBlank("objectiveId")?.let { source ->
          ObjectiveFollowupOrigin(source, origin.optStringNonBlank("title"), origin.optStringNonBlank("userImpact"))
        }
      },
    )
  }

  private fun parseAttachments(array: JSONArray?): List<ObjectiveAttachment> = buildList {
    if (array == null) return@buildList
    for (index in 0 until minOf(array.length(), MAX_BRIEF_IMAGES)) {
      val item = array.optJSONObject(index) ?: continue
      val id = item.optStringNonBlank("id") ?: continue
      if (!ObjectiveFilesContract.isValidIdentifier(id)) continue
      val type = item.optStringNonBlank("type") ?: continue
      if (type !in setOf("image/png", "image/jpeg", "image/webp", "image/gif")) continue
      add(ObjectiveAttachment(id, item.optInt("n", index + 1), item.optStringNonBlank("name") ?: id, type))
    }
  }

  private fun parseMissions(array: JSONArray?): List<ObjectiveMissionItem> {
    if (array == null) return emptyList()
    val result = ArrayList<ObjectiveMissionItem>(array.length())
    for (i in 0 until array.length()) {
      val m = array.optJSONObject(i) ?: continue
      val id = m.optStringNonBlank("id") ?: continue
      val title = m.optStringNonBlank("title")
      val text = if (m.isNull("text")) "" else m.optString("text", "")
      val done = m.optBoolean("done", false)
      val memberId = m.optStringNonBlank("member")
      val unplaced = m.optBoolean("unplaced", false)
      val seen = m.optInt("seen", 0).coerceAtLeast(0)
      val records = parseMissionRecords(m.optJSONArray("records"))
      result.add(
        ObjectiveMissionItem(
          id = id,
          title = title,
          text = text,
          done = done,
          memberId = memberId,
          unplaced = unplaced,
          records = records,
          seen = seen,
          prerequisites = m.optJSONArray("prerequisites")?.let { ids ->
            (0 until ids.length()).mapNotNull { ids.opt(it) as? String }
          }.orEmpty(),
          why = m.optJSONObject("why")?.let { reasons ->
            reasons.keys().asSequence().associateWith { reasons.optString(it) }
          }.orEmpty(),
          objectiveId = m.optStringNonBlank("objectiveId"),
        ),
      )
    }
    return result
  }

  private fun parseMissionRecords(array: JSONArray?): List<ObjectiveMissionRecordItem> {
    if (array == null) return emptyList()
    val result = ArrayList<ObjectiveMissionRecordItem>(array.length())
    for (i in 0 until array.length()) {
      val r = array.optJSONObject(i) ?: continue
      val id = r.optStringNonBlank("id") ?: "rec-$i"
      val at = r.optLong("at", 0L)
      val kind = r.optStringNonBlank("kind") ?: "done"
      val linesArray = r.optJSONArray("lines")
      val lines = ArrayList<String>()
      if (linesArray != null) {
        for (j in 0 until linesArray.length()) {
          val line = linesArray.optString(j, "").trim()
          if (line.isNotEmpty()) lines.add(line)
        }
      }
      result.add(ObjectiveMissionRecordItem(id = id, at = at, kind = kind, lines = lines))
    }
    return result
  }

  private fun parseCriteria(array: JSONArray?, actions: List<ObjectiveBoardActionItem>): List<ObjectiveCriterionItem> {
    if (array == null) return emptyList()
    val result = ArrayList<ObjectiveCriterionItem>(array.length())
    for (i in 0 until array.length()) {
      val c = array.optJSONObject(i) ?: continue
      val id = c.optStringNonBlank("id") ?: continue
      val text = if (c.isNull("text")) "" else c.optString("text", "").trim()
      if (text.isEmpty()) continue
      val metEvidence = if (c.has("met") && !c.isNull("met")) {
        (c.opt("met") as? String) ?: ""
      } else {
        null
      }
      // An add proposal has no target yet. Later revisions match the assigned criterion id.
      val approval = actions.lastOrNull { action ->
        action.kind == "criteria-approved" && when (action.proposalKind) {
          "add" -> action.proposalText == text
          null -> false
          else -> action.proposalTarget == id
        }
      }
      result.add(
        ObjectiveCriterionItem(
          id, text, metEvidence, c.actor("by"), approval?.actor,
          evidence = parseEvidenceNeed(c.optJSONObject("evidence")),
          seal = c.optJSONObject("seal")?.let(::parseSeal),
          returnedReason = c.optJSONObject("returned")?.let { it.optStringNonBlank("reason").orEmpty() },
          revised = c.optJSONObject("revised")?.let {
            ObjectiveCriterionRevision(
              it.optStringNonBlank("text").orEmpty(), parseEvidenceNeed(it.optJSONObject("evidence")), it.optStringNonBlank("reason").orEmpty(),
            )
          },
        ),
      )
    }
    return result
  }

  private fun parseEvidenceNeed(need: JSONObject?): ObjectiveEvidenceNeed? =
    need?.let { ObjectiveEvidenceNeed(it.optStringNonBlank("type").orEmpty(), it.optStringNonBlank("what").orEmpty()) }
      ?.takeIf { it.what.isNotEmpty() }

  private fun parseSeal(seal: JSONObject) = ObjectiveCriterionSeal(
    summary = seal.optStringNonBlank("summary").orEmpty(),
    resultIds = parseStringList(seal.optJSONArray("resultIds")),
    videos = seal.optJSONArray("videos")?.let { rows ->
      (0 until rows.length()).mapNotNull { index ->
        val row = rows.optJSONObject(index) ?: return@mapNotNull null
        val id = row.optStringNonBlank("id")?.takeIf(ObjectiveFilesContract::isValidIdentifier) ?: return@mapNotNull null
        ObjectiveSealVideo(
          id, row.optStringNonBlank("name") ?: id, row.optStringNonBlank("label"),
          row.optStringNonBlank("mediaType") ?: "video/*", row.optLong("bytes", 0L),
        )
      }
    }.orEmpty(),
  )

  private fun parseProposals(array: JSONArray?): List<ObjectiveProposalItem> {
    if (array == null) return emptyList()
    val result = ArrayList<ObjectiveProposalItem>(array.length())
    for (i in 0 until array.length()) {
      val p = array.optJSONObject(i) ?: continue
      val id = p.optStringNonBlank("id") ?: continue
      val kind = p.optStringNonBlank("kind") ?: continue
      result.add(
        ObjectiveProposalItem(
          id = id,
          kind = kind,
          targetId = p.optStringNonBlank("target"),
          text = p.optStringNonBlank("text"),
          reason = p.optStringNonBlank("reason"),
          annotation = p.optStringNonBlank("annotation"),
        ),
      )
    }
    return result
  }

  private fun parseMembers(array: JSONArray?): List<ObjectiveMemberItem> {
    if (array == null) return emptyList()
    val result = ArrayList<ObjectiveMemberItem>(array.length())
    for (i in 0 until array.length()) {
      val m = array.optJSONObject(i) ?: continue
      val id = m.optStringNonBlank("id") ?: continue
      val role = m.optStringNonBlank("role") ?: id
      val failed = m.optStringNonBlank("outcome") == "failed"
      val failure = m.memberFailure()
      result.add(
        ObjectiveMemberItem(
          id = id,
          role = role,
          brief = m.optStringNonBlank("brief"),
          sessionName = m.optStringNonBlank("sessionName"),
          model = m.optStringNonBlank("model"),
          effort = m.optStringNonBlank("effort"),
          failed = failed || failure != null,
          outcomeFailed = failed,
          failure = failure,
          noReportTool = m.optBoolean("noReportTool", false),
          launch = m.optJSONObject("launch")?.takeIf { it.optString("mode") == "model" }?.launchSelection(),
          next = m.nextLaunch(),
        ),
      )
    }
    return result
  }

  private fun parseDecisions(array: JSONArray?): List<ObjectiveDecisionItem> {
    if (array == null) return emptyList()
    val result = ArrayList<ObjectiveDecisionItem>(array.length())
    for (i in 0 until array.length()) {
      val d = array.optJSONObject(i) ?: continue
      val id = d.optStringNonBlank("id") ?: continue
      val questionObj = d.optJSONObject("question") ?: continue
      val questionText = questionObj.optStringNonBlank("text") ?: continue
      val header = questionObj.optStringNonBlank("header")
      val options = parseDecisionOptions(questionObj.optJSONArray("options"))
      val answerObj = d.optJSONObject("answer")
      val selectedIds = ArrayList<String>()
      val selectedArray = answerObj?.optJSONArray("selectedOptionIds")
      if (selectedArray != null) {
        for (j in 0 until selectedArray.length()) {
          val optId = selectedArray.optString(j, "").trim()
          if (optId.isNotEmpty()) selectedIds.add(optId)
        }
      }
      val answerText = answerObj?.takeIf { !it.isNull("text") }?.optString("text", "") ?: ""
      val declined = d.optBoolean("declined", false)
      val at = d.optLong("at", 0L)
      val updatedAt = d.optNullableLong("updatedAt")
      result.add(
        ObjectiveDecisionItem(
          id = id,
          header = header,
          questionText = questionText,
          options = options,
          selectedOptionIds = selectedIds,
          answerText = answerText,
          declined = declined,
          requestId = d.optStringNonBlank("requestId"),
          byCommodore = d.commodoreActor("by") != null,
          byWhy = d.commodoreActor("by")?.optStringNonBlank("why"),
          at = at,
          updatedAt = updatedAt,
        ),
      )
    }
    return result
  }

  private fun parseDecisionOptions(array: JSONArray?): List<ObjectiveDecisionOptionItem> {
    if (array == null) return emptyList()
    val result = ArrayList<ObjectiveDecisionOptionItem>(array.length())
    for (i in 0 until array.length()) {
      val o = array.optJSONObject(i) ?: continue
      val id = o.optStringNonBlank("id") ?: continue
      val label = o.optStringNonBlank("label") ?: continue
      result.add(
        ObjectiveDecisionOptionItem(
          id = id,
          label = label,
          description = o.optStringNonBlank("description"),
        ),
      )
    }
    return result
  }

  private fun parseResults(array: JSONArray?): List<ObjectiveResultItem> {
    if (array == null) return emptyList()
    val result = ArrayList<ObjectiveResultItem>(array.length())
    for (i in 0 until array.length()) {
      val r = array.optJSONObject(i) ?: continue
      val id = r.optStringNonBlank("id") ?: continue
      val kind = r.optStringNonBlank("kind") ?: continue
      val label = r.optStringNonBlank("label")
      val note = r.optStringNonBlank("note")
      val sourceMissionId = r.optStringNonBlank("sourceMissionId")
      val createdAt = r.optLong("createdAt", 0L)
      val updatedAt = r.optLong("updatedAt", createdAt)
      when (kind) {
        "pr" -> {
          val url = r.optStringNonBlank("url") ?: continue
          val owner = r.optStringNonBlank("owner") ?: ""
          val repo = r.optStringNonBlank("repo") ?: ""
          val number = r.optInt("number", 0)
          val obs = r.optJSONObject("observation")
          val state = obs?.optStringNonBlank("state") ?: "unchecked"
          val obsTitle = obs?.optStringNonBlank("title")
          result.add(
            ObjectiveResultItem.PullRequest(
              id = id,
              label = label,
              note = note,
              sourceMissionId = sourceMissionId,
              createdAt = createdAt,
              updatedAt = updatedAt,
              url = url,
              owner = owner,
              repo = repo,
              number = number,
              observationState = state,
              observationTitle = obsTitle,
              stale = obs?.optBoolean("stale") == true,
              checkedAt = obs?.optNullableLong("checkedAt"),
              observationError = obs?.optJSONObject("error")?.optStringNonBlank("code"),
              lastState = obs?.optJSONObject("lastSuccess")?.optStringNonBlank("state"),
              lastCheckedAt = obs?.optJSONObject("lastSuccess")?.optNullableLong("checkedAt"),
            ),
          )
        }
        "evidence" -> {
          val name = r.optStringNonBlank("name") ?: continue
          val mediaType = r.optStringNonBlank("mediaType") ?: "application/octet-stream"
          val bytes = r.optLong("bytes", 0L).coerceAtLeast(0L)
          val evidenceId = r.optStringNonBlank("evidenceId")
          val width = r.optInt("width", 0).takeIf { it > 0 }
          val height = r.optInt("height", 0).takeIf { it > 0 }
          val capturedAt = r.optNullableLong("capturedAt")
          result.add(
            ObjectiveResultItem.Evidence(
              id = id,
              label = label,
              note = note,
              sourceMissionId = sourceMissionId,
              createdAt = createdAt,
              updatedAt = updatedAt,
              name = name,
              mediaType = mediaType,
              bytes = bytes,
              evidenceId = evidenceId,
              width = width,
              height = height,
              capturedAt = capturedAt,
            ),
          )
        }
        "artifact" -> {
          val url = r.optStringNonBlank("url") ?: continue
          result.add(
            ObjectiveResultItem.Artifact(
              id = id,
              label = label,
              note = note,
              sourceMissionId = sourceMissionId,
              createdAt = createdAt,
              updatedAt = updatedAt,
              url = url,
            ),
          )
        }
      }
    }
    return result
  }

  private fun parseHandoff(obj: JSONObject?): ObjectiveHandoffItem? {
    if (obj == null) return null
    val at = obj.optLong("at", 0L)
    val byCommander = obj.opt("by") == "commander"
    return ObjectiveHandoffItem(
      byCommander = byCommander,
      by = obj.actor("by"),
      at = at,
    )
  }

  private fun parseLivePersonHolds(
    holds: JSONArray?,
    hasCriteriaProposals: Boolean,
    awaitingReview: Boolean,
    isDone: Boolean,
    followups: JSONArray?,
  ): Pair<List<String>, Map<String, String>> {
    if (holds == null || holds.length() == 0) return emptyList<String>() to emptyMap()
    var hasOpenFollowup = false
    if (followups != null) {
      for (i in 0 until followups.length()) {
        if (followups.optJSONObject(i)?.optString("state") == "open") {
          hasOpenFollowup = true
          break
        }
      }
    }
    val result = ArrayList<String>()
    val reasons = LinkedHashMap<String, String>()
    val seen = HashSet<String>()
    for (i in 0 until holds.length()) {
      val h = holds.optJSONObject(i) ?: continue
      if (!h.isNull("settled") && h.opt("settled") != null) continue
      val target = h.optStringNonBlank("target") ?: continue
      val stands = when (target) {
        "criteria" -> hasCriteriaProposals
        "review" -> awaitingReview && !isDone
        "followup" -> (awaitingReview || isDone) && hasOpenFollowup
        else -> false
      }
      if (stands && seen.add(target)) {
        result.add(target)
        h.optStringNonBlank("reason")?.let { reasons[target] = it }
      }
    }
    return result to reasons
  }

  private fun parseStringList(array: JSONArray?): List<String> {
    if (array == null || array.length() == 0) return emptyList()
    val result = ArrayList<String>(array.length())
    for (i in 0 until array.length()) {
      val value = (array.opt(i) as? String)?.trim()
      if (!value.isNullOrEmpty()) result.add(value)
    }
    return result
  }

  fun buildCreateRecordBody(
    commodoreId: String,
    theaterId: String,
    title: String,
    language: String,
  ): ByteArray {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    return JSONObject()
      .put("commodoreId", commodoreId)
      .put("theaterId", theaterId)
      .put("title", title)
      // The host needs a dormant agent session to plan or start, even when the user registers first.
      .put("session", JSONObject().put("harness", "claude-code"))
      .put("dormantBorn", true)
      .put("objectiveLanguage", normalizedLanguage)
      .toString()
      .toByteArray(Charsets.UTF_8)
  }

  fun parseCreatedRecordId(rawBody: ByteArray): String {
    val text = try {
      rawBody.decodeToString(throwOnInvalidSequence = true)
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    val root = try {
      JSONObject(text)
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    return root.optJSONObject("objectiveRecord")?.optStringNonBlank("id")
      ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
  }

  fun buildPatchBody(
    objectiveId: String,
    language: String,
    title: String? = null,
    note: String? = null,
    today: Boolean? = null,
    dueDate: DueDateChange? = null,
  ): ByteArray {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    val patch = JSONObject()
    if (title != null) patch.put("title", title)
    if (note != null) patch.put("note", note)
    if (today != null) patch.put("today", today)
    if (dueDate != null) patch.put("dueDate", dueDate.date ?: JSONObject.NULL)
    return JSONObject()
      .put("objectiveId", objectiveId)
      .put("patch", patch)
      .put("language", normalizedLanguage)
      .toString()
      .toByteArray(Charsets.UTF_8)
  }

  fun buildRefBody(objectiveId: String, language: String): ByteArray {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    return JSONObject()
      .put("objectiveId", objectiveId)
      .put("language", normalizedLanguage)
      .toString()
      .toByteArray(Charsets.UTF_8)
  }

  fun buildContextBody(objectiveId: String, context: String?, language: String): ByteArray {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    val obj = JSONObject()
      .put("objectiveId", objectiveId)
      .put("language", normalizedLanguage)
    val trimmed = context?.trim()
    if (!trimmed.isNullOrEmpty()) obj.put("context", trimmed)
    return obj.toString().toByteArray(Charsets.UTF_8)
  }

  private fun parseFollowupEvidence(array: JSONArray?): List<ObjectiveFollowupEvidence> = buildList {
    if (array == null) return@buildList
    for (index in 0 until array.length()) {
      val entry = array.optJSONObject(index) ?: continue
      val kind = entry.optStringNonBlank("kind") ?: continue
      val value = when (kind) {
        "command" -> entry.optStringNonBlank("text") ?: continue
        "file", "artifact" -> {
          val path = entry.optStringNonBlank("path") ?: continue
          if (path.startsWith('/') || path.startsWith('~') || '\\' in path ||
            path.getOrNull(1) == ':' || ".." in path.split('/')) continue
          path
        }
        else -> continue
      }
      val line = (entry.opt("line") as? Number)?.toInt()?.takeIf { kind == "file" && it > 0 }
      add(ObjectiveFollowupEvidence(kind, value, line, entry.optStringNonBlank("note")))
    }
  }

  private fun JSONObject.followupBody(id: String, rev: Int, state: String, title: String): ObjectiveFollowupCandidate {
    val visible = state != "discarded"
    return ObjectiveFollowupCandidate(
      id, rev, state, title,
      summary = optStringNonBlank("summary"),
      userImpact = if (visible) optStringNonBlank("userImpact") else null,
      brief = if (visible) optStringNonBlank("brief") else null,
      evidence = if (visible) parseFollowupEvidence(optJSONArray("evidence")) else emptyList(),
    )
  }

  private fun parseFollowups(arr: JSONArray?): List<ObjectiveFollowupCandidate> = buildList {
    if (arr == null) return@buildList
    for (i in 0 until arr.length()) {
      val item = arr.optJSONObject(i) ?: continue
      val id = item.optStringNonBlank("id") ?: continue
      val title = item.optStringNonBlank("title") ?: continue
      val state = item.optStringNonBlank("state") ?: continue
      if (state !in setOf("open", "selected", "discarded")) continue
      add(item.followupBody(id, item.optInt("rev", 1), state, title))
    }
  }

  private fun parseFollowupBatchItems(arr: JSONArray?): List<ObjectiveFollowupBatchItem> {
    if (arr == null) return emptyList()
    val out = ArrayList<ObjectiveFollowupBatchItem>()
    for (i in 0 until arr.length()) {
      val batch = arr.optJSONObject(i) ?: continue
      val batchId = batch.optStringNonBlank("id") ?: continue
      val items = batch.optJSONArray("items") ?: continue
      for (j in 0 until items.length()) {
        val entry = items.optJSONObject(j) ?: continue
        val candidateId = entry.optStringNonBlank("candidateId") ?: continue
        val title = entry.optStringNonBlank("title")
          ?: entry.optJSONObject("snapshot")?.optStringNonBlank("title")
          ?: candidateId
        val state = entry.optStringNonBlank("state") ?: "unknown"
        out.add(
          ObjectiveFollowupBatchItem(
            batchId = batchId,
            candidateId = candidateId,
            title = title,
            state = state,
            objectiveId = entry.optStringNonBlank("objectiveId"),
            error = entry.optStringNonBlank("error"),
            snapshot = entry.optJSONObject("snapshot")?.followupBody(candidateId, entry.optInt("rev", 1), state, title),
          ),
        )
      }
    }
    return out
  }

  fun buildCompleteBody(
    objectiveId: String,
    undone: Boolean?,
    language: String,
    batchId: String? = null,
    followups: List<Pair<String, Int>> = emptyList(),
  ): ByteArray {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    val obj = JSONObject()
      .put("objectiveId", objectiveId)
      .put("language", normalizedLanguage)
    if (undone != null) obj.put("undone", undone)
    if (followups.isNotEmpty()) {
      if (!batchId.isNullOrBlank()) obj.put("batchId", batchId)
      val arr = JSONArray()
      for ((id, rev) in followups) {
        arr.put(JSONObject().put("id", id).put("rev", rev))
      }
      obj.put("followups", arr)
    }
    return obj.toString().toByteArray(Charsets.UTF_8)
  }

  fun buildArchiveBody(objectiveId: String, language: String): ByteArray {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    return JSONObject()
      .put("objectiveId", objectiveId)
      .put("restorable", true)
      .put("language", normalizedLanguage)
      .toString()
      .toByteArray(Charsets.UTF_8)
  }

  fun buildProposalBody(objectiveId: String, proposalId: String, language: String): ByteArray {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    return JSONObject()
      .put("objectiveId", objectiveId)
      .put("proposalId", proposalId)
      .put("language", normalizedLanguage)
      .toString()
      .toByteArray(Charsets.UTF_8)
  }

  fun buildAnnotationBody(objectiveId: String, proposalId: String, annotation: String, language: String): ByteArray {
    require(annotation.length <= 300)
    return JSONObject()
      .put("objectiveId", objectiveId)
      .put("proposalId", proposalId)
      .put("language", if (language.equals("ko", ignoreCase = true)) "ko" else "en")
      .put("annotation", annotation.trim())
      .toString().encodeToByteArray()
  }

  fun buildPersonHoldReturnBody(objectiveId: String, target: String, language: String): ByteArray {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    return JSONObject()
      .put("objectiveId", objectiveId)
      .put("target", target)
      .put("language", normalizedLanguage)
      .toString()
      .toByteArray(Charsets.UTF_8)
  }

  fun buildFollowupAdoptBody(
    objectiveId: String,
    batchId: String,
    followups: List<Pair<String, Int>>,
    language: String,
  ): ByteArray {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    val arr = JSONArray()
    for ((id, rev) in followups) {
      arr.put(JSONObject().put("id", id).put("rev", rev))
    }
    return JSONObject()
      .put("objectiveId", objectiveId)
      .put("batchId", batchId)
      .put("followups", arr)
      .put("language", normalizedLanguage)
      .toString()
      .toByteArray(Charsets.UTF_8)
  }

  fun buildFollowupDiscardBody(objectiveId: String, candidateId: String, language: String): ByteArray {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    return JSONObject()
      .put("objectiveId", objectiveId)
      .put("candidateId", candidateId)
      .put("language", normalizedLanguage)
      .toString()
      .toByteArray(Charsets.UTF_8)
  }

  fun buildFollowupRetryBody(objectiveId: String, batchId: String, candidateId: String, language: String): ByteArray {
    val normalizedLanguage = if (language.equals("ko", ignoreCase = true)) "ko" else "en"
    return JSONObject()
      .put("objectiveId", objectiveId)
      .put("batchId", batchId)
      .put("candidateId", candidateId)
      .put("language", normalizedLanguage)
      .toString()
      .toByteArray(Charsets.UTF_8)
  }

  fun parseStartFailedRoles(rawBody: ByteArray): List<String> {
    val text = runCatching { rawBody.decodeToString(throwOnInvalidSequence = true) }.getOrNull() ?: return emptyList()
    val root = runCatching { JSONObject(text) }.getOrNull() ?: return emptyList()
    val failed = root.optJSONArray("failed") ?: return emptyList()
    val roles = ArrayList<String>(failed.length())
    for (i in 0 until failed.length()) {
      val role = failed.optJSONObject(i)?.optStringNonBlank("role")
      if (role != null) roles.add(role)
    }
    return roles
  }

  fun parseServerErrorCode(rawBody: ByteArray): String? {
    val text = runCatching { rawBody.decodeToString(throwOnInvalidSequence = true) }.getOrNull() ?: return null
    val root = runCatching { JSONObject(text) }.getOrNull() ?: return null
    return root.optStringNonBlank("error")
  }

  private fun JSONObject.optStringNonBlank(key: String): String? {
    if (!has(key) || isNull(key)) return null
    val raw = opt(key) as? String ?: return null
    return raw.trim().takeIf(String::isNotEmpty)
  }

  private fun JSONObject.optNullableLong(key: String): Long? {
    if (!has(key) || isNull(key)) return null
    val raw = opt(key)
    return when (raw) {
      is Number -> raw.toLong()
      else -> null
    }
  }
}

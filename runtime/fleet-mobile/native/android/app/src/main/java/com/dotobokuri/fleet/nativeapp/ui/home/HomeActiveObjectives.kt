package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.runtime.Immutable
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.objectives.VOYAGE_EXECUTION_MODE
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import org.json.JSONArray
import org.json.JSONObject

enum class HomeObjectiveTone(val rank: Int, val labelKo: String, val labelEn: String) {
  AWAITING(0, "확인 대기", "Needs attention"),
  RUNNING(1, "진행 중", "In progress"),
  IDLE(2, "대기", "Idle");

  fun label(isKorean: Boolean): String = if (isKorean) labelKo else labelEn
}

enum class HomeActiveObjectivesErrorReason {
  LOAD_FAILED,
  ROSTER_FAILED,
}

@Immutable
data class HomeObjectiveBoard(
  val id: String,
  val commodoreId: String,
  val commodoreName: String,
  val title: String,
  val memberRoles: Map<String, String> = emptyMap(),
  val executionMode: String? = null,
)

@Immutable
data class HomeActiveObjectiveItem(
  val id: String,
  val commodoreId: String,
  val commodoreName: String,
  val title: String,
  val tone: HomeObjectiveTone,
  val progressLabel: String?,
  val activityAt: Long,
  val memberRoles: Map<String, String> = emptyMap(),
  val waitingParticipant: String? = null,
  val needsReview: Boolean = false,
  val reviewKind: String? = null,
  val reviewReason: String? = null,
  val hasPersonHold: Boolean = false,
  val dueDate: String? = null,
  val flowOnly: Boolean = false,
  val executionMode: String? = null,
) {
  val waitsForPerson get() = tone == HomeObjectiveTone.AWAITING || needsReview || waitingParticipant != null
  internal val progress = progressLabel?.let { label ->
    val total = label.substringAfter('/', "").toIntOrNull()?.takeIf { it > 0 } ?: return@let null
    label.substringBefore('/').toDoubleOrNull()?.div(total)
  }

  fun withWaitingSessions(ids: Set<String>) = copy(
    waitingParticipant = if (id in ids) id else memberRoles.keys.filter { it in ids }.minOrNull(),
  )

  fun toBoard(): HomeObjectiveBoard = HomeObjectiveBoard(
    id = id,
    commodoreId = commodoreId,
    commodoreName = commodoreName,
    title = title,
    memberRoles = memberRoles,
    executionMode = executionMode,
  )
}

sealed interface HomeActiveObjectivesState {
  data object Unavailable : HomeActiveObjectivesState
  data object Loading : HomeActiveObjectivesState
  data class Ready(
    val items: List<HomeActiveObjectiveItem>,
    val hasPartialFailure: Boolean = false,
    val sessionsReady: Boolean = true,
    val remoteControlBoards: List<HomeObjectiveBoard> = items.map { it.toBoard() },
  ) : HomeActiveObjectivesState
  data class Error(val reason: HomeActiveObjectivesErrorReason) : HomeActiveObjectivesState
}

internal typealias ObjectiveStateFetcher = suspend (commodoreId: String, body: ByteArray) -> ConsoleJSONResponse

internal object HomeActiveObjectivesCodec {
  fun encodeRequest(commodoreId: String): ByteArray =
    JSONObject()
      .put("commodoreId", commodoreId)
      .put("language", "ko")
      .toString()
      .toByteArray(Charsets.UTF_8)

  data class DecodedObjectives(
    val active: List<HomeActiveObjectiveItem>,
    val remoteControlBoards: List<HomeObjectiveBoard>,
  )

  /**
   * Matches `mobile-home.tsx` `allActiveChips` + `clusters.ts` `objectiveSidebarRow` +
   * `commander-sort.ts` `isNotStartedRow`: excludes removed, archived, settled done, and
   * unstarted items except for due dates needed by Flow, while retaining objectives whose
   * commander session started even if the commodore is currently idle.
   */
  fun decode(
    body: ByteArray,
    commodoreId: String,
    commodoreName: String,
  ): List<HomeActiveObjectiveItem> = decodeAll(body, commodoreId, commodoreName).active

  /**
   * Decodes both active Home objectives and all non-removed, non-archived board metadata
   * (including unrecorded, unstarted, and completed objectives) for remote-control name resolution.
   */
  fun decodeAll(
    body: ByteArray,
    commodoreId: String,
    commodoreName: String,
  ): DecodedObjectives {
    val root = try {
      JSONObject(body.toString(Charsets.UTF_8))
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    val objectives = root.optJSONArray("objectives")
      ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)

    val out = ArrayList<HomeActiveObjectiveItem>(objectives.length())
    val boards = ArrayList<HomeObjectiveBoard>(objectives.length())
    for (i in 0 until objectives.length()) {
      val obj = objectives.optJSONObject(i) ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
      val id = obj.optString("id").trim()
      val title = obj.optString("title").trim()
      if (obj.isNull("id") || obj.isNull("title") || id.isEmpty() || title.isEmpty()) {
        throw FleetException(FleetErrorCode.INVALID_RESPONSE)
      }
      if (!obj.isNull("commodoreId") && obj.optString("commodoreId") != commodoreId) continue
      if (!obj.isNull("removed") || obj.optBoolean("archived", false)) continue

      val memberRoles = participantRoles(obj.optJSONArray("members"))
      val executionMode = (obj.opt("executionMode") as? String)?.trim()?.takeIf { it.isNotEmpty() }
      boards.add(
        HomeObjectiveBoard(
          id = id,
          commodoreId = commodoreId,
          commodoreName = commodoreName,
          title = title,
          memberRoles = memberRoles,
          executionMode = executionMode,
        ),
      )

      if (!obj.optBoolean("recorded", true)) continue

      val done = !obj.isNull("done")
      val awaitingReview = !done && obj.optBoolean("awaitingReview", false)
      val commander = obj.optJSONObject("commander")
      val commanderStarted = commander?.optBoolean("started", false) == true
      val commenced = obj.optBoolean("commenced", false)
      val planning = obj.optBoolean("planning", false)
      val criteriaHeld = hasPendingCriteria(obj)
      val (reviewKind, reviewReason, hasPersonHold) = resolvePendingReview(obj, awaitingReview, criteriaHeld, done)
      if (done && !hasPersonHold) continue
      val dueDate = (obj.opt("dueDate") as? String)?.takeIf { !done && it.isNotBlank() }
      // Unstarted objectives can be overdue on Flow, but do not belong in active chips.
      val flowOnly = !awaitingReview && !hasPersonHold && !commanderStarted && !commenced && !planning
      if (flowOnly && dueDate == null) continue

      val progressLabel = resolveProgressLabel(obj, executionMode)
      val awaitingHandoff = obj.optBoolean("awaitingHandoff", false)
      val stopped = !obj.isNull("stoppedAt")

      val tone = when {
        hasPersonHold || awaitingReview -> HomeObjectiveTone.AWAITING
        !stopped && ((commenced && !awaitingHandoff) || planning) -> HomeObjectiveTone.RUNNING
        else -> HomeObjectiveTone.IDLE
      }

      val activityAt = if (!obj.isNull("boardUpdatedAt")) {
        obj.optLong("boardUpdatedAt", 0L)
      } else {
        obj.optLong("createdAt", 0L)
      }

      out.add(
        HomeActiveObjectiveItem(
          id = id,
          commodoreId = commodoreId,
          commodoreName = commodoreName,
          title = title,
          tone = tone,
          progressLabel = progressLabel,
          activityAt = activityAt,
          memberRoles = memberRoles,
          needsReview = awaitingReview || hasPersonHold,
          reviewKind = reviewKind,
          reviewReason = reviewReason,
          hasPersonHold = hasPersonHold,
          dueDate = dueDate,
          flowOnly = flowOnly,
          executionMode = executionMode,
        ),
      )
    }
    return DecodedObjectives(active = sort(out), remoteControlBoards = boards)
  }

  fun sort(items: List<HomeActiveObjectiveItem>): List<HomeActiveObjectiveItem> =
    items.sortedWith(
      compareByDescending<HomeActiveObjectiveItem> { it.waitsForPerson }
        .thenByDescending { it.progress }
        .thenByDescending { it.activityAt },
    )

  private fun participantRoles(members: JSONArray?): Map<String, String> {
    if (members == null) return emptyMap()
    val entries = (0 until members.length()).mapNotNull { index ->
      val member = members.optJSONObject(index) ?: return@mapNotNull null
      val id = member.opt("id") as? String ?: return@mapNotNull null
      val role = member.opt("role") as? String ?: return@mapNotNull null
      if (id.isBlank() || role.isBlank()) null else id to role
    }
    return entries.groupBy { it.first }.mapNotNull { it.value.singleOrNull() }.toMap()
  }

  /** Mirrors `ObjectiveItem.progressLabel` on this lighter row. */
  private fun resolveProgressLabel(obj: JSONObject, executionMode: String?): String? {
    val voyage = executionMode == VOYAGE_EXECUTION_MODE
    val rows = obj.optJSONArray(if (voyage) "criteria" else "missions")?.takeIf { it.length() > 0 } ?: return null
    val finished = (0 until rows.length()).mapNotNull(rows::optJSONObject).count {
      if (voyage) it.optJSONObject("seal") != null && it.optJSONObject("returned") == null else it.optBoolean("done", false)
    }
    return "$finished/${rows.length()}"
  }

  private fun hasPendingCriteria(obj: JSONObject): Boolean {
    if ((obj.optJSONArray("criteriaProposals")?.length() ?: 0) == 0) return false
    val holds = obj.optJSONArray("personHolds") ?: return false
    for (i in 0 until holds.length()) {
      val hold = holds.optJSONObject(i) ?: continue
      if (hold.optString("target") == "criteria") return hold.isNull("settled")
    }
    return false
  }

  private fun resolvePendingReview(
    obj: JSONObject,
    awaitingReview: Boolean,
    criteriaHeld: Boolean,
    done: Boolean,
  ): Triple<String?, String?, Boolean> {
    if (!awaitingReview && !criteriaHeld && !done) return Triple(null, null, false)
    val holds = obj.optJSONArray("personHolds")
    val followups = obj.optJSONArray("followups")
    var hasOpenFollowup = false
    if (followups != null) {
      for (i in 0 until followups.length()) {
        if (followups.optJSONObject(i)?.optString("state") == "open") {
          hasOpenFollowup = true
          break
        }
      }
    }
    var bestKind: String? = null
    var bestReason: String? = null
    val priority = mapOf("followup" to 0, "review" to 1, "criteria" to 2)
    if (holds != null) {
      for (i in 0 until holds.length()) {
        val hold = holds.optJSONObject(i) ?: continue
        if (!hold.isNull("settled")) continue
        val target = hold.optString("target").trim()
        val stands = when (target) {
          "criteria" -> criteriaHeld
          "review" -> awaitingReview
          "followup" -> (awaitingReview || done) && hasOpenFollowup
          else -> false
        }
        if (!stands) continue
        val rank = priority[target] ?: continue
        val bestRank = priority[bestKind] ?: Int.MAX_VALUE
        if (rank < bestRank) {
          bestKind = target
          bestReason = hold.optString("reason").trim().takeIf { it.isNotEmpty() && !hold.isNull("reason") }
        }
      }
    }
    val hasPersonHold = bestKind != null
    if (bestKind == null) {
      bestKind = when {
        criteriaHeld -> "criteria"
        hasOpenFollowup -> "followup"
        else -> "review"
      }
    }
    return Triple(bestKind, bestReason, hasPersonHold)
  }
}

internal class HomeActiveObjectivesLoader(private val maxConcurrency: Int = 3) {
  private val current = MutableStateFlow<HomeActiveObjectivesState>(HomeActiveObjectivesState.Loading)
  val state: StateFlow<HomeActiveObjectivesState> = current.asStateFlow()
  private var activeJob: Job? = null

  // Each load owns its own structured children. Both the session and the
  // composition can cancel the job, even when a transport completes late.
  fun load(
    scope: CoroutineScope,
    session: ConsoleSessionHandle,
    commodores: List<CommodoreItem>,
    rosterLoading: Boolean,
    rosterError: String?,
    fetcher: ObjectiveStateFetcher? = null,
  ) {
    cancel()
    current.value = when {
      !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL -> HomeActiveObjectivesState.Unavailable
      rosterLoading -> HomeActiveObjectivesState.Loading
      rosterError != null -> HomeActiveObjectivesState.Error(HomeActiveObjectivesErrorReason.ROSTER_FAILED)
      commodores.isEmpty() -> HomeActiveObjectivesState.Ready(emptyList())
      else -> HomeActiveObjectivesState.Loading
    }
    if (rosterLoading || current.value != HomeActiveObjectivesState.Loading) return

    val job = scope.launch(Dispatchers.Default) {
      val rows = mutableListOf<HomeActiveObjectiveItem>()
      val boards = mutableListOf<HomeObjectiveBoard>()
      var failures = 0
      for (batch in commodores.distinctBy { it.id }.chunked(maxConcurrency.coerceAtLeast(1))) {
        ensureActive()
        if (!session.isValid) return@launch
        val results = coroutineScope {
          batch.map { owner -> async { fetch(session, owner, fetcher) } }.awaitAll()
        }
        for (result in results) {
          when (result) {
            is HomeActiveObjectivesState.Ready -> {
              rows.addAll(result.items)
              boards.addAll(result.remoteControlBoards)
            }
            HomeActiveObjectivesState.Unavailable -> {
              publish(session, result)
              return@launch
            }
            else -> failures++
          }
        }
      }
      val next = if (rows.isEmpty() && boards.isEmpty() && failures > 0) {
        HomeActiveObjectivesState.Error(HomeActiveObjectivesErrorReason.LOAD_FAILED)
      } else {
        HomeActiveObjectivesState.Ready(
          items = HomeActiveObjectivesCodec.sort(rows.distinctBy { it.id }),
          hasPartialFailure = failures > 0,
          remoteControlBoards = boards.distinctBy { it.commodoreId to it.id },
        )
      }
      publish(session, next)
    }
    activeJob = job
    val unregister = session.onInvalidate { job.cancel() }
    job.invokeOnCompletion { unregister() }
  }

  private fun CoroutineScope.publish(session: ConsoleSessionHandle, next: HomeActiveObjectivesState) {
    synchronized(this@HomeActiveObjectivesLoader) {
      if (isActive && session.isValid) current.value = next
    }
  }

  @Synchronized
  fun cancel() {
    activeJob?.cancel()
    activeJob = null
  }

  private suspend fun fetch(
    session: ConsoleSessionHandle,
    owner: CommodoreItem,
    fetcher: ObjectiveStateFetcher?,
  ): HomeActiveObjectivesState {
    return try {
      val body = HomeActiveObjectivesCodec.encodeRequest(owner.id)
      val response = fetcher?.invoke(owner.id, body) ?: session.post(ConsoleRoute.OBJECTIVES_STATE, body)
      when (response.status) {
        200 -> {
          val decoded = HomeActiveObjectivesCodec.decodeAll(response.body, owner.id, owner.name)
          for (board in decoded.remoteControlBoards) {
            session.objectiveReferenceModes.update(board.id, board.executionMode)
          }
          HomeActiveObjectivesState.Ready(
            items = decoded.active,
            remoteControlBoards = decoded.remoteControlBoards,
          )
        }
        403 -> HomeActiveObjectivesState.Unavailable
        else -> HomeActiveObjectivesState.Error(HomeActiveObjectivesErrorReason.LOAD_FAILED)
      }
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      if (e is FleetException && e.code == FleetErrorCode.ACCESS_DENIED) HomeActiveObjectivesState.Unavailable
      else HomeActiveObjectivesState.Error(HomeActiveObjectivesErrorReason.LOAD_FAILED)
    }
  }
}

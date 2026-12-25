package com.dotobokuri.fleet.nativeapp.admiral

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Dp
import androidx.compose.foundation.layout.Box
import com.dotobokuri.fleet.nativeapp.conversation.isValidObjectiveId
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.openui.*
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceAvatarCluster
import org.json.JSONObject

private val AdmiralNavigation.commodoreRows get() = store.state.details.rows("commodores")

private fun AdmiralNavigation.room(id: String): JSONObject? =
  store.state.details.rows("taskforces").firstOrNull { it.str("taskforceId") == id.removePrefix(TASKFORCE) }

/** The live name of a Commodore or `taskforce:<uuid>`, or blank when it is gone. */
internal fun AdmiralNavigation.crewName(id: String): String =
  if (id.startsWith(TASKFORCE)) room(id)?.str("name").orEmpty()
  else crew.firstOrNull { it.id == id }?.name?.ifBlank { null }
    ?: commodoreRows.firstOrNull { it.str("commodoreId") == id }?.let { it.str("alias").ifBlank { it.str("label") } }.orEmpty()

private fun AdmiralNavigation.roomMembers(id: String): List<String> =
  room(id)?.rows("members")?.map { it.str("commodoreId") }?.filter(String::isNotEmpty)?.ifEmpty { null }
    ?: store.state.delegations.values.firstOrNull { TASKFORCE + it.str("taskforceId") == id }?.ids("taskforceMemberIds").orEmpty()

/** A real Mongle for whoever gets the work; a TaskForce shows its members the way its room does. */
@Composable
internal fun CrewAvatar(nav: AdmiralNavigation, id: String, name: String, size: Dp) {
  Box(Modifier.clearAndSetSemantics { }) {
    if (id.startsWith(TASKFORCE)) {
      TaskForceAvatarCluster(nav.roomMembers(id), nav.looks, nav::crewName, size = size)
    } else {
      val live = nav.crew.firstOrNull { it.id == id }
      val phase = live?.runPhase ?: nav.commodoreRows.firstOrNull { it.str("commodoreId") == id }?.str("phase")
      MongleAvatarView(id, nav.looks, phase, live?.runStep, name.trim().take(1).uppercase().ifEmpty { "C" }, size)
    }
  }
}

private fun AdmiralNavigation.crewPreview(id: String, ko: Boolean): CommodoreLinkPreview? {
  val name = crewName(id)
  if (id.startsWith(TASKFORCE)) {
    val room = room(id) ?: return null
    val members = room.rows("members").map { it.str("label") }.filter(String::isNotBlank)
    val (badge, tone) = when {
      room.optInt("openAsks") > 0 -> ko.word("확인 대기", "Waiting") to OpenUiTone.WAIT
      room.optBoolean("chainPaused") -> ko.word("일시정지", "Paused") to OpenUiTone.WAIT
      room.optInt("judgingCount") > 0 -> ko.word("논의 중", "Discussing") to OpenUiTone.WARN
      else -> null to null
    }
    return CommodoreLinkPreview(id, name.ifBlank { ko.word("태스크포스", "TaskForce") },
      members.take(3).joinToString(" · ") + if (members.size > 3) " +${members.size - 3}" else "", badge, tone)
  }
  val live = crew.firstOrNull { it.id == id }
  val row = commodoreRows.firstOrNull { it.str("commodoreId") == id }
  if (live == null && row == null) return null
  val theaters = live?.theaters?.mapNotNull { it.label }?.ifEmpty { null } ?: row?.rows("theaters")?.map { it.str("label") }.orEmpty()
  val phase = live?.runPhase ?: row?.str("phase")
  val (badge, tone) = when {
    phase == "error" -> ko.word("오류", "Error") to OpenUiTone.BAD
    (row?.optInt("openAsks") ?: 0) > 0 -> ko.word("확인 대기", "Waiting") to OpenUiTone.WAIT
    phase == "turn" -> ko.word("작업 중", "Running") to OpenUiTone.WARN
    phase == "retrying" -> ko.word("재시도 중", "Retrying") to OpenUiTone.WARN
    else -> null to null
  }
  return CommodoreLinkPreview(id, name.ifBlank { ko.word("사령관", "Commodore") },
    theaters.filter(String::isNotBlank).distinct().take(2).joinToString(" · ").ifEmpty { null }, badge, tone)
}

/** Cards and links in Admiral's words: only live crew, rooms and objectives it can name will open. */
@Composable
internal fun admiralPorts(nav: AdmiralNavigation, ko: Boolean, actions: Boolean): OpenUiPorts {
  val store = nav.store
  return remember(nav, store.state, ko, actions) {
    fun id(raw: String) = raw.substringAfter(':')
    fun canOpen(raw: String) = when (OpenUiText.target(raw)) {
      OpenUiTarget.Commodore -> nav.crewPreview(id(raw), ko) != null
      OpenUiTarget.TaskForce -> nav.crewPreview(raw, ko) != null
      OpenUiTarget.Objective -> isValidObjectiveId(id(raw)) && store.state.objective(id(raw))?.owner?.isNotEmpty() == true
      else -> false
    }
    OpenUiPorts(
      imageLoader = store.session,
      draft = if (actions) store::appendDraft else null,
      send = if (actions) ({ store.send(it) }) else null,
      canOpen = ::canOpen,
      open = { raw ->
        if (canOpen(raw)) when (OpenUiText.target(raw)) {
          OpenUiTarget.Commodore -> nav.commodore(id(raw))
          OpenUiTarget.TaskForce -> nav.taskforce(id(raw))
          else -> store.state.objective(id(raw))?.let { nav.objective(it.owner, id(raw)) }
        }
      },
      resolveObjective = { target ->
        store.state.objective(target)?.let { found ->
          val total = found.row.optInt("missionsTotal")
          ObjectiveLinkPreview(
            title = found.row.str("title"),
            subtitle = listOf(nav.crewName(found.owner),
              if (total > 0) progressWords(found.row, ko) else "",
            ).filter(String::isNotBlank).joinToString(" · ").ifEmpty { null },
            badge = objectiveStatusLabel(if (found.row.optBoolean("archived")) "archived" else found.row.str("status"), ko),
            executionMode = found.row.str("executionMode").ifEmpty { null },
          )
        }
      },
      resolveCommodore = { nav.crewPreview(it, ko) },
      commodoreAvatar = { target, _, size -> CrewAvatar(nav, target, nav.crewName(target), size) },
    )
  }
}

/** For a Voyage the console counts sealed criteria in the same two numbers. */
private fun progressWords(row: org.json.JSONObject, ko: Boolean): String {
  val count = "${row.optInt("missionsDone")}/${row.optInt("missionsTotal")}"
  return if (row.str("executionMode") == com.dotobokuri.fleet.nativeapp.objectives.VOYAGE_EXECUTION_MODE) {
    ko.word("기준 $count", "$count criteria")
  } else {
    ko.word("임무 $count", "$count missions")
  }
}

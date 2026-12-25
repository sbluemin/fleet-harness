package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelGroup
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelRow
import org.json.JSONObject

data class ObjectiveLaunch(val model: String, val effort: String? = null)

private fun String.canonicalModelId() = trim().lowercase().replace("/", "--").removePrefix("claude-gateway--")

internal fun List<ProfileModelGroup>.launchRow(model: String?): ProfileModelRow? {
  val key = model?.canonicalModelId()?.takeUnless { it.isBlank() || it == "default" } ?: return null
  return asSequence().flatMap { it.rows }.firstOrNull {
    key == it.modelId.canonicalModelId() || key == it.id.canonicalModelId()
  }
}

private fun String.prettyModelName(): String = trim().removePrefix("claude-gateway--")
  .replace("/", "--").substringAfterLast("--").replace("[1m]", "", ignoreCase = true)
  .split('-', '_').filter { it.isNotBlank() }.joinToString(" ") { part ->
    val upper = part.uppercase()
    if (upper.startsWith("GPT") || upper.startsWith("GLM") || upper.startsWith("QWEN") ||
      (upper.length == 2 && upper[0] == 'O' && upper[1].isDigit())
    ) upper else part.replaceFirstChar { it.uppercase() }
  }

internal fun ObjectiveLaunch.description(ko: Boolean, groups: List<ProfileModelGroup>): String {
  val row = groups.launchRow(model)
  val name = row?.label ?: model.prettyModelName().takeUnless { it.isBlank() || it == "Default" }
    ?: if (ko) "기본 모델" else "Default model"
  val level = effort?.trim()?.takeUnless { it.isEmpty() || it.equals("auto", ignoreCase = true) }
  val intensity = if (level == null) {
    if (ko) "자동" else "Auto"
  } else {
    row?.chips?.firstOrNull { it.effort.equals(level, ignoreCase = true) }?.label ?: level.uppercase()
  }
  return "$name · $intensity"
}

data class ObjectiveNextLaunch(
  val selection: ObjectiveLaunch,
  val failed: String?,
  val cause: String?,
)

data class MemberFailure(
  val count: Int,
  val error: String?,
  val apiError: String?,
  val details: String,
)

private fun JSONObject.raw(name: String) = (opt(name) as? String)?.takeIf { it.isNotBlank() }

internal fun JSONObject.launchSelection(): ObjectiveLaunch? =
  raw("model")?.let { ObjectiveLaunch(it, raw("effort")) }

internal fun JSONObject.nextLaunch(): ObjectiveNextLaunch? {
  val next = optJSONObject("next") ?: return null
  val choice = next.launchSelection() ?: return null
  val cause = next.optJSONObject("cause")?.let {
    val meta = listOfNotNull(
      it.raw("errorClass"), it.raw("name"), it.raw("code"),
      (it.opt("exitCode") as? Number)?.let { code -> "exit $code" }, it.raw("signal"),
    ).joinToString(" · ")
    listOfNotNull(it.raw("message"), meta.takeIf(String::isNotBlank)).joinToString("\n")
  }
  return ObjectiveNextLaunch(choice, next.raw("failed"), cause?.takeIf(String::isNotBlank))
}

internal fun JSONObject.memberFailure(): MemberFailure? {
  val failure = optJSONObject("failure") ?: return null
  val notification = failure.optJSONObject("notificationFailure")
  return MemberFailure(
    failure.optInt("consecutiveFailures", 1).coerceAtLeast(1),
    failure.raw("error"),
    failure.raw("api_error"),
    listOfNotNull(
      failure.raw("error"), failure.raw("error_details"), failure.raw("last_assistant_message"),
      notification?.raw("code"), notification?.raw("message"),
    ).joinToString("\n"),
  )
}

/** What is wrong with a member, in words that never read as a request for the person. */
internal fun ObjectiveMemberItem.trouble(korean: Boolean): String? = when {
  failed || failure != null -> if (korean) "실패" else "Failed"
  next?.failed != null -> switchFailed(korean)
  noReportTool -> if (korean) "보고 불가" else "Can't report"
  else -> null
}

private fun switchFailed(korean: Boolean) = if (korean) "전환 실패" else "Switch failed"

internal fun ObjectiveItem.commanderTrouble(korean: Boolean): String? = when {
  commanderFailed -> if (korean) "실패" else "Failed"
  commanderNext?.failed != null -> switchFailed(korean)
  else -> null
}

internal fun ObjectiveItem.rosterTrouble(korean: Boolean): String? =
  commanderTrouble(korean) ?: members.firstNotNullOfOrNull { it.trouble(korean) }

internal val ObjectiveItem.hasRosterWarning: Boolean get() =
  commanderFailed || commanderNext?.failed != null || members.any { it.failed || it.noReportTool || it.next?.failed != null }

internal enum class RosterActivity { CLOSED, WORKING, AWAITING, IDLE, DORMANT, ARCHIVED }

internal fun AgentSessionSnapshot?.rosterActivity(archived: Boolean = false): RosterActivity = when {
  archived || this?.status == "archived" -> RosterActivity.ARCHIVED
  this == null -> RosterActivity.CLOSED
  !live -> RosterActivity.DORMANT
  attentionPending -> RosterActivity.AWAITING
  busy -> RosterActivity.WORKING
  else -> RosterActivity.IDLE
}

internal const val MAX_MEMBER_ROLE = 40
internal const val MAX_MEMBER_BRIEF = 300
internal const val MAX_OBJECTIVE_MEMBERS = 40

/** A launch-only patch stays separate from role edits so the server can reserve a switch after a turn. */
internal sealed class RosterChange(val route: ConsoleRoute, val memberId: String?) {
  class Add(val role: String, val brief: String, val launch: ObjectiveLaunch? = null) :
    RosterChange(ConsoleRoute.MEMBER_ADD, null)
  class Edit(val original: ObjectiveMemberItem, val role: String, val brief: String) :
    RosterChange(ConsoleRoute.MEMBER_PATCH, original.id)
  class Remove(id: String) : RosterChange(ConsoleRoute.MEMBER_REMOVE, id)
  class SwitchModel(id: String?, val launch: ObjectiveLaunch?) :
    RosterChange(if (id == null) ConsoleRoute.OBJECTIVE_PATCH else ConsoleRoute.MEMBER_PATCH, id)
  class CancelNext(id: String?) :
    RosterChange(if (id == null) ConsoleRoute.COMMANDER_NEXT_CANCEL else ConsoleRoute.MEMBER_NEXT_CANCEL, id)

  fun body(objectiveId: String, language: String): ByteArray {
    val request = JSONObject().put("objectiveId", objectiveId).put("language", language)
    if (memberId != null) request.put("memberId", memberId)
    when (this) {
      is Add -> {
        val member = fields(role, brief)
        launch?.let { member.put("launch", it.json(member = true)) }
        request.put("member", member)
      }
      is Edit -> request.put("patch", fields(role, brief, original))
      is SwitchModel -> {
        require(memberId != null || launch != null)
        request.put("patch", JSONObject().put("launch", launch?.json(memberId != null) ?: JSONObject.NULL))
      }
      is Remove, is CancelNext -> Unit
    }
    return request.toString().encodeToByteArray()
  }

  private fun fields(role: String, brief: String, original: ObjectiveMemberItem? = null): JSONObject {
    val name = role.trim()
    val text = brief.trim().replace(Regex("\\s*[\\r\\n]+\\s*"), " ")
    require(name.length in 1..MAX_MEMBER_ROLE && text.length <= MAX_MEMBER_BRIEF)
    return JSONObject().apply {
      if (name != original?.role) put("role", name)
      if (text != original?.brief.orEmpty()) put("brief", text.ifEmpty { JSONObject.NULL })
    }
  }

  private fun ObjectiveLaunch.json(member: Boolean): JSONObject = JSONObject().apply {
    require(model.isNotBlank())
    if (member) put("mode", "model")
    put("model", model)
    if (!effort.isNullOrBlank()) put("effort", effort)
  }
}

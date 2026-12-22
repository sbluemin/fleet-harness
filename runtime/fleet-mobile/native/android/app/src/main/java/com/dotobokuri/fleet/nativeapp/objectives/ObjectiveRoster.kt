package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import org.json.JSONObject

data class ObjectiveLaunch(val model: String, val effort: String? = null)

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

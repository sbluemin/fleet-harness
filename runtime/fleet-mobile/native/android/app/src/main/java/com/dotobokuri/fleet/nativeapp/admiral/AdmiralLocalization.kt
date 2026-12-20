package com.dotobokuri.fleet.nativeapp.admiral

import org.json.JSONObject

private val RAW_CODE_PATTERN = Regex("^[a-z0-9]+([_-][a-z0-9]+)+$")

internal fun delegationStatusLabel(status: String, ko: Boolean): String? = when (status.trim().lowercase()) {
  "queued" -> ko.word("대기", "Queued")
  "working" -> ko.word("진행 중", "In progress")
  "waiting_input" -> ko.word("확인 대기", "Needs input")
  "completed" -> ko.word("완료", "Completed")
  "failed" -> ko.word("실패", "Failed")
  "cancelled", "canceled" -> ko.word("취소됨", "Cancelled")
  "excluded" -> ko.word("범위 제외", "Excluded")
  else -> null
}

internal fun objectiveStatusLabel(status: String, ko: Boolean): String? = when (status.trim().lowercase()) {
  "open" -> ko.word("진행 중", "Open")
  "done" -> ko.word("완료", "Done")
  "archived" -> ko.word("보관됨", "Archived")
  else -> null
}

internal fun admiralStatusLabel(status: String, ko: Boolean): String? =
  delegationStatusLabel(status, ko)
    ?: objectiveStatusLabel(status, ko)
    ?: when (status.trim().lowercase()) {
      "active" -> ko.word("진행 중", "Active")
      "attention" -> ko.word("확인 필요", "Needs attention")
      "closed" -> ko.word("닫힘", "Closed")
      "idle" -> ko.word("대기 중", "Ready")
      "turn" -> ko.word("처리 중", "Working")
      "retrying" -> ko.word("다시 시도 중", "Retrying")
      "error" -> ko.word("오류", "Error")
      "off" -> ko.word("꺼짐", "Off")
      else -> null
    }

internal fun localizeKnownCode(raw: String, ko: Boolean): String? {
  val code = raw.trim().lowercase()
  if (code.isEmpty()) return null
  return when (code) {
    "authentication-required", "authentication_required", "unauthorized", "agent_signed_out" ->
      ko.word("로그인이 필요해요. 콘솔에서 에이전트 로그인 상태를 확인해 주세요.", "Sign-in required. Check agent authentication in Console.")
    "agent_cli_unavailable" ->
      ko.word("선택한 모델의 에이전트 CLI를 쓸 수 없어요.", "The agent CLI for the selected model is unavailable.")
    "admiral_turn_error" ->
      ko.word("제독이 응답하는 중 오류가 발생했어요.", "Admiral ran into an error while responding.")
    "admiral_disabled" ->
      ko.word("제독 기능이 꺼져 있어요.", "Admiral is turned off.")
    "admiral_failed", "request_failed", "failed" ->
      ko.word("요청을 처리하지 못했어요.", "Couldn’t complete the request.")
    "ask_withdrawn", "ask_already_answered", "unknown_ask", "unknown_delegation" ->
      ko.word("이미 답했거나 철회된 질문이에요.", "That question was answered or withdrawn.")
    "invalid_answers" ->
      ko.word("각 질문에 답했는지 확인해 주세요.", "Check your answers to each question.")
    "invalid_request", "invalid_arguments" ->
      ko.word("요청이 올바르지 않아요.", "The request was not valid.")
    "attachment_changed" ->
      ko.word("첨부한 이미지가 바뀌었어요. 확인 후 다시 보내 주세요.", "Attachments changed. Review them and send again.")
    "attachment_not_found", "unknown_attachment", "attachment_not_available" ->
      ko.word("이미지가 만료됐어요. 다시 첨부해 주세요.", "Image expired. Attach it again.")
    "attachment_too_large" ->
      ko.word("이미지가 너무 커요.", "The image is too large.")
    "attachment_unsupported" ->
      ko.word("지원하지 않는 이미지 형식이에요.", "This image format is not supported.")
    "too_many_attachments" ->
      ko.word("첨부 이미지가 너무 많아요.", "Too many images were attached.")
    "unavailable" ->
      ko.word("지금은 열 수 없어요.", "This destination is unavailable.")
    "commodore_unavailable" ->
      ko.word("사령관에 연결할 수 없어요.", "Commodore is unavailable.")
    "taskforce_unavailable" ->
      ko.word("태스크포스에 연결할 수 없어요.", "TaskForce is unavailable.")
    "taskforce_chain_paused" ->
      ko.word("태스크포스 자동 연쇄가 일시 중지됐어요.", "TaskForce auto-chain is paused.")
    "taskforce_delivery_failed" ->
      ko.word("태스크포스에 메시지를 전달하지 못했어요.", "Couldn't deliver the message to the TaskForce.")
    "objective_unavailable", "unknown_objective", "unknown_objectiverecord", "objective_removed" ->
      ko.word("목표를 찾을 수 없어요.", "Objective is unavailable.")
    "objective_archived" ->
      ko.word("보관된 목표예요.", "This objective is archived.")
    "objective_busy" ->
      ko.word("지휘관이 작업 중이에요. 턴이 끝난 뒤 다시 시도해 주세요.", "The Commander is working. Try again after the turn ends.")
    "objective_working" ->
      ko.word("작업 중인 세션이 있어요. 보드에서 결과를 확인해 주세요.", "A session is working. Check its results on the board.")
    "objective_done" ->
      ko.word("이미 완료된 목표예요.", "This objective is already complete.")
    "commodore_turn_failed" ->
      ko.word("사령관 응답 중 오류가 발생했어요.", "The Commodore hit an error while responding.")
    "commodore_undelivered" ->
      ko.word("사령관에게 요청을 전달하지 못했어요.", "Couldn't deliver the request to the Commodore.")
    "budget_exceeded" ->
      ko.word("예산 한도를 초과했어요.", "Budget limit exceeded.")
    "rate_limited", "too_many_requests" ->
      ko.word("요청이 너무 많아요. 잠시 후 다시 시도해 주세요.", "Too many requests. Try again shortly.")
    "timeout", "timed_out" ->
      ko.word("응답 시간이 초과되었어요.", "The request timed out.")
    "permission_required", "forbidden" ->
      ko.word("이 작업에는 권한이 필요해요.", "Permission is required for this action.")
    "cancelled", "canceled" ->
      ko.word("요청이 취소되었어요.", "The request was cancelled.")
    "task_attention" ->
      ko.word("확인이 필요한 작업이 있어요.", "A task needs your attention.")
    "admiral_turn" ->
      ko.word("제독이 처리 중이에요.", "Admiral is working.")
    "task_in_progress" ->
      ko.word("위임된 작업이 진행 중이에요.", "Delegated work is in progress.")
    "response_ready" ->
      ko.word("제독의 보고가 도착했어요.", "Admiral's report is ready.")
    else -> null
  }
}

/**
 * Localizes error/detail text from Admiral APIs, transcript results, or tool errors.
 * Known raw codes are mapped to Korean/English copy; unknown raw snake/kebab tokens fall back safely;
 * human-readable prose is preserved.
 */
internal fun localizeAdmiralError(raw: String, ko: Boolean): String {
  val trimmed = raw.trim()
  if (trimmed.isEmpty()) return ko.word("요청을 처리하지 못했어요.", "Couldn’t complete the request.")
  localizeKnownCode(trimmed, ko)?.let { return it }
  val low = trimmed.lowercase()
  if ("authentication-required" in low || "agent_signed_out" in low || "not logged in" in low) {
    return ko.word("로그인이 필요해요. 콘솔에서 에이전트 로그인 상태를 확인해 주세요.", "Sign-in required. Check agent authentication in Console.")
  }
  if ("admiral_turn_error" in low) {
    return ko.word("제독이 응답하는 중 오류가 발생했어요.", "Admiral ran into an error while responding.")
  }
  if (RAW_CODE_PATTERN.matches(trimmed)) {
    return ko.word("요청을 처리하지 못했어요.", "Couldn’t complete the request.")
  }
  return trimmed
}

/**
 * Localizes a summary, reason, or inline label if it is a known raw status or error code,
 * otherwise preserves the original text.
 */
internal fun localizeAdmiralText(raw: String, ko: Boolean): String {
  val trimmed = raw.trim()
  if (trimmed.isEmpty()) return ""
  localizeKnownCode(trimmed, ko)?.let { return it }
  admiralStatusLabel(trimmed, ko)?.let { return it }
  return raw
}

internal fun localizeActivityTitle(event: JSONObject, ko: Boolean): String {
  val title = event.str("title")
  val alias = event.str("commodoreAlias")
  val objectiveTitle = event.str("objectiveTitle")
  val suffix = title.substringAfterLast(" · ", "")
  val status = event.str("status").ifBlank { suffix }
  val statusLabel = admiralStatusLabel(status, ko) ?: localizeKnownCode(suffix, ko)

  if (statusLabel != null && suffix.isNotEmpty() && suffix.equals(status, ignoreCase = true)) {
    val name = title.substringBeforeLast(" · ", alias.ifBlank { objectiveTitle })
    return if (name.isBlank()) statusLabel else "$name · $statusLabel"
  }
  if (suffix.isNotEmpty()) {
    val localizedSuffix = admiralStatusLabel(suffix, ko) ?: localizeKnownCode(suffix, ko)
    if (localizedSuffix != null) {
      val prefix = title.substringBeforeLast(" · ", "")
      return if (prefix.isBlank()) localizedSuffix else "$prefix · $localizedSuffix"
    }
  }
  return when (event.str("kind")) {
    "turn_started" -> ko.word("제독이 처리를 시작했어요", "Admiral started processing")
    "turn_completed" -> ko.word("제독의 응답이 도착했어요", "Admiral response ready")
    "turn_error" -> ko.word("제독이 응답하지 못했어요", "Admiral response failed")
    "delegation_created" -> if (alias.isBlank()) localizeAdmiralText(title, ko) else ko.word("$alias · 위임 시작", "Delegated to $alias")
    "delegation_updated", "delegation_completed", "delegation_attention", "commodore_ask" ->
      if (alias.isNotBlank() && statusLabel != null) "$alias · $statusLabel" else localizeAdmiralText(title, ko)
    "objective_update" -> {
      val name = objectiveTitle.ifBlank { title.substringBeforeLast(" · ", title) }
      when {
        statusLabel != null && name.isNotBlank() -> "$name · $statusLabel"
        name.isNotBlank() -> localizeAdmiralText(name, ko)
        else -> ko.word("목표가 업데이트되었어요", "Objective updated")
      }
    }
    "commodore_reply" -> if (alias.isNotBlank()) ko.word("$alias · 새 응답", "$alias · New reply") else localizeAdmiralText(title, ko)
    else -> localizeAdmiralText(title, ko)
  }
}

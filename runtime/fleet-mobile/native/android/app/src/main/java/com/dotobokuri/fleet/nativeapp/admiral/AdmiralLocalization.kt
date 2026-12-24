package com.dotobokuri.fleet.nativeapp.admiral

internal const val ALREADY_RETRIED = "already_retried"

private val RAW_CODE_PATTERN = Regex("^[a-z0-9]+([_-][a-z0-9]+)+$")
private val GOAL_HEADING_ONLY = Regex("""^(?:#{1,6}\s*)?(?:goal|목표)\s*:?\s*$""", RegexOption.IGNORE_CASE)
private val GOAL_HEADING_INLINE = Regex("""^(?:#{1,6}\s*)?(?:goal|목표)\s*:\s*(.+)$""", RegexOption.IGNORE_CASE)
private val DELEGATION_FIELD_KEYS = listOf("goal", "context", "personWords", "constraints")

internal fun delegationFieldTitle(key: String, ko: Boolean): String = when (key) {
  "goal" -> ko.word("목표", "Goal")
  "context" -> ko.word("배경", "Context")
  "personWords" -> ko.word("사람 원문", "Person's words")
  "constraints" -> ko.word("제약", "Constraints")
  else -> key
}

/**
 * Extracts non-empty structured delegation sections in web order (`goal`, `context`, `personWords`, `constraints`).
 * Malformed or non-string field values are ignored safely so callers fall back to `request`.
 */
internal fun delegationFieldSections(fields: org.json.JSONObject?, ko: Boolean): List<Pair<String, String>> {
  if (fields == null) return emptyList()
  return DELEGATION_FIELD_KEYS.mapNotNull { key ->
    val value = fields.str(key).trim()
    if (value.isEmpty()) null else delegationFieldTitle(key, ko) to value
  }
}

/**
 * Mirrors `delegationHeadline` from `fleet-protocol`: extracts the first body line of the task
 * without surfacing a `Goal` or `목표` heading.
 */
internal fun delegationHeadline(request: String, fields: org.json.JSONObject? = null): String {
  val fromFields = fields?.str("goal")?.trim()
    ?.split(Regex("""\r?\n"""), limit = 2)
    ?.firstOrNull()
    ?.trim()
  if (!fromFields.isNullOrEmpty()) return fromFields
  val lines = request.split(Regex("""\r?\n""")).map { it.trim() }.filter { it.isNotEmpty() }
  if (lines.isEmpty()) return ""
  val first = lines[0]
  val inline = GOAL_HEADING_INLINE.matchEntire(first)?.groupValues?.getOrNull(1)?.trim()
  if (!inline.isNullOrEmpty()) return inline
  if (GOAL_HEADING_ONLY.matches(first)) return lines.getOrNull(1).orEmpty()
  return first
}

internal fun delegationStatusLabel(status: String, ko: Boolean): String? = when (status.trim().lowercase()) {
  "queued" -> ko.word("대기", "Queued")
  "working" -> ko.word("진행 중", "In progress")
  "waiting_input" -> ko.word("확인 대기", "Needs input")
  "completed" -> ko.word("완료", "Completed")
  "failed" -> ko.word("실패", "Failed")
  "cancelled", "canceled" -> ko.word("취소됨", "Cancelled")
  "recovered" -> ko.word("재시도 성공", "Retry succeeded")
  "superseded" -> ko.word("대체됨", "Superseded")
  "excluded" -> ko.word("범위에서 제외", "Excluded from scope")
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
  if (code.startsWith(ALREADY_RETRIED)) {
    val next = code.removePrefix(ALREADY_RETRIED).removePrefix(":")
    return ko.word("이미 다시 맡긴 위임이에요.", "This delegation was already retried.") +
      if (next.isEmpty()) "" else ko.word(" (새 위임: $next)", " (new: $next)")
  }
  return when (code) {
    "approval_limit" -> ko.word("승인 대기가 20건에 찼어요. 먼저 승인하거나 거절해 주세요.",
      "Pending approvals reached the limit of 20. Approve or reject an existing one first.")
    "unknown_operation" -> ko.word("멘션한 작전을 찾을 수 없어요. 멘션을 지우고 다시 보내 주세요.",
      "The mentioned operation is no longer available. Remove it and send again.")
    "unknown_approval" -> ko.word("이미 처리된 승인 요청이에요.", "This approval request was already handled.")
    "approval_target_missing" -> ko.word("대상이 사라져 위임을 보내지 못했어요. 카드를 확인해 주세요.",
      "One of the targets is no longer available, so nothing was sent.")
    "approval_failed" -> ko.word("승인 요청을 처리하지 못했어요.", "Could not process the approval request.")
    "operation_not_held" -> ko.word("이미 멈춤이 풀렸거나 보낼 다음 진이 없어요.", "This operation is no longer paused.")
    "advance_failed" -> ko.word("다음 진을 보내지 못했어요.", "Could not send the next wave.")
    "recall_failed" -> ko.word("작전을 거둬들이지 못했어요.", "Could not recall the operation.")
    "admiral_stopping" -> ko.word("현재 턴을 중지하는 중이에요. 잠시 후 다시 시도해 주세요.",
      "Admiral is stopping the current turn. Try again in a moment.")
    "attachment_budget_exceeded" -> ko.word("첨부 용량 한도를 넘었어요.", "Attachment size limit exceeded.")
    "monitoring_read_only" -> ko.word("읽기 전용 연결에서는 이 동작을 실행할 수 없어요.",
      "This action is unavailable in read-only mode.")
    "plan_changed" -> ko.word("방금 편성이 바뀌었어요. 바뀐 함대를 확인한 뒤 다시 개시해 주세요.",
      "The fleet just changed. Review the updated ships, then launch again.")
    "proposal_expired" -> ko.word("지난 제안이에요. 최신 제안을 확인하거나 직접 말씀해 주세요.",
      "That proposal is no longer active. Check the latest options or type a reply.")
    "plan_empty" -> ko.word("떠날 배가 한 척도 없어요. 먼저 사령관을 편성해 주세요.",
      "There are no ships assigned yet. Add at least one Commodore before launching.")
    "nothing_to_undo" -> ko.word("되돌릴 수 있는 변경이 없어요.", "There are no changes to undo.")
    "unknown_plan" -> ko.word("이미 개시했거나 취소한 입안이에요.", "This plan has already been launched or cancelled.")
    "unknown_ship", "ship_set_aside" -> ko.word("편성에서 변경된 배예요. 최신 편성을 확인해 주세요.",
      "That ship is no longer in the active lineup. Check the latest fleet.")
    "unknown_move" -> ko.word("이미 되돌렸거나 없는 일지 항목이에요.", "That log entry is no longer available.")
    "plan_text_too_long" -> ko.word("입력 내용이 너무 길어요. 조금 줄여서 다시 시도해 주세요.",
      "The text is too long. Shorten it and try again.")
    "taskforce_empty" -> ko.word("구성원이 없는 태스크포스에는 맡길 수 없어요.", "Cannot assign to an empty TaskForce.")
    "unknown_commodore", "unknown_taskforce" -> ko.word("대상을 찾을 수 없어요. 최신 함대 목록을 확인해 주세요.",
      "Target is unavailable. Check the latest fleet roster.")
    "delegation_cancelled" -> ko.word("앞 진 위임이 취소됨", "Previous wave was cancelled")
    CHROME_DISCONNECTED -> ko.word("플릿 크롬 연결이 끊겼어요. 다시 연결하면 이어서 작업할 수 있어요.",
      "Fleet Chrome disconnected. Reconnect it to keep working.")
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
    "admiral_delivery_paused" ->
      ko.word(
        "제독이 꺼져 있어 보내지 못한 위임이에요. 다시 보내려면 제독에게 말해 주세요.",
        "This request was not sent because Admiral was off. Ask Admiral to send it again.",
      )
    "admiral_wave_paused" ->
      ko.word(
        "제독이 꺼져 있어 멈춰 두었어요. 준비되면 다음 진을 보내세요.",
        "Admiral was off. Send the next wave when you’re ready.",
      )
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
      ko.word("확인이 필요한 작전이 있어요.", "An operation needs your attention.")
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

/** Localizes planning-specific errors so unavailable target codes share the roster message. */
internal fun localizePlanError(raw: String, ko: Boolean): String = when (raw.trim().lowercase()) {
  "unknown_commodore", "commodore_unavailable", "unknown_taskforce", "taskforce_unavailable" ->
    ko.word("대상을 찾을 수 없어요. 최신 함대 목록을 확인해 주세요.", "Target is unavailable. Check the latest fleet roster.")
  else -> localizeAdmiralError(raw, ko)
}

/** One known cause keeps its own words; anything else falls back to what the person was trying to do. */
internal fun operationErrorCode(code: String, fallback: String): String = when (code) {
  "unknown_commodore", "commodore_unavailable", "unknown_taskforce", "taskforce_unavailable" ->
    if (fallback == "approval_failed") "approval_target_missing" else fallback
  "approval_limit", "unknown_approval", "operation_not_held", "admiral_stopping", "monitoring_read_only" -> code
  else -> fallback
}

/** "방금 전", "3분 전" — the same steps as the Console activity panel. */
internal fun relativeTime(at: Long, now: Long, ko: Boolean): String {
  val seconds = ((now - at) / 1000).coerceAtLeast(0)
  return when {
    at <= 0L -> ""
    seconds < 45 -> ko.word("방금 전", "Just now")
    seconds < 3600 -> (seconds / 60).coerceAtLeast(1).let { ko.word("${it}분 전", "${it}m ago") }
    seconds < 86_400 -> ko.word("${seconds / 3600}시간 전", "${seconds / 3600}h ago")
    else -> ko.word("${seconds / 86_400}일 전", "${seconds / 86_400}d ago")
  }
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

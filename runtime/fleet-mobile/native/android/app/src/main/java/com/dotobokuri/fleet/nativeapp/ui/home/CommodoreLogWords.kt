package com.dotobokuri.fleet.nativeapp.ui.home

import java.util.Locale

/**
 * The words the web log used for transcript codes (6272638ac `features/commodore/client/i18n`, keys
 * `commodore.reason.*`, `commodore.action.*`, `commodore.readAction.*`, `commodore.errorCode.*`,
 * `commodore.log.session.*`) and its conversions (`reasonWord`, `actionWord`, `readActionWord`,
 * `failureWord` in `commodore-chat.ts`), so the native log never shows an internal identifier where the
 * web showed a word. Tables are Korean to English pairs copied verbatim.
 */
internal object CommodoreLogWords {
  // `BOARD_TOOL_NAMES` / `COMMODORES_TOOL_NAMES` in fleet-protocol `commodore/shared/tool-names.ts`.
  private val COMMODORES_TOOLS = setOf("commodores", "console_commodores")
  private val BOARD_TOOLS = setOf(
    "objective_view", "objective_manage", "objective_run", "objective_review", "objective_consult",
    "objective", "objectives", "console_objectives", "console_objectives_detail",
  ) + COMMODORES_TOOLS
  private val REASON = Regex("^([a-z][a-z-]*)(?::(\\d+))?$")
  private val CODE = Regex("^[a-z][a-z0-9_]*$")

  private fun word(key: String, korean: Boolean): String? = WORDS[key]?.let { if (korean) it.first else it.second }

  /** Tool names arrive bare or as `mcp__<server>__<tool>`; the legacy `console_*` names read as their current ones. */
  fun toolName(name: String): String {
    val bare = name.substringAfterLast("__")
    return when (bare) {
      "console_commodores" -> "commodores"
      "console_memory", "console_conversation", "console_description", "console_ask", "console_routines", "console_taskforce" ->
        bare.removePrefix("console_")
      else -> bare
    }
  }

  fun isBoardTool(name: String): Boolean = toolName(name) in BOARD_TOOLS || name.substringAfterLast("__") in BOARD_TOOLS
  fun isCommodoresTool(name: String): Boolean = toolName(name) in COMMODORES_TOOLS

  /** A readable tool label: board and commodore tools by their role, other tools by their own name. */
  fun toolLabel(name: String, korean: Boolean): String = when {
    isCommodoresTool(name) -> if (korean) "사령관" else "Commodores"
    isBoardTool(name) -> if (korean) "보드" else "Board"
    else -> when (toolName(name)) {
      "memory" -> if (korean) "기억" else "Memory"
      "routines" -> if (korean) "루틴" else "Routines"
      "description" -> if (korean) "설명" else "Description"
      "ask" -> if (korean) "질문" else "Ask"
      "conversation" -> if (korean) "대화" else "Conversation"
      "taskforce" -> if (korean) "태스크포스" else "Task force"
      else -> toolName(name)
    }
  }

  /** `reasonWord`: a `code` or `code:N` token; an unknown token (a sentence) shows as it is. */
  fun reason(reason: String, korean: Boolean): String {
    val match = REASON.matchEntire(reason) ?: return reason
    val text = word("reason.${match.groupValues[1]}", korean) ?: return reason
    return text.replace("{n}", match.groupValues[2]).trim()
  }

  /** `actionWord`: an action without its own word still reads as a general board action. */
  fun action(action: String, korean: Boolean): String = word("action.$action", korean) ?: word("action.unknown", korean)!!

  /** `readActionWord`: board tools record their read action as the summary; other summaries stay as they are. */
  fun readAction(name: String, summary: String?, korean: Boolean): String? {
    val text = summary ?: return null
    return if (isBoardTool(name)) word("readAction.$text", korean) ?: text else text
  }

  /** `errorWord`. */
  fun error(code: String, korean: Boolean): String = word("errorCode.$code", korean) ?: word("errorCode.failed", korean)!!

  /** `failureWord`: a known code reads as its word; otherwise the redacted one-line detail, else a plain "error". */
  fun failure(code: String?, detail: String?, korean: Boolean): String {
    if (code != null && code != "turn_failed" && WORDS.containsKey("errorCode.$code")) return error(code, korean)
    val summary = (detail ?: code?.takeUnless { CODE.matches(it) })?.lineSequence()?.firstOrNull()?.trim()
    if (!summary.isNullOrEmpty()) return if (summary.length > 140) summary.take(140) + "…" else summary
    return if (korean) "오류" else "error"
  }

  fun session(event: String, korean: Boolean): String = word("log.session.$event", korean) ?: word("log.session.stopped", korean)!!

  fun cost(costUsd: Double): String = String.format(Locale.US, "$%.2f", costUsd)

  private val WORDS: Map<String, Pair<String, String>> = mapOf(
    // commodore.reason.*
    "reason.started" to ("자율 운영 시작" to "autonomous operation started"),
    "reason.mail" to ("다른 사령관의 메시지" to "another Commodore's message"),
    "reason.routine" to ("루틴" to "routine"),
    "reason.description" to ("설명 바뀜" to "description changed"),
    "reason.description-proposal" to ("설명 제안 결말" to "description proposal settled"),
    "reason.intel-proposal" to ("정보 제안 결말" to "intel proposal settled"),
    "reason.directive" to ("설명 바뀜" to "description changed"),
    "reason.intel" to ("새 정보 {n}" to "new intel {n}"),
    "reason.intel-edited" to ("정보 수정 {n}" to "intel edited {n}"),
    "reason.intel-removed" to ("정보 삭제 {n}" to "intel removed {n}"),
    "reason.message" to ("사람의 메시지" to "your message"),
    "reason.settled" to ("대기 중 그룹 {n}" to "groups idle {n}"),
    "reason.status" to ("상태 변화 {n}" to "status changes {n}"),
    "reason.planned" to ("개시 대기 {n}" to "ready to commence {n}"),
    "reason.board" to ("보드 바뀜" to "board changed"),
    "reason.decision" to ("결정 요청 {n}" to "decision requests {n}"),
    "reason.review" to ("검토 대기 {n}" to "awaiting review {n}"),
    "reason.criteria" to ("기준 제안 {n}" to "criteria proposals {n}"),
    "reason.pending" to ("개시 전 {n}" to "not commenced {n}"),
    "reason.followup" to ("후속 후보 {n}" to "follow-up candidates {n}"),
    "reason.followup-failed" to ("후속 생성 실패 {n}" to "follow-ups failed {n}"),
    "reason.member-failed" to ("구성원 실패 {n}" to "member failures {n}"),
    "reason.stalled" to ("정체 {n}" to "stalled {n}"),
    "reason.empty" to ("빈 보드" to "empty board"),
    "reason.restart" to ("Console 재시작" to "Console restarted"),
    "reason.resume-failed" to ("재개 실패 {n}" to "resume failed {n}"),
    "reason.autonomy" to ("자율 운영 켬" to "autonomy on"),
    "reason.retry" to ("다시 시도" to "retry"),
    "reason.rotated" to ("새 세션" to "new session"),
    "reason.answered" to ("사람이 답함 {n}" to "you answered {n}"),
    "reason.consultation" to ("자문 {n}" to "consultations {n}"),
    "reason.returned" to ("사령관에게 돌려줌 {n}" to "returned to the Commodore {n}"),
    // commodore.action.*
    "action.add" to ("목표 추가" to "Added"),
    "action.plan" to ("구상 요청" to "Plan"),
    "action.commence" to ("개시" to "Commenced"),
    "action.criteria" to ("기준 판단" to "Criteria"),
    "action.answer" to ("결정 응답" to "Answered"),
    "action.consult_answer" to ("자문 답변" to "Consultation answered"),
    "action.decision_update" to ("결정 기록" to "Decision updated"),
    "action.complete" to ("완료" to "Completed"),
    "action.extend" to ("확장" to "Extended"),
    "action.steer" to ("스티어링" to "Steered"),
    "action.message" to ("메시지" to "Message"),
    "action.stop" to ("중단" to "Stopped"),
    "action.compact" to ("문맥 정리" to "Compacted"),
    "action.discard" to ("후속 버림" to "Discarded"),
    "action.followup" to ("후속" to "Follow-up"),
    "action.edit" to ("보드 편집" to "Edited"),
    "action.remove" to ("목표 정리" to "Removed"),
    "action.merge" to ("목표 합침" to "Merged"),
    "action.restore" to ("목표 복원" to "Restored"),
    "action.edit_title" to ("제목 변경" to "Renamed"),
    "action.edit_brief" to ("브리핑 편집" to "Brief edited"),
    "action.mission_add" to ("임무 추가" to "Mission added"),
    "action.mission_patch" to ("임무 편집" to "Mission edited"),
    "action.mission_remove" to ("임무 삭제" to "Mission removed"),
    "action.criterion_add" to ("기준 추가" to "Criterion added"),
    "action.criterion_patch" to ("기준 편집" to "Criterion edited"),
    "action.criterion_remove" to ("기준 삭제" to "Criterion removed"),
    "action.criteria_approve" to ("기준 승인" to "Criteria approved"),
    "action.criteria_reject" to ("기준 거절" to "Criteria rejected"),
    "action.reopen" to ("완료 되돌림" to "Reopened"),
    "action.followup_retry" to ("후속 재시도" to "Follow-up retried"),
    "action.followup_abandon" to ("후속 포기" to "Follow-up abandoned"),
    "action.followup_discard" to ("후속 버림" to "Follow-up discarded"),
    "action.member" to ("구성원 모델" to "Member model"),
    "action.hand_off" to ("검토로 인계" to "Handed to review"),
    "action.hand_to_person" to ("사람에게 넘김" to "Handed to you"),
    "action.edit_due" to ("기한 변경" to "Due date changed"),
    "action.archive" to ("목표 보관" to "Archived"),
    "action.purge" to ("영구 삭제 예약" to "Purge scheduled"),
    "action.create" to ("사령관 생성" to "Commodore created"),
    "action.unknown" to ("보드 작업" to "Board action"),
    // commodore.readAction.*
    "readAction.groups" to ("그룹 봄" to "Viewed groups"),
    "readAction.list" to ("목록 봄" to "Viewed list"),
    "readAction.inbox" to ("확인 필요 봄" to "Viewed inbox"),
    "readAction.fleet" to ("진행 중 봄" to "Viewed in progress"),
    "readAction.history" to ("이력 봄" to "Viewed history"),
    "readAction.archived" to ("보관함 봄" to "Viewed archive"),
    "readAction.models" to ("모델 목록 봄" to "Viewed models"),
    "readAction.read" to ("목표 봄" to "Viewed objective"),
    "readAction.evidence" to ("증거 봄" to "Viewed evidence"),
    "readAction.routing" to ("라우팅 확인" to "Checked routing"),
    "readAction.transcript" to ("세션 기록 봄" to "Viewed transcript"),
    // commodore.errorCode.*
    "errorCode.routine_paused_by_person" to ("사람이 끈 루틴이에요" to "routine paused by the person"),
    "errorCode.routine_name_taken" to ("같은 이름의 루틴이 있어요" to "a routine already uses this name"),
    "errorCode.routine_limit" to ("루틴은 20개까지 등록할 수 있어요" to "routine limit reached"),
    "errorCode.rate_limited" to ("요청 한도" to "rate limit"),
    "errorCode.network" to ("네트워크" to "network"),
    "errorCode.image_too_large" to ("첨부 이미지가 API 허용 크기를 넘었어요" to "the attached image is over the API size limit"),
    "errorCode.payload_too_large" to ("요청 본문이 모델 한도를 넘었어요(413)" to "the request is larger than the model accepts (413)"),
    "errorCode.prompt_too_long" to ("대화가 모델 문맥보다 길어요" to "the conversation is longer than the model's context"),
    "errorCode.upstream_error" to ("모델 서버에서 오류가 났어요(5xx)" to "the model server returned an error (5xx)"),
    "errorCode.cli_exited" to ("에이전트 프로세스가 비정상 종료됐어요" to "the agent process exited unexpectedly"),
    "errorCode.agent_session_ended" to ("에이전트 세션이 갑자기 끝났어요" to "the agent session ended unexpectedly"),
    "errorCode.no_result" to ("턴이 결말 없이 끝났어요" to "the turn ended without a result"),
    "errorCode.turn_failed" to ("턴 실패" to "turn failed"),
    "errorCode.session_failed" to ("세션을 열지 못함" to "couldn't open a session"),
    "errorCode.session_disposed" to ("세션이 닫힘" to "session closed"),
    "errorCode.model_unavailable" to ("모델을 쓸 수 없음" to "model unavailable"),
    "errorCode.budget_exceeded" to ("예산 초과" to "budget exceeded"),
    "errorCode.context_rotated" to ("문맥 교대" to "context renewed"),
    "errorCode.held_for_person" to ("사람에게 넘긴 항목이라 사령관이 처리할 수 없어요" to "handed to the person, so the Commodore can't act on it"),
    "errorCode.unknown_ask" to ("이 질문은 더 이상 없어요" to "This question is no longer there"),
    "errorCode.ask_already_answered" to ("이미 답한 질문이에요" to "This question was already answered"),
    "errorCode.ask_withdrawn" to ("사령관이 거둔 질문이에요" to "The Commodore withdrew this question"),
    "errorCode.invalid_answers" to ("모든 질문에 고르거나 직접 써서 답해 주세요" to "Answer every question, by choosing or in your own words"),
    "errorCode.invalid_request" to ("요청이 올바르지 않아요" to "The request was not valid"),
    "errorCode.unknown_objective" to ("참조한 목표가 더 이상 없어요" to "A referenced objective no longer exists"),
    "errorCode.objective_theater_mismatch" to ("참조한 목표가 다른 작전 구역의 것이에요" to "A referenced objective belongs to another Theater"),
    "errorCode.failed" to ("처리하지 못했어요" to "Could not complete the action"),
    "errorCode.agent_cli_unavailable" to ("선택한 모델의 에이전트 CLI를 쓸 수 없어요" to "The agent CLI for the selected model is unavailable"),
    "errorCode.agent_signed_out" to ("Claude에 로그인되지 않았어요" to "Not signed in to Claude"),
    "errorCode.objective_busy" to ("지휘관이 일하고 있어요. 턴이 끝난 뒤 다시 시도해 주세요" to "The Commander is working; try again after the turn ends"),
    "errorCode.objective_working" to ("일하는 세션이 있어요. 보드의 결과로 확인해 주세요" to "A session is working; read its results on the board"),
    "errorCode.objective_done" to ("이미 완료한 목표예요" to "This objective is already complete"),
    "errorCode.person_message_required" to ("새 사령관은 이번 턴에 사람이 직접 요청해야 만들 수 있어요" to "Creating a new Commodore requires your explicit request in this turn"),
    "errorCode.objective_removed" to ("삭제된 목표예요" to "This objective was removed"),
    "errorCode.criteria_pending" to ("승인을 기다리는 달성 기준이 있어요" to "Success criteria still need approval"),
    "errorCode.not_started" to ("아직 시작하지 않은 목표예요" to "This objective has not started yet"),
    "errorCode.not_in_review" to ("검토를 기다리는 목표가 아니에요" to "This objective is not awaiting review"),
    "errorCode.planning_only" to ("구상을 마친 뒤 개시해 주세요" to "Finish planning before commencing"),
    "errorCode.steer_required" to ("보드가 바뀌었어요. 스티어링한 뒤 완료해 주세요" to "The board changed; steer the objective before completing it"),
    "errorCode.attachment_not_available" to ("이미지를 쓸 수 없어요. 사람에게 다시 보내 달라고 요청해 주세요" to "This image is unavailable; ask the person to resend it"),
    "errorCode.duplicate_attachment" to ("같은 이미지를 여러 번 첨부했어요" to "The same image was included more than once"),
    "errorCode.attachment_too_large" to ("이미지가 너무 커요" to "The image is too large"),
    "errorCode.attachment_unsupported" to ("지원하지 않는 이미지 형식이에요" to "This image format is not supported"),
    "errorCode.too_many_attachments" to ("첨부 이미지가 너무 많아요" to "Too many images were attached"),
    "errorCode.unknown_attachment" to ("이 첨부는 더 이상 없어요" to "This attachment no longer exists"),
    "errorCode.invalid_arguments" to ("행동에 전달한 인자가 올바르지 않아요" to "The action arguments were not valid"),
    "errorCode.permission_required" to ("이 행동에는 허용이 필요해요" to "Permission is required for this action"),
    "errorCode.commodore_caller_required" to ("사령관만 할 수 있는 행동이에요" to "Only the Commodore can perform this action"),
    "errorCode.person_caller_required" to ("사람만 할 수 있는 행동이에요" to "Only the person can perform this action"),
    "errorCode.objectiveRecord_caller_required" to ("목표 또는 사령관 세션이 필요해요" to "An Objective or Commodore session is required"),
    "errorCode.other_theater" to ("다른 사령관에 속한 목표예요" to "This objective belongs to another Commodore"),
    "errorCode.own_objective" to ("자신이 지휘하거나 참여하는 목표에는 이 행동을 할 수 없어요" to "A session cannot act on an objective it commands or belongs to"),
    "errorCode.theater_required" to ("이 행동을 할 작전 구역을 골라 주세요" to "Choose a Theater for this action"),
    "errorCode.unknown_theater" to ("이 작전 구역은 더 이상 없어요" to "This Theater no longer exists"),
    "errorCode.unknown_group" to ("이 그룹은 더 이상 없어요" to "This group no longer exists"),
    "errorCode.unknown_member" to ("이 구성원은 더 이상 없어요" to "This member no longer exists"),
    "errorCode.unknown_objectiveRecord" to ("이 목표는 더 이상 없어요" to "This Objective no longer exists"),
    "errorCode.unknown_proposal" to ("이 기준 제안은 더 이상 없어요" to "This criteria proposal no longer exists"),
    "errorCode.unknown_followup" to ("이 후속 후보는 더 이상 없어요" to "This follow-up candidate no longer exists"),
    "errorCode.followup_changed" to ("후속 후보가 바뀌었어요. 다시 읽어 주세요" to "The follow-up candidate changed; read it again"),
    "errorCode.followup_locked" to ("이미 고른 후속 후보예요" to "This follow-up candidate was already selected"),
    "errorCode.followup_not_failed" to ("실패한 후속만 다시 시도할 수 있어요" to "Only a failed follow-up can be retried"),
    "errorCode.followup_settled" to ("이미 처리된 후속이에요" to "This follow-up was already settled"),
    "errorCode.not_archived" to ("보관된 목표가 아니에요" to "This objective is not archived"),
    "errorCode.tidy_refused" to ("보관·삭제·복구할 수 없는 목표가 있어요" to "Some objectives cannot be archived, removed, or restored"),
    "errorCode.purge_failed" to ("모든 목표의 영구 삭제를 예약하지 못했어요" to "Could not schedule permanent deletion of every objective"),
    "errorCode.objectiveRecord_archive_failed" to ("목표의 보관 상태를 바꾸지 못했어요" to "Could not change the Objective's archived state"),
    "errorCode.objectiveRecord_lifecycle_unavailable" to ("목표 보관 기능을 쓸 수 없어요" to "Objective archive controls are unavailable"),
    "errorCode.capability_unavailable" to ("이 Console 기능을 쓸 수 없어요" to "This Console capability is unavailable"),
    "errorCode.catalog_unavailable" to ("모델 목록을 쓸 수 없어요" to "The model catalog is unavailable"),
    "errorCode.model_not_in_catalog" to ("실행 카탈로그에서 쓸 수 없는 모델이에요. 필요한 런타임 CLI 설치와 로그인 상태를 확인해 주세요" to "This model is unavailable in the launch catalog; check that its runtime CLI is installed and signed in"),
    "errorCode.gateway_models_unavailable" to ("모델 게이트웨이 모델 목록을 쓸 수 없어요" to "The Model Gateway model list is unavailable"),
    "errorCode.model_not_in_gateway_models" to ("모델 게이트웨이 모델 목록에 없는 모델이에요" to "This model is not in the Model Gateway model list"),
    "errorCode.invalid_effort" to ("모델이 지원하지 않는 강도예요" to "This effort level is not supported by the model"),
    "errorCode.launch_unavailable" to ("세션 실행 기능을 쓸 수 없어요" to "Session launch is unavailable"),
    "errorCode.launch_failed" to ("세션을 실행하지 못했어요" to "Could not launch the session"),
    "errorCode.session_unavailable" to ("이 세션을 쓸 수 없어요" to "This session is unavailable"),
    "errorCode.objectives_failed" to ("보드 행동을 처리하지 못했어요" to "Could not complete the board action"),
    // commodore.log.session.*
    "log.session.opened" to ("세션 열림" to "Session opened"),
    "log.session.resumed" to ("세션 이어 받음" to "Session resumed"),
    "log.session.replaced" to ("새 세션" to "New session"),
    "log.session.restarted" to ("Console이 다시 시작됨" to "Console restarted"),
    "log.session.stopped" to ("멈춤" to "Stopped"),
  )
}

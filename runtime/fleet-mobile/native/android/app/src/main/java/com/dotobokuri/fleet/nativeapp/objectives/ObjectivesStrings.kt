package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.util.Locale

/**
 * Bilingual (Korean / English) strings for the read-only native Objectives browser and detail views.
 * Aligned with `runtime/fleet-screen/features/objectives/client/i18n/index.ts`.
 */
data class ObjectivesStrings(
  val isKorean: Boolean,
  val languageCode: String,
  val title: String,
  val flowTitle: String,
  val allObjectivesTitle: String,
  val allObjectivesActionAria: String,
  val allCommodoresFilter: String,
  val commodoreFilterAria: String,
  val statusTabsAria: String,
  val tabFresh: String,
  val tabActive: String,
  val tabReview: String,
  val tabDone: String,
  val partialFailureBanner: (Int) -> String,
  val tabEmpty: (ObjectiveBoardColumn) -> String,
  val backAria: String,
  val refreshAria: String,
  val retry: String,
  val readOnlyBadge: String,
  val loading: String,
  val emptyTitle: String,
  val emptyBody: String,
  val openSection: String,
  val completedSection: (Int) -> String,
  val countHeader: (Int) -> String,
  val missionsProgress: (done: Int, total: Int) -> String,
  val missionsSummary: (done: Int, total: Int) -> String,
  val criteriaProgress: (met: Int, total: Int) -> String,
  val criteriaCountMeta: (met: Int, total: Int) -> String,
  val personTurnBadge: String,
  val sectionOverview: String,
  val sectionCriteria: String,
  val sectionCriteriaProposals: (Int) -> String,
  val sectionMissions: String,
  val sectionDecisions: String,
  val sectionResults: String,
  val sectionSharedFolder: String,
  val sectionRetrospective: String,
  val briefMore: String,
  val briefLess: String,
  val dueDateLabel: (String) -> String,
  val todayBadge: String,
  val commanderRole: String,
  val criterionMetAria: String,
  val criterionUnmetAria: String,
  val criterionEvidence: (String) -> String,
  val missionDoneAria: String,
  val missionOpenAria: String,
  val proposalAdd: String,
  val proposalRevise: String,
  val proposalRetire: String,
  val proposalRecheck: String,
  val decisionDeclined: String,
  val resultUntitledArtifact: String,
  val retroByCommander: String,
  val retroByReviewer: String,
  val retroWentWell: String,
  val retroFellShort: String,
  val retroEmpty: String,
  val detailMissingTitle: String,
  val detailMissingBody: String,
  val blockedSessionTitle: String,
  val blockedSessionBody: String,
  val blockedAccessTitle: String,
  val blockedAccessBody: String,
  val blockedCommodoreDeletedTitle: String,
  val blockedCommodoreDeletedBody: String,
  val genericLoadError: String,
  val affiliationSeparator: String,
  val membersCount: (Int) -> String,
) {
  fun reviewCountTitle(count: Int) = when {
    isKorean -> "확인할 일 ${count}건"
    count == 1 -> "1 item to review"
    else -> "$count items to review"
  }
  val inboxTitle get() = if (isKorean) "검토 대기함" else "Review inbox"
  val askLoadError get() = if (isKorean) "일부 질문을 불러오지 못했습니다." else "Some questions couldn’t be loaded."
  val noMatches get() = if (isKorean) "조건에 맞는 목표가 없습니다." else "No matching objectives."
  val talkToOwner get() = if (isKorean) "사령관과 대화" else "Open commodore chat"
  val toList get() = if (isKorean) "목록으로" else "Back to list"

  val stoppedLabel get() = if (isKorean) "중지됨" else "Stopped"

  fun columnLabel(column: ObjectiveBoardColumn): String = when (column) {
    ObjectiveBoardColumn.FRESH -> tabFresh
    ObjectiveBoardColumn.ACTIVE -> tabActive
    ObjectiveBoardColumn.REVIEW -> tabReview
    ObjectiveBoardColumn.DONE -> tabDone
  }

  fun statusLabel(objective: ObjectiveItem): String =
    if (objective.isStopped) stoppedLabel else columnLabel(objective.boardColumn)

  fun detailPanelStatus(column: ObjectiveBoardColumn): String =
    "$title$affiliationSeparator${columnLabel(column)}"

  fun detailPanelStatus(objective: ObjectiveItem): String =
    "$title$affiliationSeparator${statusLabel(objective)}"

  fun prStateLabel(state: String): String = when (state) {
    "open" -> if (isKorean) "열림" else "Open"
    "merged" -> if (isKorean) "병합됨" else "Merged"
    "closed" -> if (isKorean) "닫힘" else "Closed"
    "error" -> if (isKorean) "조회 오류" else "Check failed"
    else -> if (isKorean) "미확인" else "Unchecked"
  }

  fun proposalKindLabel(kind: String): String = when (kind) {
    "add" -> proposalAdd
    "revise" -> proposalRevise
    "retire" -> proposalRetire
    "recheck" -> proposalRecheck
    else -> kind
  }

  fun formatRelativeTime(timestampMs: Long, nowMs: Long = System.currentTimeMillis()): String {
    if (timestampMs <= 0L) return ""
    val diffMs = (nowMs - timestampMs).coerceAtLeast(0L)
    val mins = diffMs / 60_000L
    if (mins < 1L) return if (isKorean) "방금" else "Just now"
    if (mins < 60L) return if (isKorean) "${mins}분 전" else "${mins}m ago"
    val hours = mins / 60L
    if (hours < 24L) return if (isKorean) "${hours}시간 전" else "${hours}h ago"
    val days = hours / 24L
    return if (isKorean) "${days}일 전" else "${days}d ago"
  }

  fun formatBytes(bytes: Long): String {
    if (bytes < 1024L) return "$bytes B"
    val kb = bytes / 1024.0
    if (kb < 1024.0) return String.format(Locale.US, "%.1f KB", kb)
    val mb = kb / 1024.0
    return String.format(Locale.US, "%.1f MB", mb)
  }

  fun describeError(error: Throwable?): String {
    val fleet = error as? FleetException ?: return genericLoadError
    return when (fleet.code) {
      FleetErrorCode.UNAUTHORIZED, FleetErrorCode.SESSION_ENDED -> blockedSessionBody
      FleetErrorCode.ACCESS_DENIED -> blockedAccessBody
      FleetErrorCode.TOO_MANY_ATTEMPTS -> {
        val sec = fleet.retryAfterSeconds
        if (isKorean) {
          if (sec != null) "요청이 너무 많아요. ${sec}초 뒤 다시 시도해 주세요."
          else "요청이 너무 많아요. 잠시 뒤 다시 시도해 주세요."
        } else {
          if (sec != null) "Too many requests. Try again in ${sec}s."
          else "Too many requests. Try again shortly."
        }
      }
      FleetErrorCode.SERVER_BUSY ->
        if (isKorean) "콘솔 서버가 잠시 바빠요. 다시 시도해 주세요."
        else "The console server is busy. Please try again."
      FleetErrorCode.UNREACHABLE ->
        if (isKorean) "콘솔에 연결할 수 없어요. 네트워크와 서버 상태를 확인해 주세요."
        else "Could not reach the console. Check the network and server."
      FleetErrorCode.INVALID_RESPONSE ->
        if (isKorean) "목표 응답을 해석하지 못했어요."
        else "Could not read the objectives response."
      else -> genericLoadError
    }
  }

  // ── Objective Write Actions & Errors ────────────────────────────────────

  val createObjectiveAction: String get() = if (isKorean) "새 목표" else "New objective"
  val partialCreate: String get() = if (isKorean) "목표를 만들었습니다. 같은 목표에서 다시 시도할 수 있습니다." else "Objective created. Retry on this same objective."
  val createObjectiveTitle: String get() = if (isKorean) "새 목표 만들기" else "Create objective"
  val createButton: String get() = if (isKorean) "만들기" else "Create"
  val cancelButton: String get() = if (isKorean) "취소" else "Cancel"
  val saveButton: String get() = if (isKorean) "저장" else "Save"
  val workingStatus: String get() = if (isKorean) "처리 중…" else "Working…"

  val commodoreFieldLabel: String get() = if (isKorean) "사령관" else "Commodore"
  val theaterFieldLabel: String get() = if (isKorean) "작업 영역" else "Theater"
  val titleFieldLabel: String get() = if (isKorean) "목표 제목" else "Objective title"
  val titlePlaceholder: String get() = if (isKorean) "무엇을 달성할까요?" else "What should be achieved?"
  val briefFieldLabel: String get() = if (isKorean) "브리핑 (선택)" else "Briefing (optional)"
  val briefPlaceholder: String get() = if (isKorean) "배경이나 참고 사항을 입력하세요" else "Add context or background notes"
  val todayToggleLabel: String get() = if (isKorean) "오늘 목표" else "Today"
  val noTheaterAvailable: String
    get() = if (isKorean) "선택한 사령관에 사용 가능한 작업 영역이 없습니다." else "No theater is available for the selected commodore."

  val editObjectiveAction: String get() = if (isKorean) "편집" else "Edit"
  val editObjectiveTitle: String get() = if (isKorean) "목표 편집" else "Edit objective"
  val planAction: String get() = if (isKorean) "구상" else "Plan"
  val replanAction: String get() = if (isKorean) "다시 구상" else "Replan"
  val planDialogTitle: String get() = if (isKorean) "구상 요청" else "Request plan"
  val planContextPlaceholder: String get() = if (isKorean) "지휘관에게 전할 계획 지침 (선택)" else "Planning guidance for the Commander (optional)"
  val commenceAction: String get() = if (isKorean) "개시" else "Commence"
  val resumeAction: String get() = if (isKorean) "재개" else "Resume"
  val steerAction: String get() = if (isKorean) "지시" else "Steer"
  val steerDialogTitle: String get() = if (isKorean) "지휘관에게 지시" else "Steer Commander"
  val steerContextPlaceholder: String get() = if (isKorean) "변경 사항이나 추가 지침 (선택)" else "Describe changes or guidance (optional)"
  val stopAction: String get() = if (isKorean) "중지" else "Stop"
  val handOffAction: String get() = if (isKorean) "검토로 넘기기" else "Hand off to review"
  val completeAction: String get() = if (isKorean) "완료" else "Complete"
  val reopenAction: String get() = if (isKorean) "다시 열기" else "Reopen"
  val extendAction: String get() = if (isKorean) "범위 넓히기" else "Extend scope"
  val extendDialogTitle: String get() = if (isKorean) "범위 넓히기" else "Extend objective"
  val extendContextPlaceholder: String get() = if (isKorean) "추가할 범위나 지시를 입력하세요 (필수)" else "Describe the expanded scope (required)"
  val archiveAction: String get() = if (isKorean) "보관" else "Archive"

  val approveProposal: String get() = if (isKorean) "승인" else "Approve"
  val rejectProposal: String get() = if (isKorean) "거절" else "Reject"
  val approveAllProposals: String get() = if (isKorean) "모두 승인" else "Approve all"
  val returnToCommodoreAction: String get() = if (isKorean) "사령관에게 돌려주기" else "Return to Commodore"
  val actionCompletedNotice: String get() = if (isKorean) "요청을 반영했어요." else "Action completed."

  val launchUnavailableReason: String
    get() = if (isKorean) "지금은 지휘관을 기동할 수 없습니다." else "Commander launch is currently unavailable."
  val criteriaPendingReason: String
    get() = if (isKorean) "대기 중인 달성 기준 제안을 먼저 처리해야 합니다." else "Resolve pending criteria proposals first."
  val steerRequiredReason: String
    get() = if (isKorean) "보드 변경 사항을 지휘관에게 먼저 지시해 주세요." else "Steer the Commander with your board changes first."

  val stopConfirmTitle: String get() = if (isKorean) "목표 실행을 중지할까요?" else "Stop this objective?"
  fun stopConfirmMessage(memberCount: Int): String =
    if (memberCount == 0) (if (isKorean) "지휘관의 현재 실행을 중단합니다. 기록은 유지됩니다." else "Interrupts the Commander. The history is preserved.")
    else if (isKorean) "지휘관과 모든 구성원의 현재 실행을 중단합니다. 편성과 기록은 유지됩니다."
    else "Interrupts the Commander and all members. The roster and history are preserved."
  val completeConfirmTitle: String get() = if (isKorean) "목표를 완료할까요?" else "Complete this objective?"
  val completeConfirmMessage: String
    get() = if (isKorean) "목표를 완료 상태로 전환합니다." else "Marks this objective as completed."
  val reopenConfirmTitle: String get() = if (isKorean) "목표를 다시 열까요?" else "Reopen this objective?"
  val reopenConfirmMessage: String
    get() = if (isKorean) "완료된 목표를 다시 진행 상태로 돌립니다." else "Reopens this completed objective."
  val handOffConfirmTitle: String get() = if (isKorean) "검토 대기로 넘길까요?" else "Hand off to review?"
  val handOffConfirmMessage: String
    get() = if (isKorean) "회고 없이 검토 대기 상태로 넘깁니다." else "Moves the objective to review without a retrospective."
  val archiveConfirmTitle: String get() = if (isKorean) "목표를 보관할까요?" else "Archive this objective?"
  val archiveConfirmMessage: String
    get() = if (isKorean) "보관함으로 옮기며 나중에 복원할 수 있습니다." else "Moves the objective to the archive; it can be restored later."
  val returnHoldConfirmTitle: String get() = if (isKorean) "사령관에게 돌려줄까요?" else "Return to Commodore?"
  val returnHoldConfirmMessage: String
    get() = if (isKorean) "넘겨받은 항목을 사령관이 다시 처리하도록 돌려줍니다." else "Returns the held item so the Commodore can handle it."
  val discardFollowupConfirmTitle: String
    get() = if (isKorean) "후속 목표 후보를 폐기할까요?" else "Discard this follow-up candidate?"
  fun discardFollowupConfirmMessage(title: String): String {
    val label = title.trim().ifEmpty { if (isKorean) "이 후보" else "this candidate" }
    return if (isKorean) {
      "\"$label\" 후보를 폐기합니다. 폐기한 후보는 완료 시 후속 목표 선택 목록에서 제외됩니다."
    } else {
      "Discards \"$label\". Discarded candidates are excluded from completion follow-ups."
    }
  }

  fun personHoldTargetLabel(target: String): String = when (target) {
    "criteria" -> if (isKorean) "달성 기준 제안" else "Criteria proposals"
    "review" -> if (isKorean) "완료 검토" else "Completion review"
    "followup" -> if (isKorean) "후속 목표" else "Follow-ups"
    else -> target
  }

  val followupsSectionTitle: String get() = if (isKorean) "후속 목표 후보" else "Follow-up candidates"
  val followupBatchesSectionTitle: String get() = if (isKorean) "후속 목표 처리 상태" else "Follow-up creation status"
  val followupAdoptAction: String get() = if (isKorean) "후속 목표로 채택" else "Adopt"
  val followupDiscardAction: String get() = if (isKorean) "폐기" else "Discard"
  val followupRetryAction: String get() = if (isKorean) "재시도" else "Retry"
  val completeFollowupsLabel: String
    get() = if (isKorean) "완료하며 함께 만들 후속 후보" else "Create selected follow-ups on completion"

  fun followupStateLabel(state: String): String = when (state) {
    "open" -> if (isKorean) "검토 대기" else "Open"
    "selected" -> if (isKorean) "채택됨" else "Selected"
    "discarded" -> if (isKorean) "폐기됨" else "Discarded"
    "creating" -> if (isKorean) "생성 중" else "Creating"
    "confirming" -> if (isKorean) "확인 중" else "Confirming"
    "created" -> if (isKorean) "생성됨" else "Created"
    "failed" -> if (isKorean) "실패" else "Failed"
    "deleted" -> if (isKorean) "삭제됨" else "Deleted"
    "abandoned" -> if (isKorean) "중단됨" else "Abandoned"
    else -> state
  }

  /** Maps known server follow-up batch error codes to localized copy; never exposes raw codes. */
  fun followupBatchErrorLabel(code: String?): String? = when (code?.trim()) {
    "record_failed" -> if (isKorean) "후속 목표 기록을 저장하지 못했어요." else "Couldn't save the follow-up objective."
    "launch_failed" -> if (isKorean) "후속 목표를 만들지 못했어요." else "Couldn't create the follow-up objective."
    "launch_unavailable" -> if (isKorean) "지금은 후속 목표를 만들 수 없어요." else "Follow-up creation is currently unavailable."
    "request_timeout" -> if (isKorean) "요청 시간이 초과됐어요. 다시 확인해 주세요." else "The request timed out. Please re-check."
    else -> null
  }

  fun commenceConfirmTitle(isResume: Boolean): String = if (isResume) {
    if (isKorean) "목표를 재개할까요?" else "Resume this objective?"
  } else {
    if (isKorean) "목표를 개시할까요?" else "Commence this objective?"
  }

  fun commenceConfirmMessage(memberCount: Int, isResume: Boolean): String = when {
    isResume && memberCount == 0 -> if (isKorean) "지휘관을 다시 깨워 작업을 이어갑니다." else "Wakes the Commander to resume work."
    isResume -> if (isKorean) "지휘관과 구성원을 다시 깨워 작업을 이어갑니다." else "Wakes the Commander and members to resume work."
    memberCount > 0 -> if (isKorean) "지휘관과 대원 ${memberCount}명을 기동해 목표를 개시합니다."
    else "Launches the Commander and $memberCount ${if (memberCount == 1) "member" else "members"} to start."
    else -> if (isKorean) "지휘관을 기동해 목표를 개시합니다." else "Launches the Commander to start this objective."
  }

  fun startFailedMembersNotice(roles: List<String>): String {
    val joined = roles.joinToString(", ")
    return if (isKorean) "일부 구성원을 기동하지 못했습니다 (${roles.size}명): $joined"
    else "Some members failed to launch (${roles.size}): $joined"
  }

  fun describeServerErrorCode(code: String): String = when (code) {
    "attachment_too_large" -> if (isKorean) "이미지는 한 장에 10MB까지 첨부할 수 있습니다." else "Each image must be 10 MB or smaller."
    "attachment_type" -> if (isKorean) "PNG, JPEG, WebP, GIF 이미지만 첨부할 수 있습니다." else "Choose a PNG, JPEG, WebP or GIF image."
    "too_many_attachments" -> if (isKorean) "브리핑에는 이미지를 최대 20장까지 첨부할 수 있습니다." else "A briefing can contain up to 20 images."
    "unknown_attachment" -> if (isKorean) "첨부 이미지를 찾을 수 없습니다." else "The image is no longer available."
    "coordinates_apply_failed" -> if (isKorean) "세션이 모델 변경을 거절했습니다." else "The session refused the model change."
    "coordinates_not_applied" -> if (isKorean) "예약이 적용되지 않아 기존 모델을 유지합니다." else "The switch did not apply. The previous model is still in use."
    "context_exceeds_window" -> if (isKorean) "대화가 모델의 문맥 창보다 큽니다. 먼저 대화를 압축해 주세요." else "Compact the conversation first. It exceeds the model’s context window."
    "gateway_model_not_enabled" -> if (isKorean) "모델 설정에서 활성화하지 않은 모델입니다." else "This model is disabled in model settings."
    "coordinates_unsupported" -> if (isKorean) "이 세션은 해당 모델을 지원하지 않습니다." else "This session does not support the selected model."
    "objective_busy" -> if (isKorean) "지휘관이나 구성원이 작업 중이어서 지금은 실행할 수 없습니다." else "Cannot run while the Commander or a member is working."
    "slot_taken" -> if (isKorean) "다른 세션이 자리를 사용 중입니다." else "Another session is already using this slot."
    "session_awaiting_input" -> if (isKorean) "응답 대기 중인 결정이 있어 먼저 처리해야 합니다." else "Awaiting input on a pending decision first."
    "launch_failed" -> if (isKorean) "지휘관에게 요청을 전달하지 못했습니다." else "Failed to deliver request to the Commander."
    "claude_trust_required" -> if (isKorean) "작업 폴더 신뢰 승인이 필요합니다." else "Workspace trust approval is required."
    "launch_unavailable" -> launchUnavailableReason
    "objective_done" -> if (isKorean) "이미 완료된 목표입니다." else "This objective is already completed."
    "criteria_pending" -> criteriaPendingReason
    "criteria_not_planning" -> if (isKorean) "계획 단계가 아니어서 기준 제안을 처리할 수 없습니다." else "Cannot resolve criteria proposals outside planning."
    "followup_changed" -> if (isKorean) "후속 후보 내용이 바뀌었습니다. 다시 확인해 주세요." else "Follow-up candidate changed. Please review again."
    "steer_required" -> steerRequiredReason
    "not_in_review" -> if (isKorean) "검토 대기 상태가 아닙니다." else "This objective is not awaiting review."
    "not_awaiting_handoff" -> if (isKorean) "인계 대기 상태가 아닙니다." else "This objective is not awaiting hand-off."
    "unknown_objective", "unknown_proposal", "unknown_followup", "unknown_member" ->
      if (isKorean) "대상을 찾을 수 없습니다. 보드를 새로고침해 주세요." else "Target not found. Please refresh the board."
    "invalid_request", "invalid_objectiveRecord" ->
      if (isKorean) "입력 값이 올바르지 않습니다." else "Invalid request input."
    else -> if (isKorean) "요청을 처리하지 못했습니다. ($code)" else "Action failed ($code)."
  }

  fun describeActionError(error: Throwable?): String {
    val action = error as? ObjectiveActionException
    if (action != null) {
      action.invalidInputMessage?.let { return it }
      action.serverCode?.let { return describeServerErrorCode(it) }
      if (action.cause != null) return describeError(action.cause)
      action.httpStatus?.let { code ->
        return if (isKorean) "요청을 처리하지 못했습니다. (HTTP $code)" else "Action failed (HTTP $code)."
      }
    }
    return describeError(error)
  }

  // ── Results Viewer & Shared Folder ──────────────────────────────────────

  val sharedFolderLoading: String get() = if (isKorean) "공유 폴더를 불러오는 중…" else "Loading shared folder…"
  val sharedFolderEmpty: String get() = if (isKorean) "아직 파일이 없어요." else "No files yet."
  val sharedFolderFailed: String get() = if (isKorean) "공유 폴더를 불러오지 못했어요." else "Couldn't load the shared folder."
  val sharedFolderTruncated: String get() = if (isKorean) "일부만 보여 드려요." else "Only part of the folder is listed."
  val sharedNoPreview: String get() = if (isKorean) "미리보기 없음" else "No preview available"
  val sharedNoPreviewDetail: String
    get() = if (isKorean) "이 파일 형식은 앱에서 미리 볼 수 없어요. 내려받아 다른 앱으로 열어 보세요."
    else "This file type cannot be previewed in-app. Download or share it to open in another app."
  val fileViewerLoading: String get() = if (isKorean) "파일을 불러오는 중…" else "Loading file…"
  val fileViewerCloseAria: String get() = if (isKorean) "닫기" else "Close"
  val fileViewerCopy: String get() = if (isKorean) "복사" else "Copy"
  val fileViewerCopied: String get() = if (isKorean) "복사됨" else "Copied"
  val fileViewerShare: String get() = if (isKorean) "내보내기" else "Share"
  val fileViewerDownload: String get() = if (isKorean) "내려받기" else "Download"
  val fileViewerDownloading: String get() = if (isKorean) "내려받는 중…" else "Downloading…"
  val fileViewerLoadMore: String get() = if (isKorean) "더 불러오기" else "Load more"
  val fileViewerReload: String get() = if (isKorean) "처음부터 다시 불러오기" else "Reload from start"
  val fileViewerChangedError: String
    get() = if (isKorean) "파일 내용이 바뀌었어요. 처음부터 다시 불러와 주세요."
    else "This file changed while reading. Reload from the start."
  val fileViewerInvalidImage: String
    get() = if (isKorean) "이미지를 표시할 수 없어요."
    else "Couldn't display this image."
  val fileViewerNotFound: String
    get() = if (isKorean) "파일을 찾을 수 없어요."
    else "File not found."
  val fileViewerOpenLink: String get() = if (isKorean) "브라우저에서 열기" else "Open in browser"
  val fileViewerOpenPr: String get() = if (isKorean) "GitHub에서 열기" else "Open on GitHub"
  val fileViewerUnsafeLink: String
    get() = if (isKorean) "안전하지 않은 링크여서 열 수 없어요."
    else "This link cannot be opened safely."
  val fileViewerArtifactNotice: String
    get() = if (isKorean) "외부 Artifact 링크예요. 콘솔에 복사본을 보관하지 않고 기기 브라우저에서 열어요."
    else "External Artifact link. Console keeps no copy and opens it in your browser."
  val fileViewerBrowserUnavailable: String
    get() = if (isKorean) "링크를 열 수 있는 앱이 없어요."
    else "No app is available to open this link."
  val fileViewerShareFailed: String
    get() = if (isKorean) "파일을 내보내지 못했어요."
    else "Couldn't share this file."
  val fileViewerTooLarge: String
    get() = if (isKorean) "파일 크기가 너무 커서 앱에서 내려받을 수 없어요."
    else "This file is too large to download in-app."
  val fileViewerOpenAria: (String) -> String
    get() = { name -> if (isKorean) "$name 열기" else "Open $name" }

  fun sharedGroupLabel(group: SharedFolderGroupId): String = when (group) {
    SharedFolderGroupId.IMAGE -> if (isKorean) "이미지" else "Images"
    SharedFolderGroupId.DOC -> if (isKorean) "문서" else "Documents"
    SharedFolderGroupId.DATA -> if (isKorean) "데이터" else "Data"
    SharedFolderGroupId.LOG -> if (isKorean) "로그" else "Logs"
    SharedFolderGroupId.CODE -> if (isKorean) "코드" else "Code"
    SharedFolderGroupId.OTHER -> if (isKorean) "기타" else "Other"
  }

  fun fileViewerLoadedBytesLabel(loadedBytes: Long, totalBytes: Long): String =
    if (isKorean) "${formatBytes(loadedBytes)} / ${formatBytes(totalBytes)} 불러옴"
    else "Loaded ${formatBytes(loadedBytes)} of ${formatBytes(totalBytes)}"

  fun describeFileLoadError(code: String?, httpStatus: Int?): String = when {
    code == "shared_file_changed" || httpStatus == 409 -> fileViewerChangedError
    code == "unknown_evidence" || code == "unknown_shared_file" || code == "unknown_objective" || httpStatus == 404 ->
      fileViewerNotFound
    httpStatus == 401 -> blockedSessionBody
    httpStatus == 403 -> blockedAccessBody
    httpStatus == 413 -> fileViewerTooLarge
    code != null -> if (isKorean) "파일을 불러오지 못했어요. ($code)" else "Couldn't load file ($code)."
    httpStatus != null -> if (isKorean) "파일을 불러오지 못했어요. (HTTP $httpStatus)" else "Couldn't load file (HTTP $httpStatus)."
    else -> if (isKorean) "파일을 불러오지 못했어요." else "Couldn't load file."
  }

  companion object {
    val KO = ObjectivesStrings(
      isKorean = true,
      languageCode = "ko",
      title = "목표",
      flowTitle = "플로우",
      allObjectivesTitle = "전체 목표",
      allObjectivesActionAria = "전체 목표 보기",
      allCommodoresFilter = "전체",
      commodoreFilterAria = "사령관 필터",
      statusTabsAria = "목표 상태 탭",
      tabFresh = "시작 전",
      tabActive = "진행 중",
      tabReview = "검토 대기",
      tabDone = "완료",
      partialFailureBanner = { n -> "사령관 ${n}명의 목표를 불러오지 못했어요." },
      tabEmpty = { col ->
        when (col) {
          ObjectiveBoardColumn.FRESH -> "시작 전 목표가 없어요."
          ObjectiveBoardColumn.ACTIVE -> "진행 중인 목표가 없어요."
          ObjectiveBoardColumn.REVIEW -> "검토 대기 중인 목표가 없어요."
          ObjectiveBoardColumn.DONE -> "완료된 목표가 없어요."
        }
      },
      backAria = "뒤로 가기",
      refreshAria = "새로고침",
      retry = "다시 시도",
      readOnlyBadge = "읽기 전용",
      loading = "목표를 불러오는 중…",
      emptyTitle = "진행 중인 목표가 없어요",
      emptyBody = "이 사령관에 열려 있는 활성 목표가 없습니다.",
      openSection = "진행 중",
      completedSection = { n -> "완료 $n" },
      countHeader = { n -> "목표 ${n}건" },
      missionsProgress = { done, total -> "$done/$total" },
      missionsSummary = { done, total -> "임무 $done/$total" },
      criteriaProgress = { met, total -> "달성 기준 $met/$total" },
      criteriaCountMeta = { met, total -> "${total}개 중 ${met}개 충족" },
      personTurnBadge = "확인 필요",
      sectionOverview = "브리핑",
      sectionCriteria = "달성 기준",
      sectionCriteriaProposals = { n -> "검토 중인 기준 제안 $n" },
      sectionMissions = "임무",
      sectionDecisions = "결정 기록",
      sectionResults = "결과물",
      sectionSharedFolder = "공유 폴더",
      sectionRetrospective = "인계 회고",
      briefMore = "더 보기",
      briefLess = "접기",
      dueDateLabel = { date -> "마감 $date" },
      todayBadge = "오늘",
      commanderRole = "지휘관",
      criterionMetAria = "충족됨",
      criterionUnmetAria = "미충족",
      criterionEvidence = { ev -> "근거 · $ev" },
      missionDoneAria = "완료된 임무",
      missionOpenAria = "진행 중인 임무",
      proposalAdd = "추가 제안",
      proposalRevise = "수정 제안",
      proposalRetire = "제외 제안",
      proposalRecheck = "재확인 제안",
      decisionDeclined = "결정 안 함",
      resultUntitledArtifact = "결과물",
      retroByCommander = "지휘관 인계",
      retroByReviewer = "검토자 인계",
      retroWentWell = "잘한 점",
      retroFellShort = "아쉬운 점",
      retroEmpty = "남겨진 회고 내용이 없어요.",
      detailMissingTitle = "목표를 찾을 수 없어요",
      detailMissingBody = "현재 사령관의 보드에 이 목표가 없습니다.",
      blockedSessionTitle = "세션이 종료되었어요",
      blockedSessionBody = "인증이 만료되었거나 세션이 바뀌어 목표 표시를 중단했습니다.",
      blockedAccessTitle = "접근 권한이 없어요",
      blockedAccessBody = "이 세션 권한으로는 목표 보드를 조회할 수 없습니다.",
      blockedCommodoreDeletedTitle = "사령관을 찾을 수 없어요",
      blockedCommodoreDeletedBody = "선택한 사령관이 삭제되어 목표 표시를 중단했습니다.",
      genericLoadError = "목표를 불러오지 못했어요.",
      affiliationSeparator = " · ",
      membersCount = { n -> "구성원 ${n}명(지휘관 포함)" },
    )

    val EN = ObjectivesStrings(
      isKorean = false,
      languageCode = "en",
      title = "Objectives",
      flowTitle = "Flow",
      allObjectivesTitle = "All objectives",
      allObjectivesActionAria = "Open all objectives",
      allCommodoresFilter = "All",
      commodoreFilterAria = "Commodore filter",
      statusTabsAria = "Objective status tabs",
      tabFresh = "Not started",
      tabActive = "In progress",
      tabReview = "Review",
      tabDone = "Done",
      partialFailureBanner = { n ->
        if (n == 1) "Could not load objectives for 1 Commodore."
        else "Could not load objectives for $n Commodores."
      },
      tabEmpty = { col ->
        when (col) {
          ObjectiveBoardColumn.FRESH -> "No unstarted objectives."
          ObjectiveBoardColumn.ACTIVE -> "No objectives in progress."
          ObjectiveBoardColumn.REVIEW -> "No objectives awaiting review."
          ObjectiveBoardColumn.DONE -> "No completed objectives."
        }
      },
      backAria = "Go back",
      refreshAria = "Refresh",
      retry = "Retry",
      readOnlyBadge = "Read-only",
      loading = "Loading objectives…",
      emptyTitle = "No active objectives",
      emptyBody = "There are no active objectives under this Commodore.",
      openSection = "Active",
      completedSection = { n -> "Completed ($n)" },
      countHeader = { n -> if (n == 1) "1 objective" else "$n objectives" },
      missionsProgress = { done, total -> "$done/$total" },
      missionsSummary = { done, total -> "Missions $done/$total" },
      criteriaProgress = { met, total -> "Criteria $met/$total" },
      criteriaCountMeta = { met, total -> "$met of $total met" },
      personTurnBadge = "Needs attention",
      sectionOverview = "Briefing",
      sectionCriteria = "Criteria",
      sectionCriteriaProposals = { n -> "Pending criteria proposals ($n)" },
      sectionMissions = "Missions",
      sectionDecisions = "Decisions",
      sectionResults = "Results",
      sectionSharedFolder = "Shared folder",
      sectionRetrospective = "Hand-off retrospective",
      briefMore = "Show more",
      briefLess = "Show less",
      dueDateLabel = { date -> "Due $date" },
      todayBadge = "Today",
      commanderRole = "Commander",
      criterionMetAria = "Met",
      criterionUnmetAria = "Not met",
      criterionEvidence = { ev -> "Evidence · $ev" },
      missionDoneAria = "Completed mission",
      missionOpenAria = "Open mission",
      proposalAdd = "Proposed addition",
      proposalRevise = "Proposed revision",
      proposalRetire = "Proposed retirement",
      proposalRecheck = "Proposed recheck",
      decisionDeclined = "Declined",
      resultUntitledArtifact = "Artifact",
      retroByCommander = "Handed off by Commander",
      retroByReviewer = "Handed off by reviewer",
      retroWentWell = "Went well",
      retroFellShort = "Fell short",
      retroEmpty = "No retrospective notes recorded.",
      detailMissingTitle = "Objective not found",
      detailMissingBody = "This objective is not on the current Commodore's board.",
      blockedSessionTitle = "Session closed",
      blockedSessionBody = "Authentication expired or the session changed, so objectives were cleared.",
      blockedAccessTitle = "Access denied",
      blockedAccessBody = "This session does not have permission to view objectives.",
      blockedCommodoreDeletedTitle = "Commodore unavailable",
      blockedCommodoreDeletedBody = "This Commodore was removed, so its objectives were cleared.",
      genericLoadError = "Could not load objectives.",
      affiliationSeparator = " · ",
      membersCount = { n ->
        if (n == 1) "1 member (incl. Commander)" else "$n members (incl. Commander)"
      },
    )

    fun forLocale(locale: Locale = Locale.getDefault()): ObjectivesStrings =
      if (locale.language.equals("ko", ignoreCase = true)) KO else EN
  }
}

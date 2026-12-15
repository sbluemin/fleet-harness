import Foundation

struct ObjectiveStrings: Sendable {
  let isKorean: Bool

  static var current: ObjectiveStrings {
    // These translations live in Swift, not in .lproj resources. Bundle fallback
    // would therefore select the development language even for English users.
    ObjectiveStrings(locale: Locale.preferredLanguages.first ?? Locale.current.identifier)
  }

  init(locale: String) {
    self.isKorean = locale.lowercased().hasPrefix("ko")
  }

  init(isKorean: Bool) {
    self.isKorean = isKorean
  }

  var languageCode: String { isKorean ? "ko" : "en" }

  // MARK: - Navigation & Headers

  var objectivesTitle: String { isKorean ? "목표" : "Objectives" }
  var flowTitle: String { isKorean ? "플로우" : "Flow" }
  var allObjectivesTitle: String { isKorean ? "전체 목표" : "All Objectives" }
  var filterAll: String { isKorean ? "전체" : "All" }
  var filterLabel: String { isKorean ? "소속 필터" : "Commodore filter" }
  var readOnlyBadge: String { isKorean ? "읽기 전용" : "Read-only" }
  var refresh: String { isKorean ? "새로고침" : "Refresh" }
  var retry: String { isKorean ? "다시 시도" : "Retry" }
  var partialLoadError: String {
    isKorean
      ? "일부 사령관의 목표를 불러오지 못했습니다."
      : "Some commodores' objectives could not be loaded."
  }
  var backToList: String { isKorean ? "목록으로 돌아가기" : "Back to objectives" }
  var backToOrigin: String { isKorean ? "돌아가기" : "Back" }
  var loadingObjectives: String { isKorean ? "목표를 불러오는 중..." : "Loading objectives..." }
  var showMore: String { isKorean ? "더 보기" : "Show more" }
  var showLess: String { isKorean ? "접기" : "Show less" }

  func objectiveCount(_ count: Int) -> String {
    isKorean ? "목표 \(count)" : "\(count) \(count == 1 ? "objective" : "objectives")"
  }

  func completedDivider(_ count: Int) -> String {
    isKorean ? "완료 \(count)" : "Completed \(count)"
  }

  func missionProgress(done: Int, total: Int) -> String {
    isKorean ? "임무 \(done)/\(total)" : "Missions \(done)/\(total)"
  }

  func criteriaProgress(met: Int, total: Int) -> String {
    isKorean ? "달성 기준 \(met)/\(total)" : "Criteria \(met)/\(total)"
  }

  func criteriaMetSummary(met: Int, total: Int) -> String {
    isKorean ? "\(total)개 중 \(met)개 충족" : "\(met) of \(total) met"
  }

  func missionsDoneSummary(done: Int, total: Int) -> String {
    isKorean ? "\(done)/\(total) 완료" : "\(done)/\(total) done"
  }

  func memberCount(_ count: Int) -> String {
    isKorean ? "구성원 \(count)명" : "\(count) \(count == 1 ? "member" : "members")"
  }

  func crewCountLabel(memberCount: Int) -> String {
    let safeMembers = max(0, memberCount)
    if isKorean {
      return "지휘관 1명 · 대원 \(safeMembers)명"
    }
    return "1 commander · \(safeMembers) \(safeMembers == 1 ? "member" : "members")"
  }

  func objectiveFlowStatusLabel(_ column: ObjectiveFlowColumn) -> String {
    isKorean ? "목표 · \(flowColumnLabel(column))" : "Objective · \(flowColumnLabel(column))"
  }

  func pendingProposalsNotice(_ count: Int) -> String {
    isKorean
      ? "검토 대기 중인 기준 제안 \(count)건이 있습니다."
      : "\(count) criteria \(count == 1 ? "proposal is" : "proposals are") awaiting review."
  }

  // MARK: - Status Labels

  func flowColumnLabel(_ column: ObjectiveFlowColumn) -> String {
    switch column {
    case .fresh: return isKorean ? "시작 전" : "Not started"
    case .active: return isKorean ? "진행 중" : "In progress"
    case .review: return isKorean ? "검토 대기" : "Review"
    case .done: return isKorean ? "완료" : "Done"
    }
  }

  func emptyColumnDescription(_ column: ObjectiveFlowColumn) -> String {
    isKorean
      ? "\(flowColumnLabel(column)) 상태의 목표가 없습니다."
      : "No \(flowColumnLabel(column).lowercased()) objectives."
  }

  // MARK: - Detail Sections

  var briefTitle: String { isKorean ? "브리핑" : "Briefing" }
  var criteriaTitle: String { isKorean ? "달성 기준" : "Criteria" }
  var missionsTitle: String { isKorean ? "임무" : "Missions" }
  var decisionsTitle: String { isKorean ? "결정 기록" : "Decisions" }
  var resultsTitle: String { isKorean ? "결과물" : "Results" }
  var retrospectiveTitle: String { isKorean ? "인계 회고" : "Retrospective" }
  var wentWellTitle: String { isKorean ? "잘한 점" : "Went well" }
  var fellShortTitle: String { isKorean ? "아쉬운 점" : "Fell short" }
  var commanderRole: String { isKorean ? "지휘관" : "Commander" }
  var todayBadge: String { isKorean ? "오늘" : "Today" }
  var unplacedMission: String { isKorean ? "미분류" : "Unplaced" }
  var declinedAnswer: String { isKorean ? "결정 안 함" : "Declined" }
  var untitledArtifact: String { isKorean ? "결과물" : "Artifact" }
  var noBriefDetails: String {
    isKorean ? "등록된 소개나 상세 항목이 아직 없습니다." : "No brief or details recorded yet."
  }

  func dueDateLabel(_ dueDate: String) -> String {
    isKorean ? "마감 \(dueDate)" : "Due \(dueDate)"
  }

  func criterionEvidence(_ text: String) -> String {
    isKorean ? "근거: \(text)" : "Evidence: \(text)"
  }

  func prStateLabel(_ state: String) -> String {
    switch state {
    case "open": return isKorean ? "열림" : "Open"
    case "merged": return isKorean ? "병합됨" : "Merged"
    case "closed": return isKorean ? "닫힘" : "Closed"
    case "error": return isKorean ? "확인 실패" : "Check failed"
    default: return isKorean ? "미확인" : "Unchecked"
    }
  }

  func formatBytes(_ bytes: Int) -> String {
    let formatter = ByteCountFormatter()
    formatter.countStyle = .file
    return formatter.string(fromByteCount: Int64(max(0, bytes)))
  }

  func formatTimestamp(_ epochMs: Double) -> String? {
    guard epochMs > 0 else { return nil }
    let date = Date(timeIntervalSince1970: epochMs / 1000.0)
    let formatter = RelativeDateTimeFormatter()
    formatter.locale = Locale(identifier: isKorean ? "ko_KR" : "en_US")
    formatter.unitsStyle = .abbreviated
    return formatter.localizedString(for: date, relativeTo: Date())
  }

  // MARK: - Empty, Error, and Blocked States

  var emptyTitle: String { isKorean ? "진행 중인 목표가 없습니다" : "No objectives yet" }
  var emptyDescription: String {
    isKorean
      ? "이 사령관에 등록된 목표가 아직 없습니다."
      : "This commodore does not have any objectives yet."
  }

  var detailUnavailableTitle: String {
    isKorean ? "목표를 볼 수 없습니다" : "Objective unavailable"
  }
  var detailRemovedDescription: String {
    isKorean
      ? "이 목표는 현재 목록에서 확인할 수 없습니다. 보관되었거나 권한 범위 밖일 수 있습니다."
      : "This objective is not available on the current board. It may be archived or outside the current scope."
  }
  var commodoreMismatchDescription: String {
    isKorean
      ? "다른 사령관 소속의 목표는 현재 화면에서 열 수 없습니다."
      : "Objectives belonging to another commodore cannot be opened here."
  }
  var unauthorizedTitle: String {
    isKorean ? "인증이 필요합니다" : "Authentication required"
  }
  var unauthorizedDescription: String {
    isKorean
      ? "세션이 만료되었거나 인증이 거부되어 목표 조회를 중단했습니다."
      : "Your session expired or was rejected. Objective access was stopped."
  }
  var forbiddenTitle: String {
    isKorean ? "접근 권한이 없습니다" : "Access denied"
  }
  var forbiddenDescription: String {
    isKorean
      ? "현재 권한으로는 목표 보드를 조회할 수 없습니다."
      : "Your current access grade cannot read the objective board."
  }
  var sessionReplacedTitle: String {
    isKorean ? "세션이 변경되었습니다" : "Session changed"
  }
  var sessionReplacedDescription: String {
    isKorean
      ? "콘솔 연결 또는 세션이 교체되어 이전 목표 데이터를 비웠습니다."
      : "The console connection or session changed. Previous objective data was cleared."
  }
  var commodoreRemovedTitle: String {
    isKorean ? "사령관을 찾을 수 없습니다" : "Commodore unavailable"
  }
  var commodoreRemovedDescription: String {
    isKorean
      ? "이 사령관은 현재 목록에서 확인할 수 없어 목표 표시를 중단했습니다."
      : "This commodore is no longer available on the current roster."
  }
  var reconnectingTitle: String {
    isKorean ? "연결을 다시 맞추는 중..." : "Reconnecting..."
  }
  var reconnectingDescription: String {
    isKorean
      ? "최신 목표 보드를 확인하는 동안 이전 내용을 가렸습니다."
      : "Previous content is hidden while confirming the latest objective board."
  }

  func describeTransientError(_ error: ObjectiveLoadError) -> String {
    switch error {
    case .client(let clientError):
      return ConnectionStrings(isKorean: isKorean).describe(clientError)
    case .httpStatus(let code):
      return isKorean ? "목표를 불러오지 못했습니다. (HTTP \(code))" : "Failed to load objectives (HTTP \(code))."
    case .invalidResponse:
      return isKorean ? "목표 응답을 해석할 수 없습니다." : "Could not parse the objectives response."
    case .unauthorized:
      return unauthorizedDescription
    case .forbidden:
      return forbiddenDescription
    case .commodoreMismatch:
      return commodoreMismatchDescription
    }
  }

  // MARK: - Objective Actions & Sheets

  var createObjectiveAction: String { isKorean ? "새 목표" : "New objective" }
  var createObjectiveTitle: String { isKorean ? "새 목표 만들기" : "Create objective" }
  var createButton: String { isKorean ? "만들기" : "Create" }
  var cancelButton: String { isKorean ? "취소" : "Cancel" }
  var saveButton: String { isKorean ? "저장" : "Save" }
  var confirmButton: String { isKorean ? "확인" : "Confirm" }
  var sendButton: String { isKorean ? "보내기" : "Send" }
  var workingStatus: String { isKorean ? "처리 중..." : "Working..." }

  var commodoreFieldLabel: String { isKorean ? "사령관" : "Commodore" }
  var theaterFieldLabel: String { isKorean ? "작업 영역" : "Theater" }
  var titleFieldLabel: String { isKorean ? "목표 제목" : "Objective title" }
  var titlePlaceholder: String { isKorean ? "무엇을 달성할까요?" : "What should be achieved?" }
  var briefFieldLabel: String { isKorean ? "브리핑 (선택)" : "Briefing (optional)" }
  var briefPlaceholder: String { isKorean ? "배경이나 참고 사항을 입력하세요" : "Add context or background notes" }
  var todayToggleLabel: String { isKorean ? "오늘 목표" : "Today" }
  var noTheaterAvailable: String {
    isKorean ? "선택한 사령관에 사용 가능한 작업 영역이 없습니다." : "No theater is available for the selected commodore."
  }

  var editObjectiveAction: String { isKorean ? "편집" : "Edit" }
  var editObjectiveTitle: String { isKorean ? "목표 편집" : "Edit objective" }
  var planAction: String { isKorean ? "계획 요청" : "Request plan" }
  var replanAction: String { isKorean ? "다시 구상" : "Replan" }
  var planSheetTitle: String { isKorean ? "계획 요청" : "Request plan" }
  var planContextPlaceholder: String { isKorean ? "지휘관에게 전할 계획 지침 (선택)" : "Planning guidance for the Commander (optional)" }
  var commenceAction: String { isKorean ? "개시" : "Commence" }
  var resumeAction: String { isKorean ? "재개" : "Resume" }
  var steerAction: String { isKorean ? "지시" : "Steer" }
  var steerSheetTitle: String { isKorean ? "지휘관에게 지시" : "Steer Commander" }
  var steerContextPlaceholder: String { isKorean ? "변경 사항이나 추가 지침 (선택)" : "Describe changes or guidance (optional)" }
  var stopAction: String { isKorean ? "중지" : "Stop" }
  var handOffAction: String { isKorean ? "검토로 넘기기" : "Hand off to review" }
  var completeAction: String { isKorean ? "완료" : "Complete" }
  var reopenAction: String { isKorean ? "다시 열기" : "Reopen" }
  var extendAction: String { isKorean ? "범위 넓히기" : "Extend scope" }
  var extendSheetTitle: String { isKorean ? "범위 넓히기" : "Extend objective" }
  var extendContextPlaceholder: String { isKorean ? "추가할 범위나 지시를 입력하세요 (필수)" : "Describe the expanded scope (required)" }
  var archiveAction: String { isKorean ? "보관" : "Archive" }

  var approveProposal: String { isKorean ? "승인" : "Approve" }
  var rejectProposal: String { isKorean ? "거절" : "Reject" }
  var approveAllProposals: String { isKorean ? "모두 승인" : "Approve all" }
  var returnToCommodoreAction: String { isKorean ? "사령관에게 돌려주기" : "Return to Commodore" }
  var personHoldBannerTitle: String { isKorean ? "사령관이 확인을 넘겼습니다" : "Handed over by Commodore" }

  func proposalKindLabel(_ kind: String) -> String {
    switch kind {
    case "add": return isKorean ? "추가 제안" : "Proposed addition"
    case "revise": return isKorean ? "수정 제안" : "Proposed revision"
    case "retire": return isKorean ? "제외 제안" : "Proposed retirement"
    case "recheck": return isKorean ? "재확인 제안" : "Proposed recheck"
    default: return kind
    }
  }

  func personHoldTargetLabel(_ target: String) -> String {
    switch target {
    case "criteria": return isKorean ? "달성 기준 제안" : "Criteria proposals"
    case "review": return isKorean ? "완료 검토" : "Completion review"
    case "followup": return isKorean ? "후속 목표" : "Follow-ups"
    default: return target
    }
  }

  var launchUnavailableReason: String {
    isKorean ? "지금은 지휘관을 기동할 수 없습니다." : "Commander launch is currently unavailable."
  }
  var criteriaPendingReason: String {
    isKorean ? "대기 중인 달성 기준 제안을 먼저 처리해야 합니다." : "Resolve pending criteria proposals first."
  }
  var steerRequiredReason: String {
    isKorean ? "보드 변경 사항을 지휘관에게 먼저 지시해 주세요." : "Steer the Commander with your board changes first."
  }

  var stopConfirmTitle: String { isKorean ? "목표 실행을 중지할까요?" : "Stop this objective?" }
  var stopConfirmMessage: String {
    isKorean
      ? "지휘관과 모든 구성원의 현재 실행을 중단합니다. 편성과 기록은 유지됩니다."
      : "Interrupts the Commander and all members. The roster and history are preserved."
  }
  var completeConfirmTitle: String { isKorean ? "목표를 완료할까요?" : "Complete this objective?" }
  var completeConfirmMessage: String {
    isKorean ? "목표를 완료 상태로 전환합니다." : "Marks this objective as completed."
  }
  var reopenConfirmTitle: String { isKorean ? "목표를 다시 열까요?" : "Reopen this objective?" }
  var reopenConfirmMessage: String {
    isKorean ? "완료된 목표를 다시 진행 상태로 돌립니다." : "Reopens this completed objective."
  }
  var handOffConfirmTitle: String { isKorean ? "검토 대기로 넘길까요?" : "Hand off to review?" }
  var handOffConfirmMessage: String {
    isKorean ? "회고 없이 검토 대기 상태로 넘깁니다." : "Moves the objective to review without a retrospective."
  }
  var archiveConfirmTitle: String { isKorean ? "목표를 보관할까요?" : "Archive this objective?" }
  var archiveConfirmMessage: String {
    isKorean ? "보관함으로 옮기며 나중에 복원할 수 있습니다." : "Moves the objective to the archive; it can be restored later."
  }
  var returnHoldConfirmTitle: String { isKorean ? "사령관에게 돌려줄까요?" : "Return to Commodore?" }
  var returnHoldConfirmMessage: String {
    isKorean ? "넘겨받은 항목을 사령관이 다시 처리하도록 돌려줍니다." : "Returns the held item so the Commodore can handle it."
  }

  func commenceConfirmTitle(isResume: Bool) -> String {
    isResume
      ? (isKorean ? "목표를 재개할까요?" : "Resume this objective?")
      : (isKorean ? "목표를 개시할까요?" : "Commence this objective?")
  }

  func commenceConfirmMessage(memberCount: Int, isResume: Bool) -> String {
    if isResume {
      return isKorean ? "지휘관과 구성원을 다시 깨워 작업을 이어갑니다." : "Wakes the Commander and members to resume work."
    }
    if memberCount > 0 {
      return isKorean
        ? "지휘관과 대원 \(memberCount)명을 기동해 목표를 개시합니다."
        : "Launches the Commander and \(memberCount) \(memberCount == 1 ? "member" : "members") to start."
    }
    return isKorean ? "지휘관을 기동해 목표를 개시합니다." : "Launches the Commander to start this objective."
  }

  func startFailedMembersNotice(_ roles: [String]) -> String {
    let joined = roles.joined(separator: ", ")
    return isKorean
      ? "일부 구성원을 기동하지 못했습니다 (\(roles.count)명): \(joined)"
      : "Some members failed to launch (\(roles.count)): \(joined)"
  }

  var actionCompletedNotice: String { isKorean ? "요청을 반영했습니다." : "Action completed." }

  func describeServerErrorCode(_ code: String) -> String {
    switch code {
    case "objective_busy":
      return isKorean ? "지휘관이나 구성원이 작업 중이어서 지금은 실행할 수 없습니다." : "Cannot run while the Commander or a member is working."
    case "slot_taken":
      return isKorean ? "다른 세션이 자리를 사용 중입니다." : "Another session is already using this slot."
    case "session_awaiting_input":
      return isKorean ? "응답 대기 중인 결정이 있어 먼저 처리해야 합니다." : "Awaiting input on a pending decision first."
    case "launch_failed":
      return isKorean ? "지휘관에게 요청을 전달하지 못했습니다." : "Failed to deliver request to the Commander."
    case "claude_trust_required":
      return isKorean ? "작업 폴더 신뢰 승인이 필요합니다." : "Workspace trust approval is required."
    case "launch_unavailable":
      return launchUnavailableReason
    case "objective_done":
      return isKorean ? "이미 완료된 목표입니다." : "This objective is already completed."
    case "criteria_pending":
      return criteriaPendingReason
    case "criteria_not_planning":
      return isKorean ? "계획 단계가 아니어서 기준 제안을 처리할 수 없습니다." : "Cannot resolve criteria proposals outside planning."
    case "followup_changed":
      return isKorean ? "후속 후보 내용이 바뀌었습니다. 다시 확인해 주세요." : "Follow-up candidate changed. Please review again."
    case "steer_required":
      return steerRequiredReason
    case "not_in_review":
      return isKorean ? "검토 대기 상태가 아닙니다." : "This objective is not awaiting review."
    case "not_awaiting_handoff":
      return isKorean ? "인계 대기 상태가 아닙니다." : "This objective is not awaiting hand-off."
    case "unknown_objective", "unknown_proposal", "unknown_followup", "unknown_member":
      return isKorean ? "대상을 찾을 수 없습니다. 보드를 새로고침해 주세요." : "Target not found. Please refresh the board."
    case "invalid_request", "invalid_objectiveRecord":
      return isKorean ? "입력 값이 올바르지 않습니다." : "Invalid request input."
    default:
      return isKorean ? "요청을 처리하지 못했습니다. (\(code))" : "Action failed (\(code))."
    }
  }

  func describeActionError(_ error: ObjectiveActionError) -> String {
    switch error {
    case .serverCode(let code):
      return describeServerErrorCode(code)
    case .load(let loadError):
      return describeTransientError(loadError)
    case .invalidInput(let message):
      return message
    case .partialCreate(_, let message):
      return isKorean ? "목표는 생성됐지만 저장을 확인하지 못했습니다. \(message)" : "Objective created, but the changes could not be confirmed. \(message)"
    }
  }

  // MARK: - Accessibility

  func criterionStateAccessibility(isMet: Bool) -> String {
    isMet ? (isKorean ? "충족됨" : "Met") : (isKorean ? "미충족" : "Not met")
  }

  func missionStateAccessibility(done: Bool) -> String {
    done ? (isKorean ? "완료된 임무" : "Completed mission") : (isKorean ? "진행 중인 임무" : "Open mission")
  }
}

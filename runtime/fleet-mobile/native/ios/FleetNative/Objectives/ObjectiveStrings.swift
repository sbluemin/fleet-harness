import Foundation

struct ObjectiveStrings: Sendable {
  let isKorean: Bool

  static var current: ObjectiveStrings {
    ObjectiveStrings(locale: FleetAppLanguage.resolvedLocaleIdentifier)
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
  var boardSearchPlaceholder: String { isKorean ? "목표·브리핑·사령관 검색" : "Search objectives, brief, commodore" }
  var clearSearchAccessibility: String { isKorean ? "검색어 지우기" : "Clear search" }
  var filterButtonTitle: String { isKorean ? "필터" : "Filter" }
  var filterSheetTitle: String { isKorean ? "보드 필터" : "Board filters" }
  var filterQuickSectionTitle: String { isKorean ? "빠른 조건" : "Quick filters" }
  var filterOnlyAttention: String { isKorean ? "확인 필요" : "Needs attention" }
  var filterOnlyDue: String { isKorean ? "기한 있음" : "Has due date" }
  var filterOnlyOverdue: String { isKorean ? "기한 지남" : "Overdue" }
  var filterCommodoreSearchPlaceholder: String { isKorean ? "사령관 이름 검색" : "Search commodores" }
  var filterCommodoreNoMatch: String { isKorean ? "일치하는 사령관이 없습니다." : "No matching commodores." }
  var filterClearAll: String { isKorean ? "초기화" : "Clear all" }
  var filterDone: String { isKorean ? "완료" : "Done" }
  var filterActiveLabel: String { isKorean ? "적용된 필터" : "Active filters" }
  var filterNoMatchesTitle: String { isKorean ? "조건에 맞는 목표가 없습니다" : "No matching objectives" }
  var filterResetAction: String { isKorean ? "필터 초기화" : "Reset filters" }
  var matchBriefLabel: String { isKorean ? "브리핑" : "Briefing" }
  var matchContextLabel: String { isKorean ? "맥락" : "Context" }

  func filterCommodoreSectionTitle(_ count: Int) -> String {
    isKorean ? "사령관 \(count)" : "Commodores (\(count))"
  }

  func filterSelectedCount(_ count: Int) -> String {
    isKorean ? "\(count)명 선택됨" : "\(count) selected"
  }

  func filterScopeSummary(shown: Int, total: Int) -> String {
    isKorean ? "\(shown) / \(total)" : "\(shown) of \(total)"
  }

  func filterNoMatchesQueryTitle(_ query: String) -> String {
    isKorean ? "'\(query)' 검색 결과가 없습니다" : "No matches for \"\(query)\""
  }

  func filterNoMatchesDescription(total: Int) -> String {
    isKorean
      ? "전체 \(total)건 중 현재 조건과 일치하는 목표가 없습니다."
      : "None of the \(total) objectives match the current filters."
  }

  func filterRemoveChipAccessibility(_ label: String) -> String {
    isKorean ? "\(label) 필터 해제" : "Remove \(label) filter"
  }

  func dueOverdueBadge(_ shortDate: String) -> String {
    isKorean ? "기한 지남 · \(shortDate)" : "Overdue · \(shortDate)"
  }

  func dueShortBadge(_ shortDate: String) -> String {
    isKorean ? "마감 \(shortDate)" : "Due \(shortDate)"
  }

  // MARK: - Board Review Queue & Decision Packet (B-13)

  var boardModeBoard: String { isKorean ? "보드" : "Board" }
  var boardModeTriage: String { isKorean ? "검토 대기함" : "Review queue" }
  var triageStartContinuousAction: String { isKorean ? "연속 처리 시작" : "Start review queue" }
  func triageBannerTitle(count: Int) -> String {
    if isKorean { return "확인할 일 \(count)건" }
    return count == 1 ? "1 item to review" : "\(count) items to review"
  }
  var triageYourTurnSection: String { isKorean ? "내 차례" : "Your turn" }
  var triageNeedsAttentionSection: String { isKorean ? "확인 필요" : "Needs attention" }
  var triageEmptyTitle: String { isKorean ? "검토할 항목이 없습니다" : "Nothing awaiting review" }
  var triageEmptyDescription: String {
    isKorean
      ? "열린 사령관 질문이나 검토·기한 초과 목표가 생기면 여기에 모입니다."
      : "Open commodore questions, review handoffs, and overdue objectives appear here."
  }
  var triageBackToList: String { isKorean ? "목록으로" : "Back to queue" }
  var triageBackToBoard: String { isKorean ? "보드로 돌아가기" : "Back to board" }
  var triageOpenDetail: String { isKorean ? "상세 열기" : "Open detail" }
  var triagePrevStep: String { isKorean ? "이전" : "Prev" }
  var triageNextStep: String { isKorean ? "다음" : "Next" }
  var triageSkipNext: String { isKorean ? "다음으로 건너뛰기" : "Skip to next" }
  var triageAdvancedNotice: String { isKorean ? "처리 완료 · 다음 항목으로 이동했습니다." : "Resolved · moved to next item." }
  var triageAllDoneTitle: String { isKorean ? "모든 대기 항목을 처리했습니다" : "All caught up" }
  var triageAllDoneDescription: String {
    isKorean
      ? "현재 필터 범위의 검토 대기 항목이 모두 정리되었습니다."
      : "There are no more items waiting in this review queue."
  }
  var triageAskBadge: String { isKorean ? "사령관 질문" : "Commodore question" }
  var triageAskHeading: String { isKorean ? "사령관이 답변을 기다리고 있습니다" : "Waiting for your reply" }
  var triageAskReplyAction: String { isKorean ? "사령관 대화에서 답하기" : "Reply in Commodore chat" }
  var triageAskLinkedBadge: String { isKorean ? "연결된 질문" : "Linked question" }
  var triageAskUnavailableHint: String {
    isKorean
      ? "사령관 대화 화면에서 이 질문에 답변할 수 있습니다."
      : "Open the Commodore conversation to answer this question."
  }
  var triageReasonSection: String { isKorean ? "대기 사유" : "Why it's waiting" }
  var triageContextSection: String { isKorean ? "임무 · 기준 · 결과물" : "Missions · Criteria · Results" }
  var triageRetroSection: String { isKorean ? "회고 · 결정 기록" : "Retrospective · Decisions" }
  var triageActionSection: String { isKorean ? "바로 결정" : "Decision" }
  var triageOverdueKind: String { isKorean ? "기한 지남" : "Overdue" }
  var triageAttentionKind: String { isKorean ? "확인 필요" : "Needs attention" }
  var triageDirectReviewHint: String {
    isKorean
      ? "결과와 후속 후보를 확인한 뒤 완료할 수 있습니다."
      : "Review the results and optional follow-ups before completing."
  }
  var triageNonHoldHint: String {
    isKorean
      ? "상세 화면에서 진행 상황이나 일정을 조정할 수 있습니다."
      : "Open details to adjust progress or schedule."
  }
  var triageAdoptSelectedAction: String { isKorean ? "선택한 후속 채택" : "Adopt selected" }
  var triageDiscardFollowupAction: String { isKorean ? "폐기" : "Discard" }
  var triageNoMissions: String { isKorean ? "등록된 임무가 없습니다." : "No missions yet." }
  var triageNoCriteria: String { isKorean ? "등록된 달성 기준이 없습니다." : "No criteria yet." }
  var triageNoResults: String { isKorean ? "봉인된 결과물이 없습니다." : "No sealed results yet." }
  var triageGuardHint: String { isKorean ? "항목 전환 확인 중…" : "Confirming item…" }

  var approveProposalConfirmTitle: String { isKorean ? "달성 기준 제안을 승인할까요?" : "Approve this criterion proposal?" }
  var approveProposalConfirmMessage: String {
    isKorean ? "제안된 변경을 목표의 달성 기준에 반영합니다." : "Applies this proposed change to the objective's criteria."
  }
  var approveAllProposalsConfirmTitle: String { isKorean ? "대기 중인 기준 제안을 모두 승인할까요?" : "Approve all pending proposals?" }
  var discardFollowupConfirmTitle: String { isKorean ? "후속 목표 후보를 폐기할까요?" : "Discard this follow-up candidate?" }
  var discardFollowupConfirmMessage: String {
    isKorean ? "폐기한 후속 후보는 채택 목록에서 제외됩니다." : "Discarded candidates are removed from adoption."
  }

  func triageProgressLabel(current: Int, total: Int) -> String {
    "\(current) / \(total)"
  }

  func triageQueueSummary(asks: Int, objectives: Int) -> String {
    if isKorean {
      return "질문 \(asks) · 목표 \(objectives)"
    }
    return "\(asks) \(asks == 1 ? "question" : "questions") · \(objectives) \(objectives == 1 ? "objective" : "objectives")"
  }

  func triageAskQuestionCount(_ count: Int) -> String {
    isKorean ? "문항 \(count)개" : "\(count) questions"
  }

  func triageResolvedCountLabel(_ count: Int) -> String {
    isKorean ? "이번 흐름에서 \(count)건 처리했습니다." : "Resolved \(count) \(count == 1 ? "item" : "items") in this session."
  }

  func triageCompleteWithFollowupsAction(_ count: Int) -> String {
    isKorean ? "완료 · 후속 \(count)건 채택" : "Complete · adopt \(count)"
  }

  func triageCompleteWithFollowupsMessage(_ count: Int) -> String {
    isKorean
      ? "목표를 완료하고 선택한 후속 목표 \(count)건을 함께 생성합니다."
      : "Completes this objective and creates \(count) selected follow-up \(count == 1 ? "objective" : "objectives")."
  }

  func approveAllProposalsConfirmMessage(_ count: Int) -> String {
    isKorean
      ? "대기 중인 기준 제안 \(count)건을 한 번에 승인합니다."
      : "Approves all \(count) pending criteria proposals at once."
  }

  func triageShowAllMissions(_ total: Int) -> String {
    isKorean ? "임무 \(total)개 모두 보기" : "Show all \(total) missions"
  }

  func triageShowAllDecisions(_ total: Int) -> String {
    isKorean ? "결정 \(total)건 모두 보기" : "Show all \(total) decisions"
  }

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
  var sharedFolderTitle: String { isKorean ? "공유 폴더" : "Shared folder" }
  var stoppedStatusLabel: String { isKorean ? "중지됨" : "Stopped" }
  var noneLabel: String { isKorean ? "없음" : "None" }
  var retrospectiveTitle: String { isKorean ? "인계 회고" : "Retrospective" }
  var wentWellTitle: String { isKorean ? "잘한 점" : "Went well" }
  var fellShortTitle: String { isKorean ? "아쉬운 점" : "Fell short" }
  var commanderRole: String { isKorean ? "지휘관" : "Commander" }
  var commanderBrief: String {
    isKorean ? "임무를 조율하고 결과를 종합합니다." : "Coordinates missions and synthesizes results."
  }
  var soloCommanderBrief: String {
    isKorean ? "목표 전체를 계획하고 수행합니다." : "Plans and carries out the whole objective."
  }
  var membersSectionTitle: String { isKorean ? "구성원" : "Members" }
  var addMemberAction: String { isKorean ? "구성원 추가" : "Add member" }
  var editMemberTitle: String { isKorean ? "구성원 편집" : "Edit member" }
  var memberRoleLabel: String { isKorean ? "역할" : "Role" }
  var memberRolePlaceholder: String { isKorean ? "예: 구현 담당, 검증 담당" : "e.g. Implementer, Verifier" }
  var memberBriefLabel: String { isKorean ? "설명 (선택)" : "Brief (optional)" }
  var memberBriefPlaceholder: String { isKorean ? "맡을 역할과 주의 사항 (최대 300자)" : "Responsibilities and context (max 300 chars)" }
  var memberRemoveAction: String { isKorean ? "삭제" : "Remove" }
  var memberRemoveConfirmTitle: String { isKorean ? "구성원을 삭제할까요?" : "Remove this member?" }
  var memberProposedByCommander: String { isKorean ? "지휘관 제안" : "Proposed" }
  var memberNoBrief: String { isKorean ? "설명 없음" : "No brief" }
  var memberStatusWorking: String { isKorean ? "작업 중" : "Working" }
  var memberStatusAwaiting: String { isKorean ? "입력 대기" : "Awaiting" }
  var memberStatusIdle: String { isKorean ? "쉬는 중" : "Idle" }
  var memberStatusDormant: String { isKorean ? "휴면" : "Dormant" }
  var memberStatusArchived: String { isKorean ? "보관됨" : "Archived" }
  var memberStatusFailed: String { isKorean ? "실패" : "Failed" }
  var memberNoReportToolNotice: String {
    isKorean
      ? "이 세션은 보고 도구(message)를 제공하지 않아 직접 보고가 누락될 수 있습니다."
      : "This session has no report tool; direct reports may not arrive."
  }
  var memberFailureDetailsTitle: String { isKorean ? "실패 진단 원문" : "Failure diagnostics" }
  var memberNextCauseTitle: String { isKorean ? "모델 전환 실패 원문" : "Model switch failure details" }
  var modelSheetTitle: String { isKorean ? "모델 · 강도 설정" : "Model & effort" }
  var modelRoutingLabel: String { isKorean ? "라우팅" : "Routing" }
  var modelRoutingHint: String { isKorean ? "기동 시 상황에 맞는 모델을 자동으로 고릅니다." : "Automatically picks a model at launch." }
  var modelDefaultLabel: String { isKorean ? "기본" : "Default" }
  var modelEffortAutoLabel: String { isKorean ? "자동" : "Auto" }
  var modelEffortSectionTitle: String { isKorean ? "추론 강도" : "Effort" }
  var modelRosterLoading: String { isKorean ? "모델 목록을 불러오는 중..." : "Loading model roster..." }
  var modelRosterEmpty: String { isKorean ? "선택 가능한 모델이 없습니다." : "No models available." }
  var modelApplyAction: String { isKorean ? "적용" : "Apply" }
  var modelNextTurnBadge: String { isKorean ? "턴 뒤 변경" : "Next turn" }
  var modelNextFailedBadge: String { isKorean ? "변경 실패" : "Switch failed" }
  var modelCancelReservationAction: String { isKorean ? "예약 취소" : "Cancel" }
  var modelDismissFailureAction: String { isKorean ? "닫기" : "Dismiss" }
  var modelSwitchImmediateHint: String {
    isKorean ? "지금 유휴/휴면 상태여서 선택 즉시 적용됩니다." : "Idle or dormant — applies immediately."
  }
  var modelSwitchNextTurnHint: String {
    isKorean ? "작업 중이어서 이번 턴이 끝난 뒤 적용됩니다." : "Currently working — applies after this turn."
  }
  var unplacedMissionHint: String {
    isKorean ? "미배치 · 선행 관계를 정하면 시작할 수 있습니다." : "Unplaced · assign prerequisites before starting."
  }
  var missionRecordsEmpty: String { isKorean ? "기록이 없습니다." : "No records yet." }

  func memberRemoveConfirmMessage(_ role: String) -> String {
    isKorean
      ? "\"\(role)\" 구성원을 명단에서 삭제합니다. 맡고 있던 임무는 지휘관 직접 담당으로 돌아갑니다."
      : "Removes \"\(role)\" from the roster. Assigned missions return to the Commander."
  }

  func memberAssignedMissionsCount(_ count: Int) -> String {
    isKorean ? "임무 \(count)개" : "\(count) \(count == 1 ? "mission" : "missions")"
  }

  func memberFailureSummary(count: Int) -> String {
    isKorean ? "최근 턴 실패 (\(count)회 연속)" : "Recent turn failed (\(count)x)"
  }

  func missionStateLabel(_ state: ObjectiveMissionState) -> String {
    switch state {
    case .done: return isKorean ? "완료" : "Done"
    case .running: return isKorean ? "진행 중" : "Running"
    case .awaiting: return isKorean ? "입력 대기" : "Awaiting"
    case .ready: return isKorean ? "준비됨" : "Ready"
    case .blocked: return isKorean ? "막힘" : "Blocked"
    case .unplaced: return isKorean ? "미배치" : "Unplaced"
    case .error: return isKorean ? "담당 오류" : "Owner failed"
    }
  }

  func missionRecordsCountLabel(_ count: Int) -> String {
    isKorean ? "기록 \(count)건" : "\(count) \(count == 1 ? "record" : "records")"
  }

  func missionPrerequisiteChip(_ number: Int) -> String {
    isKorean ? "선행 #\(number)" : "After #\(number)"
  }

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
  var planAction: String { isKorean ? "구상" : "Plan" }
  var replanAction: String { isKorean ? "다시 구상" : "Replan" }
  var planSheetTitle: String { isKorean ? "구상 요청" : "Request plan" }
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
  var annotateProposalAction: String { isKorean ? "메모" : "Annotate" }
  var annotateProposalEditAction: String { isKorean ? "메모 수정" : "Edit note" }
  var annotateProposalPlaceholder: String {
    isKorean ? "기준 제안에 남길 메모 (최대 300자)" : "Add a note to this proposal (max 300 chars)"
  }
  var annotateProposalDeleteAction: String { isKorean ? "메모 삭제" : "Remove note" }
  var criterionProposedByCommander: String { isKorean ? "지휘관 제안" : "Proposed by Commander" }
  var followupOriginLabel: String { isKorean ? "출처" : "Source" }
  var followupOriginDeleted: String { isKorean ? "원본 삭제됨" : "Original deleted" }
  var followupUserImpactLabel: String { isKorean ? "사용자 영향" : "User impact" }
  var followupBriefLabel: String { isKorean ? "브리핑" : "Briefing" }
  var followupNoEditHint: String {
    isKorean ? "후보는 생성 전에 수정하지 않고 선택하거나 폐기합니다." : "Select or discard candidates as-is before creation."
  }
  var followupOpenCreatedObjective: String { isKorean ? "목표 열기" : "Open objective" }
  var followupSectionTitle: String { isKorean ? "회고 · 후속 후보" : "Retrospective & follow-ups" }
  var evidenceSectionTitle: String { isKorean ? "증거 · 공유 폴더" : "Evidence & shared folder" }
  var completeSheetSubtitle: String {
    isKorean
      ? "함께 진행할 후속 후보를 고르면 완료와 동시에 새 목표를 만듭니다."
      : "Select any follow-up candidates to create them atomically when completing."
  }
  var returnToCommodoreAction: String { isKorean ? "사령관에게 돌려주기" : "Return to Commodore" }
  var personHoldBannerTitle: String { isKorean ? "사령관이 확인을 넘겼습니다" : "Handed over by Commodore" }

  func followupEvidenceCountLabel(_ count: Int) -> String {
    isKorean ? "근거 \(count)" : "Evidence \(count)"
  }

  func followupEvidenceKindLabel(_ kind: String) -> String {
    switch kind {
    case "file": return isKorean ? "파일" : "File"
    case "command": return isKorean ? "명령" : "Command"
    case "artifact": return isKorean ? "산출물" : "Artifact"
    default: return kind
    }
  }

  func followupDiscardedCountLabel(_ count: Int) -> String {
    isKorean ? "폐기됨 \(count)건" : "Discarded (\(count))"
  }

  func followupAdoptSelectedLabel(_ count: Int) -> String {
    isKorean ? "선택한 후속 \(count)건 채택" : "Adopt \(count) selected"
  }

  func actorApprovedPhrase(_ actor: ObjectiveActor?) -> String? {
    guard let actor, !actor.isHuman else { return nil }
    switch actor {
    case .human:
      return nil
    case .commander:
      return isKorean ? "지휘관이 승인함" : "Approved by Commander"
    case .commodore:
      return isKorean ? "사령관이 승인함" : "Approved by Commodore"
    case .objectiveRecord(_, let title):
      if let title, !title.isEmpty {
        return isKorean ? "「\(title)」 세션이 승인함" : "Approved by \"\(title)\""
      }
      return isKorean ? "다른 세션이 승인함" : "Approved by another session"
    }
  }

  func criterionSourceLabel(by: ObjectiveActor?, approver: ObjectiveActor?) -> String? {
    if case .commander = by {
      if let approved = actorApprovedPhrase(approver) {
        return "\(criterionProposedByCommander) · \(approved)"
      }
      return criterionProposedByCommander
    }
    guard let by, !by.isHuman else { return nil }
    switch by {
    case .human:
      return nil
    case .commander:
      return criterionProposedByCommander
    case .commodore:
      return isKorean ? "사령관 작성" : "Added by Commodore"
    case .objectiveRecord(_, let title):
      if let title, !title.isEmpty {
        return isKorean ? "「\(title)」 세션 작성" : "Added by \"\(title)\""
      }
      return isKorean ? "다른 세션 작성" : "Added by another session"
    }
  }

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
  func stopConfirmMessage(memberCount: Int) -> String {
    if memberCount == 0 {
      return isKorean ? "지휘관의 현재 실행을 중단합니다. 기록은 유지됩니다." : "Interrupts the Commander. The history is preserved."
    }
    return isKorean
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
    if isResume && memberCount == 0 {
      return isKorean ? "지휘관을 다시 깨워 작업을 이어갑니다." : "Wakes the Commander to resume work."
    }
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
    case "unknown_objective", "unknown_proposal", "unknown_followup", "unknown_member", "unknown_attachment":
      return isKorean ? "대상을 찾을 수 없습니다. 보드를 새로고침해 주세요." : "Target not found. Please refresh the board."
    case "attachment_too_large":
      return briefAttachmentTooLarge
    case "attachment_unsupported":
      return briefAttachmentUnsupported
    case "attachment_limit", "too_many_attachments":
      return briefAttachmentLimitReached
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

  // MARK: - Results Viewer & Shared Folder

  var sharedFolderLoading: String { isKorean ? "공유 폴더를 불러오는 중…" : "Loading shared folder…" }
  var sharedFolderEmpty: String { isKorean ? "아직 파일이 없어요." : "No files yet." }
  var sharedFolderFailed: String { isKorean ? "공유 폴더를 불러오지 못했어요." : "Couldn't load the shared folder." }
  var sharedFolderTruncated: String { isKorean ? "일부만 보여 드려요." : "Only part of the folder is listed." }
  var sharedNoPreview: String { isKorean ? "미리보기 없음" : "No preview available" }
  var sharedNoPreviewDetail: String {
    isKorean
      ? "이 파일 형식은 앱에서 미리 볼 수 없어요. 내려받아 다른 앱으로 열어 보세요."
      : "This file type cannot be previewed in-app. Download or share it to open in another app."
  }
  var fileViewerLoading: String { isKorean ? "파일을 불러오는 중…" : "Loading file…" }
  var fileViewerClose: String { isKorean ? "닫기" : "Close" }
  var fileViewerCopy: String { isKorean ? "복사" : "Copy" }
  var fileViewerCopied: String { isKorean ? "복사됨" : "Copied" }
  var fileViewerShare: String { isKorean ? "내보내기" : "Share" }
  var fileViewerDownload: String { isKorean ? "내려받기" : "Download" }
  var fileViewerDownloading: String { isKorean ? "내려받는 중…" : "Downloading…" }
  var fileViewerLoadMore: String { isKorean ? "더 불러오기" : "Load more" }
  var fileViewerReload: String { isKorean ? "처음부터 다시 불러오기" : "Reload from start" }
  var fileViewerChangedError: String {
    isKorean
      ? "파일 내용이 바뀌었어요. 처음부터 다시 불러와 주세요."
      : "This file changed while reading. Reload from the start."
  }
  var fileViewerInvalidImage: String {
    isKorean ? "이미지를 표시할 수 없어요." : "Couldn't display this image."
  }
  var fileViewerNotFound: String {
    isKorean ? "파일을 찾을 수 없어요." : "File not found."
  }
  var fileViewerOpenLink: String { isKorean ? "브라우저에서 열기" : "Open in browser" }
  var fileViewerOpenPr: String { isKorean ? "GitHub에서 열기" : "Open on GitHub" }
  var fileViewerUnsafeLink: String {
    isKorean ? "안전하지 않은 링크여서 열 수 없어요." : "This link cannot be opened safely."
  }
  var fileViewerArtifactNotice: String {
    isKorean
      ? "외부 Artifact 링크예요. 콘솔에 복사본을 보관하지 않고 기기 브라우저에서 열어요."
      : "External Artifact link. Console keeps no copy and opens it in your browser."
  }
  var fileViewerShareFailed: String {
    isKorean ? "파일을 내보내지 못했어요." : "Couldn't share this file."
  }
  var fileViewerTooLarge: String {
    isKorean ? "파일 크기가 너무 커서 앱에서 내려받을 수 없어요." : "This file is too large to download in-app."
  }

  func fileViewerOpenAccessibility(_ name: String) -> String {
    isKorean ? "\(name) 열기" : "Open \(name)"
  }

  func sharedGroupLabel(_ group: SharedFolderGroupId) -> String {
    switch group {
    case .image: return isKorean ? "이미지" : "Images"
    case .doc: return isKorean ? "문서" : "Documents"
    case .data: return isKorean ? "데이터" : "Data"
    case .log: return isKorean ? "로그" : "Logs"
    case .code: return isKorean ? "코드" : "Code"
    case .other: return isKorean ? "기타" : "Other"
    }
  }

  func fileViewerLoadedBytesLabel(loaded: Int, total: Int) -> String {
    if isKorean {
      return "\(formatBytes(loaded)) / \(formatBytes(total)) 불러옴"
    }
    return "Loaded \(formatBytes(loaded)) of \(formatBytes(total))"
  }

  func describeFileLoadError(code: String?, httpStatus: Int?) -> String {
    if code == "shared_file_changed" || httpStatus == 409 { return fileViewerChangedError }
    if code == "unknown_evidence" || code == "unknown_shared_file" || code == "unknown_objective" || httpStatus == 404 {
      return fileViewerNotFound
    }
    if httpStatus == 401 { return unauthorizedDescription }
    if httpStatus == 403 { return forbiddenDescription }
    if httpStatus == 413 { return fileViewerTooLarge }
    if let code {
      return isKorean ? "파일을 불러오지 못했어요. (\(code))" : "Couldn't load file (\(code))."
    }
    if let httpStatus {
      return isKorean ? "파일을 불러오지 못했어요. (HTTP \(httpStatus))" : "Couldn't load file (HTTP \(httpStatus))."
    }
    return isKorean ? "파일을 불러오지 못했어요." : "Couldn't load file."
  }

  // MARK: - Stage 4: Board Density, Create Launch Mode, Due Date, Attachments, File Nav, Retro Refs

  func latestCompletedMissionLine(_ title: String) -> String {
    isKorean ? "최근 완료 · \(title)" : "Last completed · \(title)"
  }

  func retroRefsCountBadge(_ count: Int) -> String {
    isKorean ? "지난 아쉬움 \(count)" : "\(count) past lessons"
  }

  var rowHasBriefLabel: String {
    isKorean ? "브리핑" : "Brief"
  }

  var rowMoreActionsAccessibility: String {
    isKorean ? "목표 작업" : "Objective actions"
  }

  func archivedCompletedHeader(count: Int) -> String {
    isKorean ? "보관된 완료 목표 \(count)" : "Archived completed (\(count))"
  }

  var archivedCompletedLoading: String {
    isKorean ? "보관된 완료 목표를 불러오는 중…" : "Loading archived completed…"
  }

  var createLaunchModeSection: String {
    isKorean ? "생성 후 실행 방식" : "After creating"
  }

  func createLaunchModeLabel(_ mode: ObjectiveCreateLaunchMode) -> String {
    switch mode {
    case .registerOnly: return isKorean ? "등록만" : "Register only"
    case .plan: return isKorean ? "바로 구상" : "Plan right away"
    case .commence: return isKorean ? "바로 개시" : "Start right away"
    }
  }

  var dueDateSectionLabel: String {
    isKorean ? "마감일" : "Due date"
  }

  var dueDateToggleLabel: String {
    isKorean ? "마감일 설정" : "Set due date"
  }

  var dueDateClearAction: String {
    isKorean ? "마감일 해제" : "Clear due date"
  }

  var scheduleBusyLockedNotice: String {
    isKorean
      ? "지휘관이 작업 중이라 마감일과 오늘 설정을 바꿀 수 없어요."
      : "Due date and Today can't be changed while the commander is working."
  }

  var briefAttachmentsTitle: String {
    isKorean ? "브리핑 이미지" : "Brief images"
  }

  func briefAttachmentsCountLabel(count: Int, max: Int = 20) -> String {
    isKorean ? "\(count)/\(max)장" : "\(count)/\(max)"
  }

  var briefAttachmentAddAction: String {
    isKorean ? "이미지 추가" : "Add image"
  }

  var briefAttachmentUploading: String {
    isKorean ? "업로드 중…" : "Uploading…"
  }

  func briefAttachmentBadge(_ number: Int) -> String {
    isKorean ? "이미지 \(number)" : "Image \(number)"
  }

  var briefAttachmentDeleteConfirmTitle: String {
    isKorean ? "이미지를 삭제할까요?" : "Remove this image?"
  }

  func briefAttachmentDeleteConfirmMessage(_ name: String) -> String {
    isKorean
      ? "\"\(name)\" 이미지를 브리핑 첨부에서 삭제합니다."
      : "Remove \"\(name)\" from the brief attachments."
  }

  var briefAttachmentDeleteAction: String {
    isKorean ? "삭제" : "Remove"
  }

  var briefAttachmentLimitReached: String {
    isKorean ? "이미지는 목표당 최대 20장까지 첨부할 수 있어요." : "Up to 20 images can be attached per objective."
  }

  var briefAttachmentTooLarge: String {
    isKorean ? "이미지는 10MB 이하만 첨부할 수 있어요." : "Images must be 10 MB or smaller."
  }

  var briefAttachmentUnsupported: String {
    isKorean ? "PNG, JPEG, WebP, GIF 이미지만 첨부할 수 있어요." : "Only PNG, JPEG, WebP, or GIF images are supported."
  }

  var fileViewerPreviousAction: String {
    isKorean ? "이전 파일" : "Previous file"
  }

  var fileViewerNextAction: String {
    isKorean ? "다음 파일" : "Next file"
  }

  var prStaleBadge: String {
    isKorean ? "오래됨" : "Stale"
  }

  func prLinkedMissionBadge(_ number: Int) -> String {
    isKorean ? "임무 #\(number)" : "Mission #\(number)"
  }

  func prErrorCodeLabel(_ code: String) -> String {
    switch code {
    case "gh_unavailable": return isKorean ? "gh CLI 없음" : "gh unavailable"
    case "auth_required": return isKorean ? "GitHub 인증 필요" : "GitHub auth required"
    case "forbidden": return isKorean ? "접근 권한 없음" : "Access forbidden"
    case "not_found_or_forbidden": return isKorean ? "찾을 수 없거나 권한 없음" : "Not found or forbidden"
    case "rate_limited": return isKorean ? "GitHub 요청 한도 초과" : "GitHub rate limited"
    case "timeout": return isKorean ? "조회 시간 초과" : "Lookup timed out"
    case "network": return isKorean ? "네트워크 오류" : "Network error"
    case "invalid_response": return isKorean ? "응답 형식 오류" : "Invalid response"
    default: return isKorean ? "조회 실패 (\(code))" : "Lookup failed (\(code))"
    }
  }

  var retroRefsSectionTitle: String {
    isKorean ? "반영된 지난 아쉬움" : "Applied past lessons"
  }

  var retroRefsLoading: String {
    isKorean ? "출처 목표를 불러오는 중…" : "Loading source objective…"
  }

  var retroRefsSourceMissing: String {
    isKorean ? "출처 목표를 찾을 수 없어요." : "Source objective could not be found."
  }

  func retroRefsPartialMissing(_ count: Int) -> String {
    isKorean ? "원문 \(count)건을 찾지 못했어요." : "\(count) referenced item(s) could not be found."
  }

  var retroRefsArchivedBadge: String {
    isKorean ? "보관됨" : "Archived"
  }

  var retroRefsEmptySource: String {
    isKorean ? "일치하는 아쉬움 기록이 없어요." : "No matching retrospective items found."
  }

  func handoffNoRetrospectiveNotice(by actor: ObjectiveActor?) -> String {
    guard let actor else {
      return isKorean ? "지휘관이 회고를 남기지 않았어요." : "Commander handed off without a retrospective."
    }
    switch actor {
    case .commander:
      return isKorean ? "지휘관이 회고를 남기지 않았어요." : "Commander handed off without a retrospective."
    case .human:
      return isKorean ? "사람이 회고 없이 인계했어요." : "Handed off by a person without a retrospective."
    case .commodore:
      return isKorean ? "사령관이 회고 없이 인계했어요." : "Handed off by the commodore without a retrospective."
    case .objectiveRecord(_, let title):
      if let title, !title.isEmpty {
        return isKorean ? "「\(title)」에서 회고 없이 인계했어요." : "Handed off from \"\(title)\" without a retrospective."
      }
      return isKorean ? "회고 없이 인계했어요." : "Handed off without a retrospective."
    }
  }

  func handoffActorSubtitle(by actor: ObjectiveActor?) -> String? {
    guard let actor else { return nil }
    switch actor {
    case .commander:
      return nil
    case .human:
      return isKorean ? "인계자 · 사람" : "Handed off by person"
    case .commodore:
      return isKorean ? "인계자 · 사령관" : "Handed off by commodore"
    case .objectiveRecord(_, let title):
      if let title, !title.isEmpty {
        return isKorean ? "인계자 · \(title)" : "Handed off by \(title)"
      }
      return nil
    }
  }
}

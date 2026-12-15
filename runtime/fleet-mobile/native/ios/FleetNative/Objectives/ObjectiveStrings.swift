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

  // MARK: - Accessibility

  func criterionStateAccessibility(isMet: Bool) -> String {
    isMet ? (isKorean ? "충족됨" : "Met") : (isKorean ? "미충족" : "Not met")
  }

  func missionStateAccessibility(done: Bool) -> String {
    done ? (isKorean ? "완료된 임무" : "Completed mission") : (isKorean ? "진행 중인 임무" : "Open mission")
  }
}

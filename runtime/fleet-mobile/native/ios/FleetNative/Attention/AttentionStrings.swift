import Foundation

struct AttentionStrings: Sendable, Equatable {
  let isKorean: Bool

  static var current: AttentionStrings {
    AttentionStrings(locale: FleetAppLanguage.resolvedLocaleIdentifier)
  }

  init(locale: String) {
    self.isKorean = locale.lowercased().hasPrefix("ko")
  }

  init(isKorean: Bool) {
    self.isKorean = isKorean
  }

  // MARK: - Home & Full List

  var needsAttention: String { isKorean ? "확인 필요" : "Needs attention" }
  var seeAll: String { isKorean ? "모두 보기" : "See all" }
  var back: String { isKorean ? "뒤로" : "Back" }
  var openMenu: String { isKorean ? "메뉴 열기" : "Open menu" }
  var listEmpty: String { isKorean ? "지금 확인할 것이 없어요." : "Nothing needs your attention." }
  var listNote: String {
    isKorean
      ? "허용 요청은 남은 시간이 짧은 순으로 보여요. 답하면 이 목록에서 빠져요."
      : "Permission requests with the least time left come first. Answering removes them from this list."
  }

  func attentionCountAccessibility(_ count: Int) -> String {
    isKorean ? "확인 필요 \(count)건" : "\(count) needing attention"
  }

  func remainingCompact(_ seconds: Int) -> String {
    let formatted = Self.formatTime(seconds)
    return isKorean ? "\(formatted) 남음" : "\(formatted) left"
  }

  // MARK: - 6s Request Banner

  var bannerOpen: String { isKorean ? "열기" : "Open" }
  var bannerDismiss: String { isKorean ? "알림 닫기" : "Dismiss notice" }
  var bannerDefaultTitle: String { isKorean ? "새 컴퓨터 사용 요청" : "New computer use request" }

  func bannerTitle(for title: String) -> String {
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return bannerDefaultTitle }
    return isKorean ? "「\(trimmed)」 허용 요청" : "“\(trimmed)” permission request"
  }

  func bannerComputerSubtitle(secondsLeft: Int) -> String {
    let time = Self.formatTime(secondsLeft)
    return isKorean ? "컴퓨터 사용 · \(time) 남음" : "Computer use · \(time) left"
  }

  var bannerAnnouncement: String {
    isKorean
      ? "새 승인 요청: 지휘관이 컴퓨터 사용을 기다리고 있어요."
      : "New approval: a commander is waiting for computer use."
  }

  // MARK: - Approval Panel

  var approvalTitle: String { isKorean ? "승인" : "Approvals" }
  var approvalClose: String { isKorean ? "승인 목록 닫기" : "Close approvals" }
  var approvalEmpty: String { isKorean ? "지금 답할 요청이 없어요" : "Nothing to answer right now" }
  var approvalEmptyMore: String {
    isKorean
      ? "컴퓨터 사용 요청이나 사령관 설명 제안이 오면 여기에 모여요."
      : "Computer use requests and commodore description proposals show up here."
  }
  var approvalNowSection: String { isKorean ? "지금 답하기" : "Answer now" }
  var approvalNowNote: String {
    isKorean ? "시간이 지나면 저절로 거절돼요" : "Declined on its own when time runs out"
  }
  var approvalWaitingSection: String { isKorean ? "답을 기다려요" : "Waiting for an answer" }
  var approvalWaitingNote: String {
    isKorean ? "답할 때까지 남아요" : "Stays until you answer"
  }
  var readOnlyNotice: String {
    isKorean
      ? "모니터링 권한에서는 요청을 확인만 할 수 있어요."
      : "Monitoring access is read-only. You can inspect requests, not answer them."
  }
  var submittingLabel: String { isKorean ? "전송 중..." : "Sending..." }
  var expiredLabel: String { isKorean ? "시간 만료됨" : "Expired" }
  var targetLoadingLabel: String { isKorean ? "대상 확인 중..." : "Loading target..." }
  var targetUnverifiedLabel: String { isKorean ? "대상 확인 불가" : "Unverified target" }
  var targetLoadingNotice: String {
    isKorean
      ? "요청 대상과 요청자 정보를 불러오는 중이에요. 확인이 끝나면 응답할 수 있어요."
      : "Loading target and requester details. Actions unlock once verified."
  }
  var targetUnverifiedNotice: String {
    isKorean
      ? "요청 대상이나 요청자를 확인할 수 없어 오인 승인을 막기 위해 응답이 비활성화됐어요."
      : "Target or requester details could not be verified, so actions are disabled."
  }

  func approvalHeadCount(_ count: Int) -> String {
    isKorean ? "답할 요청 \(count)건" : "\(count) to answer"
  }

  // MARK: - Computer Use Card

  var computerTitle: String { isKorean ? "컴퓨터 사용 요청" : "Computer use request" }
  var computerLead: String {
    isKorean ? "이 컴퓨터의 앱을 조작하려 해요." : "It wants to operate apps on this computer."
  }
  var computerEffect: String {
    isKorean
      ? "계속 허용은 이 목표의 스위치를 켜고, 끌 때까지 유지돼요."
      : "Keep allowing turns this objective's switch on until you turn it off."
  }
  var toolsLabel: String { isKorean ? "요청 도구" : "Requested tools" }
  var requestedByLabel: String { isKorean ? "요청자" : "Requested by" }
  var objectiveLabel: String { isKorean ? "목표" : "Objective" }
  var deny: String { isKorean ? "거절" : "Decline" }
  var alwaysAllow: String { isKorean ? "계속 허용" : "Keep allowing" }

  func computerFrom(_ objectiveId: String) -> String {
    isKorean ? "지휘관 · \(objectiveId)" : "Commander · \(objectiveId)"
  }

  // MARK: - Description Proposal Card

  var descriptionTitle: String { isKorean ? "사령관 설명 변경 제안" : "Commodore description change" }
  var descriptionLoading: String {
    isKorean ? "기존 설명을 불러오는 중이에요..." : "Loading the current description..."
  }
  var descriptionNowLabel: String { isKorean ? "지금" : "Now" }
  var descriptionAfterLabel: String { isKorean ? "바뀐 뒤" : "After" }
  var descriptionNone: String { isKorean ? "없음" : "None" }
  var descriptionReplaced: String {
    isKorean ? "이전 제안을 대신하는 새 제안이에요." : "This replaces the previous proposal."
  }
  var reject: String { isKorean ? "거절" : "Decline" }
  var approve: String { isKorean ? "승인" : "Approve" }

  func proposerTo(from: String, to: String) -> String {
    "\(from) → \(to)"
  }

  // MARK: - Commodore Question Card

  var returnToList: String { isKorean ? "목록으로" : "Back to list" }
  var submitFailure: String { isKorean ? "전송을 확인하지 못했어요. 다시 시도해 주세요." : "Couldn’t confirm your response. Please try again." }
  var fillPrevious: String { isKorean ? "이전 답 채우기" : "Use previous answer" }
  var previousAnswer: String { isKorean ? "이전 답" : "Previous answer" }
  var questionCardTitle: String { isKorean ? "확인 질문" : "Question" }
  var questionReasonLabel: String { isKorean ? "질문 배경" : "Reason" }
  var questionMultiHint: String { isKorean ? "복수 선택 (최대 4개)" : "Select up to 4" }
  var questionSingleHint: String { isKorean ? "하나 선택" : "Choose one" }
  var questionCustomPlaceholder: String {
    isKorean ? "직접 입력 (선택 사항)" : "Type your answer (optional)"
  }
  var questionSubmitAll: String { isKorean ? "모든 답변 보내기" : "Send all answers" }
  var questionOpenObjective: String { isKorean ? "목표 보기" : "Open objective" }
  var questionIncompleteHint: String {
    isKorean
      ? "모든 문항에 선택지를 고르거나 직접 입력해 주세요."
      : "Choose an option or enter an answer for every question."
  }

  func questionProgress(answered: Int, total: Int) -> String {
    isKorean ? "\(answered)/\(total) 문항 작성됨" : "\(answered)/\(total) answered"
  }

  func characterCount(_ count: Int, limit: Int) -> String {
    "\(count)/\(limit)"
  }

  // MARK: - Time Formatting

  static func secondsLeft(expiresAt: Int64, nowMs: Int64) -> Int {
    let diff = expiresAt - nowMs
    guard diff > 0 else { return 0 }
    return Int((diff + 999) / 1000)
  }

  static func formatTime(_ seconds: Int) -> String {
    let clamped = max(0, seconds)
    let minutes = clamped / 60
    let remainder = clamped % 60
    return "\(minutes):\(remainder < 10 ? "0" : "")\(remainder)"
  }
}

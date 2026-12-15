import SwiftUI
import UIKit

// MARK: - Bilingual Localization (ko / en)

struct CommanderChatStrings: Sendable {
  let isKorean: Bool

  static func resolved(from locale: Locale = .current) -> CommanderChatStrings {
    let code = locale.language.languageCode?.identifier.lowercased() ?? ""
    let isKo = code == "ko" || locale.identifier.lowercased().hasPrefix("ko")
    return CommanderChatStrings(isKorean: isKo)
  }

  init(isKorean: Bool) {
    self.isKorean = isKorean
  }

  // MARK: - Header & Navigation
  var backToOrigin: String { isKorean ? "돌아가기" : "Back" }
  var backToGroup: String { isKorean ? "통합 대화로 돌아가기" : "Back to group chat" }
  var openObjectiveInfo: String { isKorean ? "목표 정보 열기" : "Open objective info" }
  var openParticipants: String { isKorean ? "참여자 목록" : "Participants" }
  var participantsTitle: String { isKorean ? "참여자" : "Participants" }
  var allParticipantsLedger: String { isKorean ? "전체 통합 대화" : "Group conversation" }
  var commanderRole: String { isKorean ? "지휘관" : "Commander" }
  var commodoreRole: String { isKorean ? "사령관" : "Commodore" }
  var youName: String { isKorean ? "나" : "You" }
  var allRecipients: String { isKorean ? "전체" : "All" }
  var close: String { isKorean ? "닫기" : "Close" }

  // MARK: - Participant & Ledger States
  var dormantBadge: String { isKorean ? "휴면" : "Dormant" }
  var liveBadge: String { isKorean ? "활성" : "Live" }
  var runningBadge: String { isKorean ? "실행 중" : "Running" }
  var awaitingBadge: String { isKorean ? "응답 대기" : "Awaiting" }
  var failedBadge: String { isKorean ? "실패" : "Failed" }
  var loadingConversation: String { isKorean ? "대화를 불러오는 중이에요…" : "Loading conversation…" }
  var emptyGroupConversation: String {
    isKorean
      ? "아직 대화 기록이 없어요. 메시지를 보내거나 참여자 활동이 시작되면 여기에 표시됩니다."
      : "No messages yet. Activity and messages will appear here."
  }
  func emptyParticipantConversation(name: String) -> String {
    isKorean ? "\(name)의 대화 기록이 생기면 여기에 표시합니다." : "\(name)'s log will appear here."
  }
  var truncatedBanner: String {
    isKorean ? "이전 기록의 앞부분이 생략되었어요." : "Earlier entries were omitted."
  }
  var sessionUnavailableBanner: String {
    isKorean
      ? "이 목표는 현재 사용할 수 없거나 세션이 변경되어 표시를 중단했습니다."
      : "This objective is unavailable or the session changed."
  }
  var preSessionNotice: String {
    isKorean
      ? "아직 지휘관 세션이 시작되지 않았어요. 목표 정보와 임무 그래프만 확인할 수 있습니다."
      : "The commander session has not started yet. You can inspect objective info and the mission graph."
  }
  var readOnlyHint: String {
    isKorean ? "읽기 전용 세션이라 메시지를 보낼 수 없어요." : "Read-only session. Messages cannot be sent."
  }
  var cliMissingBanner: String {
    isKorean ? "에이전트 CLI를 찾을 수 없어 응답을 이어갈 수 없어요." : "Agent CLI is missing."
  }
  var cliSignedOutBanner: String {
    isKorean ? "에이전트 CLI 로그인이 필요합니다." : "Agent CLI sign-in is required."
  }
  var jumpToBottom: String { isKorean ? "맨 아래로 이동" : "Jump to latest" }
  var copiedBadge: String { isKorean ? "사본" : "Copy" }
  var pendingBadge: String { isKorean ? "전송 대기" : "Pending" }
  var streamingBadge: String { isKorean ? "작성 중…" : "Writing…" }
  var delegationTitle: String { isKorean ? "전언" : "Delegation" }
  var consultationTitle: String { isKorean ? "사령관 자문" : "Consultation" }
  var consultationReplyTitle: String { isKorean ? "사령관 답변" : "Commodore reply" }
  var decisionTitle: String { isKorean ? "결정 기록" : "Decision" }
  var decisionDeclined: String { isKorean ? "결정 안 함" : "Declined" }
  var memberJoined: String { isKorean ? "합류함" : "Joined" }
  var memberLeft: String { isKorean ? "퇴장함" : "Left" }

  func workingSummary(names: [String]) -> String {
    let joined = names.joined(separator: ", ")
    return isKorean ? "\(joined) 작업하는 중" : "\(joined) working"
  }

  func viaLabel(_ via: String) -> String {
    switch via {
    case "start": return isKorean ? "개시" : "Start"
    case "plan": return isKorean ? "구상" : "Plan"
    case "steer": return isKorean ? "지시" : "Steer"
    default: return isKorean ? "전달" : "Forwarded"
    }
  }

  var sessionError: String { isKorean ? "세션 오류" : "Session error" }
  var inactiveBadge: String { isKorean ? "활성 세션 미확인" : "No active session confirmed" }
  var unknownRecipient: String { isKorean ? "수신자" : "Recipient" }
  var deliveryUnconfirmed: String { isKorean ? "전달 여부를 확인할 수 없어요. 원장을 확인해 주세요." : "Delivery is unconfirmed. Check the conversation." }
  var stopUnconfirmed: String { isKorean ? "중지 여부를 확인할 수 없어요." : "Could not confirm whether work stopped." }

  func pluginNotice(_ item: CommanderChatPluginNoticeItem) -> String {
    switch item.noticeKind {
    case let .memberTurnFailed(role, count):
      let label = isKorean ? "\(role) 작업이 실패했습니다." : "\(role)’s last turn failed."
      guard let count, count > 1 else { return label }
      return label + (isKorean ? " (연속 \(count)회)" : " (\(count) in a row)")
    case let .memberTurnUnreported(role):
      return isKorean ? "\(role) 작업이 보고 없이 끝났습니다." : "\(role)’s last turn ended without a report."
    case let .freshSession(isCommander):
      if isCommander { return isKorean ? "지휘관의 새 세션이 시작됐습니다." : "A new commander session started." }
      return isKorean ? "대원의 새 세션이 시작됐습니다." : "A new member session started."
    case .interruptedMissions: return isKorean ? "중단된 임무가 있습니다." : "Some missions were interrupted."
    case nil:
      guard item.pluginId == "objectives" else { return item.text }
      return objectiveNoticeLabel(item.text) ?? item.text
    }
  }

  // Only complete host notices from objectives/shared/consultations.ts, never message bodies.
  private func objectiveNoticeLabel(_ text: String) -> String? {
    if text == "Read updated decisions in objective_read." {
      return isKorean ? "목표의 결정 사항이 변경됐습니다." : "The objective’s decisions have been updated."
    }
    guard text.hasPrefix("Consultation "),
          let prefix = text.range(
            of: #"^Consultation [0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}: "#,
            options: .regularExpression
          ) else { return nil }
    switch String(text[prefix.upperBound...]) {
    case "Read the reply, sources, and any updated decisions in objective_read.":
      return isKorean ? "자문 답변과 출처, 결정 변경 여부를 확인해 주세요." : "Check the consultation reply, its sources, and any decision updates."
    case "No additional advice. Read updated decisions in objective_read.":
      return isKorean ? "추가 의견은 없습니다. 목표의 결정 사항이 변경됐습니다." : "No additional advice. The objective’s decisions have been updated."
    case "No additional advice.":
      return isKorean ? "자문에 대한 추가 의견은 없습니다." : "No additional advice on this consultation."
    default: return nil
    }
  }

  func boardAction(_ kind: String, count: Int) -> String {
    let label: String
    switch kind {
    case "added": label = isKorean ? "목표 추가" : "Objective added"
    case "edit": label = isKorean ? "목표 수정" : "Objective edited"
    case "criteria-approved": label = isKorean ? "달성 기준 승인" : "Criteria approved"
    case "criteria-rejected": label = isKorean ? "달성 기준 반려" : "Criteria rejected"
    case "hand-off": label = isKorean ? "검토 요청" : "Review requested"
    case "complete": label = isKorean ? "목표 완료" : "Objective completed"
    case "reopen": label = isKorean ? "목표 다시 열기" : "Objective reopened"
    case "followup-selected": label = isKorean ? "후속 목표 선택" : "Follow-up selected"
    case "followup-discarded": label = isKorean ? "후속 목표 제외" : "Follow-up discarded"
    case "extend": label = isKorean ? "목표 확장" : "Objective extended"
    case "mission-reopened": label = isKorean ? "임무 다시 열기" : "Mission reopened"
    case "commence": label = isKorean ? "목표 개시" : "Objective started"
    case "plan", "steer": label = viaLabel(kind)
    case "decision": label = decisionTitle
    case "answer": label = isKorean ? "답변" : "Answer"
    case "decline": label = decisionDeclined
    default: label = isKorean ? "목표 변경" : "Objective updated"
    }
    return count > 1 ? "\(label) (\(count))" : label
  }

  func blockLabel(_ reason: CommanderChatSendBlockReason) -> String {
    switch reason {
    case .targetDormant: return isKorean ? "휴면 중인 대상에게는 보낼 수 없어요." : "You can’t send to a dormant participant."
    case .targetInactive, .noActiveBroadcastTargets: return inactiveBadge
    case .targetRemoved, .wrongCommodoreOwner: return isKorean ? "수신자를 다시 선택해 주세요." : "Select a recipient again."
    case .awaitingApproval: return isKorean ? "승인 대기 중에는 보낼 수 없어요." : "Sending is paused pending approval."
    case .broadcastAttachmentsNotAllowed: return isKorean ? "전체 전송에는 파일을 첨부할 수 없어요." : "Broadcasts cannot include attachments."
    case .sessionsNotLoaded: return isKorean ? "세션 확인이 필요해요." : "Session verification required."
    case .readOnly: return readOnlyHint
    case .preSession: return preSessionNotice
    case .objectiveStopped: return isKorean ? "중지된 목표입니다." : "This objective is stopped."
    case .objectiveDone: return isKorean ? "완료된 목표입니다." : "This objective is complete."
    case .sessionInvalid, .objectiveInactive, .background: return sessionUnavailableBanner
    case .sending, .stopping: return pendingBadge
    }
  }

  func targetReason(_ reason: String?) -> String? {
    switch reason {
    case "unknown_objectiveRecord": return isKorean ? "대상 기록을 찾을 수 없음" : "Target record not found"
    case "session_not_live": return isKorean ? "활성 세션 없음" : "No active session"
    case "not_working", "not_in_turn": return isKorean ? "중지할 작업 없음" : "No work to stop"
    default: return nil
    }
  }

  // MARK: - Mission Graph Dock
  var missionGraphTitle: String { isKorean ? "임무 그래프" : "Mission Graph" }
  var planningSummary: String { isKorean ? "구상 중" : "Planning" }
  var collapseDock: String { isKorean ? "임무 그래프 접기" : "Collapse mission graph" }
  var expandDock: String { isKorean ? "임무 그래프 펼치기" : "Expand mission graph" }
  var resizeDockAccessibility: String { isKorean ? "임무 그래프 높이 조절" : "Resize mission graph height" }
  var emptyMissionsPlanning: String {
    isKorean ? "지휘관이 임무를 구상하고 있어요." : "The commander is planning missions."
  }
  var emptyMissionsDone: String {
    isKorean ? "등록된 임무가 없이 완료되었어요." : "Completed without listed missions."
  }
  var emptyMissions: String {
    isKorean ? "아직 등록된 임무가 없어요." : "No missions yet."
  }

  func missionCountSummary(done: Int, total: Int) -> String {
    isKorean ? "\(done)/\(total) 완료" : "\(done)/\(total) done"
  }

  func missionStateLabel(_ state: CommanderChatMissionNodeState) -> String {
    switch state {
    case .done: return isKorean ? "완료" : "Done"
    case .unplaced: return isKorean ? "미분류" : "Unplaced"
    case .blocked: return isKorean ? "차단됨" : "Blocked"
    case .ready: return isKorean ? "준비됨" : "Ready"
    case .running: return isKorean ? "실행 중" : "Running"
    case .awaiting: return isKorean ? "응답 대기" : "Awaiting"
    case .error: return isKorean ? "실패" : "Failed"
    }
  }

  func missionNodeAccessibility(
    number: Int,
    title: String,
    owner: String,
    state: CommanderChatMissionNodeState
  ) -> String {
    let stateText = missionStateLabel(state)
    return isKorean
      ? "\(number)번 임무 \(title), 담당 \(owner), 상태 \(stateText)"
      : "Mission \(number) \(title), assigned to \(owner), \(stateText)"
  }

  // MARK: - Composer & Recipients & Send/Stop Results
  var pickRecipientLabel: String { isKorean ? "수신자 선택" : "Choose recipient" }
  var sendButtonLabel: String { isKorean ? "보내기" : "Send" }
  var stopAllButtonLabel: String { isKorean ? "전체 중지" : "Stop all" }
  var dismissFeedback: String { isKorean ? "알림 닫기" : "Dismiss notice" }

  func recipientDisplayName(_ recipient: CommanderChatRecipient) -> String {
    switch recipient {
    case .commander: return commanderRole
    case let .member(_, role): return role
    case .all: return allRecipients
    case let .commodore(_, name): return name.isEmpty ? commodoreRole : name
    }
  }

  func composerPlaceholder(for recipient: CommanderChatRecipient) -> String {
    switch recipient {
    case .commander:
      return isKorean ? "지휘관에게 보내기 · @" : "Message commander · @"
    case let .member(_, role):
      return isKorean ? "\(role)에게 보내기 · @" : "Message \(role) · @"
    case .all:
      return isKorean ? "전체 참여자에게 보내기 · @" : "Broadcast to all · @"
    case let .commodore(_, name):
      let label = name.isEmpty ? commodoreRole : name
      return isKorean ? "\(label)에게 보내기 (사령관)" : "Message \(label) (Commodore)"
    }
  }

  func composerAccessibilityLabel(for recipient: CommanderChatRecipient) -> String {
    let name = recipientDisplayName(recipient)
    return isKorean ? "\(name)에게 보낼 메시지" : "Message to \(name)"
  }

  var commanderNotifiedWarning: String {
    isKorean
      ? "대원에게는 전달되었으나 지휘관 통지에 실패했어요."
      : "Delivered to member, but failed to notify commander."
  }

  var sentToCommodoreNotice: String {
    isKorean ? "사령관에게 전달했어요." : "Sent to Commodore."
  }

  func targetOutcomeLabel(_ outcome: CommanderChatTargetOutcome) -> String {
    switch outcome {
    case .sent: return isKorean ? "전달됨" : "Sent"
    case .stopped: return isKorean ? "중지됨" : "Stopped"
    case .skipped: return isKorean ? "건너뜀" : "Skipped"
    case .failed: return isKorean ? "실패" : "Failed"
    }
  }

  // MARK: - Time Formatting
  func clockTime(ms: Double) -> String {
    Self.clockFormatter.string(from: Date(timeIntervalSince1970: ms / 1000.0))
  }

  func timeDivider(ms: Double, now: Date = Date(), calendar: Calendar = .current) -> String {
    let date = Date(timeIntervalSince1970: ms / 1000.0)
    let time = Self.clockFormatter.string(from: date)
    if calendar.isDate(date, inSameDayAs: now) { return time }
    if calendar.isDateInYesterday(date) { return isKorean ? "어제 \(time)" : "Yesterday \(time)" }
    let datePart = (isKorean ? Self.koDateFormatter : Self.enDateFormatter).string(from: date)
    return "\(datePart) \(time)"
  }

  private static let clockFormatter: DateFormatter = {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "HH:mm"
    return f
  }()

  private static let koDateFormatter: DateFormatter = {
    let f = DateFormatter()
    f.locale = Locale(identifier: "ko_KR")
    f.dateFormat = "M월 d일"
    return f
  }()

  private static let enDateFormatter: DateFormatter = {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US")
    f.dateFormat = "MMM d"
    return f
  }()
}

// MARK: - Adaptive Palette & Motion Tokens

enum CommanderChatPalette {
  static let canvas = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.06, green: 0.065, blue: 0.075, alpha: 1)
      : UIColor.white
  })

  static let elevatedSurface = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.11, green: 0.115, blue: 0.13, alpha: 1)
      : UIColor.white
  })

  static let dockSurface = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.095, green: 0.10, blue: 0.115, alpha: 1)
      : UIColor(red: 0.985, green: 0.987, blue: 0.992, alpha: 1)
  })

  static let dockHeaderSurface = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.115, green: 0.12, blue: 0.138, alpha: 1)
      : UIColor(red: 0.992, green: 0.993, blue: 0.996, alpha: 1)
  })

  static let incomingBubble = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 1.0, alpha: 0.09)
      : UIColor(red: 0.925, green: 0.928, blue: 0.935, alpha: 1)
  })

  static let humanBubble = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.486, green: 0.514, blue: 0.663, alpha: 1)
      : UIColor(red: 0.455, green: 0.482, blue: 0.635, alpha: 1)
  })

  static let humanBubbleInk = Color.white

  static let sendButtonFill = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.675, green: 0.702, blue: 0.910, alpha: 1)
      : UIColor(red: 0.78, green: 0.80, blue: 0.93, alpha: 1)
  })

  static let sendButtonIcon = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.10, green: 0.125, blue: 0.16, alpha: 1)
      : UIColor(red: 0.20, green: 0.23, blue: 0.36, alpha: 1)
  })

  static let hairline = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 1.0, alpha: 0.12)
      : UIColor(white: 0.0, alpha: 0.10)
  })

  static let strongHairline = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 1.0, alpha: 0.20)
      : UIColor(white: 0.0, alpha: 0.16)
  })

  static let dotGrid = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 1.0, alpha: 0.10)
      : UIColor(white: 0.0, alpha: 0.09)
  })

  static let floatingShadow = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 0.0, alpha: 0.40)
      : UIColor(white: 0.0, alpha: 0.06)
  })

  // Signal accents matching `mission-dock-graph.css`
  static let accentIndigo = Color(red: 0.455, green: 0.482, blue: 0.635)
  static let accentLive = Color(red: 0.18, green: 0.56, blue: 0.52)
  static let accentAwait = Color(red: 0.78, green: 0.52, blue: 0.18)
  static let accentError = Color(red: 0.82, green: 0.27, blue: 0.27)
  static let accentDone = Color(red: 0.455, green: 0.482, blue: 0.635)

  static func stateColor(_ state: CommanderChatMissionNodeState) -> Color {
    switch state {
    case .done: return accentDone
    case .running: return accentLive
    case .awaiting: return accentAwait
    case .ready: return accentLive
    case .error: return accentError
    case .blocked, .unplaced: return .secondary
    }
  }

  static func edgeColor(_ state: CommanderMissionEdgeState) -> Color {
    switch state {
    case .done: return accentDone.opacity(0.60)
    case .running: return accentLive.opacity(0.85)
    case .awaiting: return accentAwait.opacity(0.85)
    case .error: return accentError.opacity(0.85)
    case .ready: return accentLive.opacity(0.45)
    case .blocked: return hairline
    }
  }
}

enum CommanderChatMotion {
  /// Matches `ENTER_MOVE_MS = 320` ease-out quartic from `mission-dock-graph.tsx`.
  static func moveAnimation(reduceMotion: Bool) -> Animation? {
    reduceMotion ? nil : .timingCurve(0.25, 1.0, 0.5, 1.0, duration: 0.32)
  }

  /// Matches `EXIT_MS = 200` from `mission-dock-graph.tsx`.
  static func exitAnimation(reduceMotion: Bool) -> Animation? {
    reduceMotion ? nil : .easeOut(duration: 0.20)
  }

  static func standardTransition(reduceMotion: Bool) -> Animation? {
    reduceMotion ? nil : .easeInOut(duration: 0.20)
  }
}

// MARK: - Avatar Input Helper

enum CommanderChatAvatar {
  static func input(
    objectiveId: String,
    role: String,
    state: String,
    size: CGFloat,
    avatarBook: [String: MongleLook] = [:]
  ) -> MongleAvatarInput {
    let key = "objective:\(objectiveId)"
    let spec = MongleSpec.shared
    let look: MongleLook
    if let stored = avatarBook[key], spec?.isValidBase(stored.base) == true {
      look = stored
    } else if let spec {
      look = MongleLook(base: spec.fallbackBase(forKey: key), tone: nil)
    } else {
      look = MongleLook(base: 1, tone: nil)
    }
    return MongleAvatarInput(
      baseId: look.base,
      tone: look.tone,
      role: role,
      state: state,
      activity: nil,
      size: size
    )
  }

  static func avatarState(for activity: CommanderChatParticipantActivity, isFailed: Bool) -> String {
    if isFailed { return "error" }
    switch activity {
    case .running, .background: return "running"
    case .awaiting: return "awaiting"
    case .idle: return "idle"
    case .ended: return "done"
    case .unknown: return "fresh"
    }
  }
}

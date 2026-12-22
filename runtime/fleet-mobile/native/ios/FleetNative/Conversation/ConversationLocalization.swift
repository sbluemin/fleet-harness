import Foundation

enum ConversationLanguage: String, Equatable, Sendable {
  case ko
  case en

  static func resolved(from locale: Locale = .current) -> ConversationLanguage {
    if locale.language.languageCode?.identifier.lowercased() == "ko"
      || locale.identifier.lowercased().hasPrefix("ko") {
      return .ko
    }
    return .en
  }
}

struct ConversationStrings: Sendable {
  let language: ConversationLanguage

  init(language: ConversationLanguage = .resolved()) {
    self.language = language
  }

  private var ko: Bool { language == .ko }

  var commodoreName: String { ko ? "사령관" : "Commodore" }
  var youName: String { ko ? "나" : "You" }
  var loadingConversation: String { ko ? "대화를 불러오는 중이에요…" : "Loading the conversation…" }
  var emptyConversation: String {
    ko ? "아직 기록이 없어요. 메시지를 보내면 사령관의 판단과 행동이 여기에 쌓여요."
       : "Nothing yet. Send a message to see the Commodore’s turns here."
  }
  var loadOlder: String { ko ? "이전 기록 더 보기" : "Show older log" }
  var loadingOlder: String { ko ? "이전 기록 불러오는 중…" : "Loading older log…" }
  var composerPlaceholder: String { ko ? "사령관에게 말하기" : "Say something to the Commodore" }
  var composerAccessibilityLabel: String { ko ? "사령관에게 보낼 메시지" : "Message to the Commodore" }
  var composerReadOnlyHint: String {
    ko ? "읽기 전용 세션이라 메시지를 보낼 수 없어요." : "Read-only session. Messages cannot be sent."
  }
  var readOnlyConversationUnavailable: String {
    ko ? "읽기 전용 연결에서는 대화를 볼 수 없어요." : "Conversations aren't available on a read-only connection."
  }
  var sendButtonLabel: String { ko ? "보내기" : "Send" }
  var retryButtonLabel: String { ko ? "다시 시도" : "Try again" }
  var jumpToBottomLabel: String { ko ? "맨 아래로 이동" : "Jump to latest message" }
  var writingLabel: String { ko ? "작성 중…" : "Writing…" }
  var pendingBadge: String { ko ? "대기 중" : "Waiting" }
  var undeliveredBadge: String { ko ? "전달되지 않음" : "Not delivered" }
  var messageSkipped: String { ko ? "처리되지 않음" : "Not processed" }
  var messageNotSent: String { ko ? "보내지 못함" : "Not sent" }
  var sendFailedPreserved: String {
    ko ? "보내지 못했어요. 쓴 말은 그대로 남아 있어요." : "Couldn't send. Your message is still here."
  }
  var staleReference: String {
    ko ? "지목한 대상을 더는 찾을 수 없어요. 칩을 지우고 다시 보내 주세요."
       : "A mentioned target is no longer available. Remove its chip and send again."
  }
  var discardAndSend: String { ko ? "원문 버리고 지금 글 보내기" : "Discard it and send this" }
  var composerMenuLabel: String { ko ? "추가" : "Add" }
  var attachImage: String { ko ? "이미지 첨부" : "Attach image" }
  var attachImageDetail: String { ko ? "사진 보관함에서 고르기" : "Choose from Photos" }
  var attachQuote: String { ko ? "인용 붙이기" : "Attach quote" }
  var attachQuoteDetail: String { ko ? "복사한 글을 인용으로 첨부" : "Use copied text as a quote" }
  var nothingCopied: String { ko ? "복사한 글이 없어요. 글을 복사한 뒤 다시 골라 주세요." : "No copied text. Copy some text and try again." }
  var clipboardLabel: String { ko ? "클립보드" : "Clipboard" }
  var mention: String { ko ? "사령관·지휘관 멘션" : "Mention a Commodore or Commander" }
  var clearHistoryAction: String { ko ? "대화 기록 지우기" : "Clear conversation" }
  var deckAdd: String { ko ? "추가" : "Add" }
  var deckPlugins: String { ko ? "플러그인" : "Plugins" }
  var deckCommodores: String { ko ? "사령관" : "Commodores" }
  var deckSearchHint: String { ko ? "입력하면 전체 검색" : "Type to search all" }
  var deckCurrent: String { ko ? "현재" : "Current" }
  var deckTaken: String { ko ? "추가됨" : "Added" }
  var deckLimit: String { ko ? "사령관·목표는 3개까지" : "Up to 3 Commodores and objectives" }
  var deckCommands: String { ko ? "명령" : "Commands" }
  var deckSettings: String { ko ? "설정" : "Settings" }
  var clearCommandDetail: String { ko ? "세션과 대화 기록 비우기" : "Clear the session and log" }
  var modelCommandDetail: String { ko ? "이 사령관의 모델" : "This Commodore’s model" }
  var effortCommandDetail: String { ko ? "추론 강도" : "Reasoning effort" }
  var settingFailed: String { ko ? "설정을 바꾸지 못했어요." : "Couldn’t change the setting." }

  func objectiveStatus(_ column: ObjectiveFlowColumn) -> String {
    switch column {
    case .fresh: return ko ? "대기" : "Not started"
    case .active: return ko ? "진행" : "Active"
    case .review: return ko ? "검토" : "Review"
    case .done: return ko ? "완료" : "Done"
    }
  }

  func effortName(_ effort: String) -> String { effort == "xhigh" ? "XHigh" : effort.capitalized }

  // Same words as the Console's COMMODORE_STEP_LABELS.
  func stepLabel(_ step: String?) -> String? {
    switch step {
    case "think": return ko ? "구상 중" : "Thinking"
    case "read": return ko ? "코드 탐색 중" : "Reading"
    case "edit": return ko ? "코드 수정 중" : "Editing"
    case "run": return ko ? "명령 실행 중" : "Running"
    case "fetch": return ko ? "자료 조회 중" : "Fetching"
    case "delegate": return ko ? "위임 지시 중" : "Delegating"
    case "text": return ko ? "답변 작성 중" : "Writing"
    case "compact": return ko ? "기억 정리 중" : "Compacting"
    default: return nil
    }
  }

  func followUpLabel(_ state: ConversationFollowUp.State) -> String {
    switch state {
    case .sending: return ko ? "보내는 중" : "Sending"
    case .waiting: return ko ? "보냄 · 반영 대기" : "Sent · waiting"
    case .delivered: return ko ? "보냄 · 답변에 반영 중" : "Sent · in this reply"
    }
  }

  func relayTitle(_ relay: ConversationRelay) -> String {
    switch relay.peer {
    case .commodore(_, let name):
      if relay.incoming { return ko ? "\(name)에게서 받음" : "From \(name)" }
      return ko ? "\(name)에게 보냄" : "To \(name)"
    case .commander(_, let title):
      let name = ko ? "\(title) 지휘관" : "\(title) Commander"
      if relay.incoming { return ko ? "\(name)의 자문 요청" : "\(name) asked for advice" }
      return ko ? "\(name)에게 자문 답변" : "Advice to \(name)"
    }
  }
  var consultWithoutAdvice: String { ko ? "의견 없이 마쳤어요." : "Closed without advice." }
  var relayFailed: String { ko ? "전하지 못했어요" : "Couldn’t be delivered" }
  func readMediaTitle(_ items: [ConversationReadMedia]) -> String {
    let clips = items.filter(\.recording).count, images = items.count - clips
    let parts = [
      images > 0 ? (ko ? "이미지 \(images)개" : "\(images) image\(images == 1 ? "" : "s")") : nil,
      clips > 0 ? (ko ? "녹화 \(clips)개" : "\(clips) recording\(clips == 1 ? "" : "s")") : nil,
    ].compactMap { $0 }.joined(separator: " · ")
    return ko ? "읽은 미디어 · \(parts)" : "Media read · \(parts)"
  }
  var openObjective: String { ko ? "목표 열기" : "Open objective" }
  var decisionKind: String { ko ? "승인" : "Approval" }
  var previousDecision: String { ko ? "이전 결정" : "Previous decision" }
  var nextDecision: String { ko ? "다음 결정" : "Next decision" }
  var collapseDecision: String { ko ? "접기" : "Collapse" }
  var decisionExpanded: String { ko ? "펼쳐짐" : "Expanded" }
  var decisionCollapsed: String { ko ? "접힘" : "Collapsed" }
  var openLabel: String { ko ? "열기" : "Open" }
  var questionTitle: String { ko ? "사람에게 물음" : "Asked you" }
  var answerTitle: String { ko ? "사람이 답함" : "You answered" }
  var multiSelectHint: String { ko ? "여러 개 고르기" : "choose any" }
  func askState(_ state: String?) -> String? {
    switch state {
    case "open": return ko ? "답을 기다림" : "Waiting for you"
    case "answered": return ko ? "답함" : "Answered"
    case "withdrawn": return ko ? "거둠" : "Withdrawn"
    default: return nil
    }
  }

  /// `fallback:<cause>:<model>` — the chosen model was not available for this session.
  func modelFallback(reason: String?) -> String? {
    guard let parts = reason?.split(separator: ":", maxSplits: 2).map(String.init), parts.count == 3,
          parts[0] == "fallback" else { return nil }
    switch parts[1] {
    case "model_off":
      return ko ? "\(parts[2])로 실행 — 고른 모델이 모델 설정에서 꺼져 있음"
                : "Running \(parts[2]) — the chosen model is off in Models"
    case "roster_empty":
      return ko ? "\(parts[2])로 실행 — 모델 설정에 켜진 모델이 없음"
                : "Running \(parts[2]) — no models are on in Models"
    default: return nil
    }
  }

  func cliTitle(_ problem: ConversationCliProblem, failed: Bool) -> String {
    if case .signedOut = problem {
      return failed ? (ko ? "공급자 로그인이 필요해 이 메시지를 처리하지 못했어요" : "Couldn’t process this message because provider sign-in is required")
                    : (ko ? "공급자 로그인이 필요해요" : "Provider sign-in required")
    }
    let name = problem.cliName
    return failed ? (ko ? "\(name) CLI를 찾지 못해 이 메시지를 처리하지 못했어요" : "Couldn’t process this message because the \(name) CLI is missing")
                  : (ko ? "\(name) CLI를 찾지 못했어요" : "Couldn’t find the \(name) CLI")
  }

  func cliBody(_ problem: ConversationCliProblem, failed: Bool) -> String {
    if case .signedOut = problem {
      return ko ? "콘솔의 모델 › 공급자 연결에서 로그인하면 사령관이 답할 수 있어요."
                : "Sign in under Models › Provider connections on the Console, and the Commodore can answer."
    }
    let command = problem.command
    if failed {
      return ko ? "콘솔을 실행하는 컴퓨터에 \(command)를 설치한 뒤 다시 보내 주세요. 찾을 때까지 자동으로 다시 시도하지 않아요."
                : "Install \(command) on the computer running the Console, then send it again. It won’t retry automatically until it is found."
    }
    return ko ? "콘솔을 실행하는 컴퓨터에 \(command)를 설치한 뒤 다시 확인하세요."
              : "Install \(command) on the computer running the Console, then check again."
  }
  var cliInstallGuide: String { ko ? "설치 방법" : "How to install" }
  var cliRecheck: String { ko ? "다시 확인" : "Check again" }
  var cliPlaceholder: String {
    ko ? "초안을 써 둘 수 있어요. CLI가 준비되면 보낼 수 있어요." : "You can keep a draft. It can be sent once the CLI is ready."
  }

  var unconfirmedSend: String { ko ? "이전 메시지의 전송을 확인하지 못했어요." : "Couldn’t confirm the previous message was sent." }
  var retryQuestion: String { ko ? "이미 전송됐을 수 있어요. 다시 보낼까요?" : "This message may already have been sent. Send it again?" }
  var sendAgain: String { ko ? "다시 보내기" : "Send again" }
  var viewOriginal: String { ko ? "원문 보기" : "View original" }
  var discardOriginal: String { ko ? "원문 버리기" : "Discard original" }
  var discardQuestion: String { ko ? "작성 중인 글은 남기고 원문을 버릴까요?" : "Discard the original and keep your current draft?" }
  var close: String { ko ? "닫기" : "Close" }
  var cancel: String { ko ? "취소" : "Cancel" }
  var reconnectingBanner: String {
    ko ? "연결이 잠시 끊겼어요. 자동으로 다시 연결하는 중이에요…" : "Connection interrupted. Reconnecting automatically…"
  }
  var loadFailedBanner: String {
    ko ? "대화 기록을 불러오지 못했어요." : "Couldn't load the conversation log."
  }
  var turnStopped: String { ko ? "턴이 중지됐어요" : "Turn stopped" }
  var stopTurnLabel: String { ko ? "중지" : "Stop" }
  var stoppingTurnLabel: String { ko ? "중지 중…" : "Stopping…" }
  var retryNowLabel: String { ko ? "지금 재시도" : "Retry now" }
  var retryNewSessionLabel: String { ko ? "새 세션으로 재시도" : "Retry in new session" }
  var skipFailedLabel: String { ko ? "실패 메시지 건너뛰기" : "Skip failed" }
  var errorLabel: String { ko ? "오류" : "Error" }
  var clearHistoryConfirmTitle: String { ko ? "대화 기록을 지울까요?" : "Clear conversation history?" }
  var clearHistoryConfirmMessage: String {
    ko ? "현재 턴을 중단하고 세션 문맥과 대화 기록을 삭제해요. 사령관 설정과 보드, 루틴은 그대로 유지돼요."
       : "This stops the current turn and deletes the session context and transcript. Commodore settings, board, and routines are kept."
  }
  var clearHistoryConfirmAction: String { ko ? "기록 지우기" : "Clear" }
  var clearingHistoryLabel: String { ko ? "지우는 중…" : "Clearing…" }
  var quoteActionLabel: String { ko ? "인용하기" : "Quote" }
  var copyActionLabel: String { ko ? "복사" : "Copy" }
  var copyCodeLabel: String { ko ? "코드 복사" : "Copy code" }
  var copiedCodeLabel: String { ko ? "복사됨" : "Copied" }
  var removeQuoteLabel: String { ko ? "인용 제거" : "Remove quote" }
  var quotePlaceholder: String { ko ? "인용에 덧붙일 말을 입력하세요" : "Add a note about the quote" }
  var actionFailedFallback: String { ko ? "요청을 처리하지 못했어요." : "Couldn't complete the request." }

  func retryingAt(time: String) -> String { ko ? "\(time)에 재시도" : "Retrying at \(time)" }

  func workingLabel(name: String) -> String { ko ? "\(name) 작업하는 중" : "\(name) is working" }
  func messageUnrelayed(names: String) -> String {
    ko ? "\(names)에게 아직 전달되지 않았어요." : "Not yet relayed to \(names)."
  }
  func attachmentsCount(_ count: Int) -> String {
    ko ? "첨부 이미지 \(count)개" : "\(count) attached image\(count == 1 ? "" : "s")"
  }
  func turnError(reason: String) -> String { ko ? "턴 실패: \(reason)" : "Turn failed: \(reason)" }
  func errorNote(code: String) -> String { ko ? "오류 · \(code)" : "Error · \(code)" }
  func errorRetryNote(code: String, time: String) -> String {
    ko ? "오류 · \(code) · \(time)에 재시도" : "Error · \(code) · retrying at \(time)"
  }
  func skippedNote(reason: String) -> String {
    ko ? "처리할 수 없는 메시지를 건너뛰었어요: \(reason)." : "Skipped a message that couldn't be processed: \(reason)."
  }

  func reportObjectiveStateLabel(_ state: String?) -> String? {
    switch state {
    case "added": return ko ? "추가됨" : "Added"
    case "planning": return ko ? "구상 시작" : "Plan started"
    case "started": return ko ? "시작됨" : "Started"
    case "steer": return ko ? "스티어링" : "Steered"
    case "stop": return ko ? "중단" : "Stopped"
    case "compact": return ko ? "문맥 정리" : "Compacted"
    case "extend": return ko ? "확장" : "Extended"
    case "hand_off": return ko ? "검토로 인계" : "Handed to review"
    case "criteria_approve": return ko ? "기준 승인" : "Criteria approved"
    case "criteria_reject": return ko ? "기준 거절" : "Criteria rejected"
    case "complete": return ko ? "완료" : "Completed"
    case "reopen": return ko ? "완료 되돌림" : "Reopened"
    case "hand_to_person": return ko ? "사람에게 넘김" : "Handed to you"
    case "followup_retry": return ko ? "후속 재시도" : "Follow-up retried"
    case "followup_abandon": return ko ? "후속 포기" : "Follow-up abandoned"
    case "followup_discard": return ko ? "후속 버림" : "Follow-up discarded"
    case "consult_answer": return ko ? "자문 답변" : "Consultation answered"
    case "decision_update": return ko ? "결정 기록" : "Decision recorded"
    case "edit": return ko ? "보드 편집" : "Edited"
    case "archive": return ko ? "보관됨" : "Archived"
    case "restore": return ko ? "복원됨" : "Restored"
    case "merge": return ko ? "합침" : "Merged"
    default: return nil
    }
  }

  func reportObjectiveText(_ objective: ConversationReportObjective) -> String {
    guard let action = reportObjectiveStateLabel(objective.state) else { return objective.title }
    return "\(objective.title) · \(action)"
  }

  func failureSummary(code: String?, detail: String?) -> String {
    if let detail = detail?.trimmingCharacters(in: .whitespacesAndNewlines), !detail.isEmpty { return detail }
    if let code, !code.isEmpty { return code.replacingOccurrences(of: "_", with: " ") }
    return ko ? "알 수 없는 오류" : "Unknown error"
  }

  func clockTime(ms: Double) -> String {
    Self.clockFormatter.string(from: Date(timeIntervalSince1970: ms / 1000.0))
  }

  func timeDivider(ms: Double, now: Date, calendar: Calendar = .current) -> String {
    let date = Date(timeIntervalSince1970: ms / 1000.0)
    let time = Self.clockFormatter.string(from: date)
    if calendar.isDate(date, inSameDayAs: now) { return time }
    if calendar.isDateInYesterday(date) { return ko ? "어제 \(time)" : "Yesterday \(time)" }
    let datePart = (ko ? Self.koDateFormatter : Self.enDateFormatter).string(from: date)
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

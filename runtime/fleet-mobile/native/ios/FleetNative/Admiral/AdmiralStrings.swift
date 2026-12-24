import Foundation

enum AdmiralErrorContext: Equatable, Sendable {
  case general
  case approval
  case advance
  case recall
  case command
  case plan
}

struct AdmiralStrings: Equatable, Sendable {
  let isKorean: Bool

  init(isKorean: Bool = FleetAppLanguage.isKorean) {
    self.isKorean = isKorean
  }

  var languageCode: String { isKorean ? "ko" : "en" }

  // MARK: - Identity & Entry

  var admiralName: String { isKorean ? "제독" : "Admiral" }
  var personalAgentBadge: String { isKorean ? "개인 에이전트" : "Personal agent" }

  func sidebarSubtitle(for state: AdmiralStarState) -> String {
    switch state {
    case .idle: return isKorean ? "대기 중" : "Ready"
    case .working: return isKorean ? "진행 중" : "Working"
    case .complete: return isKorean ? "보고 완료" : "Report ready"
    case .attention: return isKorean ? "확인 필요" : "Needs attention"
    }
  }

  func localizedStep(_ raw: String?) -> String? {
    guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
    switch raw.lowercased() {
    case "thinking", "reasoning": return thinking
    case "working", "turn": return isKorean ? "요청 처리 중…" : "Working…"
    case "tool", "tools": return isKorean ? "도구 실행 중…" : "Running tools…"
    case "synthesizing": return isKorean ? "결과 종합 중…" : "Synthesizing results…"
    default: return raw
    }
  }

  func starSubtitle(star: AdmiralStarStatus, run: AdmiralRunStatus) -> String {
    switch star.state {
    case .idle:
      return isKorean ? "대기 중" : "Idle"
    case .working:
      if run.phase == .turn {
        if let step = localizedStep(run.step) { return step }
        return star.activeTasks > 0
          ? (isKorean ? "결과 종합 중" : "Synthesizing results")
          : (isKorean ? "요청 파악 중" : "Understanding request")
      }
      if star.activeTasks == 1 {
        return isKorean ? "작전 1건 진행 중" : "1 operation in progress"
      }
      if star.activeTasks > 1 {
        return isKorean ? "작전 \(star.activeTasks)건 진행 중" : "\(star.activeTasks) operations in progress"
      }
      return isKorean ? "진행 중" : "Working"
    case .complete:
      return isKorean ? "보고 완료" : "Report ready"
    case .attention:
      if star.attentionCount > 0 {
        return isKorean ? "확인 필요 · \(star.attentionCount)건" : "Needs attention · \(star.attentionCount)"
      }
      return isKorean ? "주의 필요" : "Attention needed"
    }
  }

  // MARK: - Welcome Hero (5 rotating thoughts + prompts)

  struct ThoughtItem: Identifiable, Equatable, Sendable {
    let id: Int
    let thought: String
    let prompt: String
  }

  var welcomeTitle: String { isKorean ? "제독을 만나보세요" : "Meet your Admiral" }
  var welcomeBody: String {
    isKorean
      ? "한곳에서 요청을 받아 알맞은 사령관에게 맡기고,\n진행 상황과 확인 요청을 한눈에 챙겨 드려요."
      : "Route requests to the right Commodore,\nand track progress and decisions in one place."
  }
  var welcomeThoughtHint: String {
    isKorean ? "누르면 입력창에 예시 문구가 채워져요" : "Tap to try this in the input box"
  }

  var welcomeThoughts: [ThoughtItem] {
    if isKorean {
      return [
        ThoughtItem(
          id: 1,
          thought: "알맞은 사령관을 찾아 일을 나눠 맡겨 드려요",
          prompt: "알맞은 사령관에게 이 작업을 위임하고 진행 상황을 알려 줘: "
        ),
        ThoughtItem(
          id: 2,
          thought: "여럿이 필요한 일은 태스크포스로 함께 조율해요",
          prompt: "여러 사령관이 함께 다뤄야 하는 일이라 태스크포스로 조율해 줘: "
        ),
        ThoughtItem(
          id: 3,
          thought: "확인이 필요한 질문은 한곳에 모아 결정하게 해드려요",
          prompt: "지금 확인이나 결정이 필요한 사령관 요청이 있는지 정리해 줘"
        ),
        ThoughtItem(
          id: 4,
          thought: "진행 중인 작전과 완료 보고를 한눈에 챙겨 드려요",
          prompt: "지금 진행 중인 작전과 목표 상태를 한눈에 요약해 줘"
        ),
        ThoughtItem(
          id: 5,
          thought: "주기적으로 챙길 일은 루틴으로 자동 실행해 드려요",
          prompt: "평일 오전 9시마다 함대 진행 상황을 점검하는 루틴을 만들어 줘"
        ),
      ]
    }
    return [
      ThoughtItem(
        id: 1,
        thought: "I can route requests to the right Commodore for you",
        prompt: "Delegate this to the right Commodore and keep me updated: "
      ),
      ThoughtItem(
        id: 2,
        thought: "I can coordinate multi-Commodore work in a TaskForce",
        prompt: "Coordinate a TaskForce across Commodores for this: "
      ),
      ThoughtItem(
        id: 3,
        thought: "I gather questions so you can decide in one place",
        prompt: "Summarize any pending questions or decisions waiting on me"
      ),
      ThoughtItem(
        id: 4,
        thought: "I track ongoing operations and bring back clear summaries",
        prompt: "Give me a quick overview of all operations currently in progress"
      ),
      ThoughtItem(
        id: 5,
        thought: "I can run recurring checks on a schedule as routines",
        prompt: "Set up a weekday 9am routine to check fleet progress"
      ),
    ]
  }

  // MARK: - Conversation & Composer

  var composerPlaceholder: String { isKorean ? "제독에게 요청을 입력하세요…" : "Ask Admiral anything…" }
  var composerPlaceholderFull: String { isKorean ? "맡길 일을 적으면 바로 움직여요…" : "Describe work and Admiral acts right away…" }
  var composerPlaceholderPlan: String { isKorean ? "이루고 싶은 것 한 줄이면 돼요…" : "One line on what you want to achieve is enough…" }
  var composerPlaceholderStage: String { isKorean ? "하고 싶은 말을 그대로 적으세요…" : "Write what you want to change or ask…" }
  func composerPlaceholder(for mode: AdmiralCommandMode, composingPlan: Bool = false) -> String {
    if composingPlan { return composerPlaceholderPlan }
    return mode == .full ? composerPlaceholderFull : composerPlaceholder
  }
  var composerModeChat: String { isKorean ? "대화" : "Chat" }
  var composerModeFull: String { isKorean ? "전권 위임" : "Full command" }
  var composerModePlan: String { isKorean ? "작전 입안" : "Plan operation" }
  var composerModeAskHint: String { isKorean ? "맡기기 전에 물어요" : "Asks before delegating" }
  var composerModeFullHint: String { isKorean ? "묻지 않고 바로 맡겨요" : "Delegates without asking" }
  var composerModePlanHint: String {
    isKorean ? "한 줄만 적으면 제독이 첫 계획을 그려 와요" : "One line and Admiral drafts the fleet first"
  }
  var composerAria: String { isKorean ? "제독에게 메시지 보내기" : "Message Admiral" }
  var send: String { isKorean ? "보내기" : "Send" }
  var stop: String { isKorean ? "중지" : "Stop" }
  var clear: String { isKorean ? "기록 지우기" : "Clear conversation" }
  var clearConfirmTitle: String {
    isKorean ? "제독 대화 기록을 지울까요? 되돌릴 수 없어요." : "Clear Admiral conversation history? This cannot be undone."
  }
  var clearConfirmDetail: String {
    isKorean
      ? "현재 대화 기록과 라이브 세션 컨텍스트가 초기화돼요."
      : "This clears the conversation transcript and resets live session context."
  }
  var clearConfirmAction: String { isKorean ? "지우기" : "Clear" }
  var cancel: String { isKorean ? "취소" : "Cancel" }
  var close: String { isKorean ? "닫기" : "Close" }
  var back: String { isKorean ? "뒤로" : "Back" }
  var retry: String { isKorean ? "다시 시도" : "Retry" }
  var loadOlder: String { isKorean ? "이전 대화 불러오기" : "Load earlier messages" }
  var loadingOlder: String { isKorean ? "불러오는 중…" : "Loading…" }
  var thinking: String { isKorean ? "생각하는 중…" : "Thinking…" }
  var thinkingLabel: String { isKorean ? "생각 과정" : "Reasoning" }
  var turnCancelled: String { isKorean ? "응답을 중지했어요." : "Turn stopped." }
  var reportBadge: String { isKorean ? "자동 보고" : "Auto report" }
  var reportStreaming: String { isKorean ? "자동 보고 중" : "Reporting update" }
  var returnChip: String { isKorean ? "제독으로 복귀" : "Return to Admiral" }
  var toolsTitle: String { isKorean ? "제독 도구" : "Admiral tools" }
  var chromeDisconnectedNotice: String {
    isKorean
      ? "플릿 크롬 연결이 끊겼어요. 브라우저 확장을 다시 연결한 뒤 이어서 진행해 주세요."
      : "Fleet Chrome disconnected. Reconnect the browser extension and try again."
  }

  // Composer `@` / `/` deck strings
  var deckOperations: String { isKorean ? "작전" : "Operations" }
  var deckPastOperations: String { isKorean ? "지난 작전" : "Past operations" }
  var deckSearchAll: String { isKorean ? "입력하면 전체 검색" : "Type to search all" }
  var deckTaskforces: String { isKorean ? "태스크포스" : "TaskForces" }
  var deckCommands: String { isKorean ? "명령" : "Commands" }
  var deckSettings: String { isKorean ? "제독 설정" : "Admiral settings" }
  var deckActivityDetail: String { isKorean ? "작전 패널 열기" : "Open operations panel" }
  var deckClearDetail: String { isKorean ? "제독 대화 기록 지우기" : "Clear Admiral conversation" }
  var deckModelDetail: String { isKorean ? "제독 모델 변경" : "Switch Admiral model" }
  var deckEffortDetail: String { isKorean ? "추론 강도 변경" : "Switch reasoning effort" }
  var deckTaken: String { isKorean ? "추가됨" : "Added" }

  func delegationLabel(alias: String) -> String {
    isKorean ? "\(alias)에게 위임" : "Delegated to \(alias)"
  }

  func delegationStatusLabel(_ status: AdmiralDelegationStatus) -> String {
    switch status {
    case .queued: return isKorean ? "대기" : "Queued"
    case .working: return isKorean ? "진행 중" : "In progress"
    case .waitingInput: return isKorean ? "확인 대기" : "Needs input"
    case .completed: return isKorean ? "완료" : "Completed"
    case .failed: return isKorean ? "실패" : "Failed"
    case .cancelled: return isKorean ? "취소됨" : "Cancelled"
    }
  }

  func delegationDisplayStatusLabel(_ state: AdmiralDelegationDisplayState) -> String {
    switch state {
    case .queued: return isKorean ? "대기" : "Queued"
    case .working: return isKorean ? "진행 중" : "In progress"
    case .waitingInput: return isKorean ? "확인 대기" : "Needs input"
    case .completed: return isKorean ? "완료" : "Completed"
    case .failed: return isKorean ? "실패" : "Failed"
    case .cancelled: return isKorean ? "취소됨" : "Cancelled"
    case .excluded: return isKorean ? "범위에서 제외" : "Excluded from scope"
    case .recovered: return isKorean ? "재시도 성공" : "Retry succeeded"
    case .superseded: return isKorean ? "대체됨" : "Superseded"
    }
  }

  // MARK: - #3737 Approvals, Command Mode, Recall, Planning, Waves, Hold

  func delegationFieldTitle(_ key: AdmiralDelegationFieldKey) -> String {
    switch key {
    case .goal: return isKorean ? "목표" : "Goal"
    case .context: return isKorean ? "배경" : "Context"
    case .personWords: return isKorean ? "사람 원문" : "Person's words"
    case .constraints: return isKorean ? "제약" : "Constraints"
    }
  }

  var approvalBadge: String { isKorean ? "승인 대기" : "Awaiting approval" }
  var approvalApprove: String { isKorean ? "승인하고 보내기" : "Approve & send" }
  var approvalReviewAndApprove: String { isKorean ? "내용 보고 승인" : "Review & approve" }
  var approvalSheetTitle: String { isKorean ? "승인 요청 확인" : "Review approval" }
  var approvalReject: String { isKorean ? "거절" : "Reject" }
  var approvalBusy: String { isKorean ? "처리 중…" : "Processing…" }
  var approvalChipTitle: String { isKorean ? "승인 대기" : "Approvals" }
  var askChipTitle: String { isKorean ? "사령관 질문" : "Questions" }

  func pendingApprovalsBanner(count: Int) -> String {
    isKorean ? "승인 대기 · \(count)건" : "Pending approval · \(count)"
  }

  var pendingApprovalsBannerHint: String {
    isKorean ? "탭해서 대화에서 확인" : "Tap to review in chat"
  }

  var commandSectionTitle: String { isKorean ? "지휘 모드" : "Command mode" }
  var commandModeAsk: String { isKorean ? "대화 모드 (승인 후 위임)" : "Chat mode (ask first)" }
  var commandModeFull: String { isKorean ? "전권 위임" : "Full command" }
  var commandModeAskDetail: String {
    isKorean
      ? "새 위임은 먼저 승인을 받고 보내요."
      : "Admiral asks for your approval before sending new delegations."
  }
  var commandModeFullDetail: String {
    isKorean
      ? "묻지 않고 바로 맡겨요. 사령관의 질문은 계속 직접 답해요."
      : "Delegates without asking first. You still answer Commodore questions."
  }
  var fullCommandConfirmTitle: String {
    isKorean ? "전권 위임을 켤까요?" : "Turn on full command?"
  }
  var fullCommandConfirmMessage: String {
    isKorean
      ? "켜면 제독이 작전을 세우고 사령관에게 일을 묻지 않고 바로 맡깁니다. 사령관의 질문은 계속 직접 답할 수 있어요."
      : "Admiral will create operations and delegate to Commodores without asking first. You will still answer Commodore questions."
  }
  var fullCommandConfirmAction: String { isKorean ? "전권 켜기" : "Turn on" }
  var fullCommandSwitchToAsk: String { isKorean ? "대화 모드로" : "Back to chat" }

  var recallButton: String { isKorean ? "거둬들이기" : "Recall" }
  var recallConfirmTitle: String {
    isKorean ? "이 작전을 거둬들일까요?" : "Recall this operation?"
  }
  var recallConfirmMessage: String {
    isKorean
      ? "멈추는 것: 대기 중인 위임 취소, 진행 중인 턴 중지, 남은 다음 진 삭제.\n남는 것: 이미 만들어진 목표와 태스크포스 방에 올라간 말은 되돌릴 수 없어요."
      : "Stops: cancels queued delegations, stops active turns, and drops upcoming waves.\nRemains: already-created objectives and messages posted in TaskForce rooms cannot be retracted."
  }

  func recallConfirmMessage(for task: AdmiralTask) -> String {
    let target = [task.emoji, task.title]
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
      .joined(separator: " ")
    guard !target.isEmpty else { return recallConfirmMessage }
    return "\(target)\n\n\(recallConfirmMessage)"
  }

  func recallSummary(cancelled: Int, stopped: Int) -> String {
    if isKorean {
      return "작전을 거둬들였어요 · 취소 \(cancelled)건 · 중지 \(stopped)건"
    }
    return "Operation recalled · \(cancelled) cancelled · \(stopped) stopped"
  }

  func recallPostedLine(names: [String]) -> String {
    let joined = names.joined(separator: ", ")
    return isKorean
      ? "되물리지 못한 태스크포스 방: \(joined)"
      : "Already posted in TaskForce rooms (cannot retract): \(joined)"
  }

  var recallRemainingObjectivesTitle: String {
    isKorean ? "이미 만들어진 목표" : "Existing objectives"
  }

  var planningBanner: String {
    isKorean ? "이어서 입안하기" : "Resume planning"
  }

  // MARK: - Operation Planning Screen & Sheets

  var planBackToChat: String { isKorean ? "대화로" : "Back to chat" }
  var planJournal: String { isKorean ? "일지" : "Log" }
  var planDefaultTitle: String { isKorean ? "작전 입안" : "Operation plan" }
  var planAimLabel: String { isKorean ? "목표" : "Aim" }
  var planDueLabel: String { isKorean ? "기한" : "Due" }
  var planWinLabel: String { isKorean ? "완료 기준" : "Success criteria" }
  var planShowMore: String { isKorean ? "펼치기" : "Show more" }
  var planShowLess: String { isKorean ? "접기" : "Show less" }

  func planWaveDescription(wave: Int, totalWaves: Int) -> String {
    if totalWaves <= 1 {
      return isKorean ? "모두 함께 떠나요" : "All ships depart together"
    }
    if wave <= 1 {
      return isKorean ? "먼저 떠나요" : "Departs first"
    }
    let prev = wave - 1
    return isKorean ? "\(prev)진이 끝나면 떠나요" : "Departs after Wave \(prev)"
  }

  func planWaveSectionHeader(wave: Int, totalWaves: Int) -> String {
    "\(waveHeader(wave)) · \(planWaveDescription(wave: wave, totalWaves: totalWaves))"
  }

  func planShipSub(name: String, itemCount: Int) -> String {
    isKorean ? "\(name), 임무 \(itemCount)개" : "\(name), \(itemCount) items"
  }

  func planShipCardSub(name: String, wave: Int) -> String {
    isKorean ? "\(name), \(wave)진" : "\(name), Wave \(wave)"
  }

  var planShipFallbackBadge: String { isKorean ? "돌파안" : "Fallback" }
  func planCardWhy(name: String) -> String { isKorean ? "왜 \(name)인가요" : "Why \(name)" }
  var planCardItems: String { isKorean ? "맡길 임무" : "Assigned items" }
  var planCardFallback: String { isKorean ? "돌파안" : "Fallback plan" }
  var planCardSwap: String { isKorean ? "다른 사령관에게" : "Reassign to" }
  var planCardEarlier: String { isKorean ? "먼저 보내기" : "Send earlier" }
  var planCardLater: String { isKorean ? "나중에 보내기" : "Send later" }
  var planCardHold: String { isKorean ? "보류하기" : "Hold" }
  var planCardDrop: String { isKorean ? "이번엔 빼기" : "Drop for now" }

  var planProposalsHeading: String { isKorean ? "제안 선택지" : "Suggested options" }
  var planRecommendedPrefix: String { isKorean ? "제독 추천" : "Admiral suggests" }
  var planGhostDropped: String { isKorean ? "이번에는 빠져요" : "Dropped for now" }
  func planGhostMoved(name: String, wave: Int) -> String {
    isKorean ? "\(name), \(wave)진으로" : "\(name) to Wave \(wave)"
  }
  var planGhostChanged: String { isKorean ? "임무가 바뀌어요" : "Items updated" }
  func planGhostJoined(name: String) -> String {
    isKorean ? "\(name) 합류" : "\(name) joins"
  }
  var planApplyOption: String { isKorean ? "이 방안으로 고치기" : "Apply option" }
  var planPreviewTitle: String { isKorean ? "제안 미리 보기" : "Option preview" }
  var planPreviewChangesHeading: String { isKorean ? "함대 변경 미리 보기" : "Fleet changes preview" }
  var planPreviewUnchangedBadge: String { isKorean ? "유지" : "Unchanged" }

  var planConsultsHeading: String { isKorean ? "사령관 의견" : "Commodore input" }
  var planConsultPending: String { isKorean ? "의견을 정리하고 있어요…" : "Preparing response…" }
  var planConsultFailed: String { isKorean ? "응답을 받지 못했어요" : "Could not reach" }
  var planConsultApproach: String { isKorean ? "방법" : "Approach" }
  var planConsultFallback: String { isKorean ? "막히면" : "If blocked" }
  var planConsultCheck: String { isKorean ? "확인" : "Check" }

  var planJournalTitle: String { isKorean ? "입안 일지" : "Planning Log" }
  var planJournalAsideHeading: String { isKorean ? "보류·내린 배" : "Held or dropped ships" }
  var planJournalMovesHeading: String { isKorean ? "변경 내역" : "Changes" }
  var planJournalRecall: String { isKorean ? "다시 부르기" : "Call back" }
  var planJournalUndo: String { isKorean ? "이 말 앞으로 되돌리기" : "Revert before this" }
  var planJournalByPerson: String { isKorean ? "나" : "You" }
  var planJournalByAdmiral: String { isKorean ? "제독" : "Admiral" }
  var planJournalEmpty: String {
    isKorean
      ? "아직 바뀐 것이 없어요. 말씀하신 대로 함대가 바뀌면 여기 쌓여요."
      : "No changes yet. As the fleet shifts with your requests, each move is logged here."
  }
  var planMoveFallbackText: String { isKorean ? "편성 변경" : "Plan updated" }

  var planWaitingThinking: String {
    isKorean
      ? "제독이 요청을 읽고 편성을 정리하고 있어요"
      : "Admiral is reviewing your request and drafting the fleet"
  }
  var planWaitingBriefing: String {
    isKorean
      ? "함대를 세우고 제독이 브리핑을 정리하고 있어요"
      : "Fleet assembled — Admiral is preparing the briefing"
  }
  var planWaitingConsulting: String {
    isKorean ? "사령관 의견을 듣고 있어요" : "Waiting on Commodore input"
  }
  func planWaitingConsultingDetail(names: String) -> String {
    isKorean
      ? "\(names) 사령관에게 방법과 확인 시점을 묻고 있어요"
      : "Checking approach and milestones with \(names)"
  }
  var planWaitingSlow: String {
    isKorean
      ? "모델 응답이 평소보다 길어지고 있어요. 항구에서 그대로 기다리고 있어요"
      : "The model is taking longer than usual. Holding steady in harbor"
  }
  var planNoCommodores: String {
    isKorean
      ? "아직 불러올 사령관이 없어요. 먼저 사령관을 만들어 주세요."
      : "No Commodores yet. Create a Commodore first to assemble a fleet."
  }
  var planCreateCommodore: String { isKorean ? "사령관 만들기" : "Create Commodore" }
  var planEmptyTurnRetry: String {
    isKorean
      ? "아직 편성이 비어 있어요. 이루고 싶은 내용을 다시 한번 말씀해 주세요."
      : "No ships are drafted yet. Tell me again what you want to achieve."
  }

  var planLaunchButton: String { isKorean ? "작전 개시" : "Launch" }
  var planLaunchConfirmTitle: String { isKorean ? "작전을 개시할까요?" : "Launch this operation?" }
  var planLaunchConfirmDetail: String {
    isKorean
      ? "개시하면 1진이 바로 떠나며 되돌릴 수 없어요."
      : "Wave 1 departs immediately and this cannot be undone."
  }
  var planLaunchDepartingHeading: String { isKorean ? "떠나는 배" : "Departing ships" }
  var planLaunchLockedHint: String {
    isKorean
      ? "편성을 확인한 뒤 개시할 수 있어요"
      : "Close the keyboard and review the fleet to launch"
  }
  var planCloseAction: String { isKorean ? "입안 취소" : "Cancel plan" }
  var planCloseConfirmTitle: String {
    isKorean ? "이 입안을 취소할까요? 되돌릴 수 없어요." : "Cancel this plan? This cannot be undone."
  }
  var planCloseConfirmAction: String { isKorean ? "입안 취소" : "Cancel plan" }
  var planCloseKeepAction: String { isKorean ? "계속 입안하기" : "Keep planning" }

  var holdTitle: String { isKorean ? "다음 진이 멈춰 있어요" : "Next wave paused" }
  var holdAdvance: String { isKorean ? "다음 진 보내기" : "Send next wave" }
  var holdAdvancing: String { isKorean ? "보내는 중…" : "Sending…" }

  func upcomingBadge(count: Int) -> String {
    isKorean ? "다음 진 \(count)척" : "\(count) next-wave"
  }

  func waveHeader(_ wave: Int) -> String {
    isKorean ? "\(wave)진" : "Wave \(wave)"
  }

  func holdReasonText(_ reason: String) -> String {
    switch reason.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "admiral_wave_paused":
      return isKorean
        ? "제독이 꺼져 있어 멈춰 두었어요. 준비되면 다음 진을 보내세요."
        : "Admiral was off. Send the next wave when you’re ready."
    case "admiral_delivery_paused":
      return isKorean
        ? "제독이 꺼져 있어 보내지 못한 위임이에요. 다시 보내려면 제독에게 말해 주세요."
        : "This request was not sent because Admiral was off. Ask Admiral to send it again."
    case "delegation_cancelled": return isKorean ? "앞 진 위임이 취소되었어요" : "An earlier delegation was cancelled"
    case "commodore_unavailable": return isKorean ? "담당 사령관을 찾을 수 없어요" : "Commodore unavailable"
    case "taskforce_unavailable": return isKorean ? "태스크포스를 찾을 수 없어요" : "TaskForce unavailable"
    case "taskforce_chain_paused": return isKorean ? "태스크포스 대화가 일시 중지되었어요" : "TaskForce chain paused"
    case "taskforce_delivery_failed": return isKorean ? "태스크포스 전달에 실패했어요" : "TaskForce delivery failed"
    case "objective_unavailable", "unknown_objective", "unknown_objectiverecord", "objective_removed":
      return isKorean ? "목표를 찾을 수 없어요." : "Objective is unavailable."
    case "objective_archived":
      return isKorean ? "보관된 목표예요." : "This objective is archived."
    case "objective_busy":
      return isKorean ? "지휘관이 작업 중이에요. 턴이 끝난 뒤 다시 시도해 주세요." : "The Commander is working. Try again after the turn ends."
    case "objective_working":
      return isKorean ? "작업 중인 세션이 있어요. 보드에서 결과를 확인해 주세요." : "A session is working. Check its results on the board."
    case "objective_done":
      return isKorean ? "이미 완료된 목표예요." : "This objective is already complete."
    case "commodore_turn_failed", "turn_failed": return isKorean ? "앞 진 실행이 실패했어요" : "An earlier turn failed"
    case "admiral_turn_failed", "admiral_turn_error":
      return isKorean ? "제독이 응답하는 중 오류가 발생했어요." : "Admiral ran into an error while responding."
    case "authentication-required", "authentication_required", "authentication_failed", "unauthorized", "agent_signed_out", "chat_cli_signed_out":
      return isKorean
        ? "로그인이 필요해요. 콘솔에서 에이전트 로그인 상태를 확인해 주세요."
        : "Sign-in required. Check agent authentication in Console."
    case "agent_cli_unavailable", "chat_cli_unavailable":
      return isKorean
        ? "선택한 모델의 에이전트 CLI를 쓸 수 없어요."
        : "The agent CLI for the selected model is unavailable."
    case "commodore_undelivered": return isKorean ? "위임 전달에 실패했어요" : "Delegation could not be delivered"
    case "approval_limit":
      return isKorean
        ? "승인 대기가 20건에 찼어요. 먼저 승인하거나 거절해 주세요."
        : "Pending approvals reached the limit of 20. Approve or reject an existing one first."
    case "budget_exceeded":
      return isKorean ? "예산 한도를 초과했어요." : "Budget limit exceeded."
    case "rate_limited", "too_many_requests":
      return isKorean ? "요청이 너무 많아요. 잠시 후 다시 시도해 주세요." : "Too many requests. Try again shortly."
    case "timeout", "timed_out":
      return isKorean ? "응답 시간이 초과되었어요." : "The request timed out."
    case "permission_required", "forbidden":
      return isKorean ? "이 작업에는 권한이 필요해요." : "Permission is required for this action."
    case "cancelled", "canceled":
      return isKorean ? "요청이 취소되었어요." : "The request was cancelled."
    case "failed": return isKorean ? "실패" : "Failed"
    case "stopped": return isKorean ? "중지됨" : "Stopped"
    default: return reason
    }
  }

  // MARK: - Unified Error Mapping (shared-contract-table.md 3.3)

  func errorMessage(
    code: String?,
    retriedBy: String? = nil,
    context: AdmiralErrorContext = .general
  ) -> String {
    switch code {
    case "approval_limit":
      return isKorean
        ? "승인 대기가 20건에 찼어요. 먼저 승인하거나 거절해 주세요."
        : "Pending approvals reached the limit of 20. Approve or reject an existing one first."
    case "unknown_operation":
      return isKorean
        ? "멘션한 작전을 찾을 수 없어요. 멘션을 지우고 다시 보내 주세요."
        : "The mentioned operation is no longer available. Remove it and send again."
    case "unknown_approval":
      return isKorean
        ? "이미 처리된 승인 요청이에요."
        : "This approval request was already handled."
    case "plan_changed":
      return isKorean
        ? "방금 편성이 바뀌었어요. 바뀐 함대를 확인한 뒤 다시 개시해 주세요."
        : "The fleet just changed. Review the updated ships, then launch again."
    case "proposal_expired":
      return isKorean
        ? "지난 제안이에요. 최신 제안을 확인하거나 직접 말씀해 주세요."
        : "That proposal is no longer active. Check the latest options or type a reply."
    case "plan_empty":
      return isKorean
        ? "떠날 배가 한 척도 없어요. 먼저 사령관을 편성해 주세요."
        : "There are no ships assigned yet. Add at least one Commodore before launching."
    case "nothing_to_undo":
      return isKorean
        ? "되돌릴 수 있는 변경이 없어요."
        : "There are no changes to undo."
    case "unknown_plan":
      return isKorean
        ? "이미 개시했거나 취소한 입안이에요."
        : "This plan has already been launched or cancelled."
    case "unknown_ship", "ship_set_aside":
      return isKorean
        ? "편성에서 변경된 배예요. 최신 편성을 확인해 주세요."
        : "That ship is no longer in the active lineup. Check the latest fleet."
    case "unknown_move":
      return isKorean
        ? "이미 되돌렸거나 없는 일지 항목이에요."
        : "That log entry is no longer available."
    case "plan_text_too_long":
      return isKorean
        ? "입력 내용이 너무 길어요. 조금 줄여서 다시 시도해 주세요."
        : "The text is too long. Shorten it and try again."
    case "taskforce_empty":
      return isKorean
        ? "구성원이 없는 태스크포스에는 맡길 수 없어요."
        : "Cannot assign to an empty TaskForce."
    case "unknown_commodore", "commodore_unavailable", "unknown_taskforce", "taskforce_unavailable":
      if context == .plan {
        return isKorean
          ? "대상을 찾을 수 없어요. 최신 함대 목록을 확인해 주세요."
          : "Target is unavailable. Check the latest fleet roster."
      }
      return isKorean
        ? "대상이 사라져 위임을 보내지 못했어요. 카드를 확인해 주세요."
        : "One of the targets is no longer available, so nothing was sent."
    case "already_retried":
      if let retriedBy, !retriedBy.isEmpty {
        return isKorean
          ? "이미 다시 맡긴 위임이에요. (새 위임: \(retriedBy))"
          : "This delegation was already retried. (new: \(retriedBy))"
      }
      return isKorean ? "이미 다시 맡긴 위임이에요." : "This delegation was already retried."
    case "operation_not_held":
      return isKorean
        ? "이미 멈춤이 풀렸거나 보낼 다음 진이 없어요."
        : "This operation is no longer paused."
    case "admiral_stopping":
      return isKorean
        ? "현재 턴을 중지하는 중이에요. 잠시 후 다시 시도해 주세요."
        : "Admiral is stopping the current turn. Try again in a moment."
    case "attachment_budget_exceeded":
      return isKorean
        ? "첨부 용량 한도를 넘었어요."
        : "Attachment size limit exceeded."
    case "monitoring_read_only":
      return isKorean
        ? "읽기 전용 연결에서는 이 동작을 실행할 수 없어요."
        : "This action is unavailable in read-only mode."
    case "admiral_turn_failed", "admiral_turn_error":
      return isKorean
        ? "제독이 응답하는 중 오류가 발생했어요."
        : "Admiral ran into an error while responding."
    case "agent_signed_out", "authentication_required", "authentication-required", "chat_cli_signed_out":
      return isKorean
        ? "로그인이 필요해요. 콘솔에서 에이전트 로그인 상태를 확인해 주세요."
        : "Sign-in required. Check agent authentication in Console."
    case "agent_cli_unavailable", "chat_cli_unavailable":
      return isKorean
        ? "선택한 모델의 에이전트 CLI를 쓸 수 없어요."
        : "The agent CLI for the selected model is unavailable."
    case "admiral_failed", "request_failed", "turn_failed", "failed":
      return isKorean
        ? "요청을 처리하지 못했어요."
        : "Could not process the request."
    default:
      let trimmed = (code ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let isRawSnakeCode = trimmed.range(of: #"^[a-z0-9]+([_-][a-z0-9]+)+$"#, options: .regularExpression) != nil
      switch context {
      case .approval:
        return isKorean ? "승인 요청을 처리하지 못했어요." : "Could not process the approval request."
      case .advance:
        return isKorean ? "다음 진을 보내지 못했어요." : "Could not send the next wave."
      case .recall:
        return isKorean ? "작전을 거둬들이지 못했어요." : "Could not recall the operation."
      case .command:
        return isKorean ? "지휘 모드를 바꾸지 못했어요." : "Could not change command mode."
      case .plan:
        if !trimmed.isEmpty, !isRawSnakeCode { return trimmed }
        return isKorean ? "입안 요청을 처리하지 못했어요." : "Could not update the operation plan."
      case .general:
        if !trimmed.isEmpty, !isRawSnakeCode { return trimmed }
        return isKorean ? "요청을 처리하지 못했어요." : "Could not process the request."
      }
    }
  }

  // MARK: - Decision Dock (Open Asks)

  var decisionDockTitle: String { isKorean ? "결정 필요" : "Decision needed" }
  var decisionExpand: String { isKorean ? "자세히" : "Expand" }
  var decisionSubmit: String { isKorean ? "답변 보내기" : "Send answer" }
  var decisionSubmitting: String { isKorean ? "보내는 중…" : "Sending…" }
  var decisionFreeTextPlaceholder: String { isKorean ? "직접 입력 (선택 사항)…" : "Write a note or custom answer…" }
  var decisionFreeTextOnlyPlaceholder: String { isKorean ? "답변을 입력해 주세요…" : "Enter your answer…" }
  var askEnded: String { isKorean ? "이미 답변했거나 철회된 질문이에요." : "This question was already answered or withdrawn." }
  var askFailed: String { isKorean ? "답변을 보내지 못했어요." : "Failed to send answer." }
  var multiSelectHint: String { isKorean ? "여러 개 선택 가능" : "Select one or more" }

  // MARK: - Activity Sheet & Operation Detail (작전 terminology)

  var activityTitle: String { isKorean ? "작전" : "Operations" }
  var allActivityBack: String { isKorean ? "전체 작전" : "All operations" }
  var operationDetailsTitle: String { isKorean ? "작전 정보" : "Operation details" }
  var operationDelegationsTitle: String { isKorean ? "위임 현황" : "Delegations" }
  var operationUpcomingTitle: String { isKorean ? "다음 진 대기" : "Upcoming waves" }
  var operationReportsTitle: String { isKorean ? "자동 보고" : "Auto reports" }
  var operationReportsEmpty: String { isKorean ? "연결된 자동 보고가 없어요." : "No linked auto reports yet." }
  var operationReportsLoading: String { isKorean ? "자동 보고 불러오는 중…" : "Loading auto reports…" }
  var acknowledgeAll: String { isKorean ? "모두 확인" : "Mark all read" }
  var searchPlaceholder: String { isKorean ? "과거·정리한 작전까지 검색…" : "Search current & past operations…" }
  var filterAll: String { isKorean ? "전체" : "All" }
  var filterAttention: String { isKorean ? "확인 필요" : "Attention" }
  var filterActive: String { isKorean ? "진행 중" : "Active" }
  var filterRecent: String { isKorean ? "최근 완료" : "Recent" }
  var sectionAttention: String { isKorean ? "확인 필요" : "Needs attention" }
  var sectionActive: String { isKorean ? "진행 중" : "In progress" }
  var sectionRecent: String { isKorean ? "최근 완료" : "Recent" }
  var sectionHistory: String { isKorean ? "과거 · 정리된 작전" : "Past & archived operations" }
  var activityEmpty: String {
    isKorean
      ? "진행 중인 작전이 없어요. 제독에게 요청을 보내면 사령관 위임과 목표 진행 상황이 여기에 모여요."
      : "No active operations. Ask Admiral and delegated Commodores and objectives will appear here."
  }
  var activityEmptyFiltered: String {
    isKorean ? "검색 또는 필터에 맞는 작전이 없어요." : "No operations match the search or filter."
  }
  var searchingHistory: String { isKorean ? "과거 작전 검색 중…" : "Searching past operations…" }
  var loadMore: String { isKorean ? "더보기" : "Load more" }
  var archivedTag: String { isKorean ? "정리됨" : "Archived" }
  var decideShort: String { isKorean ? "결정" : "Decide" }
  var openObjective: String { isKorean ? "목표 열기" : "Objective" }
  var openCommodore: String { isKorean ? "사령관 열기" : "Commodore" }
  var openTaskforce: String { isKorean ? "태스크포스" : "TaskForce" }

  func olderHint(count: Int) -> String {
    isKorean
      ? "24시간 지난 기록·정리된 작전 \(count)건은 위 검색창에서 찾을 수 있어요"
      : "\(count) older or archived operations hidden — search above to find them"
  }

  func missionProgress(done: Int, total: Int) -> String {
    isKorean ? "임무 \(done)/\(total)" : "\(done)/\(total) missions"
  }

  // MARK: - Tools Sheet (Report Level, Coordinates, Routines, Context)

  var reportLevelTitle: String { isKorean ? "자동 보고 수준" : "Automatic reports" }
  var reportLevelFailed: String {
    isKorean ? "보고 수준을 저장하지 못했어요." : "Couldn't save the report level."
  }

  func reportLevelName(_ level: AdmiralReportLevel) -> String {
    switch level {
    case .attentionOnly: return isKorean ? "결정·실패만" : "Decisions and failures"
    case .outcomes: return isKorean ? "완료·결정" : "Outcomes and decisions"
    case .milestones: return isKorean ? "주요 진행" : "Milestones"
    case .detailed: return isKorean ? "세부 진행" : "Detailed progress"
    }
  }

  func reportLevelDetail(_ level: AdmiralReportLevel) -> String {
    switch level {
    case .attentionOnly:
      return isKorean ? "질문, 차단, 검토 대기, 실패와 중단을 알려요" : "Questions, blockers, reviews and failed or stopped work"
    case .outcomes:
      return isKorean ? "위임이나 목표의 완료와 취소도 알려요" : "Also report completions and cancellations"
    case .milestones:
      return isKorean ? "사령관 응답, 결과물, 기준 달성, 전체 미션 완료도 알려요" : "Also report updates, results, met criteria and all missions done"
    case .detailed:
      return isKorean ? "개별 미션 완료와 목표 생성·착수도 알려요" : "Also report each mission completed and Objective created or started"
    }
  }

  var modelTitle: String { isKorean ? "제독 모델" : "Admiral model" }
  var modelScopeNote: String { isKorean ? "제독에만 적용돼요" : "Applies to Admiral only" }
  var modelReset: String { isKorean ? "기본값 복원" : "Use default" }
  var modelDefaultBadge: String { isKorean ? "기본값" : "Default" }
  var effortLabel: String { isKorean ? "강도" : "Effort" }
  var speedLabel: String { isKorean ? "속도" : "Speed" }
  var speedStandard: String { isKorean ? "기본" : "Standard" }
  var speedFast: String { "Fast" }
  var speedUltrafast: String { "Ultrafast" }
  var modelLoading: String { isKorean ? "모델 목록 불러오는 중…" : "Loading models…" }

  var routinesTitle: String { isKorean ? "제독 루틴" : "Admiral routines" }
  var routinesEmpty: String {
    isKorean
      ? "등록된 루틴이 없어요. 제독에게 주기적으로 할 일을 요청해 보세요."
      : "No routines scheduled yet. Ask Admiral to run something on a schedule."
  }
  var routinesExample: String {
    isKorean ? "예: “평일 오전 9시마다 함대 상태를 점검해 줘”" : "e.g. \"Check fleet status every weekday at 9am\""
  }
  var routineRunNow: String { isKorean ? "지금 실행" : "Run now" }
  var routineRemove: String { isKorean ? "삭제" : "Remove" }
  var routineRemoveConfirmTitle: String {
    isKorean ? "이 루틴을 삭제할까요? 되돌릴 수 없어요." : "Delete this routine? This cannot be undone."
  }
  var routineNextRunLabel: String { isKorean ? "다음 실행" : "Next run" }
  var routinePausedLabel: String { isKorean ? "일시 정지됨" : "Paused" }

  var contextTitle: String { isKorean ? "컨텍스트 사용량" : "Context window" }
  var contextEmpty: String { isKorean ? "아직 대화 기록이 없어요." : "No context recorded yet." }
  var contextPending: String {
    isKorean ? "대화가 진행되면 컨텍스트 사용량이 표시돼요." : "Context usage will appear once a turn completes."
  }

  // MARK: - Admiral Look Sheet

  var lookTitle: String { isKorean ? "제독 외형" : "Admiral look" }
  var lookEntrySubtitle: String { isKorean ? "모자 · 톤 · 망토 · 궤적 꾸미기" : "Customize hat, tone, cape & trail" }
  var lookSave: String { isKorean ? "저장" : "Save" }
  var lookReset: String { isKorean ? "기본값" : "Reset" }
  var lookSaveFailed: String { isKorean ? "제독 외형을 저장하지 못했어요." : "Couldn't save Admiral look." }
  var lookPreviewLabel: String { isKorean ? "미리보기 상태" : "Preview state" }
  var lookTapHint: String { isKorean ? "탭해서 제독 외형 꾸미기" : "Tap to customize Admiral look" }
  var lookToneSection: String { isKorean ? "별빛 톤" : "Body Tone" }
  var lookHatSection: String { isKorean ? "모자" : "Headwear" }
  var lookCapeSection: String { isKorean ? "망토 스타일" : "Cape Style" }
  var lookTrailSection: String { isKorean ? "발걸음 궤적" : "Footstep Trail" }
  var lookTrailNote: String {
    isKorean
      ? "발걸음 궤적은 더 월드에서 이동할 때 적용돼요."
      : "Footstep trails appear when moving in The World."
  }

  func lookPreviewStateName(_ state: AdmiralStarState) -> String {
    switch state {
    case .idle: return isKorean ? "대기" : "Idle"
    case .working: return isKorean ? "작업 중" : "Working"
    case .complete: return isKorean ? "완료" : "Done"
    case .attention: return isKorean ? "주의" : "Alert"
    }
  }

  func toneName(_ tone: AdmiralIdentityTone) -> String {
    switch tone {
    case .crimson: return isKorean ? "크림슨 레드" : "Crimson"
    case .amber: return isKorean ? "별빛 앰버" : "Amber"
    case .moss: return isKorean ? "초원 그린" : "Moss Green"
    case .teal: return isKorean ? "에메랄드 틸" : "Teal"
    case .cerulean: return isKorean ? "하늘 세룰리안" : "Cerulean"
    case .indigo: return isKorean ? "밤하늘 인디고" : "Indigo"
    case .plum: return isKorean ? "라벤더 플럼" : "Plum"
    case .rose: return isKorean ? "벚꽃 로즈" : "Rose"
    }
  }

  func hatName(_ hat: AdmiralHat) -> String {
    switch hat {
    case .admiral: return isKorean ? "제독 모자" : "Admiral Cap"
    case .crown: return isKorean ? "황금 왕관" : "Gold Crown"
    case .explorer: return isKorean ? "탐험가 모자" : "Explorer Hat"
    case .flowerCrown: return isKorean ? "들꽃 화관" : "Wildflower Crown"
    case .none: return isKorean ? "모자 없음" : "No Hat"
    }
  }

  func capeName(_ cape: AdmiralCape) -> String {
    switch cape {
    case .starlight: return isKorean ? "별빛 망토" : "Starlight"
    case .hero: return isKorean ? "영웅 망토" : "Hero Crimson"
    case .forest: return isKorean ? "숲의 망토" : "Forest Moss"
    case .aurora: return isKorean ? "오로라 망토" : "Aurora Cape"
    case .none: return isKorean ? "망토 없음" : "No Cape"
    }
  }

  func trailName(_ trail: AdmiralTrail) -> String {
    switch trail {
    case .stardust: return isKorean ? "별가루" : "Stardust"
    case .sakura: return isKorean ? "벚꽃 잎" : "Sakura"
    case .rainbow: return isKorean ? "무지개" : "Rainbow"
    case .none: return isKorean ? "끔" : "Off"
    }
  }

  func contextFootnote(percent: Int) -> String {
    isKorean
      ? "대화가 창의 \(percent)%에 닿으면 같은 세션에서 자동 요약을 요청해요."
      : "At \(percent)% of the window, Admiral requests a summary in the same session."
  }

  func relativeTime(ms: Int64, nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) -> String {
    let diffSec = max(0, (nowMs - ms) / 1000)
    if diffSec < 45 { return isKorean ? "방금 전" : "Just now" }
    let diffMin = diffSec / 60
    if diffMin < 60 { return isKorean ? "\(diffMin)분 전" : "\(diffMin)m ago" }
    let diffHour = diffMin / 60
    if diffHour < 24 { return isKorean ? "\(diffHour)시간 전" : "\(diffHour)h ago" }
    return isKorean ? "\(diffHour / 24)일 전" : "\(diffHour / 24)d ago"
  }
}

import Foundation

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
        return isKorean ? "태스크 1건 진행 중" : "1 task in progress"
      }
      if star.activeTasks > 1 {
        return isKorean ? "태스크 \(star.activeTasks)건 진행 중" : "\(star.activeTasks) tasks in progress"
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
          thought: "진행 중인 일과 완료 보고를 한눈에 챙겨 드려요",
          prompt: "지금 진행 중인 위임과 목표 상태를 한눈에 요약해 줘"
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
        thought: "I track ongoing work and bring back clear summaries",
        prompt: "Give me a quick overview of everything currently in progress"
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
  var composerAria: String { isKorean ? "제독에게 메시지 보내기" : "Message Admiral" }
  var send: String { isKorean ? "보내기" : "Send" }
  var stop: String { isKorean ? "중지" : "Stop" }
  var clear: String { isKorean ? "기록 지우기" : "Clear conversation" }
  var clearConfirmTitle: String { isKorean ? "제독 대화 기록을 지울까요?" : "Clear Admiral conversation?" }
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

  // MARK: - Activity Sheet

  var activityTitle: String { isKorean ? "활동" : "Activity" }
  var acknowledgeAll: String { isKorean ? "모두 확인" : "Mark all read" }
  var searchPlaceholder: String { isKorean ? "활동·과거 태스크 검색…" : "Search activity & history…" }
  var filterAll: String { isKorean ? "전체" : "All" }
  var filterAttention: String { isKorean ? "확인 필요" : "Attention" }
  var filterActive: String { isKorean ? "진행 중" : "Active" }
  var filterRecent: String { isKorean ? "최근 완료" : "Recent" }
  var sectionAttention: String { isKorean ? "확인 필요" : "Needs attention" }
  var sectionActive: String { isKorean ? "진행 중" : "In progress" }
  var sectionRecent: String { isKorean ? "최근 완료" : "Recent" }
  var sectionHistory: String { isKorean ? "과거 · 정리된 태스크" : "Past & archived tasks" }
  var activityEmpty: String {
    isKorean
      ? "진행 중인 태스크가 없어요. 제독에게 요청을 보내면 사령관 위임과 목표 진행 상황이 여기에 모여요."
      : "No active tasks. Ask Admiral and delegated Commodores and objectives will appear here."
  }
  var activityEmptyFiltered: String {
    isKorean ? "검색 또는 필터에 맞는 활동이 없어요." : "No activity matches the search or filter."
  }
  var searchingHistory: String { isKorean ? "과거 기록 검색 중…" : "Searching past records…" }
  var loadMore: String { isKorean ? "더보기" : "Load more" }
  var archivedTag: String { isKorean ? "정리됨" : "Archived" }
  var decideShort: String { isKorean ? "결정" : "Decide" }
  var openObjective: String { isKorean ? "목표 열기" : "Objective" }
  var openCommodore: String { isKorean ? "사령관 열기" : "Commodore" }
  var openTaskforce: String { isKorean ? "태스크포스" : "TaskForce" }

  func olderHint(count: Int) -> String {
    isKorean
      ? "24시간 지난 기록·정리된 태스크 \(count)건은 위 검색창에서 찾을 수 있어요"
      : "\(count) older or archived tasks hidden — search above to find them"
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

  var contextTitle: String { isKorean ? "컨텍스트 사용량" : "Context window" }
  var contextEmpty: String { isKorean ? "아직 대화 기록이 없어요." : "No context recorded yet." }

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

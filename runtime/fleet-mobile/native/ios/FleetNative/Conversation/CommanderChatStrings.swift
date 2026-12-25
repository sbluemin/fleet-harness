import Foundation

/// Words of the commander chat, shared with Android through the parity contract and taken from the
/// Console's `group.*` and `terminal.chat.ask.*` dictionaries.
struct CommanderChatStrings: Sendable, Equatable {
  let isKorean: Bool

  init(isKorean: Bool = FleetAppLanguage.isKorean) { self.isKorean = isKorean }

  private func pick(_ ko: String, _ en: String) -> String { isKorean ? ko : en }

  // MARK: Participants

  var title: String { pick("지휘관 대화", "Commander chat") }
  var commander: String { pick("지휘관", "Commander") }
  var commodore: String { pick("사령관", "Commodore") }
  var everyone: String { pick("모두", "Everyone") }
  var you: String { pick("사람", "You") }
  var someone: String { pick("참여자", "Participant") }
  var everyoneDetail: String { pick("지휘관과 실행 중인 구성원 전원", "The commander and every running member") }
  var commodoreDetail: String { pick("사령관 기록으로 갑니다 · 이 목표 꼬리표", "Goes to the Commodore record, tagged with this objective") }
  var deckObjective: String { pick("이 목표", "This objective") }
  var deckOutside: String { pick("바깥 · 목표 밖 운영자", "Outside · above the objective") }
  var pickRecipient: String { pick("받는 이 지정", "Choose recipient") }

  func activity(_ state: String?) -> String {
    switch state {
    case "running": return pick("작업 중", "Working")
    case "awaiting": return pick("답을 기다림", "Waiting for you")
    case "idle": return pick("대기", "Idle")
    case "ended", "archived": return pick("쉬는 중", "Resting")
    default: return pick("시작 전", "Not started")
    }
  }

  // MARK: Timeline

  var loading: String { pick("대화를 불러오는 중이에요…", "Loading the conversation…") }
  var empty: String { pick("아직 오간 말이 없어요.", "No messages yet.") }
  var truncated: String { pick("앞부분은 보관 상한을 넘어 보여 주지 않아요.", "Earlier messages are past the stored limit and are not shown.") }
  var resting: String {
    pick("세션이 아직 열리지 않았어요. 메시지를 보내면 대화가 시작돼요.", "The session is not active yet. Send a message to start.")
  }
  var directives: String { pick("사령관 지시", "Commodore directives") }
  var menu: String { pick("대화 메뉴", "Conversation menu") }
  var back: String { pick("뒤로", "Back") }
  var conversationList: String { pick("대화 목록", "Conversations") }
  var openObjective: String { pick("목표 열기", "Open objective") }
  func sentTo(_ name: String) -> String { pick("받는 이 \(name)", "To \(name)") }
  func failure(name: String, code: String) -> String {
    switch code {
    case "turn_failed": return pick("\(name) 실행 턴 실패", "\(name) failed to complete its turn")
    case "chat_cli_unavailable": return pick("에이전트 CLI 미설치로 중단됨", "Agent CLI is not installed")
    case "chat_cli_signed_out": return pick("Claude Code 로그인 필요", "Claude Code sign-in required")
    default: return pick("\(name) 런타임 오류", "\(name) encountered a runtime error") + " · " + code.replacingOccurrences(of: "_", with: " ")
    }
  }
  func command(name: String, state: CommanderCommandState, trigger: String?) -> String {
    let title = trigger == "auto" ? pick("자동 압축", "Auto-compact") : name
    switch state {
    case .running: return "\(title) · " + (name.contains("compact") ? pick("대화를 압축하는 중", "compacting the conversation") : pick("실행 중", "running"))
    case .done(let summary): return "\(title) · " + (summary ?? pick("완료", "done"))
    case .failed: return "\(title) · " + (name.contains("compact") ? pick("압축하지 못함", "could not compact") : pick("실행되지 않음", "did not run"))
    }
  }
  func compacted(before: String, after: String?, percent: Int?) -> String {
    guard let after, let percent else { return pick("\(before)에서 압축됨", "compacted from \(before)") }
    return pick("문맥 \(before) → \(after) · \(percent)% 되찾음", "context \(before) to \(after) - \(percent)% reclaimed")
  }
  func working(_ names: [String]) -> String {
    let joined = names.joined(separator: ", ")
    return names.count > 1 ? pick("\(joined) 작업하는 중", "\(joined) are working") : pick("\(joined) 작업하는 중", "\(joined) is working")
  }

  // MARK: Composer

  var placeholder: String { pick("지휘관에게 보내기 · @로 구성원 지정", "Message the commander · @ to pick a member") }
  func placeholder(to name: String) -> String { pick("\(name)에게 보내기", "Message \(name)") }
  var composerLabel: String { pick("그룹 대화 입력", "Group conversation message") }
  var readOnly: String { pick("보기 전용 연결에서는 보낼 수 없어요.", "Read-only connections cannot send messages.") }
  var sendFailed: String { pick("보내지 못했어요. 쓴 말은 그대로 남아 있어요.", "Couldn't send. Your message is still here.") }
  var sendUnconfirmed: String {
    pick("전송을 확인하지 못했어요. 이미 도착했을 수 있으니 대화를 확인한 뒤 다시 보내 주세요.",
         "Couldn't confirm it was sent. It may have arrived, so check the chat before sending again.")
  }
  var objectiveDone: String {
    pick("완료된 목표의 구성원에게는 보낼 수 없어요. 지휘관에게 보내 주세요.", "Completed objectives can only message the Commander.")
  }
  func tooLong(limit: Int) -> String {
    pick("한 번에 \(limit.formatted())자까지 보낼 수 있어요. 나눠서 보내 주세요.", "You can send up to \(limit.formatted()) characters at a time. Split the message.")
  }
  func imagesNeedOneRecipient(_ name: String) -> String {
    pick("이미지는 받는 이 한 명에게만 보낼 수 있어요. \(name)에게 보내려면 이미지를 빼 주세요.",
         "Images go to one recipient, not everyone. Remove the images to send to \(name).")
  }
  var sentToCommodore: String { pick("사령관 기록으로 보냈어요.", "Sent to the Commodore record.") }
  func skipped(_ names: String) -> String { pick("\(names)에게는 보내지 않았어요. 실행 중이 아니에요.", "Not sent to \(names) — not running.") }
  func unreached(_ names: String) -> String { pick("\(names)에게 보내지 못했어요.", "Couldn't reach \(names).") }
  func notCopied(_ name: String) -> String {
    pick("\(name)에게 전달했지만 지휘관에게는 알리지 못했어요.", "Delivered to \(name), but the commander wasn't told.")
  }

  // MARK: Stop

  var stop: String { pick("정지", "Stop") }
  func stopOne(_ name: String) -> String { pick("\(name) 정지", "Stop \(name)") }
  var stopAll: String { pick("모두 정지", "Stop everyone") }
  func stopAllQuestion(_ count: Int) -> String { pick("진행 중인 작업 \(count)건을 모두 멈출까요?", "Stop all \(count) active turns?") }
  var stopFailed: String { pick("멈추지 못했어요. 다시 시도해 주세요.", "Couldn't stop. Try again.") }
  var stopNone: String { pick("작업 중인 참여자가 없었어요.", "No one was working.") }
  var cancel: String { pick("취소", "Cancel") }

  // MARK: Questions and plans

  var question: String { pick("질문", "Question") }
  var planReview: String { pick("계획 검토", "Plan review") }
  func counter(_ index: Int, of total: Int) -> String { pick("질문 \(index) / \(total)", "Question \(index) of \(total)") }
  var multiple: String { pick("여러 개 고르기", "choose any") }
  var ownAnswer: String { pick("직접 답을 써 주세요", "Type an answer of your own") }
  var sendAnswer: String { pick("답 보내기", "Send answer") }
  var skipQuestion: String { pick("답하지 않기", "Skip the question") }
  var skipTitle: String { pick("이 질문에 답하지 않을까요?", "Skip this question?") }
  var skipMessage: String {
    pick("답하지 않으면 에이전트가 선택 없이 진행하거나 작업을 멈출 수 있어요.", "Without an answer, the agent may proceed without your choice or pause.")
  }
  var skipConfirm: String { pick("답하지 않기", "Skip") }
  var waits: String { pick("답할 때까지 세션이 기다려요", "The session waits until you answer") }
  var revisePlaceholder: String { pick("바꿀 점을 쓰면 계획을 고쳐 다시 내요", "Ask for a change and the plan comes back revised") }
  var revise: String { pick("수정 요청", "Request changes") }
  var approve: String { pick("계획 승인", "Approve plan") }
  var approveHint: String { pick("승인하면 바로 시작해요", "Approving starts the work") }
  var planTruncated: String {
    pick("계획이 너무 길어 전문을 보여 줄 수 없어서 여기서는 승인할 수 없어요. 더 짧게 다시 요청해 주세요.",
         "The plan is too long to show in full, so it cannot be approved here. Ask for a shorter one.")
  }
  var askGone: String { pick("이미 처리되었거나 닫힌 요청이에요.", "This request was already answered or closed.") }
  var answerFailed: String { pick("답이 세션에 닿지 않았어요. 다시 시도해 주세요.", "The answer didn’t reach the session. Try again.") }
  var answerInChat: String { pick("대화에서 답하기", "Answer in chat") }
  func outcome(_ outcome: String) -> String {
    switch outcome {
    case "answered": return pick("답함", "Answered")
    case "approved": return pick("승인함", "Approved")
    case "revised": return pick("수정 요청함", "Changes requested")
    case "closed": return pick("닫힘", "Closed")
    default: return pick("답하지 않음", "Skipped")
    }
  }

  // MARK: Compaction

  var compact: String { pick("컨텍스트 압축", "Compact context") }
  var compactDetail: String { pick("/compact · 지휘관·구성원", "/compact · commander and members") }
  var compactNone: String { pick("압축할 세션이 없어요", "No sessions to compact") }
  var compactTitle: String { pick("컨텍스트를 압축할까요?", "Compact context?") }
  func compactMessage(_ count: Int) -> String {
    pick("지휘관과 구성원 세션 \(count)곳에 /compact를 보냅니다. 이전 대화는 요약된 형태로만 이어져요.",
         "Send /compact to \(count) sessions (commander and members). Earlier messages will continue only in summarized form.")
  }
  var compactConfirm: String { pick("압축", "Compact") }

  // MARK: Errors

  /// The one place a server code becomes words. `fallback` is what the failed action says by itself.
  func describe(_ code: String?, fallback: String) -> String {
    switch code {
    case "plan_truncated": return planTruncated
    case "ask_not_found": return askGone
    case "chat_not_active": return resting
    case "objective_done": return objectiveDone
    case "monitoring_read_only": return readOnly
    default: return fallback
    }
  }
}

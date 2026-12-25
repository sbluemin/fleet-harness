import Foundation
import XCTest
@testable import FleetNative

/// What a wrong read of the commander chat could cost: approving words that were not shown, answering the wrong
/// turn, sending to the wrong recipient, or showing another objective's conversation.
final class CommanderChatTests: XCTestCase {
  private let commander = "11111111-1111-4111-8111-111111111111"
  private let member = "22222222-2222-4222-8222-222222222222"

  private func journal(_ owner: String, live: Bool = true, _ events: [String]) throws -> CommanderJournal {
    var journal = CommanderJournal(owner: owner)
    journal.isLive = live
    for (index, event) in events.enumerated() {
      let row = #"{"seq":\#(index + 1),"at":\#((index + 1) * 1000),"event":\#(event)}"#
      journal.apply(try JSONDecoder().decode(AgentChatJournalRow.self, from: Data(row.utf8)))
    }
    return journal
  }

  func testOnlyAFullyShownPlanInALiveTurnCanBeApproved() throws {
    let cut = #"{"kind":"ask","id":"p1","form":"plan","plan":"1. 시작","truncated":true}"#
    let whole = #"{"kind":"ask","id":"p2","form":"plan","plan":"1. 끝까지"}"#
    var live = try journal(commander, [cut, whole])
    XCTAssertEqual(live.pendingAsks.map(\.canApprove), [false, true])
    XCTAssertEqual(live.pendingAsks.last?.plan, "1. 끝까지")
    // A resting session's record holds no turn open, however it ended.
    XCTAssertTrue(try journal(commander, live: false, [cut, whole]).pendingAsks.isEmpty)
    live.settle("p2", outcome: "approved")
    XCTAssertEqual(live.pendingAsks.map(\.id), ["p1"])

    func body(_ choice: AgentChatReply.Choice) throws -> NSDictionary {
      try XCTUnwrap(JSONSerialization.jsonObject(with: AgentChatReply(askId: "a", choice: choice).encoded()) as? NSDictionary)
    }
    XCTAssertEqual(try body(.approve), ["askId": "a", "approve": true])
    // Without `answers` the server reads a refusal, so an answer must never lose them.
    XCTAssertEqual(try body(.dismiss), ["askId": "a"])
    XCTAssertEqual(try body(.answers(["A, B", "직접"])), ["askId": "a", "answers": ["A, B", "직접"]])
    XCTAssertEqual(try body(.revise("더 짧게")), ["askId": "a", "message": "더 짧게"])
  }

  func testEveryQuestionNeedsAnAnswerAndTypedWordsWin() {
    let options = [AgentChatOption(label: "A", description: "하나"), AgentChatOption(label: "B", description: nil)]
    let questions = [AgentChatQuestion(header: "h", question: "q1", multiSelect: true, options: options),
                     AgentChatQuestion(header: "h", question: "q2", multiSelect: false, options: options)]
    var draft = CommanderAskDraft()
    draft.toggle("A", at: 0, multiple: true)
    draft.toggle("B", at: 0, multiple: true)
    XCTAssertFalse(draft.isComplete(for: questions))
    draft.toggle("A", at: 1, multiple: false)
    draft.toggle("B", at: 1, multiple: false)
    XCTAssertEqual(draft.values(for: questions), ["A, B", "B"])
    draft.typed[1] = " 직접 "
    XCTAssertEqual(draft.values(for: questions), ["A, B", "직접"])
    XCTAssertTrue(draft.isComplete(for: questions))
    // Whitespace-only typed text falls back to the selected choices.
    draft.typed[1] = "   "
    XCTAssertEqual(draft.values(for: questions), ["A, B", "B"])
    XCTAssertTrue(draft.isComplete(for: questions))
  }

  func testStreamedTextSettlesOnceAndTheOriginalWinsOverTheCommandersCopy() throws {
    func dispatch(_ target: String, copy: Bool) -> String {
      #"{"kind":"dispatch","text":"확인해 줘","attachments":[{"quote":{"kind":"question","source":{"label":"A"},"excerpt":"본문","note":"언제?"}}],"by":{"kind":"plugin","pluginId":"objectives","humanInput":{"id":"h1","targetObjectiveId":"\#(target)"\#(copy ? #","copy":true"# : "")}}}"#
    }
    let copied = try journal(commander, [dispatch(member, copy: true)])
    let original = try journal(member, [
      dispatch(member, copy: false), #"{"kind":"text-delta","text":"보"}"#, #"{"kind":"text-delta","text":"는 중"}"#,
      #"{"kind":"text","text":"보는 중이에요"}"#, #"{"kind":"turn-end","ok":true}"#,
    ])
    let merged = CommanderTimeline.merge([copied, original])
    XCTAssertEqual(merged.map(\.id).filter { $0 == "human:h1" }.count, 1)
    let messages = merged.compactMap { entry -> CommanderMessage? in if case .message(let message) = entry.body { return message } else { return nil } }
    XCTAssertEqual(messages.map(\.text), ["확인해 줘", "보는 중이에요"])
    XCTAssertEqual(messages.map(\.isCopy), [false, false])
    XCTAssertEqual(messages[0].quotes.first?.kind, "question")
    XCTAssertEqual(messages[0].quotes.first?.note, "언제?")
    XCTAssertFalse(messages[1].isStreaming)
    XCTAssertEqual(try journal(commander, [dispatch(member, copy: true), #"{"kind":"cleared"}"#]).lines, [])
  }

  func testToolsMailAndNoticesAreReadButNeverDrawn() throws {
    let journal = try journal(commander, [
      #"{"kind":"dispatch","text":"내부 알림","by":{"kind":"plugin","pluginId":"objectives"}}"#,
      #"{"kind":"tool-start","name":"Bash"}"#, #"{"kind":"tool","id":"t0","name":"Bash"}"#,
      #"{"kind":"tool","id":"t1","name":"mcp__fleet-commander__member_message","toolDetail":{"sections":[{"kind":"message","text":"→ 검토자\n확인 부탁"}]}}"#,
      #"{"kind":"tool-result","id":"t1","ok":false}"#, #"{"kind":"read-media","id":"m1"}"#,
      #"{"kind":"command","name":"/compact"}"#, #"{"kind":"command-end","ok":true}"#,
      #"{"kind":"text","text":"끝났어요"}"#, #"{"kind":"ask","id":"p1","form":"plan","plan":"1. 시작"}"#,
      #"{"kind":"turn-end","ok":false}"#,
    ])
    let drawn = CommanderTimeline.merge([journal]).filter { $0.isConversation(commanderId: commander) }.map(\.body)
    guard drawn.count == 3, case .message(let message) = drawn[0], case .ask = drawn[1],
          case .failure = drawn[2] else { return XCTFail("\(drawn)") }
    XCTAssertEqual(message.text, "끝났어요")
    XCTAssertEqual(journal.pendingAsks.map(\.id), ["p1"])

    // A member speaks here only when the person spoke to it; what it tells the commander is mail.
    let asked = try self.journal(member, [
      #"{"kind":"dispatch","text":"[message]","by":{"kind":"objectiveRecord","objectiveId":"\#(commander)","title":"c","roster":true}}"#,
      #"{"kind":"text","text":"지휘관에게 하는 말"}"#, #"{"kind":"turn-end","ok":true}"#,
      #"{"kind":"dispatch","text":"언제 돼요?","by":{"kind":"plugin","pluginId":"objectives","humanInput":{"id":"h1","targetObjectiveId":"\#(member)"}}}"#,
      #"{"kind":"text","text":"곧 돼요"}"#, #"{"kind":"turn-end","ok":true}"#,
      #"{"kind":"dispatch","text":"다시","by":{"kind":"plugin","pluginId":"objectives","humanInput":{"id":"h2","author":"commodore"}}}"#,
      #"{"kind":"text","text":"사령관에게 하는 말"}"#, #"{"kind":"turn-end","ok":false}"#,
    ])
    let said = asked.lines.filter { $0.isConversation(commanderId: commander) }.map(\.body)
    guard said.count == 3, case .message(let words) = said[0], case .message(let answer) = said[1],
          case .failure = said[2] else { return XCTFail("\(said)") }
    XCTAssertEqual([words.text, answer.text], ["언제 돼요?", "곧 돼요"])

    // Words to everyone reach each of them as a copy without a target; a copy with one was said to someone else.
    func answered(_ input: String) throws -> [String] {
      try self.journal(member, [
        #"{"kind":"dispatch","text":"다들 어때요?","by":{"kind":"plugin","pluginId":"objectives","humanInput":{"id":"h3","copy":true\#(input)}}}"#,
        #"{"kind":"text","text":"잘되고 있어요"}"#, #"{"kind":"turn-end","ok":true}"#,
      ]).lines.filter { $0.isConversation(commanderId: commander) }.compactMap {
        if case .message(let message) = $0.body, case .participant = $0.speaker { return message.text } else { return nil }
      }
    }
    XCTAssertEqual(try answered(""), ["잘되고 있어요"])
    XCTAssertEqual(try answered(#","targetObjectiveId":"\#(commander)""#), [])
  }

  func testAMessageGoesToTheOneRecipientChosenLast() {
    let first = ComposerDocument("확인 부탁").addressed(to: .member(member), name: "검토자")
    XCTAssertEqual(CommanderDraft(first).recipient, .member(member))
    XCTAssertEqual(CommanderDraft(first).text, "확인 부탁")
    var next = first
    next.replace(NSRange(location: next.text.utf16.count, length: 0), with: " ")
    next.replace(NSRange(location: next.text.utf16.count, length: 0), with: "\u{fffc}",
                 chip: ComposerCandidate(id: CommanderRecipient.everyone.chipId, name: "모두", label: "모두"))
    next = next.keepingOneRecipient(after: first)
    XCTAssertEqual(next.recipientChips.map(\.recipient), [.everyone])
    XCTAssertEqual(CommanderDraft(next).text, "확인 부탁")
    // Without a chip the words go to the commander, never silently to a member.
    XCTAssertEqual(CommanderDraft(ComposerDocument("@검토자 안녕")).recipient, .commander)
  }

  func testGoalChatShowsOnlyWhatWasRecordedForThisObjective() throws {
    let entries = try JSONDecoder().decode([ConversationTranscriptEntry].self, from: Data("""
    [{"seq":1,"at":1000,"kind":"message","text":"\u{fffc} 어디까지 됐어?","threadObjectiveId":"o1","references":[{"id":"o1","title":"목표"}]},
     {"seq":2,"at":1100,"kind":"wake"},
     {"seq":3,"at":1200,"kind":"text","text":"거의 끝났어요","threadObjectiveId":"o1"},
     {"seq":4,"at":1300,"kind":"text","text":"다른 목표 이야기","threadObjectiveId":"o2"},
     {"seq":5,"at":1400,"kind":"text","text":"귀속 없음"},
     {"seq":6,"at":1500,"kind":"text","text":"보고가 우선","threadObjectiveId":"o1","report":{"blockId":"b","objectives":[{"id":"o2","title":"다른"}]}},
     {"seq":7,"at":1600,"kind":"ask-answered","askId":"q1","answers":[{"question":"범위?","selected":["전체"],"text":""}]},
     {"seq":8,"at":1700,"kind":"result","outcome":"ok"}]
    """.utf8))
    var context = ConversationTimelineContext()
    context.askObjectives = ["q1": "o1"]
    context.consults = [
      ConversationConsult(objectiveId: "o1", objectiveTitle: "목표", id: "c1", at: 1250, question: "기준은?", repliedAt: 1450, reply: nil),
      ConversationConsult(objectiveId: "o2", objectiveTitle: "다른", id: "c2", at: 1250, question: "남의 질문", repliedAt: nil, reply: nil),
    ]
    let conversation = ObjectiveConversation(objectiveId: "o1", ownerId: "me", decisions: [], entries: entries, context: context, isKorean: true)
    let texts = conversation.lines.compactMap { line -> String? in if case .text(_, let text, _) = line.body { return text } else { return nil } }
    XCTAssertEqual(texts, ["어디까지 됐어?", "거의 끝났어요", "기준은?", "추가 의견 없음", "전체"])

    let sent = ObjectiveThreadMessage(text: "\u{fffc} 봐 줘", references: [.plugin("p@m")], objectiveId: "o1")
    XCTAssertEqual(sent.references, [.objective("o1"), .plugin("p@m")])
    XCTAssertEqual(sent.text.filter { $0 == "\u{fffc}" }.count, sent.references.count)
  }
}

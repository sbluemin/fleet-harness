import CoreGraphics
import Foundation
import XCTest
@testable import FleetNative

/// OpenUI 본문 분할·판정 — 웹(runtime/fleet-openui) 문법과 같은 범위를 기기 없이 검증한다.
final class OpenUIMessageTests: XCTestCase {

  private func fence(_ lines: [String], language: String = "openui-lang") -> String {
    (["```\(language)"] + lines + ["```"]).joined(separator: "\n")
  }

  private func card(_ source: String, file: StaticString = #filePath, line: UInt = #line) -> (OpenUICard, Int)? {
    guard case .card(let card, let omitted) = OpenUIBlockJudge.evaluate(source) else {
      XCTFail("expected a card, got \(OpenUIBlockJudge.evaluate(source))", file: file, line: line)
      return nil
    }
    return (card, omitted)
  }

  // MARK: - 공통 실측 예시

  @MainActor
  func testSharedFinalCardContentAndActions() throws {
    struct Sample: Decodable {
      let id: String
      let source: String
      let visible: [[String]]
      let feedback: String?
    }
    let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "parity", withExtension: "json"))
    let samples = try JSONDecoder().decode([Sample].self, from: Data(contentsOf: url))
    let ports = OpenUIPorts(send: { _ in }, draft: { _ in }, canOpen: { _ in true })
    for sample in samples {
      if sample.visible.isEmpty {
        guard case .unavailable = OpenUIBlockJudge.evaluate(sample.source) else { XCTFail(sample.id); continue }
        continue
      }
      let (card, omitted) = try XCTUnwrap(card(sample.source))
      if sample.feedback == "corrected" { XCTAssertEqual(omitted, 0, sample.id) }
      let controller = OpenUIBlockController()
      var actual: [[String]] = []
      for node in card.children {
        switch node {
        case .callout(let text, let tone, let title):
          XCTAssertNil(tone, sample.id)
          actual.append(["callout", text, title ?? ""])
        case .table(let columns, let rows):
          actual.append(["columns"] + columns)
          actual += rows.map { ["row"] + $0 }
        case .bars(let labels, let values, _):
          actual += zip(labels, values).map { ["bar", $0, OpenUIText.number($1)] }
        case .actions(let buttons):
          for button in buttons {
            switch button.effect {
            case .draft(let message):
              XCTAssertFalse(controller.isDisabled(.draft(message, max: 200), isFinal: true, ports: ports), sample.id)
              actual.append(["draft", button.label])
            case .open(let raw, _):
              XCTAssertTrue(controller.isDisabled(.open(raw), isFinal: true, ports: ports), sample.id)
              actual.append(["inert", button.label])
            case .send: XCTFail(sample.id)
            }
          }
        default: XCTFail(sample.id)
        }
      }
      XCTAssertEqual(actual, sample.visible, sample.id)
    }
  }

  func testSharedExampleRendersCardWithProgressStepsAndCallout() throws {
    let source = [
      #"root = Card("출시 준비", [p, s, Callout("검토 후 배포합니다.", "warn")])"#,
      #"p = Progress("전체 진행", 2, 3)"#,
      #"s = Steps([Step("설계", "done"), Step("구현", "done"), Step("검토", "running")])"#,
    ].joined(separator: "\n")
    let (card, omitted) = try XCTUnwrap(card(source))
    XCTAssertEqual(omitted, 0)
    XCTAssertEqual(card.title, "출시 준비")
    XCTAssertEqual(card.children, [
      .progress(label: "전체 진행", done: 2, total: 3, note: nil),
      .steps([
        OpenUIStep(label: "설계", state: .done, note: nil),
        OpenUIStep(label: "구현", state: .done, note: nil),
        OpenUIStep(label: "검토", state: .running, note: nil),
      ]),
      .callout(text: "검토 후 배포합니다.", tone: .warn, title: nil),
    ])
  }

  func testSharedExampleKeepsProseBeforeAndAfter() {
    let raw = [
      "준비 상황입니다.",
      "",
      fence([#"root = Card("출시 준비", [Progress("전체 진행", 2, 3)])"#]),
      "",
      "확인 후 알려 주세요.",
    ].joined(separator: "\n")
    let segments = OpenUIMessageSplitter.segments(raw, openUI: true)
    XCTAssertEqual(segments, [
      .prose("준비 상황입니다."),
      .openUI(source: #"root = Card("출시 준비", [Progress("전체 진행", 2, 3)])"#, closed: true),
      .prose("확인 후 알려 주세요."),
    ])
  }

  func testInlineAndReferencedFormsAreEquivalentAndAliasFenceWorks() {
    let inline = #"root = Card("t", [Tags([Tag("a", "good"), Tag("b")])])"#
    let referenced = [#"root = Card("t", [tags])"#, #"tags = Tags([a, b])"#, #"a = Tag("a", "good")"#, #"b = Tag("b")"#].joined(separator: "\n")
    XCTAssertEqual(OpenUIBlockJudge.evaluate(inline), OpenUIBlockJudge.evaluate(referenced))
    let segments = OpenUIMessageSplitter.segments(fence([inline], language: "openui"), openUI: true)
    XCTAssertEqual(segments, [.openUI(source: inline, closed: true)])
  }

  func testMultilineStatementContinuesUntilBracketsClose() throws {
    let source = [
      #"root = Card("여러 줄", ["#,
      #"  Stats([Stat("목표", 3), Stat("결정", "1", null, "bad")]),"#,
      #"  Facts([Fact("PR", "3361번", null, true)])"#,
      "])",
    ].joined(separator: "\n")
    let (card, omitted) = try XCTUnwrap(card(source))
    XCTAssertEqual(omitted, 0)
    XCTAssertEqual(card.children, [
      .stats([OpenUIStat(label: "목표", value: "3", note: nil, tone: nil), OpenUIStat(label: "결정", value: "1", note: nil, tone: .bad)]),
      .facts([OpenUIFact(label: "PR", value: "3361번", tone: nil, copyable: true)]),
    ])
  }

  // MARK: - 미지원·불량

  func testUnsupportedComponentAndActionAreOmittedButSiblingsStay() throws {
    let source = #"root = Card("x", [Callout("남는다"), Button("X", @Run("anything")), Html("불가")])"#
    let (card, omitted) = try XCTUnwrap(card(source))
    XCTAssertEqual(card.children, [.callout(text: "남는다", tone: nil, title: nil)])
    XCTAssertEqual(omitted, 2)
  }

  func testEmptyCardFallsBack() {
    XCTAssertEqual(OpenUIBlockJudge.evaluate(#"root = Card("x", [])"#), .unavailable(.nothingToDraw))
    XCTAssertEqual(OpenUIBlockJudge.evaluate(""), .unavailable(.empty))
    XCTAssertEqual(OpenUIBlockJudge.evaluate(#"root = Stats([Stat("a", 1)])"#), .unavailable(.noRoot))
    XCTAssertEqual(OpenUIBlockJudge.evaluate("그냥 글입니다"), .unavailable(.noRoot))
  }

  func testOpenUIInsideFourBacktickMarkdownStaysCode() {
    let inner = fence([#"root = Card("예시", [Callout("코드로 남는다")])"#])
    let raw = ["예시 문법:", "````markdown", inner, "````", "끝."].joined(separator: "\n")
    XCTAssertEqual(OpenUIMessageSplitter.segments(raw, openUI: true), [
      .prose("예시 문법:"),
      .code(language: "markdown", content: inner, closed: true),
      .prose("끝."),
    ])
  }

  func testOrdinaryCodeAndHumanTextAreNotDrawn() {
    let swift = "```swift\nlet root = Card(\"x\", [])\n```"
    XCTAssertEqual(OpenUIMessageSplitter.segments(swift, openUI: true), [.code(language: "swift", content: "let root = Card(\"x\", [])", closed: true)])
    let block = fence([#"root = Card("x", [Callout("y")])"#])
    XCTAssertEqual(OpenUIMessageSplitter.segments(block, openUI: false), [.code(language: "openui-lang", content: #"root = Card("x", [Callout("y")])"#, closed: true)])
    // 들여쓴 펜스(4칸)·인용 안 펜스는 일반 글이다.
    let indented = "    ```openui-lang\n    root = Card(\"x\", [Callout(\"y\")])\n    ```"
    XCTAssertEqual(OpenUIMessageSplitter.segments(indented, openUI: true), [.prose(indented)])
    XCTAssertEqual(OpenUIMessageSplitter.segments("평범한 글", openUI: true), [.prose("평범한 글")])
  }

  func testCodeOnlyOrDisabledMessagesPassThroughUnchanged() {
    let codeOnly = "설명\n\n```swift\nlet x = 1\n```\n\n끝"
    XCTAssertNil(OpenUIMessageSplitter.openUISegments(codeOnly, openUI: true))
    let nestedExample = ["````markdown", fence([#"root = Card("예시", [Callout("코드")])"#]), "````"].joined(separator: "\n")
    XCTAssertNil(OpenUIMessageSplitter.openUISegments(nestedExample, openUI: true))
    let block = fence([#"root = Card("x", [Callout("y")])"#])
    XCTAssertNil(OpenUIMessageSplitter.openUISegments(block, openUI: false))
    XCTAssertNil(OpenUIMessageSplitter.openUISegments("평범한 글", openUI: true))
    XCTAssertEqual(OpenUIMessageSplitter.openUISegments(block, openUI: true), [.openUI(source: #"root = Card("x", [Callout("y")])"#, closed: true)])
  }

  func testUnclosedFenceIsPendingWhileStreamingAndFallbackWhenFinal() {
    let raw = ["앞 글", "```openui-lang", #"root = Card("x", [kpi])"#, #"kpi = Stats([Stat("목표", "3"), Stat("결정", "#].joined(separator: "\n")
    let segments = OpenUIMessageSplitter.segments(raw, openUI: true)
    XCTAssertEqual(segments.first, .prose("앞 글"))
    guard case .openUI(let source, let closed)? = segments.last else { return XCTFail("missing block") }
    XCTAssertFalse(closed)
    XCTAssertEqual(OpenUIBlockJudge.judge(source: source, closed: closed, isStreaming: true), .pending)
    XCTAssertEqual(OpenUIBlockJudge.judge(source: source, closed: closed, isStreaming: false), .unavailable(.incomplete))
  }

  func testCyclesUndefinedReferencesAndExpressionsAreContained() throws {
    let cyclic = [#"root = Card("x", [a, Callout("남음")])"#, "a = b", "b = a"].joined(separator: "\n")
    let (cyc, cycOmitted) = try XCTUnwrap(card(cyclic))
    XCTAssertEqual(cyc.children, [.callout(text: "남음", tone: nil, title: nil)])
    XCTAssertEqual(cycOmitted, 1)
    XCTAssertEqual(OpenUIBlockJudge.evaluate("root = root"), .unavailable(.noRoot))
    let dynamic = #"root = Card("x", [Callout($text), Callout("a" + "b"), Callout("ok")])"#
    let (dyn, dynOmitted) = try XCTUnwrap(card(dynamic))
    XCTAssertEqual(dyn.children, [.callout(text: "ok", tone: nil, title: nil)])
    XCTAssertEqual(dynOmitted, 2)
  }

  func testExponentialReferenceFanOutHitsElementBudget() {
    var lines = [#"root = Card("x", [l0])"#]
    for level in 0..<12 {
      lines.append("l\(level) = Tabs([Tab(\"a\", [l\(level + 1)]), Tab(\"b\", [l\(level + 1)])])")
    }
    lines.append(#"l12 = Callout("leaf")"#)
    XCTAssertEqual(OpenUIBlockJudge.evaluate(lines.joined(separator: "\n")), .unavailable(.tooLarge))
    XCTAssertEqual(OpenUIBlockJudge.evaluate(String(repeating: "x", count: OpenUILimits.maxSource + 1)), .unavailable(.tooLarge))
  }

  func testArrayAndReferenceFanOutWithoutCallsHitsVisitBudget() {
    // 호출 없이 배열·참조만으로 2^16 개 값을 펼친다 — 요소 상한이 아니라 방문 상한이 막아야 한다.
    var lines = [#"root = Card("x", [Table(["c"], a0)])"#]
    for level in 0..<16 { lines.append("a\(level) = [a\(level + 1), a\(level + 1)]") }
    lines.append(#"a16 = ["leaf"]"#)
    XCTAssertEqual(OpenUIBlockJudge.evaluate(lines.joined(separator: "\n")), .unavailable(.tooLarge))
    // 한 문장의 식 깊이(32)와 참조 깊이(24)는 각각 지키되, 참조 16단 뒤에 배열 30겹을 이어 합산 깊이 64를 넘긴다.
    let nested = String(repeating: "[", count: 30) + "1" + String(repeating: "]", count: 30)
    var chain = [#"root = Card("x", [Callout("남음"), Bars(["a"], b0)])"#]
    for level in 0..<16 { chain.append("b\(level) = [b\(level + 1)]") }
    chain.append("b16 = \(nested)")
    XCTAssertEqual(OpenUIBlockJudge.evaluate(chain.joined(separator: "\n")), .unavailable(.tooLarge))
  }

  func testLimitsTrimOverflowAndDropOutOfRange() throws {
    let stats = (1...6).map { "Stat(\"s\($0)\", \($0))" }.joined(separator: ", ")
    let source = #"root = Card("x", [Stats(["# + stats + #"]), Progress("p", 4, 3), Tags([Tag("\#(String(repeating: "가", count: 33))")])])"#
    let (card, omitted) = try XCTUnwrap(card(source))
    guard case .stats(let items)? = card.children.first else { return XCTFail("stats missing") }
    XCTAssertEqual(items.count, 4)
    XCTAssertEqual(card.children.count, 1)
    XCTAssertEqual(omitted, 2 + 1 + 2) // 넘친 Stat 2, 범위 밖 Progress 1, 빈 Tags와 그 Tag
  }

  // MARK: - 읽기 전용 상호작용

  func testButtonsEntitiesAndFormsKeepTheirActionsAndTargets() throws {
    let source = [
      #"root = Card("다음", [acts, ents, form, Button("명령", @ToAssistant("/clear"))])"#,
      #"acts = Actions([Button("요약 요청", @ToAssistant("요약해 주세요")), Button("고치기", @ToAssistant("고쳐 줘"), "draft"), Button("문서", @OpenUrl("https://example.com/a"))])"#,
      #"ents = EntityList([EntityCard("objective:0b3a8a7e-1111-4222-8333-944455556666", "목표 제목", null, "진행 중", "warn"), EntityCard("mission:3")])"#,
      #"form = Form([Input("name", "이름"), Select("tone", "어조", ["짧게", "길게"])], "{name}에게 {tone} 답해 주세요", "보내기")"#,
    ].joined(separator: "\n")
    let (card, omitted) = try XCTUnwrap(card(source))
    XCTAssertEqual(omitted, 1)
    XCTAssertEqual(card.children, [
      .actions([
        OpenUIButton(label: "요약 요청", effect: .send("요약해 주세요"), primary: false),
        OpenUIButton(label: "고치기", effect: .draft("고쳐 줘"), primary: false),
        OpenUIButton(label: "문서", effect: .open(raw: "https://example.com/a", target: .link(host: "example.com")), primary: false),
      ]),
      .entities([
        OpenUIEntity(raw: "objective:0b3a8a7e-1111-4222-8333-944455556666", target: .objective, title: "목표 제목", subtitle: nil, badge: "진행 중", tone: .warn),
        OpenUIEntity(raw: "mission:3", target: .mission(3), title: nil, subtitle: nil, badge: nil, tone: nil),
      ]),
      .form(OpenUIForm(fields: [.input(name: "name", label: "이름", placeholder: nil), .select(name: "tone", label: "어조", options: ["짧게", "길게"])],
                       template: "{name}에게 {tone} 답해 주세요", submit: "보내기")),
    ])
  }

  func testTabsCollapsibleChecklistAndRetiredChoices() throws {
    let source = [
      #"root = Card("상세", [tabs, Collapsible("더 보기", [Snippet("경로", "a/b.swift", "path")], true), check, Choices([Choice("A", "a")])])"#,
      #"tabs = Tabs([Tab("요약", [Callout("가")]), Tab("수치", [Bars(["a", "b"], [1, 2], "건")])])"#,
      #"check = Checklist([CheckItem("하나"), CheckItem("둘", null, true)], "{selected} 진행", "확인")"#,
    ].joined(separator: "\n")
    let (card, omitted) = try XCTUnwrap(card(source))
    XCTAssertEqual(omitted, 0)
    XCTAssertEqual(card.children.count, 3)
    XCTAssertEqual(card.children[1], .collapsible(label: "더 보기", children: [.snippet(label: "경로", code: "a/b.swift", kind: .path)], open: true))
    guard case .checklist(let list) = card.children[2] else { return XCTFail("checklist missing") }
    XCTAssertEqual(list.items.map(\.checked), [false, true])
  }

  func testStandaloneInternalOpenButtonBecomesEntityAndCheckItemKeepsValue() throws {
    let source = [
      #"root = Card("다음", [Button("목표 열기", @OpenUrl("objective:0b3a8a7e-1111-4222-8333-944455556666")), Actions([Button("임무", @OpenUrl("mission:2"))]), c])"#,
      #"c = Checklist([CheckItem("하나", "one"), CheckItem("둘")], "{selected} 진행", "확인")"#,
    ].joined(separator: "\n")
    let (card, omitted) = try XCTUnwrap(card(source))
    XCTAssertEqual(omitted, 0)
    XCTAssertEqual(card.children[0], .entities([OpenUIEntity(raw: "objective:0b3a8a7e-1111-4222-8333-944455556666", target: .objective, title: "목표 열기", subtitle: nil, badge: nil, tone: nil)]))
    XCTAssertEqual(card.children[1], .actions([OpenUIButton(label: "임무", effect: .open(raw: "mission:2", target: .mission(2)), primary: false)]))
    guard case .checklist(let list) = card.children[2] else { return XCTFail("checklist missing") }
    XCTAssertEqual(list.items.map(\.selectedValue), ["one", "둘"])
  }

  // MARK: - 상호작용(웹 openui-library.tsx·openui-actions.ts와 같은 판정)

  func testCanonicalHTTPSTargetsMatchWeb() {
    XCTAssertEqual(OpenUIText.target("https://example.com/a?b=1#c"), .link(host: "example.com"))
    XCTAssertEqual(OpenUIText.target("https://docs.example.com/"), .link(host: "docs.example.com"))
    for refused in [
      "https://example.com", "http://example.com/", "https://Example.com/", "https://user@example.com/",
      "https://example.com:8443/", "https://127.0.0.1/", "https://localhost/", "https://example.com/a b",
      "https://example.com/../x", "https://example.com/\\x", "https://예시.com/", "https://example.com/<x>",
      "javascript:alert(1)", "objective:0B3A8A7E-1111-4222-8333-944455556666",
    ] {
      XCTAssertEqual(OpenUIText.target(refused), .unknown, refused)
    }
  }

  func testComposeDraftAndChecklistMatchWeb() {
    XCTAssertEqual(OpenUIText.composeDraft(template: "{name}에게 {tone} 답해 주세요", values: ["name": "  민\n수  ", "tone": "짧게"]), "민 수에게 짧게 답해 주세요")
    XCTAssertEqual(OpenUIText.composeDraft(template: "{name} 확인", values: ["name": "{tone}"]), "{tone} 확인")
    XCTAssertEqual(OpenUIText.cleanFieldValue(String(repeating: "가", count: 90), max: 80).count, 80)
    XCTAssertNil(OpenUIText.composeDraft(template: "{name}", values: ["name": "/clear"]))
    XCTAssertNil(OpenUIText.composeDraft(template: "{name}", values: ["name": "@누군가"]))
    XCTAssertEqual(OpenUIText.composeChecklistDraft(template: "{selected} 진행", selected: ["a", " ", "b"]), "a, b 진행")
    XCTAssertNil(OpenUIText.composeChecklistDraft(template: "{selected} 진행", selected: []))
  }

  @MainActor
  func testControllerSendsOncePerBlockOnlyWhenFinal() {
    var sent: [String] = []
    let ports = OpenUIPorts(send: { sent.append($0) })
    let controller = OpenUIBlockController()
    XCTAssertTrue(controller.isDisabled(.send("요약해 주세요", max: 200), isFinal: false, ports: ports))
    XCTAssertFalse(controller.activate(.send("요약해 주세요", max: 200), key: "a", isFinal: false, ports: ports, openExternal: { _ in }))
    XCTAssertFalse(controller.isDisabled(.send("요약해 주세요", max: 200), isFinal: true, ports: ports))
    XCTAssertTrue(controller.activate(.send("요약해 주세요", max: 200), key: "a", isFinal: true, ports: ports, openExternal: { _ in }))
    XCTAssertFalse(controller.activate(.send("다른 말", max: 200), key: "b", isFinal: true, ports: ports, openExternal: { _ in }))
    XCTAssertEqual(sent, ["요약해 주세요"])
    XCTAssertEqual(controller.sentKey, "a")
    XCTAssertTrue(controller.isDisabled(.send("다른 말", max: 200), isFinal: true, ports: ports))
    // 포트가 없거나 명령·과대 문장이면 보내지 않는다.
    let other = OpenUIBlockController()
    XCTAssertTrue(other.isDisabled(.send("x", max: 200), isFinal: true, ports: OpenUIPorts()))
    XCTAssertFalse(other.activate(.send("/clear", max: 200), key: "c", isFinal: true, ports: ports, openExternal: { _ in }))
    XCTAssertFalse(other.activate(.send(String(repeating: "가", count: 201), max: 200), key: "c", isFinal: true, ports: ports, openExternal: { _ in }))
    XCTAssertTrue(other.activate(.send(String(repeating: "가", count: 480), max: 480), key: "c", isFinal: true, ports: ports, openExternal: { _ in }))
  }

  @MainActor
  func testControllerDraftFillsInputWithoutSendingOrLocking() {
    var sent: [String] = []
    var drafted: [String] = []
    let ports = OpenUIPorts(send: { sent.append($0) }, draft: { drafted.append($0) })
    let controller = OpenUIBlockController()
    XCTAssertTrue(controller.activate(.draft("고쳐 줘", max: 200), key: "d", isFinal: true, ports: ports, openExternal: { _ in }))
    XCTAssertTrue(controller.activate(.draft("한 번 더", max: 200), key: "d", isFinal: true, ports: ports, openExternal: { _ in }))
    XCTAssertEqual(drafted, ["고쳐 줘", "한 번 더"])
    XCTAssertEqual(sent, [])
    XCTAssertEqual(controller.draftedKey, "d")
    XCTAssertNil(controller.sentKey)
    XCTAssertTrue(controller.isDisabled(.draft("x", max: 200), isFinal: true, ports: OpenUIPorts(send: { _ in })))
  }

  @MainActor
  func testControllerOpensLinksExternallyAndInternalTargetsThroughPorts() {
    var opened: [String] = []
    var external: [URL] = []
    let objective = "objective:0b3a8a7e-1111-4222-8333-944455556666"
    let ports = OpenUIPorts(canOpen: { $0 == objective }, open: { opened.append($0) })
    let controller = OpenUIBlockController()
    XCTAssertTrue(controller.activate(.open("https://example.com/a"), key: "o", isFinal: true, ports: ports, openExternal: { external.append($0) }))
    XCTAssertTrue(controller.activate(.open(objective), key: "o", isFinal: true, ports: ports, openExternal: { external.append($0) }))
    XCTAssertFalse(controller.activate(.open("commodore:0b3a8a7e-1111-4222-8333-944455556666"), key: "o", isFinal: true, ports: ports, openExternal: { external.append($0) }))
    XCTAssertFalse(controller.activate(.open("https://example.com"), key: "o", isFinal: true, ports: ports, openExternal: { external.append($0) }))
    XCTAssertFalse(controller.activate(.open("https://example.com/b"), key: "o", isFinal: false, ports: ports, openExternal: { external.append($0) }))
    XCTAssertEqual(external, [URL(string: "https://example.com/a")!])
    XCTAssertEqual(opened, [objective])
    XCTAssertTrue(OpenUIBlockController.canOpen("https://example.com/a", ports: OpenUIPorts()))
    XCTAssertFalse(OpenUIBlockController.canOpen("mission:3", ports: OpenUIPorts()))
    XCTAssertFalse(controller.isDisabled(.open("mission:3"), isFinal: true, ports: OpenUIPorts(canOpen: { _ in true })))
  }

  func testLabelsDoNotExposeRawIdentifiers() {
    let labels = OpenUILabels(korean: true)
    XCTAssertEqual(labels.targetLabel(.objective), "목표")
    XCTAssertEqual(labels.targetLabel(.mission(3)), "임무 3")
    XCTAssertEqual(labels.targetLabel(.link(host: "example.com")), "example.com")
    XCTAssertFalse(labels.unavailable.contains("-"))
    XCTAssertEqual(OpenUILabels(korean: false).targetLabel(.commodore), "Commodore")
  }

  // MARK: - GFM 표(웹 Marked gfm과 같은 판정)

  private func tables(_ raw: String) -> [MarkdownTable] {
    (OpenUIMessageSplitter.openUISegments(raw, openUI: true) ?? []).compactMap { if case .table(let t) = $0 { return t }; return nil }
  }

  func testAttachmentSixTableKeepsSurroundingText() {
    let raw = [
      "기존 앱에는 없던 회귀이고, 원인은 아직 몰라요.",
      "",
      "| 조건 (iOS 시뮬레이터 60Hz, 같은 데이터) | 기존 앱 | 네이티브 앱 |",
      "|---|---|---|",
      "| 입력 후 700ms, 첫 진입 지연 프레임 | 0/84 | 3/70 (4.29%), 최대 144.7ms |",
      "| 탭 전 420ms 지연 프레임 | 지휘관 보고에 없음 | 첫 진입 11/20, 반복 134/224 |",
      "- **읽는 법**: 탭하기 전부터 프레임이 밀리고 있어요.",
    ].joined(separator: "\n")
    let segments = OpenUIMessageSplitter.openUISegments(raw, openUI: true)
    XCTAssertEqual(segments?.count, 3)
    XCTAssertEqual(segments?.first, .prose("기존 앱에는 없던 회귀이고, 원인은 아직 몰라요."))
    XCTAssertEqual(segments?.last, .prose("- **읽는 법**: 탭하기 전부터 프레임이 밀리고 있어요."))
    guard case .table(let table)? = segments?[1] else { return XCTFail("table missing") }
    XCTAssertEqual(table.header, ["조건 (iOS 시뮬레이터 60Hz, 같은 데이터)", "기존 앱", "네이티브 앱"])
    XCTAssertEqual(table.alignments, [.leading, .leading, .leading])
    XCTAssertEqual(table.rows.count, 2)
    XCTAssertEqual(table.rows[0], ["입력 후 700ms, 첫 진입 지연 프레임", "0/84", "3/70 (4.29%), 최대 144.7ms"])
    XCTAssertTrue(table.source.hasPrefix("| 조건") && table.source.hasSuffix("134/224 |"))
  }

  func testTableAlignmentEscapesInlineAndRowNormalization() throws {
    let raw = [
      "a | b | c | d",
      ":-- | :-: | --: | ---",
      "`x` \\| y | **굵게** | 3",
      "1 | 2 | 3 | 4 | 5",
      "only",
    ].joined(separator: "\n")
    let table = try XCTUnwrap(tables(raw).first)
    XCTAssertEqual(table.alignments, [.leading, .center, .trailing, .leading])
    XCTAssertEqual(table.rows, [
      ["`x` | y", "**굵게**", "3", ""],
      ["1", "2", "3", "4"],
      ["only", "", "", ""],
    ])
  }

  func testTableInterruptsParagraphAndEndsAtBlankOrBlock() {
    let raw = ["앞 문장", "| h |", "| - |", "| 1 |", "", "뒤 문장", "| x | y |", "|---|---|", "| 1 | 2 |", "## 제목"].joined(separator: "\n")
    let segments = OpenUIMessageSplitter.openUISegments(raw, openUI: true) ?? []
    XCTAssertEqual(segments.count, 5)
    XCTAssertEqual(segments[0], .prose("앞 문장"))
    XCTAssertEqual(segments[2], .prose("뒤 문장"))
    XCTAssertEqual(segments[4], .prose("## 제목"))
    XCTAssertEqual(tables(raw).map(\.rows), [[["1"]], [["1", "2"]]])
  }

  func testNonTablesStayProseOrCode() {
    XCTAssertNil(OpenUIMessageSplitter.openUISegments("| a | b |\n|---|\n| 1 | 2 |", openUI: true)) // 칸 수 불일치
    XCTAssertNil(OpenUIMessageSplitter.openUISegments("a | b\n그냥 글 - 대시", openUI: true))
    XCTAssertNil(OpenUIMessageSplitter.openUISegments("제목\n---\n본문 | 끝", openUI: true))
    XCTAssertNil(OpenUIMessageSplitter.openUISegments("    | a | b |\n    |---|---|", openUI: true)) // 들여쓴 코드
    XCTAssertNil(OpenUIMessageSplitter.openUISegments("> | a | b |\n> |---|---|", openUI: true)) // 인용 안
    let fenced = "예시:\n```markdown\n| a | b |\n|---|---|\n```"
    XCTAssertNil(OpenUIMessageSplitter.openUISegments(fenced, openUI: true))
    let table = "| a | b |\n|---|---|\n| 1 | 2 |"
    XCTAssertNil(OpenUIMessageSplitter.openUISegments(table, openUI: false)) // 사람 글은 기존 본문 그대로
    XCTAssertEqual(tables(table).count, 1)
  }

  func testTableAndOpenUIBlockInOneMessage() {
    let raw = ["| a | b |", "|---|---|", "| 1 | 2 |", "", fence([#"root = Card("x", [Callout("y")])"#]), "끝"].joined(separator: "\n")
    let segments = OpenUIMessageSplitter.openUISegments(raw, openUI: true) ?? []
    XCTAssertEqual(segments.count, 3)
    if case .table = segments[0] {} else { XCTFail("table first") }
    XCTAssertEqual(segments[1], .openUI(source: #"root = Card("x", [Callout("y")])"#, closed: true))
    XCTAssertEqual(segments[2], .prose("끝"))
  }

  func testLargeTableKeepsAllRowsAndBoundedColumnWidths() throws {
    let rows = (1...450).map { "| \($0) | \(String(repeating: "가", count: 40)) | x | y |" }
    let raw = (["| 번호 | 긴 설명 | c | d |", "|---|---|---|---|"] + rows).joined(separator: "\n")
    let table = try XCTUnwrap(tables(raw).first)
    XCTAssertEqual(table.totalRows, 450)
    // 페이지네이션으로 모든 450행을 누락 없이 표 안에서 읽을 수 있도록 보관한다.
    XCTAssertEqual(table.rows.count, 450)
    XCTAssertFalse(table.isTruncated)
    XCTAssertTrue(table.source.hasSuffix("| 450 | \(String(repeating: "가", count: 40)) | x | y |"))
    let widths = MarkdownTableLayout.columnWidths(table, columns: 4, fontSize: 15)
    XCTAssertEqual(widths.count, 4)
    XCTAssertEqual(widths[1], max(160, 15 * 14)) // 긴 칸은 상한에서 줄바꿈
    XCTAssertGreaterThanOrEqual(widths[0], MarkdownTableLayout.estimatedWidth("번호", fontSize: 15))
    XCTAssertEqual(MarkdownTableLayout.estimatedWidth("가", fontSize: 10), ceil(10 + 9))
  }

  func testWideTableAllocatesOnlyRenderedColumns() throws {
    let columns = 300
    let header = "|" + (1...columns).map { " h\($0) |" }.joined()
    let delimiter = "|" + String(repeating: "---|", count: columns)
    let row = "|" + (1...columns).map { " c\($0) |" }.joined()
    let table = try XCTUnwrap(tables([header, delimiter, row].joined(separator: "\n")).first)
    XCTAssertEqual(table.totalColumns, columns)
    XCTAssertEqual(table.header.count, MarkdownTable.maxRenderedColumns)
    XCTAssertEqual(table.rows.first?.count, MarkdownTable.maxRenderedColumns)
    XCTAssertEqual(table.header.last, "h64")
    let long = String(repeating: "아주 긴 머리글 ", count: 40)
    let wide = try XCTUnwrap(tables("| \(long) | b | c | d |\n|---|---|---|---|\n| 1 | 2 | 3 | 4 |").first)
    let widths = MarkdownTableLayout.columnWidths(wide, columns: 4, fontSize: 15)
    XCTAssertEqual(widths[0], max(160, 15 * 14) * 2) // 긴 머리글은 2배 상한에서 줄바꿈(잘리지 않음)
  }

  // MARK: - 공통 마크다운 블록

  func testMarkdownBlocksHeadingsRulesQuotesAndCode() {
    let raw = [
      "# 하나", "#### 넷 ###", "###### 여섯", "####### 일곱", "세텍스 제목", "===", "둘째 제목", "---",
      "문단 첫 줄", "둘째 줄<br>셋째", "", "***", "> 인용 **굵게**", "> > 중첩", "",
      "```swift", "let a = 1", "```", "", "    들여쓴 코드", "", "끝",
    ].joined(separator: "\n")
    let blocks = MarkdownBlockParser.parse(raw)
    XCTAssertEqual(Array(blocks.prefix(3)), [.heading(level: 1, text: "하나"), .heading(level: 4, text: "넷"), .heading(level: 6, text: "여섯")])
    XCTAssertEqual(blocks[3], .heading(level: 1, text: "####### 일곱\n세텍스 제목"))
    XCTAssertEqual(blocks[4], .heading(level: 2, text: "둘째 제목"))
    XCTAssertEqual(blocks[5], .paragraph("문단 첫 줄\n둘째 줄<br>셋째"))
    XCTAssertEqual(blocks[6], .rule)
    XCTAssertEqual(blocks[7], .quote([.paragraph("인용 **굵게**"), .quote([.paragraph("중첩")])]))
    XCTAssertEqual(blocks[8], .code(language: "swift", content: "let a = 1"))
    XCTAssertEqual(blocks[9], .code(language: nil, content: "들여쓴 코드"))
    XCTAssertEqual(blocks[10], .paragraph("끝"))
    XCTAssertEqual(blocks.count, 11)
  }

  func testMarkdownListsNestedTaskPlusAndOrdered() {
    let raw = [
      "- 하나", "  + 둘(중첩)", "    * 셋", "- [ ] 할 일", "- [x] 끝난 일", "  이어지는 줄", "",
      "1. 첫째", "2) 둘째", "   - 안쪽", "", "뒤 문단",
    ].joined(separator: "\n")
    let blocks = MarkdownBlockParser.parse(raw)
    XCTAssertEqual(blocks, [
      .list([
        MarkdownListItem(depth: 0, marker: "•", task: nil, text: "하나"),
        MarkdownListItem(depth: 1, marker: "•", task: nil, text: "둘(중첩)"),
        MarkdownListItem(depth: 2, marker: "•", task: nil, text: "셋"),
        MarkdownListItem(depth: 0, marker: "•", task: false, text: "할 일"),
        MarkdownListItem(depth: 0, marker: "•", task: true, text: "끝난 일\n이어지는 줄"),
        MarkdownListItem(depth: 0, marker: "1.", task: nil, text: "첫째"),
        MarkdownListItem(depth: 0, marker: "2.", task: nil, text: "둘째"),
        MarkdownListItem(depth: 1, marker: "•", task: nil, text: "안쪽"),
      ]),
      .paragraph("뒤 문단"),
    ])
  }

  func testInlineLinksAreFilteredAndBreaksNormalized() throws {
    XCTAssertEqual(MarkdownInline.normalizeBreaks("a<br>b<BR/>c<br />d"), "a\nb\nc\nd")
    // 코드 구간과 이스케이프 안의 <br>은 그대로 둔다.
    XCTAssertEqual(MarkdownInline.normalizeBreaks("`a<br>b` x<br>y ``c`<br>`d``"), "`a<br>b` x\ny ``c`<br>`d``")
    XCTAssertEqual(MarkdownInline.normalizeBreaks("\\<br> 그대로 <brx> <b>"), "\\<br> 그대로 <brx> <b>")
    let attributed = try XCTUnwrap(MarkdownInline.attributed("[안전](https://example.com/a) [위험](javascript:alert(1)) [파일](file:///etc/passwd) ![그림](https://example.com/x.png) <b>굵게</b>"))
    let links = attributed.runs.compactMap(\.link)
    XCTAssertEqual(links, [URL(string: "https://example.com/a")!])
    XCTAssertTrue(attributed.runs.allSatisfy { $0.imageURL == nil })
    XCTAssertTrue(String(attributed.characters).contains("위험"))
  }

  func testLinkAllowListRequiresClearHostWithoutUserInfo() {
    XCTAssertTrue(MarkdownInline.isSafeLink(URL(string: "https://example.com/a?b=1")!))
    XCTAssertTrue(MarkdownInline.isSafeLink(URL(string: "http://docs.example.com")!))
    XCTAssertTrue(MarkdownInline.isSafeLink(URL(string: "mailto:a@example.com")!))
    for refused in ["https://user:pw@example.com/", "https://user@example.com", "https:example.com", "https:///path",
                    "ftp://example.com", "javascript:alert(1)", "fleet://join", "mailto:", "https://exa_mple.com/", "https://example.com/%5Cx"] {
      if let url = URL(string: refused) { XCTAssertFalse(MarkdownInline.isSafeLink(url), refused) }
    }
  }

  func testAutolinkSkipsCodeExistingLinksAndTrailingPunctuation() throws {
    let attributed = try XCTUnwrap(MarkdownInline.attributed("보기: https://example.com/a(b)). 그리고 `https://code.example.com` 와 [링크](https://x.example.com) http://y.example.com/z, 끝 https://user@bad.example.com"))
    let links = attributed.runs.compactMap(\.link).map(\.absoluteString)
    XCTAssertEqual(links, ["https://example.com/a(b)", "https://x.example.com", "http://y.example.com/z"])
    XCTAssertEqual(MarkdownInline.autolinkRanges(in: "abchttps://example.com").count, 0) // 단어 중간
  }

  func testSimpleListThenTableBlocks() {
    let blocks = MarkdownBlockParser.parse(["- 가", "- 나", "", "| 열 | 값 |", "|:--|--:|", "| a | 1 |"].joined(separator: "\n"))
    XCTAssertEqual(blocks.count, 2)
    XCTAssertEqual(blocks[0], .list([MarkdownListItem(depth: 0, marker: "•", task: nil, text: "가"), MarkdownListItem(depth: 0, marker: "•", task: nil, text: "나")]))
    guard case .table(let table) = blocks[1] else { return XCTFail("table") }
    XCTAssertEqual(table.alignments, [.leading, .trailing])
    XCTAssertEqual(table.rows, [["a", "1"]])
  }

  func testMarkdownKeepsOpenUIAndTablesSeparateFromProse() {
    let raw = ["## 요약", "| a | b |", "|---|---|", "| 1 | 2 |", "", fence([#"root = Card("x", [Callout("y")])"#]), "- 끝"].joined(separator: "\n")
    let segments = OpenUIMessageSplitter.openUISegments(raw, openUI: true) ?? []
    XCTAssertEqual(segments.count, 4)
    XCTAssertEqual(segments[0], .prose("## 요약"))
    if case .table = segments[1] {} else { XCTFail("table") }
    if case .openUI = segments[2] {} else { XCTFail("openui") }
    XCTAssertEqual(MarkdownBlockParser.parse("- 끝"), [.list([MarkdownListItem(depth: 0, marker: "•", task: nil, text: "끝")])])
    // 사람 글이나 OpenUI가 꺼진 경로에서 OpenUI 펜스는 코드로만 남는다.
    XCTAssertEqual(MarkdownBlockParser.parse(fence([#"root = Card("x", [])"#])), [.code(language: "openui-lang", content: #"root = Card("x", [])"#)])
  }

  // MARK: - 자동 링크·취소선·참조형 링크·머리말

  func testEmailWwwAndSingleTildeMatchWebGFM() throws {
    let a = try XCTUnwrap(MarkdownInline.attributed("메일 a.b+c@x.co.kr. 사이트 www.example.com/a, ~취소~ `d@e.com www.code.com` [l](mailto:a@b.com?cc=x) [m](mailto:a@b.com,c@d.com)"))
    let links = a.runs.compactMap(\.link).map(\.absoluteString)
    XCTAssertEqual(links, ["mailto:a.b+c@x.co.kr", "http://www.example.com/a"])
    XCTAssertTrue(a.runs.contains { String(a[$0.range].characters) == "취소" && $0.inlinePresentationIntent?.contains(.strikethrough) == true })
    XCTAssertTrue(MarkdownInline.isSafeLink(URL(string: "mailto:a@b.com")!))
    for refused in ["mailto:a@b.com?subject=x", "mailto:a@b.com,c@d.com", "mailto:a", "mailto:a@b.com#x"] {
      XCTAssertFalse(MarkdownInline.isSafeLink(URL(string: refused)!), refused)
    }
  }

  func testReferenceLinksResolveOutsideCode() {
    let raw = [
      "[문서][doc]와 [Doc][]와 [doc] 그리고 `[doc]` 와 ![그림][doc] 와 [없음][x] 와 [인라인](https://i.example.com)",
      "",
      "[doc]: https://docs.example.com/a \"제목\"",
      "[bad]: javascript:alert(1)",
      "- 목록 [bad] 항목",
    ].joined(separator: "\n")
    let blocks = MarkdownBlockParser.parse(raw)
    // 참조형 이미지 `![그림][doc]`가 풀리면서 별도 이미지 블록으로 분리된다.
    XCTAssertEqual(blocks.count, 4)
    XCTAssertEqual(blocks[0], .paragraph("[문서](<https://docs.example.com/a>)와 [Doc](<https://docs.example.com/a>)와 [doc](<https://docs.example.com/a>) 그리고 `[doc]` 와"))
    XCTAssertEqual(blocks[1], .image(alt: "그림", source: "https://docs.example.com/a"))
    XCTAssertEqual(blocks[2], .paragraph("와 [없음][x] 와 [인라인](https://i.example.com)"))
    XCTAssertEqual(blocks[3], .list([MarkdownListItem(depth: 0, marker: "•", task: nil, text: "목록 [bad](<javascript:alert(1)>) 항목")]))
    // 위험한 정의 주소는 렌더 때 링크로 남지 않는다.
    let rendered = MarkdownInline.attributed("목록 [bad](<javascript:alert(1)>) 항목")
    XCTAssertEqual(rendered?.runs.compactMap(\.link), [])
    XCTAssertEqual(MarkdownBlockParser.referenceDefinitions(in: "```\n[x]: https://a.example.com\n```"), [:]) // 펜스 안 정의 무시
  }

  func testFrontmatterOnlyForLeadingKeyValueBlock() throws {
    let front = try XCTUnwrap(MarkdownFrontmatter.extract("---\ntitle: 보고\ntags:\n  - a\n  - b\n---\n본문"))
    XCTAssertEqual(front.entries, [MarkdownFrontmatter.Entry(key: "title", value: "보고"), MarkdownFrontmatter.Entry(key: "tags", value: "- a - b")])
    XCTAssertEqual(front.content, "본문")
    XCTAssertNil(MarkdownFrontmatter.extract("---\n그냥 문단입니다\n---\n끝")) // 구분선 사이 일반 글은 머리말이 아니다
    XCTAssertNil(MarkdownFrontmatter.extract("---\nhttps://example.com\n---"))
    XCTAssertNil(MarkdownFrontmatter.extract("---\ntitle: 흐르는 중")) // 닫히지 않음
    XCTAssertNil(MarkdownFrontmatter.extract("앞 글\n---\ntitle: x\n---")) // 맨 앞만
    XCTAssertEqual(MarkdownBlockParser.parse("---\n그냥 문단입니다\n---\n끝"), [.rule, .heading(level: 2, text: "그냥 문단입니다"), .paragraph("끝")])
  }

  // MARK: - 네이티브 Mermaid 파서·배치·보안

  func testMermaidFlowchartSequenceStatePieAndSafety() throws {
    let flow = [
      "flowchart LR",
      "  subgraph API [서버 계층]",
      "    A[시작<br/>초기화] -->|요청| B{검증} -.-> C((완료))",
      "    C --> A",
      "  end",
      "  click A href \"https://evil.example.com\"",
      "  B ==> D[<b>안전</b>]",
    ].joined(separator: "\n")
    guard case .diagram(.flowchart(let chart)) = MermaidParser.parse(flow) else {
      return XCTFail("expected flowchart")
    }
    XCTAssertEqual(chart.direction, .lr)
    XCTAssertEqual(chart.nodes.count, 4)
    XCTAssertEqual(chart.edges.count, 4)
    XCTAssertEqual(chart.subgraphs.count, 1)
    XCTAssertEqual(chart.nodes.first(where: { $0.id == "A" })?.label, "시작\n초기화")
    XCTAssertEqual(chart.nodes.first(where: { $0.id == "D" })?.label, "안전")
    // 순환 그래프도 무한 루프 없이 배치된다.
    let layout = MermaidLayoutEngine.layoutFlowchart(chart)
    XCTAssertEqual(layout.frames.count, 4)
    XCTAssertGreaterThan(layout.canvasSize.width, 200)

    let seq = [
      "sequenceDiagram",
      "  participant U as 사용자",
      "  participant S as 서버",
      "  U->>S: 요청",
      "  Note over U,S: 확인",
      "  S-->>U: 응답",
    ].joined(separator: "\n")
    guard case .diagram(.sequence(let seqDiagram)) = MermaidParser.parse(seq) else {
      return XCTFail("expected sequence")
    }
    XCTAssertEqual(seqDiagram.participants.count, 2)
    XCTAssertEqual(seqDiagram.items.count, 3)

    let state = "stateDiagram-v2\n  [*] --> Idle\n  Idle --> Running : start\n  Running --> [*]"
    guard case .diagram(.flowchart(let stateChart)) = MermaidParser.parse(state) else {
      return XCTFail("expected state")
    }
    XCTAssertEqual(stateChart.kindBadge, "state")
    XCTAssertEqual(stateChart.edges.count, 3)

    let pie = "pie showData\n  title 분포\n  \"A\" : 70\n  \"B\" : 30"
    guard case .diagram(.pie(let pieChart)) = MermaidParser.parse(pie) else {
      return XCTFail("expected pie")
    }
    XCTAssertEqual(pieChart.title, "분포")
    XCTAssertEqual(pieChart.slices.count, 2)

    XCTAssertEqual(MermaidParser.parse(""), .failure(.empty))
    if case .failure(.unsupported) = MermaidParser.parse("gantt\n  title x") {} else { XCTFail("expected unsupported") }
    let tooManyLines = (["flowchart TD"] + (1...MermaidLimits.maxLines).map { "N\($0) --> N\($0 + 1)" }).joined(separator: "\n")
    XCTAssertEqual(MermaidParser.parse(tooManyLines), .failure(.tooLarge))
  }

  func testMermaidUnclosedFenceDeferredWhileStreaming() {
    let raw = "앞 문장\n```mermaid\nflowchart TD\n  A --> B"
    let streaming = MarkdownBlockParser.parse(raw, isStreaming: true)
    XCTAssertEqual(streaming, [.paragraph("앞 문장"), .code(language: "mermaid", content: "flowchart TD\n  A --> B")])
    let settled = MarkdownBlockParser.parse(raw, isStreaming: false)
    XCTAssertEqual(settled, [.paragraph("앞 문장"), .mermaid(source: "flowchart TD\n  A --> B")])
  }

  // MARK: - 문법 강조기

  func testSyntaxHighlighterTokenizesLanguagesAndRespectsCap() {
    let swiftTokens = MarkdownSyntaxHighlighter.tokenize("let x = 42 // comment\nlet s = \"hi\"", language: "swift")
    XCTAssertTrue(swiftTokens.contains(where: { $0.kind == .keyword && $0.text == "let" }))
    XCTAssertTrue(swiftTokens.contains(where: { $0.kind == .number && $0.text == "42" }))
    XCTAssertTrue(swiftTokens.contains(where: { $0.kind == .comment }))
    XCTAssertTrue(swiftTokens.contains(where: { $0.kind == .string && $0.text == "\"hi\"" }))

    let jsonTokens = MarkdownSyntaxHighlighter.tokenize("{\"ok\": true, \"n\": 3}", language: "json")
    XCTAssertTrue(jsonTokens.contains(where: { $0.kind == .property && $0.text == "\"ok\"" }))
    XCTAssertTrue(jsonTokens.contains(where: { $0.kind == .keyword && $0.text == "true" }))

    let diffTokens = MarkdownSyntaxHighlighter.tokenize("+added\n-removed", language: "diff")
    XCTAssertTrue(diffTokens.contains(where: { $0.kind == .diffAdd }))
    XCTAssertTrue(diffTokens.contains(where: { $0.kind == .diffDel }))

    let huge = String(repeating: "a", count: MarkdownSyntaxHighlighter.maxHighlightedChars + 10)
    let capped = MarkdownSyntaxHighlighter.tokenize(huge, language: "swift")
    XCTAssertEqual(capped.count, 1)
    XCTAssertEqual(capped.first?.kind, .plain)
  }

  // MARK: - 이미지 출처 분류·보안

  func testImageSourceClassificationAllowsPairedAndRasterDataAndBlocksUnsafe() {
    let origin = "https://console.local:4173"
    // 페어링된 콘솔 상대 경로·동일 출처 허용
    XCTAssertEqual(
      MarkdownImageClassifier.classify("/api/v1/assets/a.png?v=1", pairedConsoleOrigin: origin),
      .pairedConsole(pathAndQuery: "/api/v1/assets/a.png?v=1", displaySrc: "/api/v1/assets/a.png?v=1")
    )
    XCTAssertEqual(
      MarkdownImageClassifier.classify("https://console.local:4173/assets/pic.jpg", pairedConsoleOrigin: origin),
      .pairedConsole(pathAndQuery: "/assets/pic.jpg", displaySrc: "https://console.local:4173/assets/pic.jpg")
    )
    // /s/, /_multi/, .., \, 퍼센트 인코딩 우회 차단
    for blocked in [
      "/s/token/img.png",
      "/_multi/c1/img.png",
      "/%73/token/img.png",
      "/assets/../secret.png",
      "/assets/a\\b.png",
      "https://console.local:4173/s/token/img.png",
      "https://console.local:4173/_multi/x/img.png",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "data:text/html;base64,PHNjcmlwdD48L3NjcmlwdD4=",
    ] {
      XCTAssertEqual(MarkdownImageClassifier.classify(blocked, pairedConsoleOrigin: origin), .blocked, blocked)
    }
    // 1x1 PNG data URI 허용
    let pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII="
    if case .inlineData(let data, let format) = MarkdownImageClassifier.classify("data:image/png;base64,\(pngBase64)", pairedConsoleOrigin: nil) {
      XCTAssertEqual(format, .png)
      XCTAssertFalse(data.isEmpty)
    } else {
      XCTFail("expected valid inline PNG data")
    }
    // 제3자 외부 https 이미지는 자동 다운로드 금지(.externalHTTPS 카드만)
    if case .externalHTTPS(let url, let host) = MarkdownImageClassifier.classify("https://cdn.example.com/photo.png", pairedConsoleOrigin: origin) {
      XCTAssertEqual(url.absoluteString, "https://cdn.example.com/photo.png")
      XCTAssertEqual(host, "cdn.example.com")
    } else {
      XCTFail("expected externalHTTPS card")
    }
  }

  // MARK: - 링크 분류·파일 좌표·위키 보존·목적지 미리보기

  func testObjectiveFileWikiLinksAndDestinationPreviews() throws {
    let allowedId = "0b3a8a7e-1111-4222-8333-944455556666"
    let foreignId = "11111111-2222-4333-8444-555555555555"
    let ports = OpenUIPorts(
      canOpen: { $0 == "objective:\(allowedId)" },
      open: { _ in },
      resolveObjective: { $0 == allowedId ? ObjectiveLinkPreview(title: "모바일 마크다운") : nil }
    )

    let raw = [
      "[허용 목표](objective:\(allowedId))",
      "[타 목표](objective:\(foreignId))",
      "[핵심 파일](runtime/ios/View.swift:42:7)",
      "[[wiki:design-doc]]",
      "https://github.com/org/repo/blob/main/very-long-segment-name-for-shortening.swift",
      "<script>alert(1)</script><img src=x onerror=alert(1)>",
    ].joined(separator: " ")

    let attributed = try XCTUnwrap(MarkdownInline.attributed(raw, ports: ports))
    let plain = String(attributed.characters)
    let links = attributed.runs.compactMap(\.link).map(\.absoluteString)
    // 허용된 목표만 내부 스킴 링크로, 외부 https는 안전 링크로 유지
    XCTAssertEqual(links, [
      "fleet-objective://\(allowedId)",
      "https://github.com/org/repo/blob/main/very-long-segment-name-for-shortening.swift",
    ])
    // 호스트 경로는 본문에 드러내지 않는다. 라벨이 없을 때만 파일 이름으로 대신한다.
    XCTAssertTrue(plain.contains("핵심 파일"))
    XCTAssertFalse(plain.contains("runtime/ios"))
    XCTAssertEqual(MarkdownFileRef.parse("/tmp/host/View.swift:42")?.displayText(label: " "), "View.swift:42")
    // 미해결 위키 링크 원문 보존
    XCTAssertTrue(plain.contains("[[wiki:design-doc]]"))
    // 원시 HTML 비실행(평문 유지)
    XCTAssertTrue(plain.contains("<script>alert(1)</script>"))

    // 파일 좌표 파서(#LlineCcol, (line, col), :line:col)
    XCTAssertEqual(MarkdownFileRef.parse("src/App.swift#L12C4"), MarkdownFileRef(path: "src/App.swift", line: 12, column: 4))
    XCTAssertEqual(MarkdownFileRef.parse("src/App.swift(12, 4)"), MarkdownFileRef(path: "src/App.swift", line: 12, column: 4))
    XCTAssertNil(MarkdownFileRef.parse("https://example.com/a.swift"))
    XCTAssertNil(MarkdownFileRef.parse("/s/token/secret.swift"))

    let chat = try XCTUnwrap(MarkdownInline.attributed(
      "[소스](src/My%20View.swift%3A42%3A7) [차단](%2F_multi%2Fsecret) [위조](fleet-chat-file:YS50eHQ=)",
      ports: OpenUIPorts(openFile: { _ in })
    ))
    XCTAssertEqual(chat.runs.compactMap(\.link).compactMap(MarkdownFileRef.fromLink),
                   [MarkdownFileRef(path: "src/My View.swift", line: 42, column: 7)])
    for blocked in ["%23index.md", "?help.md", "//host/share", "/%73/token", "bad%ZZ.md", "README:2:9007199254740992"] {
      XCTAssertNil(MarkdownFileRef.parse(blocked), blocked)
    }

    // 목적지 미리보기 추출(중복 제거, 지원 링크만)
    let destinations = MarkdownLinkClassifier.extractDestinations(from: raw, ports: ports)
    XCTAssertEqual(destinations.count, 2)
    if case .objective(let id, _) = destinations[0] { XCTAssertEqual(id, allowedId) } else { XCTFail("expected objective preview") }
    if case .external(_, _, let host, _, let site) = destinations[1] {
      XCTAssertEqual(host, "github.com")
      XCTAssertEqual(site, .github)
    } else { XCTFail("expected external preview") }
  }

  // MARK: - 중첩 목록·여러 줄 참조·중첩 대괄호·표 칸 참조

  func testMultiBlockListMultiLineReferencesNestedBracketsAndTableRefs() throws {
    let raw = [
      "- 첫 문단",
      "",
      "  ```swift",
      "  let v = 1",
      "  ```",
      "",
      "[바깥 [안쪽]][ref] 와 [[wiki:keep]]",
      "",
      "| 항목 | 링크 |",
      "|---|---|",
      "| 문서 | [이동][ref] |",
      "",
      "[ref]:",
      "  https://example.com/guide",
      "  \"가이드\"",
    ].joined(separator: "\n")

    let refs = MarkdownBlockParser.referenceDefinitions(in: raw)
    XCTAssertEqual(refs["ref"], "https://example.com/guide")

    let blocks = MarkdownBlockParser.parse(raw)
    guard case .list(let items) = blocks[0] else { return XCTFail("expected list") }
    XCTAssertEqual(items.count, 1)
    XCTAssertEqual(items[0].blocks, [.paragraph("첫 문단"), .code(language: "swift", content: "let v = 1")])

    XCTAssertEqual(blocks[1], .paragraph("[바깥 [안쪽]](<https://example.com/guide>) 와 [[wiki:keep]]"))
    guard case .table(let table) = blocks[2] else { return XCTFail("expected table") }
    XCTAssertEqual(table.rows[0][1], "[이동](<https://example.com/guide>)")

    // 최상위 표 조각도 resolveTableReferences로 같은 참조를 푼다.
    let rawTable = MarkdownTable(header: ["링크"], alignments: [.leading], rows: [["[이동][ref]"]], source: "")
    let resolvedTable = MarkdownBlockParser.resolveTableReferences(rawTable, refs)
    XCTAssertEqual(resolvedTable.rows[0][0], "[이동](<https://example.com/guide>)")
  }

  func testMermaidIntrinsicSizeAndLightboxFitScale() throws {
    let wideFlow = "flowchart LR\n  A[사령관 입력] --> B[파서 분류] --> C[레이아웃 계산] --> D[확대 라이트박스] --> E[복귀 확인]"
    guard case .diagram(let diagram) = MermaidParser.parse(wideFlow) else {
      return XCTFail("expected flowchart diagram")
    }
    let intrinsic = diagram.intrinsicSize
    XCTAssertGreaterThan(intrinsic.width, 600)
    // 좁은 iPhone 뷰포트(393×700)에서 85% 고정 대신 전체 폭이 들어오는 비율(< 0.65, >= 0.2)로 축소된다.
    let phoneViewport = CGSize(width: 393, height: 700)
    let fit = MermaidLayoutEngine.fitScale(intrinsic: intrinsic, viewport: phoneViewport)
    XCTAssertGreaterThanOrEqual(fit, 0.2)
    XCTAssertLessThan(fit, 0.7)
    XCTAssertLessThanOrEqual(intrinsic.width * fit, phoneViewport.width - 32 + 1)
    // 극단적 폭/작은 다이어그램은 0.2...2.5 범위로 클램핑된다.
    XCTAssertEqual(MermaidLayoutEngine.fitScale(intrinsic: CGSize(width: 10_000, height: 100), viewport: phoneViewport), 0.2, accuracy: 0.0001)
    XCTAssertEqual(MermaidLayoutEngine.fitScale(intrinsic: CGSize(width: 40, height: 40), viewport: phoneViewport), 2.5, accuracy: 0.0001)
  }
}

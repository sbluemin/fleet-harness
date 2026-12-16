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

  func testButtonsEntitiesAndFormsAreReadOnlyDescriptions() throws {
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
        OpenUIButton(label: "문서", effect: .open(.link(host: "example.com")), primary: false),
      ]),
      .entities([
        OpenUIEntity(target: .objective, title: "목표 제목", subtitle: nil, badge: "진행 중", tone: .warn),
        OpenUIEntity(target: .mission(3), title: nil, subtitle: nil, badge: nil, tone: nil),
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

  func testLabelsDoNotExposeRawIdentifiers() {
    let labels = OpenUILabels(korean: true)
    XCTAssertEqual(labels.targetLabel(.objective), "목표")
    XCTAssertEqual(labels.targetLabel(.mission(3)), "임무 3")
    XCTAssertEqual(labels.targetLabel(.link(host: "example.com")), "example.com")
    XCTAssertFalse(labels.readOnlyNote.isEmpty)
    XCTAssertEqual(OpenUILabels(korean: false).targetLabel(.commodore), "Commodore")
  }
}

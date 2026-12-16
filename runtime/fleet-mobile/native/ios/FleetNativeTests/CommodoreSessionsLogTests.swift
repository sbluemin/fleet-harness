import Foundation
import XCTest
@testable import FleetNative

/// Commodore detail rows: the sessions row stays inside one commodore and ranks needs-you → running → count;
/// the log row follows the run phase, and the ledger closes each turn with its outcome.
final class CommodoreSessionsLogTests: XCTestCase {
  private let me = "c-me"
  private let other = "c-other"

  func testSessionsSummaryIsIsolatedAndRanksAttentionThenRunningThenCount() {
    let running = ObjectiveItem(id: "o-run", commodoreId: me, title: "running",
                                commander: ObjectiveCommanderInfo(started: true))
    let fresh = ObjectiveItem(id: "o-fresh", commodoreId: me, title: "fresh")
    let done = ObjectiveItem(id: "o-done", commodoreId: me, title: "done",
                             commander: ObjectiveCommanderInfo(started: true), done: ObjectiveCompletion(at: 1))
    let foreign = ObjectiveItem(id: "o-foreign", commodoreId: other, title: "foreign",
                                commander: ObjectiveCommanderInfo(started: true))
    let myQuestion = AttentionRow(id: "q", title: "q", detail: "", expiresAt: nil,
                                  destination: .question(ownerId: me, askId: "ask-1"))
    let foreignWait = AttentionRow(id: "w", title: "w", detail: "", expiresAt: nil,
                                   destination: .commander(ownerId: other, objectiveId: "o-foreign"))

    func summary(_ objectives: [ObjectiveItem], _ attention: [AttentionRow] = []) -> String? {
      CommodoreSessionsSnapshot(commodoreId: me, objectives: objectives, attention: attention).summary(isKorean: true)
    }

    // Another commodore's objective and its needs-you row never count here.
    let all = [running, fresh, done, foreign]
    XCTAssertEqual(summary(all, [foreignWait]), "진행 중 1")
    XCTAssertEqual(summary(all, [myQuestion, foreignWait]), "확인 필요 1")
    XCTAssertEqual(summary([fresh, done]), "1개")
    XCTAssertNil(summary([done, foreign]))
    XCTAssertEqual(CommodoreSessionsSnapshot(commodoreId: me, objectives: all, attention: []).objectives.map(\.id).sorted(),
                   ["o-done", "o-fresh", "o-run"])
  }

  func testLogValueFollowsRunPhaseAndLedgerClosesTurns() throws {
    func run(_ phase: String, wake: Double? = nil, actions: Int = 0) -> ProfileRunStatus {
      ProfileRunStatus(phase: phase, step: nil, reason: nil, nextWakeAt: wake, sessionCount: 1, costUsd: 0, actions: actions)
    }
    XCTAssertNil(commodoreLogValue(run: nil, isKorean: true))
    XCTAssertEqual(commodoreLogValue(run: run("turn", actions: 3), isKorean: true), "판단 중")
    XCTAssertEqual(commodoreLogValue(run: run("error", actions: 3), isKorean: false), "error")
    let wake = try XCTUnwrap(DateComponents(calendar: .current, year: 2026, month: 1, day: 1, hour: 9, minute: 5).date)
    XCTAssertEqual(commodoreLogValue(run: run("retrying", wake: wake.timeIntervalSince1970 * 1000), isKorean: true), "09:05 재시도")
    XCTAssertEqual(commodoreLogValue(run: run("idle", actions: 4), isKorean: true), "처리 4")
    XCTAssertNil(commodoreLogValue(run: run("idle"), isKorean: true))

    let page = Data("""
    {"commodoreId":"c-me","hasMore":false,"clearedThrough":0,"entries":[
      {"seq":1,"at":1000,"kind":"wake","reasons":["message","review:2"]},
      {"seq":2,"at":2000,"kind":"text","text":"On it."},
      {"seq":3,"at":3000,"kind":"tool","name":"mcp__fleet-objectives__create","action":"create","title":"Ship","ok":true},
      {"seq":4,"at":13000,"kind":"result","outcome":"ok"},
      {"seq":5,"at":14000,"kind":"text","text":"Orphan turn"},
      {"seq":6,"at":15000,"kind":"result","outcome":"error","error":"provider","detail":"rate limited\\nstack"},
      {"seq":7,"at":16000,"kind":"brand-new-kind","unknownField":{"x":1}}
    ]}
    """.utf8)
    let decoded = try JSONDecoder().decode(CommodoreLogPage.self, from: page)
    let kinds = CommodoreLogProjector.project(decoded.entries, isKorean: true).map(\.kind)
    XCTAssertEqual(kinds, [
      .wake(reasons: "사람의 메시지 · 검토 대기 2"),
      .commodore(text: "On it."),
      .tool(name: "mcp__fleet-objectives__create", detail: "create · Ship", ok: true),
      .turnEnd(outcome: "ok", durationMs: 12000),
      .commodore(text: "Orphan turn"),
      .turnEnd(outcome: "error", durationMs: 1000),
      .note(text: "턴 실패: rate limited", warning: true),
    ])
  }

  func testLogOpensOnlyThisOwnersObjectives() {
    let mine = "11111111-1111-4111-8111-111111111111"
    let foreign = "22222222-2222-4222-8222-222222222222"
    let owned: Set<String> = [mine]
    XCTAssertEqual(CommodoreLogOpenUI.objectiveId("objective:\(mine)", ownerObjectiveIds: owned, sessionAllowed: true), mine)
    XCTAssertNil(CommodoreLogOpenUI.objectiveId("objective:\(foreign)", ownerObjectiveIds: owned, sessionAllowed: true))
    XCTAssertNil(CommodoreLogOpenUI.objectiveId("objective:\(mine)", ownerObjectiveIds: owned, sessionAllowed: false))
    XCTAssertNil(CommodoreLogOpenUI.objectiveId("commodore:\(mine)", ownerObjectiveIds: owned, sessionAllowed: true))
    XCTAssertNil(CommodoreLogOpenUI.objectiveId("mission:1", ownerObjectiveIds: owned, sessionAllowed: true))
  }
}

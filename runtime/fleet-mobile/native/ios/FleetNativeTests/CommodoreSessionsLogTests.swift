import Foundation
import XCTest
@testable import FleetNative

final class CommodoreSessionsLogTests: XCTestCase {
  private let me = "c-me"
  private let other = "c-other"

  func testSessionsAndAttentionStayOnTheirOwner() {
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

    let snapshot = CommodoreSessionsSnapshot(commodoreId: me, objectives: [running, fresh, done, foreign],
                                              attention: [myQuestion, foreignWait])
    XCTAssertEqual(snapshot.attention, [myQuestion])
    XCTAssertEqual(snapshot.objectives.map(\.id).sorted(), ["o-done", "o-fresh", "o-run"])
  }

  func testLedgerClosesTurnsWithTheirOutcomes() throws {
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
    let outcomes = kinds.filter { kind in
      if case .turnEnd = kind { return true }
      return false
    }
    XCTAssertEqual(outcomes, [
      .turnEnd(outcome: "ok", durationMs: 12000),
      .turnEnd(outcome: "error", durationMs: 1000),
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

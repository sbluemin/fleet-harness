import Foundation
import XCTest
@testable import FleetNative

final class CommodoreSessionsTests: XCTestCase {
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
}

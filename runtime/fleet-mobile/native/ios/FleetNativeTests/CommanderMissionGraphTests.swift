import CoreGraphics
import XCTest
@testable import FleetNative

final class CommanderMissionGraphTests: XCTestCase {
  // MARK: - J2 Layout, Dependency Edges & Edge-Node Reveal Geometry
  // Note: Mission state resolution (J2 state transitions) is tested in the data layer.
  // These tests cover the graph layout contract: topological ranking, edge tone mapping,
  // and pulling a clipped edge node (M4) into the dock viewport on tap.

  private func makeJ2Nodes(m2Done: Bool) -> [CommanderChatMissionNode] {
    [
      CommanderChatMissionNode(
        id: "M1", number: 1, title: "선행 완료", text: "M1",
        memberId: nil, assigneeName: "지휘관", assigneeMarkNumber: nil, assigneeToneIndex: nil,
        prerequisites: [], state: .done, done: true, unplaced: false, unseenRecordCount: 0
      ),
      CommanderChatMissionNode(
        id: "M2", number: 2, title: "진행 임무", text: "M2",
        memberId: "mem-ga", assigneeName: "가", assigneeMarkNumber: 1, assigneeToneIndex: 0,
        prerequisites: ["M1"], state: m2Done ? .done : .running, done: m2Done, unplaced: false, unseenRecordCount: 0
      ),
      CommanderChatMissionNode(
        id: "M3", number: 3, title: "후속 대기", text: "M3",
        memberId: "mem-ga", assigneeName: "가", assigneeMarkNumber: 1, assigneeToneIndex: 0,
        prerequisites: ["M1"], state: m2Done ? .running : .ready, done: false, unplaced: false, unseenRecordCount: 0
      ),
      CommanderChatMissionNode(
        id: "M4", number: 4, title: "가장자리 노드", text: "M4",
        memberId: "mem-na", assigneeName: "나", assigneeMarkNumber: 2, assigneeToneIndex: 1,
        prerequisites: ["M2"], state: m2Done ? .ready : .blocked, done: false, unplaced: false, unseenRecordCount: 0
      ),
      CommanderChatMissionNode(
        id: "M5", number: 5, title: "미배치", text: "M5",
        memberId: nil, assigneeName: "지휘관", assigneeMarkNumber: nil, assigneeToneIndex: nil,
        prerequisites: [], state: .unplaced, done: false, unplaced: true, unseenRecordCount: 0
      ),
      CommanderChatMissionNode(
        id: "M6", number: 6, title: "오류 담당", text: "M6",
        memberId: "mem-da", assigneeName: "다", assigneeMarkNumber: 3, assigneeToneIndex: 2,
        prerequisites: ["deleted-prereq"], state: .error, done: false, unplaced: false, unseenRecordCount: 0
      ),
    ]
  }

  func testJ2EdgeTonesUpdateWhenM2Completes() {
    let before = CommanderMissionGraphEngine.computeHorizontalLayout(
      nodes: makeJ2Nodes(m2Done: false),
      viewWidth: 360,
      viewHeight: 196
    )
    let after = CommanderMissionGraphEngine.computeHorizontalLayout(
      nodes: makeJ2Nodes(m2Done: true),
      viewWidth: 360,
      viewHeight: 196
    )

    let edgeBefore = Dictionary(uniqueKeysWithValues: before.edges.map { ($0.id, $0.state) })
    let edgeAfter = Dictionary(uniqueKeysWithValues: after.edges.map { ($0.id, $0.state) })

    XCTAssertEqual(edgeBefore["M1->M2"], .running)
    XCTAssertEqual(edgeBefore["M1->M3"], .ready)
    XCTAssertEqual(edgeBefore["M2->M4"], .blocked)
    XCTAssertNil(edgeBefore["deleted-prereq->M6"], "Missing prerequisite never creates a dangling edge")

    XCTAssertEqual(edgeAfter["M1->M2"], .done)
    XCTAssertEqual(edgeAfter["M1->M3"], .running)
    XCTAssertEqual(edgeAfter["M2->M4"], .ready)
  }

  func testJ2EdgeNodeRevealClampsPanIntoViewport() {
    let nodes = makeJ2Nodes(m2Done: true)
    let viewport = CGSize(width: 320, height: 180)
    let initialLayout = CommanderMissionGraphEngine.computeHorizontalLayout(
      nodes: nodes,
      viewWidth: viewport.width,
      viewHeight: viewport.height,
      panX: 0,
      panY: 0
    )

    XCTAssertTrue(initialLayout.isPannable, "Multi-rank J2 graph overflows compact mobile viewport horizontally")
    guard let m4Initial = initialLayout.nodes["M4"] else {
      return XCTFail("Expected M4 node in layout")
    }
    XCTAssertGreaterThan(m4Initial.maxX, viewport.width - 16, "M4 starts clipped past right edge")

    guard let revealPan = CommanderMissionGraphEngine.targetPanToReveal(
      nodeId: "M4",
      in: initialLayout,
      viewportSize: viewport,
      margin: 16
    ) else {
      return XCTFail("Expected non-nil reveal pan for clipped edge node M4")
    }

    let revealedLayout = CommanderMissionGraphEngine.computeHorizontalLayout(
      nodes: nodes,
      viewWidth: viewport.width,
      viewHeight: viewport.height,
      panX: revealPan.x,
      panY: revealPan.y
    )
    guard let m4Revealed = revealedLayout.nodes["M4"] else {
      return XCTFail("Expected M4 node after reveal pan")
    }
    XCTAssertLessThanOrEqual(m4Revealed.maxX, viewport.width - 16 + 0.5)
    XCTAssertGreaterThanOrEqual(m4Revealed.x, 16 - 0.5)
  }
}

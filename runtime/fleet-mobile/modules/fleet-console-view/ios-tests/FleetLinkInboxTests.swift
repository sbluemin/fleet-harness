import Foundation
import XCTest
@testable import FleetConsoleCore

// FleetLinkActivityTest.kt의 인박스 계약 부분을 이식한다: isCandidate는 정확·경계이고,
// offer/consume은 원샷이다.
final class FleetLinkInboxTests: XCTestCase {
  override func setUp() {
    super.setUp()
    FleetLinkInbox.resetForTesting()
  }

  func testIsCandidateIsExactAndBounded() {
    XCTAssertTrue(FleetLinkInbox.isCandidate("fleet://join?code=abc"))
    // 대문자 스킴/호스트는 후보가 아니다(파서와 달리 대소문자 구분).
    XCTAssertFalse(FleetLinkInbox.isCandidate("FLEET://JOIN?CODE=abc"))
    // 다른 액션.
    XCTAssertFalse(FleetLinkInbox.isCandidate("fleet://pair?code=abc"))
    // 선행 공백.
    XCTAssertFalse(FleetLinkInbox.isCandidate(" fleet://join?code=abc"))
    // 4096 초과.
    let oversized = "fleet://join?code=" + String(repeating: "a", count: FleetLinkInbox.maxInputLength)
    XCTAssertFalse(FleetLinkInbox.isCandidate(oversized))
    XCTAssertFalse(FleetLinkInbox.isCandidate(nil))
  }

  func testOfferConsumeIsOneShot() {
    FleetLinkInbox.offer("fleet://join?code=abc")
    XCTAssertEqual(FleetLinkInbox.consume(), "fleet://join?code=abc")
    XCTAssertNil(FleetLinkInbox.consume())
  }

  func testOfferIgnoresNonCandidate() {
    FleetLinkInbox.offer("fleet://pair?code=abc")
    XCTAssertNil(FleetLinkInbox.consume())
  }

  func testAttachDeliversPendingOnce() {
    var delivered: [String] = []
    let receiver = FleetLinkReceiver { delivered.append($0) }
    FleetLinkInbox.offer("fleet://join?code=abc")
    XCTAssertTrue(FleetLinkInbox.attach(receiver))
    XCTAssertEqual(delivered, ["fleet://join?code=abc"])
    // 소비되었으므로 재전달 없음.
    XCTAssertNil(FleetLinkInbox.consume())
    FleetLinkInbox.detach(receiver)
  }

  func testAttachReturnsFalseWhenNoPendingLink() {
    var delivered: [String] = []
    let receiver = FleetLinkReceiver { delivered.append($0) }
    XCTAssertFalse(FleetLinkInbox.attach(receiver))
    XCTAssertTrue(delivered.isEmpty)
    FleetLinkInbox.detach(receiver)
  }

  func testAttachOneShotDoesNotRedeliverAfterDetach() {
    var first: [String] = []
    let a = FleetLinkReceiver { first.append($0) }
    FleetLinkInbox.offer("fleet://join?code=abc")
    XCTAssertTrue(FleetLinkInbox.attach(a))
    FleetLinkInbox.detach(a)

    var second: [String] = []
    let b = FleetLinkReceiver { second.append($0) }
    XCTAssertFalse(FleetLinkInbox.attach(b))
    XCTAssertEqual(first, ["fleet://join?code=abc"])
    XCTAssertTrue(second.isEmpty)
    FleetLinkInbox.detach(b)
  }

  func testDetachOnlyClearsMatchingReceiver() {
    let a = FleetLinkReceiver { _ in }
    let b = FleetLinkReceiver { _ in }
    FleetLinkInbox.attach(a)
    // 다른 인스턴스로 detach하면 해제되지 않는다.
    FleetLinkInbox.detach(b)
    var delivered: [String] = []
    let observer = FleetLinkReceiver { delivered.append($0) }
    _ = observer
    FleetLinkInbox.offer("fleet://join?code=xyz")
    // a가 여전히 붙어 있으므로 offer가 a로 배수된다(관찰은 못 하지만 consume이 비어야 함).
    XCTAssertNil(FleetLinkInbox.consume())
    FleetLinkInbox.detach(a)
  }

  // MARK: - PendingLinkQueue (차가운 시작 링크 대기열: 상한 4, 활성화 시 FIFO 배수, 분리·실패 시 비움)

  private final class FakeGateway {
    let label: String
    init(_ label: String) { self.label = label }
  }

  func testPendingLinkQueueDeliversColdStartLinkAfterGatewayActivates() {
    let queue = PendingLinkQueue<FakeGateway>()
    var immediate: [(FakeGateway, String)] = []
    let receiver = FleetLinkReceiver { raw in
      if let gw = queue.enqueueOrTarget(raw) {
        immediate.append((gw, raw))
      }
    }
    defer { FleetLinkInbox.detach(receiver) }

    // 차가운 시작: 게이트웨이가 뜨기 전에 인박스로 들어와 attach에서 즉시 전달된다.
    FleetLinkInbox.offer("fleet://join?code=cold-1")
    XCTAssertTrue(FleetLinkInbox.attach(receiver))
    XCTAssertTrue(immediate.isEmpty)
    XCTAssertEqual(queue.pendingCount(), 1)

    // 게이트웨이 기동 직전 추가 링크도 FIFO로 쌓인다.
    FleetLinkInbox.offer("fleet://join?code=cold-2")
    XCTAssertEqual(queue.pendingCount(), 2)

    // 게이트웨이 시작 성공 시 같은 잠금으로 비워 순서대로 받는다.
    let gw = FakeGateway("gw-1")
    let drained = queue.activate(gw)
    XCTAssertEqual(drained, ["fleet://join?code=cold-1", "fleet://join?code=cold-2"])
    XCTAssertEqual(queue.pendingCount(), 0)

    // 활성화 뒤 들어오는 링크(앞·뒤 상태)는 보관하지 않고 즉시 게이트웨이로 간다.
    FleetLinkInbox.offer("fleet://join?code=warm-3")
    XCTAssertEqual(immediate.count, 1)
    XCTAssertTrue(immediate[0].0 === gw)
    XCTAssertEqual(immediate[0].1, "fleet://join?code=warm-3")
    XCTAssertEqual(queue.pendingCount(), 0)
  }

  func testPendingLinkQueueCapsAtFourDroppingOldestAndDrainsInOrder() {
    let queue = PendingLinkQueue<FakeGateway>()
    XCTAssertEqual(queue.maxEntries, 4)
    for i in 1...6 {
      XCTAssertNil(queue.enqueueOrTarget("fleet://join?code=tok\(i)"))
    }
    XCTAssertEqual(queue.pendingCount(), 4)
    XCTAssertEqual(
      queue.pendingSnapshot(),
      ["fleet://join?code=tok3", "fleet://join?code=tok4", "fleet://join?code=tok5", "fleet://join?code=tok6"]
    )

    let gw = FakeGateway("gw-1")
    XCTAssertEqual(
      queue.activate(gw),
      ["fleet://join?code=tok3", "fleet://join?code=tok4", "fleet://join?code=tok5", "fleet://join?code=tok6"]
    )
    XCTAssertEqual(queue.pendingCount(), 0)
    XCTAssertTrue(queue.enqueueOrTarget("fleet://join?code=tok7") === gw)
    XCTAssertEqual(queue.pendingCount(), 0)
  }

  func testPendingLinkQueueClearsOnDetachAndRejectsSubsequentLinks() {
    let queue = PendingLinkQueue<FakeGateway>()
    XCTAssertNil(queue.enqueueOrTarget("fleet://join?code=tok1"))
    XCTAssertNil(queue.enqueueOrTarget("fleet://join?code=tok2"))
    XCTAssertEqual(queue.pendingCount(), 2)

    XCTAssertNil(queue.onDetached())
    XCTAssertFalse(queue.beginRetry())
    XCTAssertEqual(queue.pendingCount(), 0)
    XCTAssertNil(queue.enqueueOrTarget("fleet://join?code=tok3"))
    XCTAssertEqual(queue.pendingCount(), 0)
    XCTAssertNil(queue.activate(FakeGateway("gw-late")))
    XCTAssertEqual(queue.pendingCount(), 0)
  }

  func testPendingLinkQueueClearsOnGatewayStartFailureAndRejectsSubsequentLinks() {
    let queue = PendingLinkQueue<FakeGateway>()
    XCTAssertNil(queue.enqueueOrTarget("fleet://join?code=tok1"))
    XCTAssertNil(queue.enqueueOrTarget("fleet://join?code=tok2"))
    XCTAssertEqual(queue.pendingCount(), 2)

    queue.onStartFailed()
    XCTAssertEqual(queue.pendingCount(), 0)
    XCTAssertNil(queue.enqueueOrTarget("fleet://join?code=tok3"))
    XCTAssertEqual(queue.pendingCount(), 0)
    XCTAssertNil(queue.activate(FakeGateway("gw-late")))
    XCTAssertEqual(queue.pendingCount(), 0)
    XCTAssertTrue(queue.beginRetry())
    XCTAssertFalse(queue.beginRetry())
    XCTAssertEqual(queue.activate(FakeGateway("retry")), [])
  }
}

import UIKit
import XCTest
@testable import FleetNative

@MainActor
final class RemoteControlTests: XCTestCase {
  private let owner = CommodoreSummary(commodoreId: "cmd-1", alias: nil, label: "Harbor", theaters: [], active: true,
    run: CommodoreRunStatus(phase: "idle", step: nil, reason: nil, nextWakeAt: nil), last: nil)

  private func event(_ name: String, _ data: [String: Any]) throws -> ConversationEvent {
    let bytes = try JSONSerialization.data(withJSONObject: ["event": name, "data": data])
    return try XCTUnwrap(CommodoreEnvelope.decodeEvents(bytes).first)
  }

  private func screen(_ ids: [String], sending: Bool = true, minimized: Bool = false) throws -> ConversationEvent {
    try event("computer-preview:state", ["sending": sending, "targets": ids.map {
      ["id": $0, "ownerKind": "commodore", "commodoreId": "cmd-1", "actor": "cmd-1", "minimized": minimized] as [String: Any]
    }])
  }

  private func settle(_ condition: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
    for _ in 0..<400 where !condition() { try? await Task.sleep(for: .milliseconds(5)) }
    XCTAssertTrue(condition(), file: file, line: line)
  }

  func testBrowserHandoffsJoinTheAttentionListAndLeaveWhenTheirTimeRunsOut() throws {
    let handoffs = try XCTUnwrap(RemoteControlWire.handoffs(object: [
      "browserId": "global",
      "tabs": [["id": "tab-1", "title": "Checkout", "url": "https://example.test/?token=secret"]],
      "spaces": [
        ["id": "default", "label": "Shared", "control": "user", "attention": ["reason": "No limit"]],
        ["id": "commodore:cmd-1", "label": "", "control": "user",
         "attention": ["reason": "Sign in", "expiresAt": 40_000, "tabId": "tab-1"]],
        ["id": "commodore:cmd-2", "control": "agent", "attention": ["reason": "Already returned"]],
        ["id": "commodore:cmd-3", "control": "user", "attention": ["reason": ""]],
        "malformed",
      ],
    ] as [String: Any]))
    func projection(_ now: Int64) -> AttentionProjection {
      AttentionProjection(items: [], objectives: [], commodores: [owner], handoffs: handoffs, now: now, english: true)
    }

    let waiting = projection(1_000)
    XCTAssertEqual(waiting.rows.map(\.id), ["browser:commodore:cmd-1", "browser:default"])
    XCTAssertEqual(waiting.rows.first?.title, "Sign in")
    XCTAssertEqual(waiting.rows.first?.detail, "Harbor · Checkout")
    XCTAssertEqual(waiting.counts.total, 2)
    XCTAssertEqual(waiting.counts.byOwnerId["cmd-1"], 1)
    XCTAssertEqual(waiting.refreshAt, 40_000)
    let row = try XCTUnwrap(waiting.rows.first)
    XCTAssertNil(waiting.decision(for: row))
    XCTAssertEqual(waiting.handoff(for: row)?.spaceId, "commodore:cmd-1")
    var queue = try XCTUnwrap(AttentionQueue(row: row, projection: waiting))

    let later = projection(40_000)
    XCTAssertEqual(later.rows.map(\.id), ["browser:default"])
    XCTAssertEqual(later.counts.total, 1)
    XCTAssertEqual(queue.reconcile(later), .advance(try XCTUnwrap(later.rows.first)))
    XCTAssertNil(RemoteControlWire.handoffs(object: ["browserId": "other", "spaces": []] as [String: Any]))
  }

  func testComputerUserIsNamedFromIdsAndAnUnknownIdIsNeverShown() {
    let names = RemoteControlNames(commodores: [owner], boards: [
      .init(id: "obj-1", commodoreId: "cmd-1", title: "Release", roles: ["member-1": "Verifier"]),
    ])
    XCTAssertEqual(names.users(of: ComputerUse(objectiveIds: ["obj-1"], actor: "member-1")), ["Verifier · Release"])
    XCTAssertEqual(names.users(of: ComputerUse(objectiveIds: ["obj-1"], actor: "unknown-id"), commodoreId: "cmd-1"), ["Release"])
    XCTAssertEqual(names.users(of: ComputerUse(commodoreIds: ["cmd-1"])), ["Harbor"])
    XCTAssertEqual(names.users(of: ComputerUse(objectiveIds: ["obj-9"], actor: "unknown-id")), [])
    XCTAssertNil(names.users(of: ComputerUse(objectiveIds: ["obj-1"]), commodoreId: "cmd-2"))
    XCTAssertNil(names.users(of: ComputerUse()))
  }

  func testMonitoringReadsOnlyWhoUsesTheComputerAndNeverAPreview() async throws {
    let transport = FakeRemoteControl(accessGrade: .monitoring)
    transport.bodies[.computerUse] = ["computer": [], "computerActor": NSNull(), "computerCommodores": ["cmd-1"]]
    let store = RemoteControlStore(transport: transport)
    await store.refreshForMonitoring()
    XCTAssertEqual(store.computerUse.commodoreIds, ["cmd-1"])

    store.receive(.opened)
    store.receive(try screen(["window-1"]))
    let watch = Task { await store.watch("window-1") }
    try await Task.sleep(for: .milliseconds(50))
    watch.cancel()
    await watch.value
    XCTAssertEqual(Set(transport.reads), [.computerUse])
    XCTAssertTrue(transport.frames.isEmpty)
  }

  func testStreamOutranksASlowReadAndALostConnectionKeepsNothing() async throws {
    let transport = FakeRemoteControl()
    transport.holdReads = true
    transport.bodies[.computerUse] = ["computer": ["obj-old"]]
    transport.bodies[.browser] = ["spaces": [["id": "default", "control": "user", "attention": ["reason": "Read"]]]]
    let store = RemoteControlStore(transport: transport)
    store.receive(.opened)
    await settle { transport.reads.count == 3 }
    store.receive(try event("objective-use:state", ["computer": ["obj-new"], "requests": []]))
    transport.holdReads = false
    await settle { store.handoffs.count == 1 }
    XCTAssertEqual(store.computerUse.objectiveIds, ["obj-new"])

    store.receive(try screen(["window-1"]))
    store.receive(.gap)
    XCTAssertTrue(store.handoffs.isEmpty)
    XCTAssertFalse(store.computerUse.isActive)
    XCTAssertTrue(store.screenShare.targets.isEmpty)
  }

  func testCardAndViewerShareOneRequestAndLeavingCancelsItAndDropsThePicture() async throws {
    let transport = FakeRemoteControl()
    let store = RemoteControlStore(transport: transport)
    store.receive(try screen(["window-1"]))
    let picture = store.picture(for: "window-1")
    XCTAssertTrue(transport.frames.isEmpty, "A window nobody looks at must not be fetched")

    let card = Task { await store.watch("window-1") }
    await settle { transport.waiting == 1 }
    let viewer = Task { await store.watch("window-1") }
    transport.answer(.frame(jpeg: FakeRemoteControl.jpeg, seq: 7, ageMs: 0))
    await settle { picture.image != nil && transport.waiting == 1 }
    XCTAssertEqual(transport.frames, [0, 7])

    card.cancel()
    await card.value
    XCTAssertNotNil(picture.image)
    XCTAssertEqual(transport.cancelled, 0)
    viewer.cancel()
    await viewer.value
    await settle { transport.cancelled == 1 }
    XCTAssertNil(picture.image)
    XCTAssertEqual(transport.waiting, 0)
  }

  func testMinimizedOffAndEndedWindowsStopFetchingUntilTheStateAllowsIt() async throws {
    let transport = FakeRemoteControl()
    let store = RemoteControlStore(transport: transport)
    store.receive(try screen(["window-1"], minimized: true))
    let watch = Task { await store.watch("window-1") }
    try await Task.sleep(for: .milliseconds(30))
    XCTAssertTrue(transport.frames.isEmpty)

    store.receive(try screen(["window-1"]))
    await settle { transport.waiting == 1 }
    store.receive(try screen(["window-1"], sending: false))
    await settle { transport.cancelled == 1 }

    store.receive(try screen(["window-1"]))
    await settle { transport.waiting == 1 }
    transport.answer(.ended)
    try await Task.sleep(for: .milliseconds(50))
    XCTAssertEqual(transport.frames.count, 2, "A refused window must not be asked again on its own")
    store.receive(try screen(["window-1"]))
    await settle { transport.frames.count == 3 }
    watch.cancel()
    await watch.value
  }
}

@MainActor
private final class FakeRemoteControl: RemoteControlTransport {
  static let jpeg = UIGraphicsImageRenderer(size: CGSize(width: 8, height: 6)).jpegData(withCompressionQuality: 0.6) {
    UIColor.red.setFill()
    $0.fill(CGRect(x: 0, y: 0, width: 8, height: 6))
  }

  var isValid = true
  let accessGrade: ConsoleAccessGrade
  var bodies: [RemoteControlReadRoute: [String: Any]] = [:]
  var holdReads = false
  private(set) var reads: [RemoteControlReadRoute] = []
  /// The `afterSeq` of every frame request, in order.
  private(set) var frames: [Int] = []
  private(set) var cancelled = 0
  private var pending: [CheckedContinuation<ScreenShareFrameResult, Error>] = []
  var waiting: Int { pending.count }

  init(accessGrade: ConsoleAccessGrade = .full) { self.accessGrade = accessGrade }

  func remoteControlRead(_ route: RemoteControlReadRoute) async throws -> ConsoleJSONResponse {
    reads.append(route)
    while holdReads { try await Task.sleep(for: .milliseconds(2)) }
    guard let body = bodies[route] else { return ConsoleJSONResponse(status: 404, body: Data()) }
    return ConsoleJSONResponse(status: 200, body: try JSONSerialization.data(withJSONObject: body))
  }

  func screenShareFrame(target: String, afterSeq: Int) async throws -> ScreenShareFrameResult {
    frames.append(afterSeq)
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { pending.append($0) }
    } onCancel: {
      Task { @MainActor in
        self.cancelled += 1
        self.pending.popLast()?.resume(throwing: CancellationError())
      }
    }
  }

  func answer(_ result: ScreenShareFrameResult) { pending.removeFirst().resume(returning: result) }
}

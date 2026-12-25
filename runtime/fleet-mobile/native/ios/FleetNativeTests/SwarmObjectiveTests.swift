import XCTest
@testable import FleetNative

@MainActor
final class SwarmObjectiveTests: XCTestCase {

  // MARK: - ObjectiveReferenceModesStore

  func testModesPathValidationAndLimits() {
    XCTAssertNil(ObjectiveReferenceModesStore.modesPath(ids: []))
    XCTAssertNil(ObjectiveReferenceModesStore.modesPath(ids: ["", "   "]))

    let path = ObjectiveReferenceModesStore.modesPath(ids: ["obj-1", "obj 2"])
    XCTAssertEqual(path, "/api/v1/objectives/modes?objectiveId=obj-1&objectiveId=obj%202")

    let overLimit = (0..<101).map { "obj-\($0)" }
    XCTAssertNil(ObjectiveReferenceModesStore.modesPath(ids: overLimit))

    let atLimit = (0..<100).map { "obj-\($0)" }
    XCTAssertNotNil(ObjectiveReferenceModesStore.modesPath(ids: atLimit))
  }

  func testReferenceModesChunksOverHundredIds() async {
    let lock = NSLock()
    var batches: [[String]] = []
    let allBatchesDone = expectation(description: "Both mode batches fetched")
    allBatchesDone.expectedFulfillmentCount = 2

    let store = ObjectiveReferenceModesStore { ids in
      lock.withLock { batches.append(ids) }
      let map = Dictionary(uniqueKeysWithValues: ids.map { ($0, $0 == "id-000" ? "swarm" : nil) })
      allBatchesDone.fulfill()
      return .ok(map)
    }

    var unsubscribes: [() -> Void] = []
    for i in 0..<105 {
      let id = String(format: "id-%03d", i)
      unsubscribes.append(store.subscribe(id) { _ in })
    }

    await fulfillment(of: [allBatchesDone], timeout: 5.0)
    // Allow MainActor apply to complete after the fetch closure returns.
    let deadline = Date().addingTimeInterval(2.0)
    while store.knownMode(for: "id-000") != "swarm" && Date() < deadline {
      try? await Task.sleep(nanoseconds: 10_000_000)
    }

    let recorded = lock.withLock { batches }
    XCTAssertEqual(recorded.count, 2)
    XCTAssertEqual(recorded.map(\.count).sorted(), [5, 100])
    XCTAssertEqual(Set(recorded.flatMap { $0 }).count, 105)
    XCTAssertEqual(store.knownMode(for: "id-000"), "swarm")
    XCTAssertNil(store.knownMode(for: "id-104"))

    unsubscribes.forEach { $0() }
  }

  func testLiveWebSocketUpdateWinsOverLateHttpResponse() async {
    var continuation: CheckedContinuation<ObjectiveModesFetchResult, Never>?
    let requestStarted = expectation(description: "HTTP /modes started")

    let store = ObjectiveReferenceModesStore { _ in
      requestStarted.fulfill()
      return await withCheckedContinuation { cont in
        continuation = cont
      }
    }

    var observed: [String?] = []
    let cancel = store.subscribe("obj-live") { mode in
      observed.append(mode)
    }
    defer { cancel() }

    await fulfillment(of: [requestStarted], timeout: 1.0)

    // Authoritative WS update arrives while HTTP /modes is still in flight (e.g., promoted from swarm to solo).
    store.update("obj-live", mode: "solo")
    XCTAssertEqual(store.knownMode(for: "obj-live"), "solo")

    // Late HTTP response still carries stale "swarm" — must NOT overwrite WS update.
    continuation?.resume(returning: .ok(["obj-live": "swarm"]))
    try? await Task.sleep(nanoseconds: 40_000_000)

    XCTAssertEqual(store.knownMode(for: "obj-live"), "solo")
    XCTAssertEqual(observed, ["solo"])
  }

  func testReconnectRefreshInvalidatesInFlightResponse() async {
    var continuations: [CheckedContinuation<ObjectiveModesFetchResult, Never>] = []
    let firstStarted = expectation(description: "First fetch started")
    let secondStarted = expectation(description: "Second fetch after refresh started")
    var callCount = 0

    let store = ObjectiveReferenceModesStore { _ in
      callCount += 1
      let current = callCount
      return await withCheckedContinuation { cont in
        continuations.append(cont)
        if current == 1 { firstStarted.fulfill() }
        if current == 2 { secondStarted.fulfill() }
      }
    }

    var observed: [String?] = []
    let cancel = store.subscribe("obj-reconnect") { mode in
      observed.append(mode)
    }
    defer { cancel() }

    await fulfillment(of: [firstStarted], timeout: 1.0)

    // Reconnect replaces generation token and re-enqueues.
    store.refresh()
    await fulfillment(of: [secondStarted], timeout: 1.0)

    // First (stale pre-reconnect) HTTP response arrives with "swarm" -> must be ignored.
    continuations[0].resume(returning: .ok(["obj-reconnect": "swarm"]))
    try? await Task.sleep(nanoseconds: 40_000_000)
    XCTAssertNil(store.knownMode(for: "obj-reconnect"))

    // Second (post-reconnect) HTTP response arrives with "members" -> must apply.
    continuations[1].resume(returning: .ok(["obj-reconnect": "members"]))
    try? await Task.sleep(nanoseconds: 40_000_000)
    XCTAssertEqual(store.knownMode(for: "obj-reconnect"), "members")
    XCTAssertEqual(observed.last ?? nil, "members")
  }

  func testReconnectRefreshRetainsDisplayedModeUntilNewResponseArrives() async {
    var continuations: [CheckedContinuation<ObjectiveModesFetchResult, Never>] = []
    let secondStarted = expectation(description: "Refresh fetch started")
    let thirdStarted = expectation(description: "Second refresh fetch started")
    var callCount = 0

    let store = ObjectiveReferenceModesStore { _ in
      callCount += 1
      let current = callCount
      if current == 1 {
        return .ok(["obj-keep": "swarm"])
      }
      return await withCheckedContinuation { cont in
        continuations.append(cont)
        if current == 2 { secondStarted.fulfill() }
        if current == 3 { thirdStarted.fulfill() }
      }
    }

    var observed: [String?] = []
    let cancel = store.subscribe("obj-keep") { mode in
      observed.append(mode)
    }
    defer { cancel() }

    try? await Task.sleep(nanoseconds: 40_000_000)
    XCTAssertEqual(store.knownMode(for: "obj-keep"), "swarm")
    XCTAssertEqual(observed, ["swarm"])

    // First reconnect: must retain "swarm" without emitting nil while refresh is in flight.
    store.refresh()
    await fulfillment(of: [secondStarted], timeout: 1.0)
    XCTAssertEqual(store.knownMode(for: "obj-keep"), "swarm")
    XCTAssertEqual(observed, ["swarm"])

    // Second reconnect while previous refresh is still in flight: stale response must be ignored.
    store.refresh()
    await fulfillment(of: [thirdStarted], timeout: 1.0)
    continuations[0].resume(returning: .ok(["obj-keep": "solo"]))
    try? await Task.sleep(nanoseconds: 40_000_000)
    XCTAssertEqual(store.knownMode(for: "obj-keep"), "swarm")
    XCTAssertEqual(observed, ["swarm"])

    // Latest response arrives with promoted mode "solo" -> now updates cleanly.
    continuations[1].resume(returning: .ok(["obj-keep": "solo"]))
    try? await Task.sleep(nanoseconds: 40_000_000)
    XCTAssertEqual(store.knownMode(for: "obj-keep"), "solo")
    XCTAssertEqual(observed, ["swarm", "solo"])
  }

  func testOldServerUnsupportedSilentlyStopsRetryingUntilRefresh() async {
    let lock = NSLock()
    var calls = 0
    var returnUnsupported = true

    let store = ObjectiveReferenceModesStore { ids in
      lock.withLock { calls += 1 }
      if returnUnsupported {
        return .unsupported
      }
      return .ok(Dictionary(uniqueKeysWithValues: ids.map { ($0, "swarm") }))
    }

    let c1 = store.subscribe("obj-old-1") { _ in }
    try? await Task.sleep(nanoseconds: 40_000_000)
    XCTAssertEqual(lock.withLock { calls }, 1)
    XCTAssertNil(store.knownMode(for: "obj-old-1"))

    // Subsequent subscriptions while unsupported do NOT trigger tight-loop HTTP retries.
    let c2 = store.subscribe("obj-old-2") { _ in }
    try? await Task.sleep(nanoseconds: 40_000_000)
    XCTAssertEqual(lock.withLock { calls }, 1)
    XCTAssertNil(store.knownMode(for: "obj-old-2"))

    // After reconnect (e.g., upgraded server), refresh() clears unsupported and resolves cleanly.
    returnUnsupported = false
    store.refresh()
    try? await Task.sleep(nanoseconds: 50_000_000)
    XCTAssertEqual(lock.withLock { calls }, 2)
    XCTAssertEqual(store.knownMode(for: "obj-old-1"), "swarm")
    XCTAssertEqual(store.knownMode(for: "obj-old-2"), "swarm")

    c1()
    c2()
  }

  // MARK: - Swarm Objective Helpers, Actions & Promotion

  func testSwarmVisibilityAndStoppedPredicate() {
    XCTAssertTrue(ObjectiveExecutionMode.isSwarm("swarm"))
    XCTAssertFalse(ObjectiveExecutionMode.isSwarm("solo"))
    XCTAssertFalse(ObjectiveExecutionMode.isSwarm("members"))
    XCTAssertFalse(ObjectiveExecutionMode.isSwarm(nil))
    XCTAssertFalse(ObjectiveExecutionMode.isSwarm(""))
    XCTAssertFalse(ObjectiveExecutionMode.isSwarm("unknown_mode"))

    let runningStopped = ObjectiveItem(
      id: "o1", commodoreId: "c1", title: "Swarm run",
      commenced: true, stoppedAt: 1234, executionMode: "swarm"
    )
    XCTAssertTrue(runningStopped.isSwarm)
    XCTAssertTrue(runningStopped.isStopped)

    let reviewStopped = ObjectiveItem(
      id: "o2", commodoreId: "c1", title: "Review",
      commenced: true, awaitingReview: true, stoppedAt: 1234, executionMode: "swarm"
    )
    XCTAssertFalse(reviewStopped.isStopped)

    let doneStopped = ObjectiveItem(
      id: "o3", commodoreId: "c1", title: "Done",
      done: ObjectiveCompletion(at: 2000), stoppedAt: 1234, executionMode: "swarm"
    )
    XCTAssertFalse(doneStopped.isStopped)
  }

  func testSwarmActionAvailabilityAndPromotionToStandardMode() {
    let swarmReview = ObjectiveItem(
      id: "o-swarm", commodoreId: "c1", title: "Swarm review",
      commenced: true,
      commander: ObjectiveCommanderInfo(started: true),
      awaitingHandoff: true,
      awaitingReview: true,
      executionMode: "swarm"
    )
    XCTAssertFalse(swarmReview.allowsPlanAction)
    XCTAssertFalse(swarmReview.allowsHandOffAction)
    XCTAssertFalse(swarmReview.allowsExtendAction)

    let swarmDone = ObjectiveItem(
      id: "o-swarm-done", commodoreId: "c1", title: "Swarm done",
      commenced: true,
      commander: ObjectiveCommanderInfo(started: true),
      done: ObjectiveCompletion(at: 5000),
      executionMode: "swarm"
    )
    XCTAssertFalse(swarmDone.allowsPlanAction)
    XCTAssertFalse(swarmDone.allowsHandOffAction)
    XCTAssertFalse(swarmDone.allowsExtendAction)

    // Live promotion from swarm -> members restores plan, handOff, and extend actions.
    let promoted = ObjectiveItem(
      id: "o-swarm", commodoreId: "c1", title: "Promoted",
      commenced: true,
      commander: ObjectiveCommanderInfo(started: true),
      awaitingHandoff: true,
      awaitingReview: true,
      executionMode: "members"
    )
    XCTAssertFalse(promoted.isSwarm)
    XCTAssertTrue(promoted.allowsPlanAction)
    XCTAssertTrue(promoted.allowsHandOffAction)
    XCTAssertTrue(promoted.allowsExtendAction)

    let promotedDone = ObjectiveItem(
      id: "o-swarm-done", commodoreId: "c1", title: "Promoted done",
      done: ObjectiveCompletion(at: 5000),
      executionMode: "solo"
    )
    XCTAssertTrue(promotedDone.isSolo)
    XCTAssertTrue(promotedDone.allowsExtendAction)
  }

  // MARK: - Voyage

  /// `met` and `seal` both survive on a returned criterion, so only `seal` without `returned` counts as sealed.
  /// Kinds and fields a later console adds must not hide the objective.
  func testVoyageCountsOnlyStandingSealsAndKeepsReadableParts() throws {
    let json = Data(#"""
    {
      "id": "o-voyage", "commodoreId": "c1", "title": "Voyage", "executionMode": "voyage", "later": { "a": 1 },
      "commander": { "started": true }, "commenced": true, "createdAt": 1,
      "missions": [], "awaitingHandoff": false, "awaitingReview": true,
      "results": [{ "id": "r1", "kind": "hologram" }],
      "criteria": [
        { "id": "k1", "text": "Sealed", "by": "human", "met": "Seen",
          "evidence": { "type": "video", "what": "The flow" },
          "seal": { "at": 5, "summary": "Seen", "resultIds": ["r1", 7],
            "videos": [{ "id": "v1", "name": "flow.webm", "mediaType": "video/webm", "bytes": 9, "capturedAt": 4 }, { "id": "broken" }] } },
        { "id": "k2", "text": "Returned", "by": "human", "met": "Old",
          "evidence": { "type": "hologram", "what": "Something new" },
          "seal": { "at": 5, "summary": "Old", "resultIds": [] },
          "returned": { "at": 6, "by": { "kind": "commodore", "commodoreId": "c1" }, "reason": "Too small" },
          "revised": { "at": 3, "by": "human", "text": "Before", "reason": "Out of reach" } },
        { "id": "k3", "text": "Waiting", "by": "human", "seal": null, "evidence": 3 }
      ]
    }
    """#.utf8)
    let voyage = try JSONDecoder().decode(ObjectiveItem.self, from: json)
    XCTAssertEqual(voyage.criteria.map(\.voyageState), [.sealed, .returned, .waiting])
    XCTAssertEqual(voyage.progressText, "1/3")
    XCTAssertEqual(voyage.criteria[0].seal?.resultIds, ["r1"])
    XCTAssertEqual(voyage.criteria[0].seal?.videos.map(\.id), ["v1"])
    XCTAssertEqual(voyage.criteria[1].evidence?.what, "Something new")
    XCTAssertEqual(voyage.criteria[1].returned?.reason, "Too small")
    XCTAssertEqual(voyage.criteria[1].revised?.text, "Before")
    XCTAssertFalse(voyage.allowsPlanAction || voyage.allowsHandOffAction || voyage.allowsExtendAction)

    XCTAssertEqual(ObjectiveGlyph(mode: "voyage"), .voyage)
    XCTAssertEqual(ObjectiveGlyph(mode: "swarm"), .swarm)
    for mode in ["solo", "members", "later", nil] { XCTAssertNil(ObjectiveGlyph(mode: mode)) }
  }

  /// A video is fetched over the pinned client: same result route, one range at a time.
  func testVideoRangeUsesResultRouteAndRangeHeader() throws {
    let route = ObjectiveFileRoute.videoRange(objectiveId: "o1", videoId: "v1", offset: 1024, length: 512)
    XCTAssertEqual(route.validatedPathAndQuery, "/api/v1/objectives/result/file?objectiveId=o1&resultId=v1")
    XCTAssertEqual(route.rangeHeader, "bytes=1024-1535")
    XCTAssertNil(ObjectiveFileRoute.videoRange(objectiveId: "o1", videoId: "../v1", offset: 0, length: 1).validatedPathAndQuery)
  }

  // MARK: - Wire Decoding Across Models & WS Events

  func testExecutionModeDecodingAcrossModelsAndWebSocketEnvelope() throws {
    // 1. WS objectives:objective upsert vs remove
    let upsertJSON = Data(#"{"event":"objectives:objective","data":{"op":"upsert","commodoreId":"c1","objectiveId":"o1","objective":{"id":"o1","commodoreId":"c1","executionMode":"swarm"}}}"#.utf8)
    let upsertEvents = try CommodoreEnvelope.decodeEvents(upsertJSON)
    XCTAssertEqual(upsertEvents.count, 1)
    if case .objective(let cid, let oid, let hidden, let mode) = upsertEvents[0] {
      XCTAssertEqual(cid, "c1")
      XCTAssertEqual(oid, "o1")
      XCTAssertFalse(hidden)
      XCTAssertEqual(mode, "swarm")
    } else {
      XCTFail("Expected .objective event")
    }

    let removeJSON = Data(#"{"event":"objectives:objective","data":{"op":"remove","commodoreId":"c1","objectiveId":"o1"}}"#.utf8)
    let removeEvents = try CommodoreEnvelope.decodeEvents(removeJSON)
    XCTAssertEqual(removeEvents.count, 1)
    if case .objective(_, _, let hidden, let mode) = removeEvents[0] {
      XCTAssertTrue(hidden)
      XCTAssertNil(mode)
    } else {
      XCTFail("Expected .objective remove event")
    }

    // 2. Admiral delegation & objective summary
    let delObj: [String: Any] = [
      "id": "d1",
      "taskId": "t1",
      "commodoreId": "c1",
      "commodoreAlias": "Alpha",
      "objectiveId": "o-swarm",
      "objectiveTitle": "Swarm Goal",
      "objectiveExecutionMode": "swarm",
      "request": "Do swarm work",
      "status": "working",
      "objectives": [
        [
          "objectiveId": "o-swarm",
          "commodoreId": "c1",
          "title": "Swarm Goal",
          "status": "open",
          "executionMode": "swarm",
        ]
      ],
      "openAsks": [
        [
          "id": "ask-1",
          "reason": "Need choice",
          "objectiveId": "o-swarm",
          "questions": [
            ["id": "q1", "text": "Proceed?", "multiSelect": false, "options": []]
          ]
        ]
      ]
    ]
    let delegation = try XCTUnwrap(AdmiralWire.decodeDelegation(delObj))
    XCTAssertEqual(delegation.objectiveExecutionMode, "swarm")
    XCTAssertEqual(delegation.objectives.first?.executionMode, "swarm")
    let asks = AdmiralProjections.collectOpenAsks(from: [delegation])
    XCTAssertEqual(asks.first?.objectiveExecutionMode, "swarm")

    // 3. Commodore open asks metadata (`asks.objectives[id].executionMode`)
    let asksStateJSON = Data(#"""
    {
      "commodoreId": "c1",
      "state": {
        "asks": [
          {
            "id": "a1",
            "at": 1000,
            "reason": "Check mode",
            "objectiveId": "o-swarm",
            "questions": [{ "id": "q1", "text": "Which option?" }]
          }
        ]
      },
      "asks": {
        "open": 1,
        "objectives": {
          "o-swarm": { "title": "Swarm Goal", "executionMode": "swarm" }
        }
      }
    }
    """#.utf8)
    let openAsks = try XCTUnwrap(ObjectiveAsksTransport.decodeOpenAsks(from: asksStateJSON, expectedCommodoreId: "c1"))
    XCTAssertEqual(openAsks.first?.objectiveExecutionMode, "swarm")
    XCTAssertEqual(openAsks.first?.objectiveTitle, "Swarm Goal")
  }
}

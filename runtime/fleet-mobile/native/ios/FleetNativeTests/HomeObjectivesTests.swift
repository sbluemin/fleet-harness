import Foundation
import XCTest
@testable import FleetNative

@MainActor
final class HomeObjectivesTests: XCTestCase {
  func testProjectsActiveObjectivesMatchingMobileHomeSemantics() async throws {
    let transport = FakeObjectivesTransport()
    let idleCommodore = Self.makeCommodore(id: "c-idle", label: "플랫폼", phase: "idle")
    let busyCommodore = Self.makeCommodore(id: "c-busy", label: "모바일", phase: "turn")

    transport.responsesByCommodore["c-idle"] = Data("""
    {
      "objectives": [
        {
          "id": "obj-done",
          "commodoreId": "c-idle",
          "title": "완료된 목표",
          "createdAt": 500,
          "commander": { "sessionName": "s1", "started": true },
          "done": { "at": 600 },
          "missions": [{ "done": true }]
        },
        {
          "id": "obj-removed",
          "commodoreId": "c-idle",
          "title": "정리된 목표",
          "createdAt": 500,
          "commander": { "sessionName": "s2", "started": true },
          "removed": { "at": 600 }
        },
        {
          "id": "obj-archived",
          "commodoreId": "c-idle",
          "title": "보관된 목표",
          "createdAt": 500,
          "archived": true,
          "commander": { "sessionName": "s3", "started": true }
        },
        {
          "id": "obj-fresh-unstarted",
          "commodoreId": "c-idle",
          "title": "미착수 목표",
          "createdAt": 900,
          "hasSession": false,
          "commander": { "sessionName": null, "started": false }
        },
        {
          "id": "obj-idle-session-started",
          "commodoreId": "c-idle",
          "title": "지휘관 개시 뒤 진행 목표",
          "createdAt": 100,
          "boardUpdatedAt": 400,
          "hasSession": true,
          "commenced": true,
          "commander": { "sessionName": "cmd-1", "started": true },
          "missions": [{ "done": true }, { "done": false }, { "done": false }]
        },
        {
          "id": "obj-fresh-person-hold",
          "commodoreId": "c-idle",
          "title": "기준 승인 대기 목표",
          "createdAt": 200,
          "hasSession": false,
          "commander": { "sessionName": null, "started": false },
          "criteriaProposals": [{}],
          "personHolds": [{ "target": "criteria", "at": 300, "settled": null }]
        }
      ]
    }
    """.utf8)

    transport.responsesByCommodore["c-busy"] = Data("""
    {
      "objectives": [
        {
          "id": "obj-review",
          "commodoreId": "c-busy",
          "title": "검토 대기 목표",
          "createdAt": 150,
          "boardUpdatedAt": 500,
          "hasSession": true,
          "awaitingReview": true,
          "commander": { "sessionName": "cmd-2", "started": true },
          "missions": [{ "done": true }, { "done": true }]
        },
        {
          "id": "obj-stopped-session",
          "commodoreId": "c-busy",
          "title": "중단된 세션 목표",
          "createdAt": 100,
          "boardUpdatedAt": 700,
          "hasSession": true,
          "stoppedAt": 650,
          "commander": { "sessionName": "cmd-3", "started": true }
        }
      ]
    }
    """.utf8)

    let session = Self.makeSession(grade: .full, sessionKey: "s1", transport: transport)
    let store = MobileHomeObjectivesStore(maxConcurrency: 3)

    await store.reloadAndWait(
      session: session,
      commodores: [idleCommodore, busyCommodore],
      rosterError: nil,
      isRosterRefreshing: false
    )

    guard case .loaded(let items) = store.state else {
      return XCTFail("Expected .loaded, got \(store.state)")
    }

    // Waiting objectives lead. A known progress fraction beats a newer row without progress.
    XCTAssertEqual(
      items.map(\.id),
      ["obj-review", "obj-fresh-person-hold", "obj-idle-session-started", "obj-stopped-session"]
    )
    // Remote-control name resolution retains unstarted/done non-removed, non-archived boards too.
    let rcBoardIds = Set(store.remoteControlBoards.map(\.id))
    XCTAssertTrue(rcBoardIds.contains("obj-fresh-unstarted"))
    XCTAssertTrue(rcBoardIds.contains("obj-done"))
    XCTAssertFalse(rcBoardIds.contains("obj-removed"))
    XCTAssertFalse(rcBoardIds.contains("obj-archived"))
    guard items.count == 4 else { return }
    XCTAssertEqual(items[0].tone, .awaiting)
    XCTAssertEqual(items[0].commodoreName, "모바일")
    XCTAssertEqual(items[0].progress, "2/2")

    XCTAssertEqual(items[1].tone, .awaiting)
    XCTAssertEqual(items[1].commodoreName, "플랫폼")
    XCTAssertNil(items[1].progress)

    // Included even though owning commodore is idle.
    XCTAssertEqual(items[2].tone, .running)
    XCTAssertEqual(items[2].commodoreName, "플랫폼")
    XCTAssertEqual(items[2].progress, "1/3")

    XCTAssertEqual(items[3].tone, .idle)
    XCTAssertEqual(transport.recordedLanguages, Set(["ko"]))
  }

  func testCommanderChipsPrioritizeInputThenProgressThenActivity() {
    func row(_ id: String, _ fraction: Double?, _ activity: Double) -> MobileHomeActiveObjective {
      .init(id: id, commodoreId: "c", commodoreName: "Owner", title: id, tone: .running, progress: nil,
            activityAt: activity, progressFraction: fraction)
    }
    let waiting = row("wait", nil, 0).withWaitingSessions(["wait"])
    let chips = [row("new", 0.2, 5), row("old", 0.2, 1), row("almost", 0.9, 2), row("unknown", nil, 9), waiting]
    XCTAssertEqual(chips.sorted(by: MobileHomeActiveObjective.sortOrder).map(\.id), ["wait", "almost", "new", "old", "unknown"])
  }

  func testMonitoringSessionMakesZeroRequestsAndReportsUnavailable() async {
    let transport = FakeObjectivesTransport()
    let session = Self.makeSession(grade: .monitoring, sessionKey: "mon-1", transport: transport)
    let store = MobileHomeObjectivesStore(maxConcurrency: 3)

    await store.reloadAndWait(
      session: session,
      commodores: [Self.makeCommodore(id: "c1", label: "모바일", phase: "idle")],
      rosterError: nil,
      isRosterRefreshing: false
    )

    XCTAssertEqual(store.state, .unavailable)
    XCTAssertEqual(transport.requestCount, 0)
  }

  func testBoundedConcurrencyAndBlocksLateRepliesOnInvalidationOrNewGeneration() async {
    let transport = FakeObjectivesTransport()
    transport.delayNanoseconds = 20_000_000
    let commodores = (1...6).map { Self.makeCommodore(id: "c\($0)", label: "사령관 \($0)", phase: "idle") }
    for item in commodores {
      transport.responsesByCommodore[item.commodoreId] = Data("""
      {
        "objectives": [
          {
            "id": "obj-\(item.commodoreId)",
            "commodoreId": "\(item.commodoreId)",
            "title": "목표 \(item.commodoreId)",
            "createdAt": 100,
            "hasSession": true,
            "commenced": true,
            "commander": { "sessionName": "s-\(item.commodoreId)", "started": true }
          }
        ]
      }
      """.utf8)
    }

    let store = MobileHomeObjectivesStore(maxConcurrency: 2)
    let session1 = Self.makeSession(grade: .full, sessionKey: "gen-1", transport: transport)
    await store.reloadAndWait(session: session1, commodores: commodores, rosterError: nil, isRosterRefreshing: false)

    XCTAssertLessThanOrEqual(transport.maxObservedConcurrency, 2)
    if case .loaded(let items) = store.state {
      XCTAssertEqual(items.count, 6)
    } else {
      XCTFail("Expected 6 loaded objectives, got \(store.state)")
    }

    // Hold a slow request on an older session and invalidate it before it finishes.
    let gate = ObjectivesGate()
    transport.delayNanoseconds = 0
    transport.gate = gate
    let staleSession = Self.makeSession(grade: .full, sessionKey: "gen-stale", transport: transport)
    let staleTask = Task { @MainActor in
      await store.reloadAndWait(
        session: staleSession,
        commodores: [Self.makeCommodore(id: "c1", label: "구 사령관", phase: "idle")],
        rosterError: nil,
        isRosterRefreshing: false
      )
    }

    await gate.waitUntilEntered()
    staleSession.invalidate()
    await gate.release()
    await staleTask.value

    // Stale invalidated session must not commit loaded objectives.
    XCTAssertNotEqual(store.state, .loaded([
      MobileHomeActiveObjective(
        id: "obj-c1",
        commodoreId: "c1",
        commodoreName: "구 사령관",
        title: "목표 c1",
        tone: .running,
        progress: nil,
        activityAt: 100
      )
    ]))
  }

  func testDistinguishesFailureRetryAndRosterError() async {
    let transport = FakeObjectivesTransport()
    transport.failAll = true
    let session = Self.makeSession(grade: .full, sessionKey: "s-err", transport: transport)
    let store = MobileHomeObjectivesStore(maxConcurrency: 2)
    let commodore = Self.makeCommodore(id: "c1", label: "모바일", phase: "idle")

    await store.reloadAndWait(session: session, commodores: [commodore], rosterError: nil, isRosterRefreshing: false)
    guard case .failed = store.state else {
      return XCTFail("Expected .failed on transport error, got \(store.state)")
    }

    // Retry succeeds.
    transport.failAll = false
    transport.responsesByCommodore["c1"] = Data(#"{"objectives":[]}"#.utf8)
    await store.reloadAndWait(session: session, commodores: [commodore], rosterError: nil, isRosterRefreshing: false)
    XCTAssertEqual(store.state, .loaded([]))

    // Empty roster with rosterError reports failure instead of empty success.
    await store.reloadAndWait(session: session, commodores: [], rosterError: "명부 오류", isRosterRefreshing: false)
    XCTAssertEqual(store.state, .failed("명부 오류"))

    // Succeeded empty roster reports empty loaded with zero extra requests.
    let before = transport.requestCount
    await store.reloadAndWait(session: session, commodores: [], rosterError: nil, isRosterRefreshing: false)
    XCTAssertEqual(store.state, .loaded([]))
    XCTAssertEqual(transport.requestCount, before)
  }

  // MARK: - Helpers

  private static func makeCommodore(id: String, label: String, phase: String) -> CommodoreSummary {
    CommodoreSummary(
      commodoreId: id,
      alias: nil,
      label: label,
      theaters: [],
      active: phase == "turn",
      run: CommodoreRunStatus(phase: phase, step: nil, reason: nil, nextWakeAt: nil),
      last: nil
    )
  }

  private static func makeSession(
    grade: ConsoleAccessGrade,
    sessionKey: String,
    transport: any ConsoleTransportClient
  ) -> ConsoleSessionHandle {
    ConsoleSessionHandle(
      activeConsoleId: "console-1",
      accountKey: "acct-1",
      sessionKey: sessionKey,
      accessGrade: grade,
      endpoint: ConsoleEndpoint(
        origin: "https://127.0.0.1:44321",
        hostname: "127.0.0.1",
        port: 44321,
        label: "Test Console",
        fingerprint: String(repeating: "A", count: 64)
      ),
      client: transport,
      onUnauthorized: { _ in }
    )
  }
}

private actor ObjectivesGate {
  private var entered = false
  private var released = false
  private var enterWaiters: [CheckedContinuation<Void, Never>] = []
  private var releaseWaiters: [CheckedContinuation<Void, Never>] = []

  func enterAndWait() async {
    entered = true
    for waiter in enterWaiters { waiter.resume() }
    enterWaiters.removeAll()
    guard !released else { return }
    await withCheckedContinuation { continuation in
      releaseWaiters.append(continuation)
    }
  }

  func waitUntilEntered() async {
    guard !entered else { return }
    await withCheckedContinuation { continuation in
      enterWaiters.append(continuation)
    }
  }

  func release() {
    released = true
    for waiter in releaseWaiters { waiter.resume() }
    releaseWaiters.removeAll()
  }
}

private final class FakeObjectivesTransport: ConsoleTransportClient, @unchecked Sendable {
  private let lock = NSLock()
  var pairingSecret: String? = nil
  var responsesByCommodore: [String: Data] = [:]
  var failAll: Bool = false
  var delayNanoseconds: UInt64 = 0
  var gate: ObjectivesGate? = nil

  private var _requestCount: Int = 0
  private var _inFlight: Int = 0
  private var _maxObservedConcurrency: Int = 0
  private var _recordedLanguages: Set<String> = []

  var requestCount: Int { lock.withLock { _requestCount } }
  var maxObservedConcurrency: Int { lock.withLock { _maxObservedConcurrency } }
  var recordedLanguages: Set<String> { lock.withLock { _recordedLanguages } }

  func restorePairing(_ secret: String) throws { pairingSecret = secret }
  func join(target: AccessTarget, deviceName: String) async throws -> ConsoleAccessGrade? { .full }
  func resume(endpoint: ConsoleEndpoint, deviceName: String) async throws -> ConsoleAccessGrade? { .full }
  func fetchCommodores(endpoint: ConsoleEndpoint) async throws -> CommodoreListResponse {
    CommodoreListResponse(commodores: [], order: nil)
  }
  func fetchRoster(endpoint: ConsoleEndpoint) async throws -> [CommodoreSummary] { [] }
  func fetchAvatars(endpoint: ConsoleEndpoint) async throws -> [String: MongleLook] { [:] }
  func resetSession() {}

  func post(
    endpoint: ConsoleEndpoint,
    route: ConsoleRoute,
    body: Data,
    clientSendId: UUID?,
    request: RequestLifetime
  ) async throws -> ConsoleJSONResponse {
    XCTAssertEqual(route, .objectivesState)
    XCTAssertNil(clientSendId)

    let parsed = try JSONDecoder().decode(DecodedRequest.self, from: body)
    lock.withLock {
      _requestCount += 1
      _inFlight += 1
      if _inFlight > _maxObservedConcurrency {
        _maxObservedConcurrency = _inFlight
      }
      _recordedLanguages.insert(parsed.language)
    }
    defer {
      lock.withLock { _inFlight -= 1 }
    }

    if let gate {
      await gate.enterAndWait()
    }
    if delayNanoseconds > 0 {
      try await Task.sleep(nanoseconds: delayNanoseconds)
    }
    if !request.isValid || Task.isCancelled {
      throw CancellationError()
    }
    if failAll {
      throw ConsoleClientError.unreachable
    }
    let responseBody = responsesByCommodore[parsed.commodoreId] ?? Data(#"{"objectives":[]}"#.utf8)
    return ConsoleJSONResponse(status: 200, body: responseBody)
  }

  private struct DecodedRequest: Decodable {
    let commodoreId: String
    let language: String
  }
}

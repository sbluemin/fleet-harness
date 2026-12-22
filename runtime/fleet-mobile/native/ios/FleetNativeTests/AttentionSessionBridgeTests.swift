import Foundation
import XCTest
@testable import FleetNative

@MainActor
final class AttentionSessionBridgeTests: XCTestCase {
  func testHomeOpensApprovalPanelForSingleComputerRequestBeforeUsageSnapshot() async {
    let client = FakeBridgeTransportClient()
    let handle = Self.makeSessionHandle(client: client, accessGrade: .full)
    let bridge = ConsoleAttentionHubBridge(session: handle, now: { 1_000 })
    defer { bridge.detach() }
    let owner = CommodoreSummary(commodoreId: "cmd-1", alias: nil, label: "Owner", theaters: [], active: true,
      run: CommodoreRunStatus(phase: "idle", step: nil, reason: nil, nextWakeAt: nil), last: nil)
    let board = MobileHomeActiveObjective(id: "obj-1", commodoreId: owner.id, commodoreName: owner.displayName,
      title: "Deploy", tone: .awaiting, progress: nil, activityAt: 1, waitingParticipant: "obj-1")
    bridge.store.updateAttentionObjectives([board.id: owner.id])
    client.setResponse(for: .approvalsList, status: 200, json: [
      "requests": [[
        "id": "req-1", "type": "computer.use", "retention": "memory", "status": "pending", "expiresAt": 5_000,
        "payload": ["objectiveId": board.id, "tools": ["click"], "requestedBy": ["agent-1"]],
      ]],
    ])
    _ = await bridge.store.refreshApprovals()
    let projection = AttentionProjection(items: bridge.store.items, objectives: [board],
      commodores: [owner], now: 1_000, english: true)
    XCTAssertEqual(projection.rows.map(\.id), ["approval:req-1"])
    XCTAssertEqual(projection.selections.map(\.request.id), ["req-1"])
    let home = MobileHomeStateStore()
    home.openHomeAttention(rows: projection.rows) { _ in XCTFail("Expected direct approval panel") }
    XCTAssertTrue(home.isApprovalPanelOpen)
    XCTAssertFalse(home.isAttentionListOpen)
    XCTAssertEqual(home.activeTab, .home)
  }

  func testHumanEvidenceRemapsOptionsWithoutOverwritingDraftOrIgnoringConflicts() throws {
    func previous(id: String, selected: String) -> [String: Any] {
      ["id": id, "at": 1, "reason": "Previous release", "objectiveId": "obj",
       "questions": [["id": "old", "text": "Ship?", "multiSelect": false,
                      "options": [["id": "no", "label": "No"], ["id": "yes", "label": "Yes", "description": "Now"]]]],
       "settled": ["by": "human", "at": 2, "outcome": "answered",
                   "answers": [["questionId": "old", "selectedOptionIds": [selected], "text": ""]]]]
    }
    func question(citation: Any, extra: [[String: Any]] = [], description: String = "Now") throws -> AttentionQuestion {
      let current: [String: Any] = ["id": "new", "at": 3, "reason": "", "objectiveId": "obj",
        "questions": [["id": "fresh", "text": "Ship?", "multiSelect": false, "previousAskId": citation,
                       "options": [["id": "a", "label": "Yes", "description": description], ["id": "b", "label": "No"]]]]]
      let asks = [previous(id: "source", selected: "yes"), current] + extra
      let data = try JSONSerialization.data(withJSONObject: ["commodoreId": "owner", "state": ["asks": asks]])
      let requests = try AttentionWire.questions(data, ownerId: "owner")
      guard case let .ask(_, questions) = try XCTUnwrap(requests.first).payload else { throw AttentionWire.Invalid.invalidDecision }
      return try XCTUnwrap(questions.first)
    }
    let matched = try question(citation: "source")
    XCTAssertEqual(matched.evidence?.selected, ["a"])
    let draft = AttentionQuestionDraft()
    draft.fill([matched])
    XCTAssertEqual(draft.selected["fresh"], ["a"])
    draft.selected["fresh"] = []
    draft.fill([matched])
    XCTAssertEqual(draft.selected["fresh"], [])
    draft.selected.removeAll()
    draft.texts["fresh"] = "Wait for review"
    draft.fill([matched])
    XCTAssertNil(draft.selected["fresh"])
    XCTAssertEqual(draft.texts["fresh"], "Wait for review")
    XCTAssertNil(try question(citation: NSNull()).evidence)
    XCTAssertNil(try question(citation: "source", description: "Later").evidence)
    XCTAssertNil(try question(citation: "source", extra: [previous(id: "other", selected: "no")]).evidence)
  }

  // MARK: - 1. Single Hub Events, Late Objective Owners, Initial Roster Owners, approvalsReady & Reconnect

  func testHubBridgePreservesEarlyComputerAndDescriptionSyncsRosterOwnersAndReconcilesOnReconnect() async throws {
    let client = FakeBridgeTransportClient()
    let handle = Self.makeSessionHandle(client: client, accessGrade: .full)
    let clock = BridgeClock(1_000)
    let bridge = ConsoleAttentionHubBridge(session: handle, now: { clock.now })
    let store = bridge.store

    XCTAssertFalse(store.approvalsReady)

    // Injectable single-hub connect loop supporting reconnect across attempts (no real socket).
    var emitFrame: (@MainActor @Sendable (ConversationEvent) -> Void)?
    var connectedGate = AsyncBridgeGate()
    var disconnectGate = AsyncBridgeGate()
    var connectCount = 0

    let hub = CommodoreEventHub(
      session: handle,
      connect: { _, emit, _ in
        connectCount += 1
        emitFrame = emit
        connectedGate.open()
        await disconnectGate.wait()
      },
      retry: { _ in }
    )
    bridge.attach(to: hub)
    let releaseLease = hub.acquireForeground()
    defer { releaseLease() }
    await connectedGate.wait()

    // Initial .opened triggers /api/v1/approvals/list and marks approvalsReady == true.
    client.setResponse(for: .approvalsList, status: 200, json: ["requests": []])
    emitFrame?(.opened)
    await bridge.waitForPendingSync()
    XCTAssertTrue(store.approvalsReady)
    XCTAssertEqual(client.postedRoutes, [.approvalsList])

    // 1) approval:state + objective-use:state arrive BEFORE objectiveOwners and BEFORE description!
    //    They must be cached and re-decoded once owners & description arrive (zero loss).
    let approvalFrame = try JSONSerialization.data(withJSONObject: [
      "event": "approval:state",
      "data": [
        "requests": [
          [
            "id": "req-1",
            "type": "computer.use",
            "retention": "memory",
            "status": "pending",
            "expiresAt": 5_000,
            "payload": ["objectiveId": "obj-1", "tools": ["click"], "requestedBy": ["agent-1"]],
          ],
          [
            "id": "desc-1",
            "type": "commodore.description",
            "retention": "disk",
            "status": "pending",
            "payload": ["targetId": "cmd-1", "proposerId": "agent-1", "text": "after desc", "replaced": false],
          ],
        ],
      ],
    ])
    let useFrame = try JSONSerialization.data(withJSONObject: [
      "event": "objective-use:state",
      "data": [
        "requests": [[
          "id": "req-1",
          "capability": "computer",
          "objectiveId": "obj-1",
          "tools": ["click"],
          "requestedBy": ["agent-1"],
          "expiresAt": 5_000,
        ]],
      ],
    ])
    for event in try CommodoreEnvelope.decodeEvents(approvalFrame) { emitFrame?(event) }
    for event in try CommodoreEnvelope.decodeEvents(useFrame) { emitFrame?(event) }

    // Before objectiveOwners is known, req-1 cannot resolve owner yet; desc-1 has before == nil.
    XCTAssertNil(store.selection(kind: .computer, id: "req-1"))
    XCTAssertEqual(store.itemState(kind: .description, id: "desc-1")?.canSubmit, false)

    // Home supplies objective -> owner mapping via AttentionStore.updateAttentionObjectives(_:):
    // cached approval + usage snapshots immediately materialize req-1 as .ready!
    store.updateAttentionObjectives(["obj-1": "cmd-1"])
    let compSel = try XCTUnwrap(store.selection(kind: .computer, id: "req-1"))
    XCTAssertEqual(store.itemState(kind: .computer, id: "req-1")?.phase, .ready)

    func emitDescription(_ description: Any) throws {
      let frame = try JSONSerialization.data(withJSONObject: [
        "event": "commodore",
        "data": ["op": "state", "commodoreId": "cmd-1", "change": "description",
                 "state": ["description": description]],
      ])
      for event in try CommodoreEnvelope.decodeEvents(frame) { emitFrame?(event) }
    }

    // 2) Full roster sync fetches /api/v1/commodore/state for cmd-1:
    //    populates BOTH initial ask-1 AND description.text ("before desc") so desc-1 becomes submittable!
    client.setResponse(for: .commodoreState, status: 200, json: [
      "commodoreId": "cmd-1",
      "state": [
        "description": ["text": "before desc", "rev": 2, "updatedAt": 1_700_000_000_000],
        "asks": [[
          "id": "ask-1",
          "reason": "Need input",
          "questions": [[
            "id": "q1",
            "text": "Proceed?",
            "options": [["id": "yes", "label": "Yes"]],
            "multiSelect": false,
          ]],
        ]],
      ],
    ])
    bridge.syncRosterOwners(["cmd-1"])
    await bridge.waitForPendingSync()

    let askSel = try XCTUnwrap(store.selection(kind: .ask, id: "ask-1"))
    let descState = try XCTUnwrap(store.itemState(kind: .description, id: "desc-1"))
    XCTAssertTrue(descState.canSubmit)
    if case let .description(_, before, after, _) = descState.selection.request.payload {
      XCTAssertEqual(before, "before desc")
      XCTAssertEqual(after, "after desc")
    } else {
      XCTFail("Expected description payload")
    }

    // Clearing the text supplies a known blank, not a missing description.
    try emitDescription(["text": "", "rev": 3, "updatedAt": 1_700_000_001_000])
    let cleared = try XCTUnwrap(store.selection(kind: .description, id: "desc-1"))
    XCTAssertEqual(cleared.request.payload, .description(proposerId: "agent-1", before: "", after: "after desc", replaced: false))
    XCTAssertTrue(store.canSubmit(cleared, decision: .approve))
    XCTAssertTrue(store.canSubmit(cleared, decision: .reject))

    // An invalid update cannot keep a previously known description actionable.
    for invalid: Any in ["plain desc", ["rev": 1], ["text": 123]] {
      try emitDescription(invalid)
      XCTAssertEqual(store.itemState(kind: .description, id: "desc-1")?.canSubmit, false)
    }

    // 3) Submit computer decision -> POST /api/v1/approvals/answer, clientSendId == nil
    client.setResponse(for: .approvalsAnswer, status: 200, json: [
      "request": ["id": "req-1", "status": "approved"],
    ])
    let compRes = await store.submit(compSel, decision: .always)
    XCTAssertEqual(compRes, .accepted(.always))

    // 4) Submit ask answer -> POST /api/v1/commodore/ask/answer, clientSendId == nil
    client.setResponse(for: .commodoreAskAnswer, status: 200, json: [
      "commodoreId": "cmd-1",
      "ask": ["id": "ask-1", "settled": ["outcome": "answered"]],
    ])
    let askRes = await store.submit(
      askSel,
      decision: .answers([AttentionAnswer(questionId: "q1", selectedOptionIds: ["yes"], text: "")])
    )
    XCTAssertEqual(askRes, .accepted(.answered))
    XCTAssertTrue(client.clientSendIds.allSatisfy { $0 == nil })

    // 5) approval:notice records terminal outcome and reconciles
    let noticeFrame = try JSONSerialization.data(withJSONObject: [
      "event": "approval:notice",
      "data": [
        "id": "req-2",
        "type": "computer.use",
        "retention": "memory",
        "status": "withdrawn",
        "payload": ["objectiveId": "obj-1"],
      ],
    ])
    for event in try CommodoreEnvelope.decodeEvents(noticeFrame) { emitFrame?(event) }
    await bridge.waitForPendingSync()
    XCTAssertEqual(store.terminalOutcomes[AttentionItemKey(kind: .computer, id: "req-2")], .withdrawn)

    // 6) Simulate real hub reconnect (1st connect closes -> gap -> 2nd connect opens):
    //    approvalsReady resets during reconnect and both approvals + roster owner state reconcile.
    let beforeReconnectLists = client.postedRoutes.filter { $0 == .approvalsList }.count
    let beforeReconnectStates = client.postedRoutes.filter { $0 == .commodoreState }.count
    connectedGate = AsyncBridgeGate()
    let prevDisconnect = disconnectGate
    disconnectGate = AsyncBridgeGate()
    prevDisconnect.open()
    await connectedGate.wait()
    XCTAssertEqual(connectCount, 2)

    emitFrame?(.opened)
    await bridge.waitForPendingSync()
    XCTAssertTrue(store.approvalsReady)
    XCTAssertEqual(client.postedRoutes.filter { $0 == .approvalsList }.count, beforeReconnectLists + 1)
    XCTAssertEqual(client.postedRoutes.filter { $0 == .commodoreState }.count, beforeReconnectStates + 1)

    disconnectGate.open()
    bridge.detach()
  }

  // MARK: - 2. Monitoring Prohibition, 403 vs 401 & Session Replacement Isolation

  func testMonitoringMakesZeroCalls403PreservesSessionAnd401OrInvalidationDetachesOnlyItsGeneration() async throws {
    // Monitoring mode: 0 calls and 0 hub subscriptions even after roster sync & objective updates.
    let monClient = FakeBridgeTransportClient()
    let monHandle = Self.makeSessionHandle(client: monClient, accessGrade: .monitoring)
    let monBridge = ConsoleAttentionHubBridge(session: monHandle, now: { 1_000 })
    monBridge.attach(to: monHandle.conversationEvents)
    monBridge.syncRosterOwners(["cmd-1"])
    monBridge.store.updateAttentionObjectives(["obj-1": "cmd-1"])
    _ = await monBridge.store.refreshApprovals()
    _ = await monBridge.store.refreshOwnerQuestions(ownerId: "cmd-1")
    await monBridge.waitForPendingSync()
    XCTAssertEqual(monClient.postedRoutes.count, 0)

    // Full mode -> 403 downgrades access to .monitoring while keeping handle valid.
    let fullClient = FakeBridgeTransportClient()
    var unauthorizedCalls = 0
    let fullHandle = Self.makeSessionHandle(client: fullClient, accessGrade: .full) { _ in
      unauthorizedCalls += 1
    }
    let fullBridge = ConsoleAttentionHubBridge(session: fullHandle, now: { 1_000 })
    fullClient.setResponse(for: .approvalsList, status: 403, json: ["error": "forbidden"])
    _ = await fullBridge.store.refreshApprovals()
    XCTAssertTrue(fullHandle.isValid)
    XCTAssertEqual(fullBridge.store.access, .monitoring)
    XCTAssertEqual(unauthorizedCalls, 0)

    // 401 invalidates only that session and detaches its bridge/store.
    let unauthClient = FakeBridgeTransportClient()
    var unauthEnded: [Bool] = []
    let unauthHandle = Self.makeSessionHandle(client: unauthClient, accessGrade: .full) { ended in
      unauthEnded.append(ended)
    }
    let unauthBridge = ConsoleAttentionHubBridge(session: unauthHandle, now: { 1_000 })
    unauthClient.nextError = ConsoleClientError.unauthorized
    _ = await unauthBridge.store.refreshApprovals()
    XCTAssertFalse(unauthHandle.isValid)
    XCTAssertEqual(unauthEnded, [false])
    XCTAssertFalse(unauthBridge.store.isSessionValid)
    XCTAssertFalse(unauthBridge.store.approvalsReady)
  }

  // MARK: - 3. Epoch-Gated Raw Cache Commit, Usage Discard & Strict 2xx Validation

  func testStaleFetchDoesNotPoisonRawCacheAuthoritativeListDropsOldUsageAndAbnormal2xxIsUncertain() async throws {
    let client = FakeBridgeTransportClient()
    let handle = Self.makeSessionHandle(client: client, accessGrade: .full)
    let bridge = ConsoleAttentionHubBridge(session: handle, now: { 1_000 })
    let store = bridge.store
    store.updateAttentionObjectives(["obj-1": "cmd-1"])

    // A) Start a slow refreshApprovals returning stale req-stale; meanwhile a newer approvalSnapshot
    //    lands with empty []. The stale fetch is rejected by epoch and MUST NOT poison lastApprovalRawData.
    let approvalGate = AsyncBridgeGate()
    let approvalEntered = AsyncBridgeGate()
    client.setGate(for: .approvalsList, entered: approvalEntered, release: approvalGate)
    client.setResponse(for: .approvalsList, status: 200, json: [
      "requests": [[
        "id": "req-stale",
        "type": "computer.use",
        "retention": "memory",
        "status": "pending",
        "expiresAt": 5_000,
        "payload": ["objectiveId": "obj-1", "tools": ["click"], "requestedBy": ["agent-1"]],
      ]],
    ])

    let staleApprovalFetch = Task { await store.refreshApprovals() }
    await approvalEntered.wait()

    // Newer authoritative snapshot arrives before stale fetch returns.
    store.receive(.approvalSnapshot(scope: bridge.scope, requests: []))
    approvalGate.open()
    let staleApprovalApplied = await staleApprovalFetch.value
    XCTAssertFalse(staleApprovalApplied)

    // Metadata update triggers reapplyCachedSnapshots() -> req-stale MUST NOT resurrect!
    store.updateAttentionObjectives(["obj-1": "cmd-1", "obj-2": "cmd-2"])
    XCTAssertNil(store.selection(kind: .computer, id: "req-stale"))

    // B) Start a slow refreshOwnerQuestions returning stale description "old-desc"; meanwhile a newer
    //    description "new-desc" lands. Stale fetch is rejected and MUST NOT overwrite descriptions["cmd-1"].
    bridge.updateDescription("new-desc", for: "cmd-1")
    let stateGate = AsyncBridgeGate()
    let stateEntered = AsyncBridgeGate()
    client.setGate(for: .commodoreState, entered: stateEntered, release: stateGate)
    client.setResponse(for: .commodoreState, status: 200, json: [
      "commodoreId": "cmd-1",
      "state": ["description": ["text": "old-desc", "rev": 1, "updatedAt": 1_700_000_000_000], "asks": []],
    ])
    let staleStateFetch = Task { await store.refreshOwnerQuestions(ownerId: "cmd-1") }
    await stateEntered.wait()
    store.receive(.ownerQuestions(scope: bridge.scope, ownerId: "cmd-1", requests: []))
    stateGate.open()
    let staleStateApplied = await staleStateFetch.value
    XCTAssertFalse(staleStateApplied)

    // Apply a description approval and verify its `before` is still "new-desc" (never "old-desc").
    client.clearGate(for: .approvalsList)
    client.setResponse(for: .approvalsList, status: 200, json: [
      "requests": [[
        "id": "desc-1",
        "type": "commodore.description",
        "retention": "disk",
        "status": "pending",
        "payload": ["targetId": "cmd-1", "proposerId": "agent-1", "text": "proposed", "replaced": false],
      ]],
    ])
    // Also seed a stale usage raw cache before authoritative refreshApprovals wins.
    var hubEmit: (@MainActor @Sendable (ConversationEvent) -> Void)?
    let hubConnected = AsyncBridgeGate()
    let hubDisconnect = AsyncBridgeGate()
    let hub = CommodoreEventHub(
      session: handle,
      connect: { _, emit, _ in
        hubEmit = emit
        hubConnected.open()
        await hubDisconnect.wait()
      },
      retry: { _ in }
    )
    bridge.attach(to: hub)
    let releaseLease = hub.acquireForeground()
    defer { hubDisconnect.open(); releaseLease() }
    await hubConnected.wait()
    hubEmit?(.opened)
    await bridge.waitForPendingSync()

    let staleUseFrame = try JSONSerialization.data(withJSONObject: [
      "event": "objective-use:state",
      "data": [
        "requests": [[
          "id": "req-old-use",
          "capability": "computer",
          "objectiveId": "obj-1",
          "tools": ["click"],
          "requestedBy": ["agent-1"],
          "expiresAt": 5_000,
        ]],
      ],
    ])
    for event in try CommodoreEnvelope.decodeEvents(staleUseFrame) { hubEmit?(event) }

    // Conflict triggers authoritative refreshApprovals -> must discard stale lastUsageRawData!
    await bridge.waitForPendingSync()
    store.updateAttentionObjectives(["obj-1": "cmd-1", "obj-3": "cmd-3"])
    XCTAssertNil(store.selection(kind: .computer, id: "req-old-use"))

    let descSel = try XCTUnwrap(store.selection(kind: .description, id: "desc-1"))
    if case let .description(_, before, _, _) = descSel.request.payload {
      XCTAssertEqual(before, "new-desc")
    } else {
      XCTFail("Expected description payload")
    }

    // C) Abnormal 200 responses must NEVER be assumed successful (.uncertain instead of .accepted).
    client.setResponse(for: .approvalsAnswer, status: 200, json: ["ok": true])
    let badApproval200 = await store.submit(descSel, decision: .approve)
    XCTAssertEqual(badApproval200, .uncertain(reason: "invalid_approval_response"))
    await store.waitForReconciliations()

    let ask = AttentionRequest(
      id: "ask-1",
      ownerId: "cmd-1",
      payload: .ask(
        reason: "Confirm",
        questions: [AttentionQuestion(
          id: "q1",
          header: nil,
          text: "Proceed?",
          options: [AttentionQuestion.Option(id: "yes", label: "Yes", description: nil)],
          multiSelect: false
        )]
      )
    )
    store.receive(.ownerQuestions(scope: bridge.scope, ownerId: "cmd-1", requests: [ask]))
    let askSel = try XCTUnwrap(store.selection(kind: .ask, id: "ask-1"))
    client.clearGate(for: .commodoreState)
    client.setResponse(for: .commodoreAskAnswer, status: 200, json: ["commodoreId": "cmd-1", "ask": ["id": "ask-1"]])
    let badAsk200 = await store.submit(
      askSel,
      decision: .answers([AttentionAnswer(questionId: "q1", selectedOptionIds: ["yes"], text: "")])
    )
    XCTAssertEqual(badAsk200, .uncertain(reason: "invalid_ask_response"))
    await store.waitForReconciliations()
  }

  // MARK: - Helpers

  private static func makeSessionHandle(
    client: any ConsoleTransportClient,
    accessGrade: ConsoleAccessGrade,
    sessionKey: String = "sess-1",
    onUnauthorized: @escaping @MainActor (Bool) -> Void = { _ in }
  ) -> ConsoleSessionHandle {
    let endpoint = ConsoleEndpoint(
      origin: "https://127.0.0.1:44321",
      hostname: "127.0.0.1",
      port: 44321,
      label: "Synthetic",
      fingerprint: String(repeating: "A", count: 64)
    )
    return ConsoleSessionHandle(
      activeConsoleId: "console-1",
      accountKey: "acct-1",
      sessionKey: sessionKey,
      accessGrade: accessGrade,
      endpoint: endpoint,
      client: client,
      onUnauthorized: onUnauthorized
    )
  }
}

private final class BridgeClock: @unchecked Sendable {
  private let lock = NSLock()
  private var value: Int64
  init(_ initial: Int64) { value = initial }
  var now: Int64 { lock.withLock { value } }
}

private final class AsyncBridgeGate: @unchecked Sendable {
  private let lock = NSLock()
  private var opened = false
  private var continuations: [CheckedContinuation<Void, Never>] = []

  func wait() async {
    let isOpen = lock.withLock { opened }
    if isOpen { return }
    await withCheckedContinuation { cont in
      let immediate = lock.withLock { () -> Bool in
        if opened { return true }
        continuations.append(cont)
        return false
      }
      if immediate { cont.resume() }
    }
  }

  func open() {
    let list: [CheckedContinuation<Void, Never>] = lock.withLock {
      opened = true
      let copy = continuations
      continuations.removeAll()
      return copy
    }
    list.forEach { $0.resume() }
  }
}

private final class FakeBridgeTransportClient: ConsoleTransportClient, @unchecked Sendable {
  private let lock = NSLock()
  private var responses: [ConsoleRoute: ConsoleJSONResponse] = [:]
  private var gates: [ConsoleRoute: (entered: AsyncBridgeGate, release: AsyncBridgeGate)] = [:]
  private var _postedRoutes: [ConsoleRoute] = []
  private var _clientSendIds: [UUID?] = []
  private var _nextError: Error?

  var pairingSecret: String? { nil }
  var postedRoutes: [ConsoleRoute] { lock.withLock { _postedRoutes } }
  var clientSendIds: [UUID?] { lock.withLock { _clientSendIds } }
  var nextError: Error? {
    get { lock.withLock { _nextError } }
    set { lock.withLock { _nextError = newValue } }
  }

  func setResponse(for route: ConsoleRoute, status: Int, json: [String: Any]) {
    let data = (try? JSONSerialization.data(withJSONObject: json)) ?? Data("{}".utf8)
    lock.withLock { responses[route] = ConsoleJSONResponse(status: status, body: data) }
  }

  func setGate(for route: ConsoleRoute, entered: AsyncBridgeGate, release: AsyncBridgeGate) {
    lock.withLock { gates[route] = (entered, release) }
  }

  func clearGate(for route: ConsoleRoute) {
    _ = lock.withLock { gates.removeValue(forKey: route) }
  }

  func restorePairing(_ secret: String) throws {}
  func join(target: AccessTarget, deviceName: String) async throws -> ConsoleAccessGrade? { nil }
  func resume(endpoint: ConsoleEndpoint, deviceName: String) async throws -> ConsoleAccessGrade? { nil }
  func fetchCommodores(endpoint: ConsoleEndpoint) async throws -> CommodoreListResponse {
    CommodoreListResponse(commodores: [], order: [])
  }
  func fetchRoster(endpoint: ConsoleEndpoint) async throws -> [CommodoreSummary] { [] }
  func fetchAvatars(endpoint: ConsoleEndpoint) async throws -> [String: MongleLook] { [:] }

  func post(
    endpoint: ConsoleEndpoint,
    route: ConsoleRoute,
    body: Data,
    clientSendId: UUID?,
    request: RequestLifetime
  ) async throws -> ConsoleJSONResponse {
    let gate = lock.withLock { () -> (entered: AsyncBridgeGate, release: AsyncBridgeGate)? in
      _postedRoutes.append(route)
      _clientSendIds.append(clientSendId)
      return gates[route]
    }
    if let gate {
      gate.entered.open()
      await gate.release.wait()
    }
    let (err, response) = lock.withLock { () -> (Error?, ConsoleJSONResponse) in
      let e = _nextError
      _nextError = nil
      return (e, responses[route] ?? ConsoleJSONResponse(status: 200, body: Data("{}".utf8)))
    }
    if let err { throw err }
    return response
  }

  func resetSession() {}
}

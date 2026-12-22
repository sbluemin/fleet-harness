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

  func testOperatorMatchingIsStrictByActorAndObjectiveAndSeparatesUnmatchedOperators() {
    let names = RemoteControlNames(commodores: [owner], boards: [
      .init(id: "obj-1", commodoreId: "cmd-1", title: "Release", roles: [
        "actor-A": "Builder",
        "actor-B": "Verifier",
      ]),
      .init(id: "obj-2", commodoreId: "cmd-1", title: "Docs", roles: [
        "actor-A": "Writer",
      ]),
    ])
    let opA = ComputerUse.Operator(id: "op-A", objectiveId: "obj-1", commodoreId: "cmd-1", actor: "actor-A", apps: [])
    let opB = ComputerUse.Operator(id: "op-B", objectiveId: "obj-1", commodoreId: "cmd-1", actor: "actor-B", apps: [])
    let use = ComputerUse(objectiveIds: ["obj-1"], commodoreIds: [], actor: nil, operators: [opA, opB])

    let targetA = ScreenShareTarget(id: "win-A", objectiveId: "obj-1", commodoreId: "cmd-1", actor: "actor-A")
    let targetOtherActor = ScreenShareTarget(id: "win-C", objectiveId: "obj-1", commodoreId: "cmd-1", actor: "actor-C")
    let targetOtherObjective = ScreenShareTarget(id: "win-O2", objectiveId: "obj-2", commodoreId: "cmd-1", actor: "actor-A")

    // Same objective, two operators (actor-A, actor-B): targetA pairs only with op-A; mismatched actor/objective never pairs.
    XCTAssertEqual(names.matchingOperator(for: targetA, in: use)?.id, "op-A")
    XCTAssertEqual(names.matchingOperator(for: targetA, in: use)?.name, "Builder · Release")
    XCTAssertNil(names.matchingOperator(for: targetOtherActor, in: use))
    XCTAssertNil(names.matchingOperator(for: targetOtherObjective, in: use))

    // Even when only one operator exists, mismatched actor or objective must not fall back to it.
    let singleUse = ComputerUse(objectiveIds: ["obj-1"], commodoreIds: [], actor: nil, operators: [opA])
    XCTAssertNil(names.matchingOperator(for: targetOtherActor, in: singleUse))
    XCTAssertNil(names.matchingOperator(for: targetOtherObjective, in: singleUse))

    // Unmatched op-B is returned separately so RemoteControlDock can render it with its own name and stop button.
    let unmatched = names.unmatchedOperators(for: [targetA], in: use, commodoreId: "cmd-1")
    XCTAssertEqual(unmatched.map(\.id), ["op-B"])
    XCTAssertEqual(unmatched.map(\.name), ["Verifier · Release"])
  }

  func testNewRemoteActionWireHeadersPartialMergeAndURLRedaction() throws {
    let endpoint = ConsoleEndpoint(origin: "https://console.test:44321", hostname: "console.test", port: 44321,
                                   label: "Test", fingerprint: "")
    // GET /api/v1/objective-use sends X-Fleet-Presence: 1/ios on full sessions only, never on monitoring.
    XCTAssertTrue(PinnedHTTPClient.remoteControlReadIncludesPresence(route: .computerUse, accessGrade: .full))
    XCTAssertFalse(PinnedHTTPClient.remoteControlReadIncludesPresence(route: .computerUse, accessGrade: .monitoring))
    XCTAssertFalse(PinnedHTTPClient.remoteControlReadIncludesPresence(route: .browser, accessGrade: .full))
    let objectiveUseFullWire = String(decoding: PinnedHTTPClient.encodeRequest(
      endpoint: endpoint, method: "GET", path: RemoteControlReadRoute.computerUse.rawValue, includeOrigin: true,
      body: nil, contentType: "application/json", accept: "application/json",
      cookieStore: FleetCookieStore(), clientSendId: nil,
      includePresence: PinnedHTTPClient.remoteControlReadIncludesPresence(route: .computerUse, accessGrade: .full)
    ), as: UTF8.self)
    XCTAssertTrue(objectiveUseFullWire.contains("\r\nOrigin: https://console.test:44321\r\n"))
    XCTAssertTrue(objectiveUseFullWire.contains("\r\nX-Fleet-Presence: 1/ios\r\n"))
    let objectiveUseMonitoringWire = String(decoding: PinnedHTTPClient.encodeRequest(
      endpoint: endpoint, method: "GET", path: RemoteControlReadRoute.computerUse.rawValue, includeOrigin: true,
      body: nil, contentType: "application/json", accept: "application/json",
      cookieStore: FleetCookieStore(), clientSendId: nil,
      includePresence: PinnedHTTPClient.remoteControlReadIncludesPresence(route: .computerUse, accessGrade: .monitoring)
    ), as: UTF8.self)
    XCTAssertFalse(objectiveUseMonitoringWire.contains("X-Fleet-Presence"))

    let stopBody = try PinnedHTTPClient.stopOperatorBody(id: "op-1")
    let stopWire = String(decoding: PinnedHTTPClient.encodeRequest(
      endpoint: endpoint, method: "POST", path: "/api/v1/computer-use/stop-operator", includeOrigin: true,
      body: stopBody, contentType: "application/json", accept: "application/json",
      cookieStore: FleetCookieStore(), clientSendId: nil, includePresence: true
    ), as: UTF8.self)
    XCTAssertTrue(stopWire.contains("\r\nOrigin: https://console.test:44321\r\n"))
    XCTAssertTrue(stopWire.contains("\r\nX-Fleet-Presence: 1/ios\r\n"))
    XCTAssertTrue(stopWire.hasSuffix("\r\n\r\n{\"id\":\"op-1\"}"))

    let previewPath = try XCTUnwrap(PinnedHTTPClient.browserPreviewPath(
      spaceId: "commodore:cmd-1", participantId: "member 1", tabId: "tab/1"
    ))
    XCTAssertEqual(previewPath, "/api/v1/browser/objectives/commodore%3Acmd-1/preview-frame?participantId=member%201&tabId=tab%2F1")
    XCTAssertFalse(previewPath.contains("/viewer/"))
    let previewWire = String(decoding: PinnedHTTPClient.encodeRequest(
      endpoint: endpoint, method: "GET", path: previewPath, includeOrigin: true,
      body: nil, contentType: "application/json", accept: "image/jpeg",
      cookieStore: FleetCookieStore(), clientSendId: nil, includePresence: true
    ), as: UTF8.self)
    XCTAssertTrue(previewWire.contains("\r\nOrigin: https://console.test:44321\r\n"))
    XCTAssertTrue(previewWire.contains("\r\nX-Fleet-Presence: 1/ios\r\n"))

    let extendBody = try PinnedHTTPClient.browserHandoffExtendBody(spaceId: "commodore:cmd-1")
    let extendWire = String(decoding: PinnedHTTPClient.encodeRequest(
      endpoint: endpoint, method: "POST", path: "/api/v1/browser/objectives/global/control", includeOrigin: true,
      body: extendBody, contentType: "application/json", accept: "application/json",
      cookieStore: FleetCookieStore(), clientSendId: nil, includePresence: true
    ), as: UTF8.self)
    XCTAssertTrue(extendWire.contains("\r\nOrigin: https://console.test:44321\r\n"))
    XCTAssertTrue(extendWire.contains("\r\nX-Fleet-Presence: 1/ios\r\n"))
    XCTAssertTrue(extendWire.hasSuffix("\r\n\r\n{\"action\":\"extend\",\"extendMs\":120000,\"spaceId\":\"commodore:cmd-1\"}"))

    // Partial merge safety: missing computerOperators still parses browserPreviews, and url is never kept.
    let previewOnlyBytes = try JSONSerialization.data(withJSONObject: [
      "computer": [],
      "browserPreviews": [[
        "ownerId": "cmd-1",
        "participantId": "cmd-1",
        "actorLabel": "550e8400-e29b-41d4-a716-446655440000",
        "spaceId": "commodore:cmd-1",
        "tabId": "tab-1",
        "title": "   ",
        "url": "https://secret.example/private?token=xyz",
        "action": "navigate",
      ]],
    ] as [String: Any])
    let previewOnly = try XCTUnwrap(RemoteControlWire.objectiveUse(previewOnlyBytes))
    XCTAssertNil(previewOnly.computerUse.operators)
    XCTAssertEqual(previewOnly.browserPreviews.count, 1)
    let preview = try XCTUnwrap(previewOnly.browserPreviews.first)
    XCTAssertNil(preview.title)
    XCTAssertFalse(String(reflecting: preview).contains("secret.example"))
    let names = RemoteControlNames(commodores: [owner], boards: [])
    XCTAssertEqual(names.browserPreviewActor(for: preview), "Harbor")

    // Missing browserPreviews still parses computerOperators; empty computerOperators [] vs absent nil stays distinct.
    let operatorsOnlyBytes = try JSONSerialization.data(withJSONObject: [
      "computerCommodores": ["cmd-1"],
      "computerOperators": [["id": "op-1", "commodoreId": "cmd-1", "actor": "cmd-1", "apps": ["Safari"]]],
    ] as [String: Any])
    let operatorsOnly = try XCTUnwrap(RemoteControlWire.objectiveUse(operatorsOnlyBytes))
    XCTAssertEqual(operatorsOnly.computerUse.operators?.map(\.id), ["op-1"])
    XCTAssertTrue(operatorsOnly.browserPreviews.isEmpty)

    let emptyOperatorsBytes = try JSONSerialization.data(withJSONObject: [
      "computer": [],
      "computerCommodores": [],
      "computerOperators": [],
    ] as [String: Any])
    let emptyOperators = try XCTUnwrap(RemoteControlWire.objectiveUse(emptyOperatorsBytes))
    XCTAssertEqual(emptyOperators.computerUse.operators, [])
    XCTAssertFalse(emptyOperators.computerUse.isActive)
    XCTAssertTrue(names.operators(of: emptyOperators.computerUse).isEmpty)

    let omittedOperatorsBytes = try JSONSerialization.data(withJSONObject: [
      "computerCommodores": ["cmd-1"],
    ] as [String: Any])
    let omittedOperators = try XCTUnwrap(RemoteControlWire.objectiveUse(omittedOperatorsBytes))
    XCTAssertNil(omittedOperators.computerUse.operators)
    XCTAssertTrue(omittedOperators.computerUse.isActive)
    XCTAssertTrue(names.operators(of: omittedOperators.computerUse).isEmpty)
    XCTAssertEqual(names.users(of: omittedOperators.computerUse), ["Harbor"])

    // Wire response parsing for 404 codes & 403.
    let opNotFound = HTTPResponseData(statusCode: 404, headers: [], body: Data("{\"error\":\"operator_not_found\"}".utf8))
    XCTAssertEqual(PinnedHTTPClient.stopOperatorResult(from: opNotFound), .notFound)
    let previewNotCurrent = HTTPResponseData(statusCode: 404, headers: [], body: Data("{\"error\":\"browser_preview_not_current\"}".utf8))
    XCTAssertEqual(try PinnedHTTPClient.browserPreviewFrame(from: previewNotCurrent), .notCurrent)
  }

  func testMonitoringReadsOnlyWhoUsesTheComputerAndNeverSendsControlOrPreviewRequests() async throws {
    let transport = FakeRemoteControl(accessGrade: .monitoring)
    transport.bodies[.computerUse] = [
      "computer": [],
      "computerActor": NSNull(),
      "computerCommodores": ["cmd-1"],
      "computerOperators": [["id": "op-1", "commodoreId": "cmd-1", "actor": "cmd-1"]],
      "browserPreviews": [[
        "ownerId": "cmd-1", "participantId": "cmd-1", "actorLabel": "Harbor",
        "spaceId": "commodore:cmd-1", "tabId": "tab-1", "title": "Docs", "action": "navigate",
      ]],
    ]
    let store = RemoteControlStore(transport: transport)
    await store.refreshForMonitoring()
    XCTAssertEqual(store.computerUse.commodoreIds, ["cmd-1"])
    XCTAssertTrue(store.browserPreviews.isEmpty)
    XCTAssertFalse(store.canControl)

    store.receive(.opened)
    store.receive(try screen(["window-1"]))
    store.receive(try event("browser:state", [
      "browserId": "global",
      "spaces": [[
        "id": "commodore:cmd-1", "label": "Harbor", "control": "user",
        "attention": ["reason": "Sign in", "expiresAt": 40_000],
      ]],
    ]))
    let watchScreen = Task { await store.watch("window-1") }
    let watchBrowser = Task {
      await store.watchBrowserPreview(.init(spaceId: "commodore:cmd-1", participantId: "cmd-1", tabId: "tab-1"))
    }
    await store.stopComputerOperator("op-1")
    store.extendBrowserHandoff(spaceId: "commodore:cmd-1")
    try await Task.sleep(for: .milliseconds(50))
    watchScreen.cancel()
    watchBrowser.cancel()
    await watchScreen.value
    await watchBrowser.value

    XCTAssertEqual(Set(transport.reads), [.computerUse])
    XCTAssertTrue(transport.frames.isEmpty)
    XCTAssertTrue(transport.stopCalls.isEmpty)
    XCTAssertTrue(transport.browserFrameCalls.isEmpty)
    XCTAssertTrue(transport.extendCalls.isEmpty)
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

  func testIndividualStopLocksInFlightRequeriesOn404WithGenerationGuardAndHandles403Safely() async throws {
    let secondOwner = CommodoreSummary(commodoreId: "cmd-2", alias: nil, label: "Beacon", theaters: [], active: true,
      run: CommodoreRunStatus(phase: "idle", step: nil, reason: nil, nextWakeAt: nil), last: nil)
    let names = RemoteControlNames(commodores: [owner, secondOwner], boards: [])
    let transport = FakeRemoteControl()
    let store = RemoteControlStore(transport: transport)

    // Two concurrent operators: stopping only op-1 leaves op-2 untouched and reflected by objective-use:state.
    store.receive(try event("objective-use:state", [
      "computerCommodores": ["cmd-1", "cmd-2"],
      "computerOperators": [
        ["id": "op-1", "commodoreId": "cmd-1", "actor": "cmd-1"],
        ["id": "op-2", "commodoreId": "cmd-2", "actor": "cmd-2"],
      ],
    ]))
    XCTAssertEqual(names.operators(of: store.computerUse).compactMap(\.name), ["Harbor", "Beacon"])
    let stopFirstOfTwo = Task { await store.stopComputerOperator("op-1") }
    await settle { transport.stopWaiting == 1 }
    XCTAssertTrue(store.isStoppingOperator("op-1"))
    XCTAssertFalse(store.isStoppingOperator("op-2"))
    await store.stopComputerOperator("op-1")
    XCTAssertEqual(transport.stopCalls, ["op-1"])
    transport.answerStop(.stopped)
    await stopFirstOfTwo.value
    store.receive(try event("objective-use:state", [
      "computerCommodores": ["cmd-2"],
      "computerOperators": [["id": "op-2", "commodoreId": "cmd-2", "actor": "cmd-2"]],
    ]))
    XCTAssertFalse(store.isStoppingOperator("op-1"))
    XCTAssertEqual(store.computerUse.operators?.map(\.id), ["op-2"])
    XCTAssertEqual(names.operators(of: store.computerUse).compactMap(\.name), ["Beacon"])

    // 404 operator_not_found triggers GET /api/v1/objective-use (not global stop) to reconcile stale list.
    transport.bodies[.computerUse] = ["computerCommodores": [], "computerOperators": []]
    let notFoundStop = Task { await store.stopComputerOperator("op-2") }
    await settle { transport.stopWaiting == 1 }
    transport.answerStop(.notFound)
    await notFoundStop.value
    XCTAssertFalse(store.isStoppingOperator("op-2"))
    XCTAssertEqual(transport.reads, [.computerUse])
    XCTAssertEqual(store.computerUse.operators, [])
    XCTAssertFalse(store.computerUse.isActive)

    // Generation guard: a newer WS objective-use:state outranks a slow 404 re-fetch.
    store.receive(try event("objective-use:state", [
      "computerCommodores": ["cmd-1"],
      "computerOperators": [["id": "op-3", "commodoreId": "cmd-1", "actor": "cmd-1"]],
    ]))
    transport.holdReads = true
    transport.bodies[.computerUse] = ["computerCommodores": [], "computerOperators": []]
    let guardedStop = Task { await store.stopComputerOperator("op-3") }
    await settle { transport.stopWaiting == 1 }
    transport.answerStop(.notFound)
    await settle { transport.reads.count == 2 }
    store.receive(try event("objective-use:state", [
      "computerCommodores": ["cmd-2"],
      "computerOperators": [["id": "op-4", "commodoreId": "cmd-2", "actor": "cmd-2"]],
    ]))
    transport.holdReads = false
    await guardedStop.value
    XCTAssertEqual(store.computerUse.operators?.map(\.id), ["op-4"])

    // 403 / 5xx / network errors unlock AND surface a visible stop failure message until retry, removal, or clear.
    let forbiddenStop = Task { await store.stopComputerOperator("op-4") }
    await settle { transport.stopWaiting == 1 }
    transport.answerStop(.forbidden)
    await forbiddenStop.value
    XCTAssertFalse(store.isStoppingOperator("op-4"))
    XCTAssertTrue(store.hasStopFailure(for: "op-4"))

    // Retrying clears the prior failure while in flight, and 500 sets failure again.
    let serverErrorStop = Task { await store.stopComputerOperator("op-4") }
    await settle { transport.stopWaiting == 1 }
    XCTAssertFalse(store.hasStopFailure(for: "op-4"))
    transport.answerStop(.failed(status: 500))
    await serverErrorStop.value
    XCTAssertTrue(store.hasStopFailure(for: "op-4"))

    // Network error also surfaces failure, and removing the operator in objective-use:state clears it.
    let networkErrorStop = Task { await store.stopComputerOperator("op-4") }
    await settle { transport.stopWaiting == 1 }
    transport.answerStopError(ConsoleClientError.unreachable)
    await networkErrorStop.value
    XCTAssertTrue(store.hasStopFailure(for: "op-4"))
    store.receive(try event("objective-use:state", ["computerCommodores": [], "computerOperators": []]))
    XCTAssertFalse(store.hasStopFailure(for: "op-4"))
  }

  func testBrowserPreviewPollsSequentiallyBacksOffAndDismissesOn404UntilStateChanges() async throws {
    let transport = FakeRemoteControl()
    var recordedSleeps: [Duration] = []
    let store = RemoteControlStore(transport: transport, sleep: { duration in
      await MainActor.run { recordedSleeps.append(duration) }
      try await Task.sleep(for: .milliseconds(2))
    })

    store.receive(try event("objective-use:state", [
      "browserPreviews": [
        [
          "ownerId": "cmd-1", "participantId": "p1", "actorLabel": "Harbor",
          "spaceId": "commodore:cmd-1", "tabId": "tab-1", "title": "Docs", "action": "navigate",
        ],
        [
          "ownerId": "cmd-2", "participantId": "p2", "actorLabel": "Other",
          "spaceId": "commodore:cmd-2", "tabId": "tab-9", "title": "Other", "action": "act",
        ],
      ],
    ]))
    XCTAssertEqual(store.browserPreviews(for: "cmd-1").map(\.tabId), ["tab-1"])
    let key = BrowserPreview.Key(spaceId: "commodore:cmd-1", participantId: "p1", tabId: "tab-1")
    let picture = store.browserPicture(for: key)

    // Card and viewer share a single sequential poller (never overlapping).
    let card = Task { await store.watchBrowserPreview(key) }
    await settle { transport.browserFrameWaiting == 1 }
    let viewer = Task { await store.watchBrowserPreview(key) }
    XCTAssertEqual(transport.browserFrameWaiting, 1)

    // 200 -> 450ms interval, decodes image in memory.
    transport.answerBrowserFrame(.success(.frame(jpeg: FakeRemoteControl.jpeg)))
    await settle { picture.image != nil && transport.browserFrameWaiting == 1 }
    XCTAssertEqual(recordedSleeps.last, .milliseconds(450))

    // Transient errors -> 1500ms, 2000ms, 2500ms, 3000ms, 3000ms.
    for expectedMs in [1500, 2000, 2500, 3000, 3000] {
      transport.answerBrowserFrame(.failure(ConsoleClientError.httpStatus(502)))
      await settle { transport.browserFrameWaiting == 1 }
      XCTAssertTrue(picture.hasError)
      XCTAssertEqual(recordedSleeps.last, .milliseconds(expectedMs))
    }

    // 404 browser_preview_not_current -> immediately removes card, drops image, stops polling.
    transport.answerBrowserFrame(.success(.notCurrent))
    await settle { store.browserPreviews(for: "cmd-1").isEmpty }
    XCTAssertNil(picture.image)
    let countAfter404 = transport.browserFrameCalls.count

    // Unchanged state does not resurrect or re-poll the 404'd entry.
    store.receive(try event("objective-use:state", [
      "browserPreviews": [[
        "ownerId": "cmd-1", "participantId": "p1", "actorLabel": "Harbor",
        "spaceId": "commodore:cmd-1", "tabId": "tab-1", "title": "Docs", "action": "navigate",
      ]],
    ]))
    try await Task.sleep(for: .milliseconds(30))
    XCTAssertTrue(store.browserPreviews(for: "cmd-1").isEmpty)
    XCTAssertEqual(transport.browserFrameCalls.count, countAfter404)

    // Same (spaceId, participantId, tabId) key with a changed field (action/title/etc.) immediately re-appears and polls!
    store.receive(try event("objective-use:state", [
      "browserPreviews": [[
        "ownerId": "cmd-1", "participantId": "p1", "actorLabel": "Harbor",
        "spaceId": "commodore:cmd-1", "tabId": "tab-1", "title": "Docs", "action": "act",
      ]],
    ]))
    XCTAssertEqual(store.browserPreviews(for: "cmd-1").map(\.tabId), ["tab-1"])
    XCTAssertEqual(store.browserPreviews(for: "cmd-1").first?.action, "act")
    await settle { transport.browserFrameWaiting == 1 && transport.browserFrameCalls.count == countAfter404 + 1 }
    transport.answerBrowserFrame(.success(.frame(jpeg: FakeRemoteControl.jpeg)))
    await settle { picture.image != nil }

    card.cancel()
    viewer.cancel()
    await card.value
    await viewer.value
  }

  func testBrowserHandoffExtendRequiresStreamConfirmationAndFailsVisiblyOtherwise() async throws {
    let transport = FakeRemoteControl()
    let store = RemoteControlStore(
      transport: transport,
      now: { Date(timeIntervalSince1970: 10) },
      extendConfirmationTimeout: .milliseconds(40)
    )
    func handoffEvent(expiresAt: Int64?) throws -> ConversationEvent {
      var attention: [String: Any] = ["reason": "Sign in"]
      if let expiresAt { attention["expiresAt"] = expiresAt }
      return try event("browser:state", [
        "browserId": "global",
        "spaces": [["id": "commodore:cmd-1", "label": "Harbor", "control": "user", "attention": attention]],
      ])
    }

    store.receive(try handoffEvent(expiresAt: 40_000))
    store.extendBrowserHandoff(spaceId: "commodore:cmd-1")
    XCTAssertEqual(store.handoffExtendState(for: "commodore:cmd-1"), .pending(previousExpiresAt: 40_000))
    // Duplicate tap while pending is ignored.
    store.extendBrowserHandoff(spaceId: "commodore:cmd-1")
    await settle { transport.extendWaiting == 1 }
    XCTAssertEqual(transport.extendCalls.count, 1)
    XCTAssertEqual(transport.extendCalls.first?.extendMs, 120_000)

    // HTTP 200 alone does NOT confirm success!
    transport.answerExtend(.accepted)
    try await Task.sleep(for: .milliseconds(10))
    XCTAssertEqual(store.handoffExtendState(for: "commodore:cmd-1"), .pending(previousExpiresAt: 40_000))

    // WS browser:state with increased expiresAt confirms success and unlocks.
    store.receive(try handoffEvent(expiresAt: 160_000))
    XCTAssertEqual(store.handoffExtendState(for: "commodore:cmd-1"), .idle)

    // HTTP 200 without subsequent expiresAt increase -> transitions to visible .failed after timeout.
    store.extendBrowserHandoff(spaceId: "commodore:cmd-1")
    await settle { transport.extendWaiting == 1 }
    transport.answerExtend(.accepted)
    await settle { store.handoffExtendState(for: "commodore:cmd-1") == .failed }

    // HTTP 403 -> transitions directly to .failed.
    store.extendBrowserHandoff(spaceId: "commodore:cmd-1")
    await settle { transport.extendWaiting == 1 }
    transport.answerExtend(.forbidden)
    await settle { store.handoffExtendState(for: "commodore:cmd-1") == .failed }

    // Handoff disappearing while pending -> transitions to .failed (not silently reset to .idle).
    store.extendBrowserHandoff(spaceId: "commodore:cmd-1")
    await settle { transport.extendWaiting == 1 }
    transport.answerExtend(.accepted)
    try await Task.sleep(for: .milliseconds(5))
    store.receive(try event("browser:state", ["browserId": "global", "spaces": []]))
    XCTAssertEqual(store.handoffExtendState(for: "commodore:cmd-1"), .failed)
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

  private(set) var stopCalls: [String] = []
  private var pendingStops: [CheckedContinuation<StopOperatorResult, Error>] = []
  var stopWaiting: Int { pendingStops.count }

  private(set) var browserFrameCalls: [BrowserPreview.Key] = []
  private var pendingBrowserFrames: [CheckedContinuation<BrowserPreviewFrameResult, Error>] = []
  var browserFrameWaiting: Int { pendingBrowserFrames.count }

  private(set) var extendCalls: [(spaceId: String, extendMs: Int)] = []
  private var pendingExtends: [CheckedContinuation<BrowserHandoffExtendResult, Error>] = []
  var extendWaiting: Int { pendingExtends.count }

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

  func stopComputerOperator(id: String) async throws -> StopOperatorResult {
    stopCalls.append(id)
    return try await withCheckedThrowingContinuation { pendingStops.append($0) }
  }

  func browserPreviewFrame(spaceId: String, participantId: String, tabId: String) async throws -> BrowserPreviewFrameResult {
    browserFrameCalls.append(BrowserPreview.Key(spaceId: spaceId, participantId: participantId, tabId: tabId))
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { pendingBrowserFrames.append($0) }
    } onCancel: {
      Task { @MainActor in
        self.pendingBrowserFrames.popLast()?.resume(throwing: CancellationError())
      }
    }
  }

  func extendBrowserHandoff(spaceId: String, extendMs: Int) async throws -> BrowserHandoffExtendResult {
    extendCalls.append((spaceId: spaceId, extendMs: extendMs))
    return try await withCheckedThrowingContinuation { pendingExtends.append($0) }
  }

  func answer(_ result: ScreenShareFrameResult) { pending.removeFirst().resume(returning: result) }
  func answerStop(_ result: StopOperatorResult) { pendingStops.removeFirst().resume(returning: result) }
  func answerStopError(_ error: Error) { pendingStops.removeFirst().resume(throwing: error) }
  func answerBrowserFrame(_ result: Result<BrowserPreviewFrameResult, Error>) {
    pendingBrowserFrames.removeFirst().resume(with: result)
  }
  func answerExtend(_ result: BrowserHandoffExtendResult) { pendingExtends.removeFirst().resume(returning: result) }
}

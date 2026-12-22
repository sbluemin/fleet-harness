import Combine
import CoreImage
import Foundation
import UIKit
import XCTest
@testable import FleetNative

@MainActor
final class ConnectionTests: XCTestCase {
  // MARK: - 1. Persistence Boundary, AccountKey vs SessionKey, Origin+Port+Pin Reuse

  func testPairStoresOnlyPairingSecretPreservesAccountKeyAcrossRestartAndReplacesOnRepair() async throws {
    let store = FakeCredentialStore()
    let factory = FakeTransportFactory()
    factory.nextJoinGrade = .full
    factory.nextPairingSecret = "pair_secret_account_1"
    factory.commodoresByOrigin["https://192.168.1.10:44321"] = [Self.makeCommodore(id: "c1", label: "Alpha")]

    let vm1 = ConsoleSessionViewModel(store: store, transportFactory: factory, strings: ConnectionStrings(isKorean: true))
    let link1 = try Self.makeJoinLink(
      endpoint: "https://192.168.1.10:44321",
      token: "OneTimeTokenNeverStored1234",
      fingerprint: String(repeating: "A", count: 64),
      label: "Main Console"
    )
    await vm1.connect(withRawLink: link1)

    XCTAssertTrue(vm1.isConnected)
    XCTAssertEqual(vm1.consoles.count, 1)
    let consoleId = try XCTUnwrap(vm1.activeConsoleId)
    let accountKey1 = try XCTUnwrap(vm1.accountKey)
    let sessionKey1 = try XCTUnwrap(vm1.sessionKey)
    XCTAssertEqual(vm1.accessGrade, .full)
    XCTAssertEqual(vm1.commodores.map(\.commodoreId), ["c1"])

    let active = try XCTUnwrap(vm1.session)
    vm1.openConsoleManager()
    vm1.selectConsole(consoleId)
    XCTAssertFalse(vm1.isConsoleManagerPresented)
    XCTAssertTrue(vm1.session === active && active.isValid)
    XCTAssertEqual(vm1.commodores.map(\.commodoreId), ["c1"])
    XCTAssertEqual(factory.resumeCallCount, 0)

    // Verify stored JSON never contains the one-time token or any session cookie.
    let encoded = try JSONEncoder().encode(store.records)
    let encodedText = String(decoding: encoded, as: UTF8.self)
    XCTAssertFalse(encodedText.contains("OneTimeTokenNeverStored1234"))
    XCTAssertTrue(encodedText.contains("pair_secret_account_1"))
    XCTAssertEqual(store.records.first?.fingerprint, String(repeating: "A", count: 64))

    // Simulate app restart: accountKey stays stable, sessionKey rotates.
    factory.nextResumeGrade = .full
    let vm2 = ConsoleSessionViewModel(store: store, transportFactory: factory, strings: ConnectionStrings(isKorean: true))
    await vm2.restoreOnLaunch()
    XCTAssertTrue(vm2.isConnected)
    XCTAssertEqual(vm2.activeConsoleId, consoleId)
    XCTAssertEqual(vm2.accountKey, accountKey1)
    XCTAssertNotNil(vm2.sessionKey)
    XCTAssertNotEqual(vm2.sessionKey, sessionKey1)

    // Re-pair same origin+port+pin with a different account: reuses console id, replaces accountKey & sessionKey.
    factory.nextPairingSecret = "pair_secret_account_2"
    let link2 = try Self.makeJoinLink(
      endpoint: "https://192.168.1.10:44321",
      token: "SecondOneTimeToken56789012",
      fingerprint: String(repeating: "A", count: 64),
      label: "Main Console"
    )
    let sessionKeyBeforeRepair = vm2.sessionKey
    let old = try XCTUnwrap(vm2.session)
    let gate = AsyncGate()
    factory.lastClient?.postGate = gate
    let late = Task { try await old.post(.transcript, body: Data("{}".utf8)) }
    await fulfillment(of: [gate.entered], timeout: 2)
    await vm2.connect(withRawLink: link2)
    XCTAssertFalse(old.isValid)
    let cancelled = expectation(description: "late observer cancelled immediately")
    let remove = old.onInvalidate { cancelled.fulfill() }
    remove()
    await fulfillment(of: [cancelled], timeout: 1)
    gate.open()
    do { _ = try await late.value; XCTFail("obsolete request succeeded") } catch is CancellationError {}
    XCTAssertTrue(vm2.session?.isValid == true)
    XCTAssertEqual(vm2.consoles.count, 1)
    XCTAssertEqual(vm2.activeConsoleId, consoleId)
    XCTAssertNotEqual(vm2.accountKey, accountKey1)
    XCTAssertNotEqual(vm2.sessionKey, sessionKeyBeforeRepair)
    // Self-replacement should have presented the previous pairing secret on join.
    XCTAssertEqual(factory.lastClient?.restoredPairingSecret, "pair_secret_account_1")

    // Different pin on same origin+port must NOT reuse existing record or pairing secret.
    factory.nextPairingSecret = "pair_secret_new_pin"
    let differentPinLink = try Self.makeJoinLink(
      endpoint: "https://192.168.1.10:44321",
      token: "ThirdOneTimeToken99999999",
      fingerprint: String(repeating: "B", count: 64),
      label: "Reinstalled Console"
    )
    await vm2.connect(withRawLink: differentPinLink)
    XCTAssertEqual(vm2.consoles.count, 2)
    XCTAssertNotEqual(vm2.activeConsoleId, consoleId)
    XCTAssertNil(factory.lastClient?.restoredPairingSecret)
  }

  // MARK: - 2. Disconnect / Closed Console Never Auto-Attaches on Restart

  func testDisconnectClosesLocallyAndRestartDoesNotAttachClosedOrUnpaired() async throws {
    let store = FakeCredentialStore()
    let factory = FakeTransportFactory()
    factory.nextJoinGrade = .full
    factory.nextPairingSecret = "pair_secret_1"
    factory.commodoresByOrigin["https://192.168.1.10:44321"] = [Self.makeCommodore(id: "c1", label: "Alpha")]

    let vm = ConsoleSessionViewModel(store: store, transportFactory: factory, strings: ConnectionStrings(isKorean: true))
    let link = try Self.makeJoinLink(
      endpoint: "https://192.168.1.10:44321",
      token: "DisconnectToken1234567890",
      fingerprint: String(repeating: "C", count: 64),
      label: "Office"
    )
    await vm.connect(withRawLink: link)
    let id = try XCTUnwrap(vm.activeConsoleId)

    vm.disconnect()
    XCTAssertNil(vm.rosterValidation)
    XCTAssertFalse(vm.isConnected)
    XCTAssertNil(vm.activeConsoleId)
    XCTAssertNil(vm.sessionKey)
    XCTAssertNil(vm.accountKey)
    XCTAssertTrue(vm.commodores.isEmpty)
    XCTAssertTrue(vm.avatarBook.isEmpty)
    XCTAssertEqual(vm.consoles.first?.state, .closed)
    XCTAssertNil(store.lastActiveConsoleId)

    // Restart with closed console marked as last active (defensive test): zero network calls.
    store.lastActiveConsoleId = id
    let clientsBefore = factory.createdClients.count
    let relaunched = ConsoleSessionViewModel(store: store, transportFactory: factory, strings: ConnectionStrings(isKorean: true))
    await relaunched.restoreOnLaunch()
    XCTAssertFalse(relaunched.isConnected)
    XCTAssertEqual(factory.createdClients.count, clientsBefore)

    // Manual reopen transitions .closed -> .ready only after 2xx resume.
    factory.nextResumeError = .unreachable
    await relaunched.reopenConsole(id)
    XCTAssertFalse(relaunched.isConnected)
    XCTAssertEqual(relaunched.consoles.first?.state, .closed)

    factory.nextResumeError = nil
    factory.nextResumeGrade = .full
    await relaunched.reopenConsole(id)
    XCTAssertTrue(relaunched.isConnected)
    XCTAssertEqual(relaunched.consoles.first?.state, .ready)
  }

  // MARK: - 3. Synchronous Switch Atomically Clears & Drops Stale/Delayed Responses

  func testSelectConsoleClearsAtomicallyAndDropsStaleDelayedResponses() async throws {
    let store = FakeCredentialStore()
    let recordA = StoredConsoleRecord(
      id: "console-a",
      accountKey: "acct-a",
      origin: "https://10.0.0.1:44321",
      hostname: "10.0.0.1",
      port: 44321,
      fingerprint: String(repeating: "1", count: 64),
      label: "Console A",
      pairingSecret: "secret-a",
      state: .ready,
      lastAccessGrade: .full
    )
    let recordB = StoredConsoleRecord(
      id: "console-b",
      accountKey: "acct-b",
      origin: "https://10.0.0.2:44321",
      hostname: "10.0.0.2",
      port: 44321,
      fingerprint: String(repeating: "2", count: 64),
      label: "Console B",
      pairingSecret: "secret-b",
      state: .ready,
      lastAccessGrade: .full
    )
    store.records = [recordA, recordB]

    let factory = FakeTransportFactory()
    factory.commodoresByOrigin[recordA.origin] = [Self.makeCommodore(id: "a1", label: "From A")]
    factory.commodoresByOrigin[recordB.origin] = [Self.makeCommodore(id: "b1", label: "From B")]

    let vm = ConsoleSessionViewModel(store: store, transportFactory: factory, strings: ConnectionStrings(isKorean: true))

    // Gate A's fetch so it stays in-flight while we switch to B.
    let gateA = AsyncGate()
    factory.fetchGateByOrigin[recordA.origin] = gateA

    let slow = Task { await vm.reopenConsole("console-a") }
    await fulfillment(of: [gateA.entered], timeout: 2)
    XCTAssertNil(vm.rosterValidation) // The first list has not committed a Live session.
    let receivedB = expectation(description: "B roster committed")
    let changes = vm.objectWillChange.sink {
      Task { @MainActor in
        if vm.commodores.first?.commodoreId == "b1" { receivedB.fulfill() }
      }
    }
    receivedB.assertForOverFulfill = false

    // Switch synchronously to B before A completes.
    vm.selectConsole("console-b")
    // Synchronously cleared immediately on switch.
    XCTAssertEqual(vm.activeConsoleId, "console-b")
    XCTAssertNil(vm.connectedEndpoint)
    XCTAssertNil(vm.sessionKey)
    XCTAssertNil(vm.accountKey)
    XCTAssertTrue(vm.commodores.isEmpty)
    XCTAssertTrue(vm.avatarBook.isEmpty)

    // Wait for B to connect.
    await fulfillment(of: [receivedB], timeout: 2)
    changes.cancel()
    XCTAssertTrue(vm.isConnected)
    XCTAssertEqual(vm.activeConsoleId, "console-b")
    XCTAssertEqual(vm.accountKey, "acct-b")
    XCTAssertEqual(vm.commodores.map(\.commodoreId), ["b1"])
    let sessionKeyB = vm.sessionKey
    let handoffs = try XCTUnwrap(vm.session?.conversationEvents.handoffs)
    let frame = PhoneObjectiveHandoffFrame.apply(PhoneObjectiveHandoff(
      handoffId: "one", target: ObjectiveTargetKey(commodoreId: "b1", objectiveId: "o1"),
      commodoreName: "From B", objectiveTitle: "Test", sentAt: 42
    ))
    handoffs.receive(frame)
    XCTAssertNotNil(handoffs.banner)

    // Now release A's delayed response — it must be ignored completely.
    gateA.open()
    await slow.value
    XCTAssertEqual(vm.activeConsoleId, "console-b")
    XCTAssertEqual(vm.accountKey, "acct-b")
    XCTAssertEqual(vm.sessionKey, sessionKeyB)
    XCTAssertEqual(vm.commodores.map(\.commodoreId), ["b1"])

    factory.fetchGateByOrigin[recordA.origin] = nil
    await vm.reopenConsole("console-a")
    XCTAssertNil(handoffs.banner)
    let current = try XCTUnwrap(vm.session?.conversationEvents.handoffs)
    XCTAssertNil(current.banner)
    current.receive(frame)
    XCTAssertNotNil(current.banner)
    vm.disconnect()
    XCTAssertNil(current.banner)
  }

  // MARK: - 4. 401 Handling: sessionEnded -> closed vs unauthorized -> 1x retry -> unpaired

  func test401SessionEndedClosesWithoutRetryAndUnauthorizedRetriesOnceThenUnpairs() async throws {
    let store = FakeCredentialStore()
    let record = StoredConsoleRecord(
      id: "console-1",
      accountKey: "acct-1",
      origin: "https://10.0.0.10:44321",
      hostname: "10.0.0.10",
      port: 44321,
      fingerprint: String(repeating: "3", count: 64),
      label: "Lab",
      pairingSecret: "secret-lab",
      state: .ready,
      lastAccessGrade: .full
    )
    store.records = [record]
    store.lastActiveConsoleId = record.id

    let factory = FakeTransportFactory()
    factory.commodoresByOrigin[record.origin] = [Self.makeCommodore(id: "c1", label: "Lab Cmd")]

    let vm = ConsoleSessionViewModel(store: store, transportFactory: factory, strings: ConnectionStrings(isKorean: true))
    await vm.restoreOnLaunch()
    XCTAssertTrue(vm.isConnected)
    let initialSessionKey = try XCTUnwrap(vm.sessionKey)

    // Case A: plain 401 (.unauthorized) retries resume once and succeeds with a new sessionKey.
    factory.nextFetchError = .unauthorized
    factory.nextResumeGrade = .full
    await vm.refresh()
    XCTAssertTrue(vm.isConnected)
    XCTAssertEqual(vm.consoles.first?.state, .ready)
    XCTAssertNotEqual(vm.sessionKey, initialSessionKey)

    // Case B: .sessionEnded closes immediately without retrying resume.
    let resumeCountBefore = factory.resumeCallCount
    factory.nextFetchError = .sessionEnded
    await vm.refresh()
    XCTAssertFalse(vm.isConnected)
    XCTAssertEqual(vm.consoles.first?.state, .closed)
    XCTAssertEqual(factory.resumeCallCount, resumeCountBefore)

    // Reopen manually, then simulate plain 401 followed by 401 on resume -> .unpaired + secret cleared.
    factory.nextFetchError = nil
    await vm.reopenConsole(record.id)
    XCTAssertTrue(vm.isConnected)

    factory.nextFetchError = .unauthorized
    factory.nextResumeError = .unauthorized
    await vm.refresh()
    XCTAssertFalse(vm.isConnected)
    XCTAssertEqual(vm.consoles.first?.state, .unpaired)
    XCTAssertNil(store.records.first?.pairingSecret)
  }

  // MARK: - 5. Monitoring Mode Uses GET Roster & Blocks Writes

  func testMonitoringAccessUsesFetchRosterAndMarksReadOnly() async throws {
    let store = FakeCredentialStore()
    let factory = FakeTransportFactory()
    factory.nextJoinGrade = .monitoring
    factory.nextPairingSecret = "pair_monitor"
    factory.rosterByOrigin["https://10.0.0.20:44321"] = [Self.makeCommodore(id: "m1", label: "WatchOnly")]

    let vm = ConsoleSessionViewModel(store: store, transportFactory: factory, strings: ConnectionStrings(isKorean: true))
    let link = try Self.makeJoinLink(
      endpoint: "https://10.0.0.20:44321",
      token: "MonitorToken123456789012",
      fingerprint: String(repeating: "4", count: 64),
      label: "Monitor Console"
    )
    await vm.connect(withRawLink: link)

    XCTAssertTrue(vm.isConnected)
    XCTAssertEqual(vm.accessGrade, .monitoring)
    XCTAssertTrue(vm.isMonitoringReadOnly)
    XCTAssertFalse(vm.canWrite)
    XCTAssertEqual(vm.commodores.map(\.commodoreId), ["m1"])
    XCTAssertEqual(factory.lastClient?.fetchRosterCallCount, 1)
    XCTAssertEqual(factory.lastClient?.fetchCommodoresCallCount, 0)
    let handle = try XCTUnwrap(vm.session)
    do {
      _ = try await handle.post(.message, body: Data("{}".utf8), clientSendId: UUID())
      XCTFail("Monitoring must not send a message")
    } catch ConsoleClientError.monitoringAccessDenied {}
  }

  // MARK: - 6. Persistence Failure Rolls Back Cleanly

  func testKeychainPersistenceFailureRollsBackPairingSafely() async throws {
    let store = FakeCredentialStore()
    store.failNextSave = true
    let factory = FakeTransportFactory()
    factory.nextJoinGrade = .full
    factory.nextPairingSecret = "pair_should_not_commit"

    let vm = ConsoleSessionViewModel(store: store, transportFactory: factory, strings: ConnectionStrings(isKorean: true))
    let link = try Self.makeJoinLink(
      endpoint: "https://10.0.0.30:44321",
      token: "PersistFailToken12345678",
      fingerprint: String(repeating: "5", count: 64),
      label: "FailSave"
    )
    await vm.connect(withRawLink: link)

    XCTAssertFalse(vm.isConnected)
    XCTAssertTrue(vm.consoles.isEmpty)
    XCTAssertNotNil(vm.connectError)
    XCTAssertTrue(factory.lastClient?.didResetSession == true)
  }

  // MARK: - 7. Console Management: Rename & Forget

  func testRenameSanitizesAndForgetClearsLocalRecord() async throws {
    let store = FakeCredentialStore()
    let factory = FakeTransportFactory()
    factory.nextJoinGrade = .full
    factory.nextPairingSecret = "pair_manage"
    factory.commodoresByOrigin["https://10.0.0.40:44321"] = []

    let vm = ConsoleSessionViewModel(store: store, transportFactory: factory, strings: ConnectionStrings(isKorean: true))
    let link = try Self.makeJoinLink(
      endpoint: "https://10.0.0.40:44321",
      token: "ManageToken1234567890123",
      fingerprint: String(repeating: "6", count: 64),
      label: "Original"
    )
    await vm.connect(withRawLink: link)
    let id = try XCTUnwrap(vm.activeConsoleId)

    vm.renameConsole(id, to: "  My\u{200B}   Studio  ")
    XCTAssertEqual(vm.consoles.first?.label, "My Studio")
    XCTAssertEqual(vm.connectedEndpoint?.label, "My Studio")

    // Forget persistence failure must NOT falsely remove the console from memory.
    store.failNextSave = true
    vm.forgetConsole(id)
    XCTAssertFalse(vm.isConnected)
    XCTAssertEqual(vm.consoles.count, 1)
    XCTAssertNotNil(vm.connectError)

    // Succeeding forget removes both store and memory record.
    vm.forgetConsole(id)
    XCTAssertFalse(vm.isConnected)
    XCTAssertTrue(vm.consoles.isEmpty)
    XCTAssertTrue(store.records.isEmpty)
  }

  // MARK: - 7b. Nil Access Grade Fails Closed, Store Load Failure Guard, & Pairing Survives List Failure

  func testNilAccessGradeFailsClosedAndUnreadableStoreIsNeverOverwritten() async throws {
    let store = FakeCredentialStore()
    let factory = FakeTransportFactory()
    factory.nextJoinGrade = nil
    factory.nextPairingSecret = "pair_nil_grade"

    let vm = ConsoleSessionViewModel(store: store, transportFactory: factory, strings: ConnectionStrings(isKorean: true))
    let link = try Self.makeJoinLink(
      endpoint: "https://10.0.0.50:44321",
      token: "NilGradeToken12345678901",
      fingerprint: String(repeating: "9", count: 64),
      label: "NilGrade"
    )
    vm.linkInput = link
    await vm.connect()
    // Link input is consumed immediately even on failure; nil grade must never become .full.
    XCTAssertTrue(vm.linkInput.isEmpty)
    XCTAssertFalse(vm.isConnected)
    XCTAssertTrue(vm.consoles.isEmpty)
    XCTAssertNotNil(vm.connectError)

    // Saved pairing stays in memory & store even if initial commodore list fetch fails.
    factory.nextJoinGrade = .full
    factory.nextFetchError = .unreachable
    await vm.connect(withRawLink: link)
    XCTAssertFalse(vm.isConnected)
    XCTAssertEqual(vm.consoles.count, 1)
    XCTAssertEqual(store.records.count, 1)

    // Store that fails to load must NEVER be overwritten with empty/partial records on connect.
    let brokenStore = FakeCredentialStore()
    brokenStore.records = store.records
    brokenStore.failLoad = true
    let brokenVM = ConsoleSessionViewModel(store: brokenStore, transportFactory: factory, strings: ConnectionStrings(isKorean: true))
    XCTAssertTrue(brokenVM.consoles.isEmpty)
    let clientsBefore = factory.createdClients.count
    brokenVM.linkInput = link
    await brokenVM.connect()
    XCTAssertTrue(brokenVM.linkInput.isEmpty)
    XCTAssertEqual(factory.createdClients.count, clientsBefore)
    XCTAssertEqual(brokenStore.saveCallCount, 0)
    XCTAssertEqual(brokenStore.records.count, 1)
  }

  func testMonitoringAccessDeniedReauthenticatesWithoutKeepingFullSession() async throws {
    let store = FakeCredentialStore()
    let record = StoredConsoleRecord(
      id: "console-downgrade",
      accountKey: "acct-dg",
      origin: "https://10.0.0.60:44321",
      hostname: "10.0.0.60",
      port: 44321,
      fingerprint: String(repeating: "D", count: 64),
      label: "Downgraded",
      pairingSecret: "secret-dg",
      state: .ready,
      lastAccessGrade: .full
    )
    store.records = [record]
    store.lastActiveConsoleId = record.id

    let factory = FakeTransportFactory()
    factory.commodoresByOrigin[record.origin] = [Self.makeCommodore(id: "c1", label: "Full")]
    factory.rosterByOrigin[record.origin] = [Self.makeCommodore(id: "m1", label: "Monitoring")]

    let vm = ConsoleSessionViewModel(store: store, transportFactory: factory, strings: ConnectionStrings(isKorean: true))
    await vm.restoreOnLaunch()
    XCTAssertEqual(vm.accessGrade, .full)
    let fullSessionKey = vm.sessionKey

    factory.nextFetchError = .monitoringAccessDenied
    factory.nextResumeGrade = .monitoring
    await vm.refresh()

    XCTAssertTrue(vm.isConnected)
    XCTAssertEqual(vm.accessGrade, .monitoring)
    XCTAssertTrue(vm.isMonitoringReadOnly)
    XCTAssertFalse(vm.canWrite)
    XCTAssertNotEqual(vm.sessionKey, fullSessionKey)
    XCTAssertEqual(vm.commodores.map(\.commodoreId), ["m1"])
  }

  // MARK: - 8. QR Scan Gate & Local Photo QR Decoder

  func testQRScanGateRejectsInvalidAndDeliversValidLinkOnce() throws {
    let gate = QRScanGate(invalidThrottleSeconds: 0.5)
    let t0 = Date()
    XCTAssertEqual(gate.evaluate("https://example.com", now: t0), .invalidCode)
    // Duplicate invalid within throttle window is ignored.
    XCTAssertEqual(gate.evaluate("https://example.com", now: t0.addingTimeInterval(0.1)), .ignored)

    let validLink = try Self.makeJoinLink(
      endpoint: "https://192.168.1.99:44321",
      token: "QRValidToken123456789012",
      fingerprint: String(repeating: "7", count: 64),
      label: "QR Console"
    )
    XCTAssertEqual(gate.evaluate(validLink, now: t0.addingTimeInterval(1.0)), .accepted(validLink))
    // Duplicate valid scan after acceptance is suppressed.
    XCTAssertEqual(gate.evaluate(validLink, now: t0.addingTimeInterval(2.0)), .ignored)
  }

  func testQRImageDecoderEnforcesSizeCapAndDecodesGeneratedQR() throws {
    // Reject oversized payload without allocating an image.
    let oversized = Data(count: QRImageDecoder.maxImageBytes + 1)
    XCTAssertEqual(QRImageDecoder.extractQRPayloads(from: oversized), .failure(.imageTooLarge))

    // Reject corrupt data.
    XCTAssertEqual(QRImageDecoder.extractQRPayloads(from: Data("not-an-image".utf8)), .failure(.unreadableImage))

    // Generate a real QR PNG in memory and verify local Vision decoding.
    let validLink = try Self.makeJoinLink(
      endpoint: "https://192.168.1.88:44321",
      token: "PhotoQRToken123456789012",
      fingerprint: String(repeating: "8", count: 64),
      label: "Photo QR"
    )
    let qrPNG = try XCTUnwrap(Self.makeQRPNG(from: validLink))
    let decoded = QRImageDecoder.extractQRPayloads(from: qrPNG)
    switch decoded {
    case .success(let payloads):
      XCTAssertTrue(payloads.contains(validLink))
    case .failure(let error):
      XCTFail("Expected QR decode success, got \(error)")
    }
  }

  // MARK: - Test Helpers

  private static func makeJoinLink(
    endpoint: String,
    token: String,
    fingerprint: String,
    label: String
  ) throws -> String {
    let payload: [String: Any] = [
      "v": 1,
      "endpoint": endpoint,
      "token": token,
      "fingerprint": fingerprint,
      "label": label,
    ]
    let data = try JSONSerialization.data(withJSONObject: payload)
    let code = data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    return "fleet://join?code=\(code)"
  }

  private static func makeCommodore(
    id: String,
    label: String,
    lastText: String? = nil,
    lastAt: Double = 1_000
  ) -> CommodoreSummary {
    CommodoreSummary(
      commodoreId: id,
      alias: nil,
      label: label,
      theaters: [],
      active: true,
      run: CommodoreRunStatus(phase: "idle", step: nil, reason: nil, nextWakeAt: nil),
      last: lastText.map { CommodoreLastMessage(at: lastAt, text: $0, from: "commodore") }
    )
  }

  // MARK: - Home roster invalidation

  private func rosterSession(grade: ConsoleAccessGrade = .full) async throws
    -> (ConsoleSessionViewModel, FakeTransportFactory, ConsoleSessionHandle) {
    let origin = "https://127.0.0.1:44321"
    let factory = FakeTransportFactory()
    factory.nextJoinGrade = grade
    factory.commodoresByOrigin[origin] = [
      Self.makeCommodore(id: "a", label: "모바일", lastText: "삭제할 문장", lastAt: 500),
      Self.makeCommodore(id: "b", label: "플랫폼", lastText: "다른 대화", lastAt: 400),
    ]
    factory.rosterByOrigin[origin] = [Self.makeCommodore(id: "a", label: "모바일")]
    let vm = ConsoleSessionViewModel(store: FakeCredentialStore(), transportFactory: factory)
    let link = try Self.makeJoinLink(endpoint: origin, token: String(repeating: "A", count: 24),
                                    fingerprint: String(repeating: "B", count: 64), label: "Test")
    await vm.connect(withRawLink: link)
    return (vm, factory, try XCTUnwrap(vm.session))
  }

  func testLeaseValidationDistinguishesLoginAndRepeatedIdenticalOrEmptyResults() async throws {
    let (vm, factory, session) = try await rosterSession()
    var previous = try XCTUnwrap(vm.rosterValidation)
    XCTAssertEqual(previous, RosterValidation(epoch: 0, phase: .verified))
    for rows in [vm.commodores, [], []] {
      factory.fetchCommodoresHandler = { _, _ in rows }
      session.reportRosterEvent(.gap)
      let gap = try XCTUnwrap(vm.rosterValidation)
      XCTAssertEqual(gap.phase, .gap)
      XCTAssertGreaterThan(gap.epoch, previous.epoch)
      XCTAssertTrue(vm.commodores.allSatisfy { $0.last == nil })
      let calls = factory.lastClient?.fetchCommodoresCallCount
      await vm.refresh()
      XCTAssertEqual(factory.lastClient?.fetchCommodoresCallCount, calls)
      session.reportRosterEvent(.ready)
      let verifying = try XCTUnwrap(vm.rosterValidation)
      XCTAssertEqual(verifying.phase, .verifying)
      XCTAssertGreaterThan(verifying.epoch, gap.epoch)
      XCTAssertTrue(vm.commodores.allSatisfy { $0.last == nil })
      await vm.refresh() // join the read queued by READY
      let verified = try XCTUnwrap(vm.rosterValidation)
      XCTAssertEqual(verified, RosterValidation(epoch: verifying.epoch, phase: .verified))
      XCTAssertGreaterThan(verified.epoch, previous.epoch) // even if a scene skipped both intermediate updates
      XCTAssertEqual(vm.commodores, rows)
      previous = verified
    }
  }

  /// The sidebar order is shared with every other window: a failed save must leave it as it was, and a flat
  /// reorder must not drop rows (TaskForces) this client has not loaded.
  func testSidebarSaveShowsAtOnceRollsBackOnFailureAndIsClosedToMonitoring() async throws {
    let (vm, factory, _) = try await rosterSession()
    let saved = CommodoreSidebarState(order: ["a", "room", "b"], layout: CommodoreSidebarLayout())
    factory.sidebar = saved
    await vm.refresh()
    XCTAssertEqual(vm.sidebar, saved)

    let move = saved.moveCommand(rowId: "b", sectionId: nil, targetId: "a", after: false, visible: ["a", "b"])
    XCTAssertEqual(move, .order(["b", "a", "room"]))
    factory.postHandler = { _, _ in ConsoleJSONResponse(status: 500, body: Data("{}".utf8)) }
    let failing = try XCTUnwrap(vm.updateSidebar(move))
    XCTAssertEqual(vm.commodores.map(\.id), ["b", "a"])
    XCTAssertNil(vm.updateSidebar(move), "a second save must wait for the first")
    let failed = await failing.value
    XCTAssertNil(failed)
    XCTAssertEqual(vm.sidebar, saved)
    XCTAssertEqual(vm.commodores.map(\.id), ["a", "b"])
    XCTAssertEqual(vm.sidebarError, .order)

    factory.postHandler = { route, body in
      XCTAssertEqual(route, .commodoreSidebar)
      let sent = try JSONSerialization.jsonObject(with: body) as? [String: Any]
      XCTAssertEqual(sent?["rowId"] as? String, "a")
      return ConsoleJSONResponse(status: 200, body: Data(#"""
      {"commodores":[],"order":["a","room","b"],"createdSectionId":"s1",
       "sidebarLayout":{"sections":[{"id":"s1","name":"Work","collapsed":false}],"membership":{"a":"s1"},"unsectionedCollapsed":false}}
      """#.utf8))
    }
    let created = await vm.updateSidebar(.create(name: "Work", rowId: "a"))?.value
    XCTAssertEqual(created?.createdSectionId, "s1")
    XCTAssertEqual(vm.sidebar.sectionId(of: "a"), "s1")
    XCTAssertNil(vm.sidebar.sectionId(of: "b"))
    XCTAssertNil(vm.sidebarError)

    let (monitoring, _, _) = try await rosterSession(grade: .monitoring)
    XCTAssertNil(monitoring.updateSidebar(move))
  }

  func testPriorLoginCannotVerifyTheReplacementEvenForTheSameAccount() async throws {
    let (vm, factory, old) = try await rosterSession()
    let gate = AsyncGate()
    let original = vm.commodores
    factory.fetchCommodoresHandler = { _, call in
      if call == 2 { await gate.wait(); return original }
      return []
    }
    let slow = Task {
      old.reportRosterEvent(.gap)
      old.reportRosterEvent(.ready)
      await vm.refresh()
    }
    await fulfillment(of: [gate.entered], timeout: 2)
    await vm.reopenConsole(old.activeConsoleId)
    let replacement = try XCTUnwrap(vm.session)
    XCTAssertEqual(replacement.accountKey, old.accountKey)
    XCTAssertNotEqual(replacement.sessionKey, old.sessionKey)
    XCTAssertEqual(vm.rosterValidation?.phase, .verified)
    replacement.reportRosterEvent(.gap)
    let gap = try XCTUnwrap(vm.rosterValidation)
    XCTAssertEqual(gap.phase, .gap)
    gate.open()
    await slow.value
    old.reportRosterEvent(.ready)
    XCTAssertTrue(vm.session === replacement)
    XCTAssertEqual(vm.rosterValidation, gap)
    XCTAssertTrue(vm.commodores.isEmpty)
  }

  func testClearInvalidatesOlderSuccessAndCoalescesChanges() async throws {
    let (vm, factory, session) = try await rosterSession()
    let client = try XCTUnwrap(factory.lastClient)
    let original = vm.commodores
    let fresh = Self.makeCommodore(id: "a", label: "모바일", lastText: "새 문장", lastAt: 700)
    let staleGate = AsyncGate(), freshGate = AsyncGate(), lastGate = AsyncGate()
    factory.fetchCommodoresHandler = { _, call in
      switch call {
      case 2: await staleGate.wait(); return original
      case 3: await freshGate.wait(); return [fresh, original[1]]
      default: await lastGate.wait(); return [fresh]
      }
    }
    let home = MobileHomeStateStore()
    home.openCommodore("a", isSplit: false)
    home.homeScrollAnchorId = "b"
    let request = Task { await vm.refresh() }
    await fulfillment(of: [staleGate.entered], timeout: 2)
    let validation = try XCTUnwrap(vm.rosterValidation)
    session.reportRosterEvent(.cleared, commodoreId: "a")
    XCTAssertEqual(vm.rosterValidation, validation)
    XCTAssertEqual(vm.commodores.first, original[0].clearingLast())
    XCTAssertNil(vm.commodores.first?.last)
    XCTAssertEqual(vm.commodores.last, original.last)
    let clearedPreview = MobileHomeFormatting.previewText(for: vm.commodores[0])
    let deletedText = try XCTUnwrap(original[0].last?.text)
    XCTAssertFalse(clearedPreview.isEmpty)
    XCTAssertFalse(clearedPreview.contains(deletedText))
    home.searchQuery = "삭제할"
    XCTAssertTrue(home.filteredCommodores(from: vm.commodores).isEmpty)
    XCTAssertEqual(recentActivityCommodores(vm.commodores).map(\.id), ["b"])
    home.reconcileCommodores(vm.commodores)
    XCTAssertEqual(home.selectedCommodoreId, "a")
    XCTAssertEqual(home.homeScrollAnchorId, "b")
    staleGate.open()
    await fulfillment(of: [freshGate.entered], timeout: 2)
    XCTAssertEqual(vm.rosterValidation, validation)
    XCTAssertNil(vm.commodores.first?.last)
    for _ in 0..<5 { session.reportRosterEvent(.changed, commodoreId: "a") }
    freshGate.open()
    await fulfillment(of: [lastGate.entered], timeout: 2)
    XCTAssertEqual(vm.commodores, [fresh, original[1]])
    lastGate.open()
    await request.value
    XCTAssertEqual(client.fetchCommodoresCallCount, 4)
    XCTAssertEqual(vm.commodores, [fresh])
    XCTAssertFalse(vm.isRefreshing)
  }

  func testScopedDenialsAndConfirmedRemovalAreDistinct() async throws {
    let (vm, factory, session) = try await rosterSession()
    let original = vm.commodores
    let home = MobileHomeStateStore()
    home.openCommodore("a", isSplit: false)
    for event in [HomeRosterEvent.forbidden, .notFound] {
      let verified = try XCTUnwrap(vm.rosterValidation)
      XCTAssertEqual(verified.phase, .verified)
      factory.fetchCommodoresHandler = { _, _ in throw ConsoleClientError.unreachable }
      session.reportRosterEvent(event, commodoreId: "a")
      XCTAssertEqual(vm.commodores.map(\.id), ["a", "b"])
      XCTAssertNil(vm.commodores.first?.last)
      XCTAssertEqual(vm.commodores.last, original.last)
      await vm.refresh() // join the pending revalidation
      XCTAssertNotNil(vm.listError)
      XCTAssertEqual(vm.rosterValidation, verified)
      XCTAssertNil(vm.commodores.first?.last)
      XCTAssertEqual(vm.commodores.last, original.last)
      factory.fetchCommodoresHandler = nil
      await vm.refresh()
      XCTAssertEqual(vm.commodores, original)
    }
    session.reportRosterEvent(.removed, commodoreId: "a")
    XCTAssertEqual(vm.commodores, [original[1]])
    home.reconcileCommodores(vm.commodores)
    XCTAssertNil(home.selectedCommodoreId)
    XCTAssertFalse(home.isConversationPresented)
    await vm.refresh() // even a snapshot containing a removed row cannot revive it
    XCTAssertEqual(vm.commodores, [original[1]])
  }

  func testGapBlocksBothLateOutcomesAndReadyWaitsForVerifiedList() async throws {
    for lateFailure in [false, true] {
      let (vm, factory, session) = try await rosterSession()
      let original = vm.commodores
      let previous = AsyncGate(), reconnected = AsyncGate(), retry = AsyncGate()
      factory.fetchCommodoresHandler = { _, call in
        switch call {
        case 2:
          await previous.wait()
          if lateFailure { throw ConsoleClientError.sessionEnded }
          return original
        case 3: await reconnected.wait(); throw ConsoleClientError.unreachable
        default: await retry.wait(); return [original[1]]
        }
      }
      let request = Task { await vm.refresh() }
      await fulfillment(of: [previous.entered], timeout: 2)
      session.reportRosterEvent(.gap)
      XCTAssertTrue(vm.commodores.allSatisfy { $0.last == nil })
      session.reportRosterEvent(.changed, commodoreId: "b")
      session.reportRosterEvent(.ready)
      let verifying = try XCTUnwrap(vm.rosterValidation)
      XCTAssertEqual(verifying.phase, .verifying)
      previous.open()
      await fulfillment(of: [reconnected.entered], timeout: 2)
      XCTAssertEqual(vm.rosterValidation, verifying)
      XCTAssertTrue(vm.session === session)
      XCTAssertNil(vm.listError)
      XCTAssertTrue(vm.commodores.allSatisfy { $0.last == nil })
      reconnected.open()
      await request.value
      XCTAssertNotNil(vm.listError)
      XCTAssertTrue(vm.commodores.allSatisfy { $0.last == nil })
      XCTAssertFalse(vm.isRefreshing)
      XCTAssertEqual(vm.rosterValidation, RosterValidation(epoch: verifying.epoch, phase: .failed))
      let retryTask = Task { await vm.refresh() }
      await fulfillment(of: [retry.entered], timeout: 2)
      let retrying = try XCTUnwrap(vm.rosterValidation)
      XCTAssertGreaterThan(retrying.epoch, verifying.epoch)
      XCTAssertEqual(retrying.phase, .verifying)
      XCTAssertTrue(vm.commodores.allSatisfy { $0.last == nil })
      retry.open()
      await retryTask.value
      XCTAssertNil(vm.listError)
      XCTAssertEqual(vm.rosterValidation, RosterValidation(epoch: retrying.epoch, phase: .verified))
      XCTAssertEqual(vm.commodores, [original[1]])
    }
  }

  func testInvalidIDsMonitoringAndStaleHandlesDoNotRefresh() async throws {
    let (vm, factory, old) = try await rosterSession()
    let original = vm.commodores
    for event in [HomeRosterEvent.cleared, .removed, .forbidden, .notFound, .changed] {
      old.reportRosterEvent(event)
      old.reportRosterEvent(event, commodoreId: "   ")
    }
    old.reportRosterEvent(.gap, commodoreId: "a")
    old.reportRosterEvent(.ready, commodoreId: "a")
    XCTAssertEqual(vm.commodores, original)
    XCTAssertEqual(factory.lastClient?.fetchCommodoresCallCount, 1)
    await vm.reopenConsole(old.activeConsoleId)
    XCTAssertFalse(old.isValid)
    old.reportRosterEvent(.removed, commodoreId: "a")
    old.reportRosterEvent(.gap)
    XCTAssertEqual(vm.commodores, original)
    factory.nextResumeGrade = .monitoring
    await vm.reopenConsole(old.activeConsoleId)
    let limited = try XCTUnwrap(vm.session)
    let validation = try XCTUnwrap(vm.rosterValidation)
    limited.reportRosterEvent(.removed, commodoreId: "a")
    limited.reportRosterEvent(.gap)
    limited.reportRosterEvent(.ready)
    await Task.yield()
    XCTAssertEqual(vm.rosterValidation, validation)
    XCTAssertEqual(factory.lastClient?.fetchCommodoresCallCount, 0)
    XCTAssertEqual(factory.lastClient?.fetchRosterCallCount, 1)
    XCTAssertEqual(vm.commodores.map(\.id), ["a"])
    XCTAssertNil(vm.commodores.first?.last)
  }

  private static func makeQRPNG(from text: String) -> Data? {
    guard let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
    filter.setValue(Data(text.utf8), forKey: "inputMessage")
    filter.setValue("M", forKey: "inputCorrectionLevel")
    guard let output = filter.outputImage else { return nil }
    let scaled = output.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
    let context = CIContext()
    guard let cgImage = context.createCGImage(scaled, from: scaled.extent) else { return nil }
    return UIImage(cgImage: cgImage).pngData()
  }
}

// MARK: - Test Doubles

private final class FakeCredentialStore: ConsoleCredentialStore, @unchecked Sendable {
  var records: [StoredConsoleRecord] = []
  var lastActiveConsoleId: String? = nil
  var failLoad = false
  var failNextSave = false
  var saveCallCount = 0

  func load() throws -> ConsoleSnapshot {
    if failLoad { throw ConsoleStoreError.persistenceFailed }
    return ConsoleSnapshot(records: records, lastActiveId: lastActiveConsoleId)
  }

  func save(_ snapshot: ConsoleSnapshot) throws {
    saveCallCount += 1
    if failNextSave {
      failNextSave = false
      throw ConsoleStoreError.persistenceFailed
    }
    records = snapshot.records
    lastActiveConsoleId = snapshot.lastActiveId
  }
}

private final class AsyncGate: @unchecked Sendable {
  private let lock = NSLock()
  private var isOpen = false
  private var continuations: [CheckedContinuation<Void, Never>] = []
  let entered = XCTestExpectation(description: "request started")

  func wait() async {
    entered.fulfill()
    await withCheckedContinuation { continuation in
      lock.lock()
      if isOpen {
        lock.unlock()
        continuation.resume()
      } else {
        continuations.append(continuation)
        lock.unlock()
      }
    }
  }

  func open() {
    lock.lock()
    isOpen = true
    let pending = continuations
    continuations.removeAll()
    lock.unlock()
    for cont in pending {
      cont.resume()
    }
  }
}

private final class FakeTransportFactory: ConsoleTransportFactory, @unchecked Sendable {
  var nextJoinGrade: ConsoleAccessGrade? = .full
  var nextResumeGrade: ConsoleAccessGrade? = .full
  var nextPairingSecret: String? = "default_pair_secret"
  var nextJoinError: ConsoleClientError? = nil
  var nextResumeError: ConsoleClientError? = nil
  var nextFetchError: ConsoleClientError? = nil

  var sidebar: CommodoreSidebarState?
  var postHandler: (@Sendable (ConsoleRoute, Data) throws -> ConsoleJSONResponse)?
  var commodoresByOrigin: [String: [CommodoreSummary]] = [:]
  var rosterByOrigin: [String: [CommodoreSummary]] = [:]
  var fetchGateByOrigin: [String: AsyncGate] = [:]
  var fetchCommodoresHandler: (@Sendable (ConsoleEndpoint, Int) async throws -> [CommodoreSummary])? = nil

  var createdClients: [FakeTransportClient] = []
  var lastClient: FakeTransportClient? { createdClients.last }
  var resumeCallCount: Int { createdClients.reduce(0) { $0 + $1.resumeCallCount } }

  func makeClient(origin: String, port: Int) -> any ConsoleTransportClient {
    let client = FakeTransportClient(origin: origin, factory: self)
    createdClients.append(client)
    return client
  }
}

private final class FakeTransportClient: ConsoleTransportClient, @unchecked Sendable {
  let origin: String
  unowned let factory: FakeTransportFactory

  var postGate: AsyncGate?
  func post(endpoint: ConsoleEndpoint, route: ConsoleRoute, body: Data, clientSendId: UUID?,
            request: RequestLifetime) async throws -> ConsoleJSONResponse {
    if route == .objectivesState {
      return ConsoleJSONResponse(status: 200, body: Data("{\"objectives\":[]}".utf8))
    }
    if route == .commodoreState,
       let payload = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
       let commodoreId = payload["commodoreId"] as? String, !commodoreId.isEmpty,
       let responseBody = try? JSONSerialization.data(withJSONObject: [
         "commodoreId": commodoreId,
         "state": ["asks": []],
       ]) {
      return ConsoleJSONResponse(status: 200, body: responseBody)
    }
    if let postGate { await postGate.wait() }
    if let handler = factory.postHandler { return try handler(route, body) }
    throw ConsoleClientError.sessionEnded
  }
  var pairingSecret: String? = nil
  var restoredPairingSecret: String? = nil
  var didResetSession = false
  var resumeCallCount = 0
  var fetchCommodoresCallCount = 0
  var fetchRosterCallCount = 0

  init(origin: String, factory: FakeTransportFactory) {
    self.origin = origin
    self.factory = factory
  }

  func restorePairing(_ secret: String) throws {
    restoredPairingSecret = secret
    pairingSecret = secret
  }

  func join(target: AccessTarget, deviceName: String) async throws -> ConsoleAccessGrade? {
    if let error = factory.nextJoinError {
      factory.nextJoinError = nil
      throw error
    }
    pairingSecret = factory.nextPairingSecret
    return factory.nextJoinGrade
  }

  func resume(endpoint: ConsoleEndpoint, deviceName: String) async throws -> ConsoleAccessGrade? {
    resumeCallCount += 1
    if let error = factory.nextResumeError {
      factory.nextResumeError = nil
      throw error
    }
    return factory.nextResumeGrade
  }

  func fetchCommodores(endpoint: ConsoleEndpoint) async throws -> CommodoreListResponse {
    fetchCommodoresCallCount += 1
    let callIndex = fetchCommodoresCallCount
    if let handler = factory.fetchCommodoresHandler {
      let list = try await handler(endpoint, callIndex)
      return CommodoreListResponse(commodores: list, order: nil)
    }
    if let gate = factory.fetchGateByOrigin[endpoint.origin] {
      await gate.wait()
    }
    if let error = factory.nextFetchError {
      factory.nextFetchError = nil
      throw error
    }
    let list = factory.commodoresByOrigin[endpoint.origin] ?? []
    return CommodoreListResponse(commodores: list, order: factory.sidebar?.order, sidebarLayout: factory.sidebar?.layout)
  }

  func fetchRoster(endpoint: ConsoleEndpoint) async throws -> [CommodoreSummary] {
    fetchRosterCallCount += 1
    if let gate = factory.fetchGateByOrigin[endpoint.origin] {
      await gate.wait()
    }
    if let error = factory.nextFetchError {
      factory.nextFetchError = nil
      throw error
    }
    return factory.rosterByOrigin[endpoint.origin] ?? []
  }

  func fetchAvatars(endpoint: ConsoleEndpoint) async throws -> [String: MongleLook] {
    [:]
  }

  func resetSession() {
    didResetSession = true
  }
}

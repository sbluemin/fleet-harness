import Foundation
import XCTest
@testable import FleetNative

@MainActor
final class AttentionTests: XCTestCase {
  func testHomeProjectsOneComputerApprovalAlongsideIndependentReviewAndAsk() {
    let scope = AttentionScope(consoleId: "local", accountKey: "person", sessionKey: "generation")
    let owner = CommodoreSummary(commodoreId: "owner", alias: nil, label: "Owner", theaters: [], active: true,
      run: CommodoreRunStatus(phase: "idle", step: nil, reason: nil, nextWakeAt: nil), last: nil)
    let board = MobileHomeActiveObjective(id: "root", commodoreId: owner.id, commodoreName: owner.displayName,
      title: "Review", tone: .awaiting, progress: nil, activityAt: 1, memberRoles: ["member": "Designer"], needsReview: true)
    let ask = AttentionRequest(id: "ask", ownerId: owner.id, payload: .ask(reason: "Next?", questions: []))
    let use = AttentionRequest(id: "request", ownerId: owner.id,
      payload: .computer(objectiveId: board.id, tools: ["tool"], requestedBy: ["member"], expiresAt: 50))
    let items = [ask, use].map { AttentionItemState(selection: AttentionSelection(scope: scope, request: $0, revision: 1),
      phase: .ready, canSubmit: true) }
    let projection = AttentionProjection(items: items, objectives: [board.withWaitingSessions(["member"])],
      commodores: [owner], now: 1, english: true)
    XCTAssertEqual(projection.rows.map(\.destination), [
      .approvals, .question(ownerId: owner.id, askId: ask.id), .information(ownerId: owner.id, objectiveId: board.id)
    ])
    XCTAssertEqual(projection.rows(for: owner.id).first?.title, board.title)
    XCTAssertEqual(projection.rows.first?.approvalOwnerId, owner.id)
    XCTAssertEqual(projection.cardState(items[1].selection).requesterNames["member"], "Designer")
    let expired = AttentionProjection(items: items, objectives: [board.withWaitingSessions(["member"])],
      commodores: [owner], now: 50, english: true)
    XCTAssertEqual(expired.rows.map(\.destination), [
      .question(ownerId: owner.id, askId: ask.id), .information(ownerId: owner.id, objectiveId: board.id),
      .commander(ownerId: owner.id, objectiveId: board.id)
    ])
    XCTAssertTrue(expired.selections.isEmpty)
    XCTAssertTrue(AttentionProjection(items: items, objectives: [board], commodores: [], now: 1, english: true).rows.isEmpty)
  }

  func testComputerApprovalsFromEitherSourcePrecedeWaitOnlyObjectivesByExpiry() {
    let objectives = ["obj-1", "obj-2", "obj-3"].map {
      AttentionObjective(id: $0, ownerId: "cmd-1", title: $0, wait: .commander)
    }
    let approval = Self.makeComputerRequest(id: "later", expiresAt: 90)
    let usage = Self.makeComputerRequest(id: "first", objectiveId: "obj-2", expiresAt: 30)
    let shared = Self.makeComputerRequest(id: "middle", expiresAt: 60)
    let feed = AttentionFeed(objectives: objectives, uses: [shared, usage], approvals: [approval, shared], entries: [])
    let rows = feed.rows(now: 1, english: false)
    XCTAssertEqual(rows.map(\.id), ["approval:first", "approval:middle", "approval:later", "op:obj-3"])
    XCTAssertEqual(rows.map(\.expiresAt), [30, 60, 90, nil])
    XCTAssertEqual(rows.map(\.destination), [
      .approvals, .approvals, .approvals, .commander(ownerId: "cmd-1", objectiveId: "obj-3")
    ])
    XCTAssertTrue(feed.rows(ownerId: "cmd-2", now: 1, english: false).isEmpty)
    let home = MobileHomeStateStore()
    home.openHomeAttention(rows: rows) { _ in XCTFail("Expected list") }
    XCTAssertTrue(home.isAttentionListOpen)
    XCTAssertFalse(home.isApprovalPanelOpen)
  }

  func testQueueRetainsListAcrossFailuresExternalRemovalAndGuardedWraparound() throws {
    let owner = CommodoreSummary(commodoreId: "cmd-1", alias: nil, label: "Owner", theaters: [], active: true,
      run: CommodoreRunStatus(phase: "turn", step: nil, reason: nil, nextWakeAt: nil), last: nil)
    let scope = Self.makeScope()
    func projection(_ ids: [String], revision: Int64 = 1) -> AttentionProjection {
      let items = ids.map { id in
        let request = Self.makeAskRequest(id: id, ownerId: owner.id)
        return AttentionItemState(selection: .init(scope: scope, request: request, revision: revision),
                                  phase: .ready, canSubmit: true)
      }
      return AttentionProjection(items: items, objectives: [], commodores: [owner], now: 1, english: true)
    }
    let initial = projection(["c", "b", "a"])
    let home = MobileHomeStateStore()
    let single = projection(["a"])
    var opened: AttentionRow?
    home.openHomeAttention(rows: single.rows) { opened = $0 }
    XCTAssertEqual(opened?.destination, .question(ownerId: owner.id, askId: "a"))
    XCTAssertFalse(home.isAttentionListOpen)
    home.openAttentionList(from: .more)
    home.attentionQueue = try XCTUnwrap(AttentionQueue(row: initial.rows[2], projection: initial))
    let first = try XCTUnwrap(home.attentionQueue?.selection)
    XCTAssertEqual(first.request.id, "c")
    home.attentionQueue?.draft.selected["q1"] = ["opt-1"]
    home.attentionQueue?.draft.texts["q1"] = "Please verify"
    XCTAssertEqual(home.attentionQueue?.start(first), true)
    let remaining = projection(["a", "b"])
    XCTAssertEqual(home.attentionQueue?.reconcile(remaining), .stay)
    XCTAssertEqual(home.attentionQueue?.selection, first)
    let retry = projection(["a", "b", "c"], revision: 2)
    XCTAssertEqual(home.attentionQueue?.reconcile(retry, result: .uncertain(reason: nil)), .stay)
    XCTAssertEqual(home.attentionQueue?.failed, true)
    XCTAssertEqual(home.attentionQueue?.draft.selected["q1"], ["opt-1"])
    XCTAssertEqual(home.attentionQueue?.draft.texts["q1"], "Please verify")
    XCTAssertEqual(home.attentionQueue?.start(first), false)
    XCTAssertEqual(home.attentionQueue?.start(retry.questions[2]), true)
    XCTAssertEqual(home.attentionQueue?.reconcile(remaining,
      result: .conflictOrNotFound(status: 409, outcome: .answered)), .advance(remaining.rows[0]))
    XCTAssertTrue(home.attentionQueue?.draft.texts.isEmpty == true)
    XCTAssertTrue(home.attentionQueue?.draft.selected.isEmpty == true)
    let token = try XCTUnwrap(home.attentionQueue?.guardToken)
    XCTAssertGreaterThanOrEqual(AttentionQueue.guardDuration, .milliseconds(500))
    XCTAssertEqual(home.attentionQueue?.start(remaining.questions[0]), false)
    let last = projection(["b"])
    XCTAssertEqual(home.attentionQueue?.reconcile(last), .advance(last.rows[0]))
    home.attentionQueue?.unlock(token)
    XCTAssertEqual(home.attentionQueue?.start(last.questions[0]), false)
    let finalToken = try XCTUnwrap(home.attentionQueue?.guardToken)
    home.attentionQueue?.unlock(finalToken)
    XCTAssertEqual(home.attentionQueue?.start(last.questions[0]), true)
    XCTAssertEqual(home.attentionQueue?.reconcile(projection([]), result: .accepted(.answered)), .finish)
    home.returnToAttentionList()
    XCTAssertTrue(home.isAttentionListOpen)
    XCTAssertEqual(home.attentionReturnOrigin, .more)
    XCTAssertNil(home.attentionQueue)

    // A conversation's queue follows the same order but never moves on to another Commodore's decision.
    let peer = CommodoreSummary(commodoreId: "cmd-2", alias: nil, label: "Peer", theaters: [], active: true, run: owner.run, last: nil)
    func shared(_ ids: [(String, String)]) -> AttentionProjection {
      AttentionProjection(items: ids.map { id, owner in
        AttentionItemState(selection: .init(scope: scope, request: Self.makeAskRequest(id: id, ownerId: owner), revision: 1),
                           phase: .ready, canSubmit: true)
      }, objectives: [], commodores: [owner, peer], now: 1, english: true)
    }
    let mixed = shared([("a", "cmd-1"), ("b", "cmd-2"), ("c", "cmd-1")])
    var scoped = try XCTUnwrap(AttentionQueue(row: mixed.rows(for: "cmd-1")[0], projection: mixed, ownerId: "cmd-1"))
    let withoutFirst = shared([("b", "cmd-2"), ("c", "cmd-1")])
    XCTAssertEqual(scoped.reconcile(withoutFirst), .advance(withoutFirst.rows(for: "cmd-1")[0]))
    XCTAssertNotNil(scoped.guardToken)
    XCTAssertEqual(scoped.reconcile(shared([("b", "cmd-2")])), .finish)
  }

  func testSharedCountsAndDecisionOrderIncludeOverdueOnlyInFlow() {
    func owner(_ phase: String) -> CommodoreSummary {
      CommodoreSummary(commodoreId: "cmd-1", alias: nil, label: "Owner", theaters: [], active: true,
        run: CommodoreRunStatus(phase: phase, step: nil, reason: nil, nextWakeAt: nil), last: nil)
    }
    func objective(_ id: String, due: String? = nil, review: Bool = false, hold: Bool = false) -> MobileHomeActiveObjective {
      MobileHomeActiveObjective(id: id, commodoreId: "cmd-1", commodoreName: "Owner", title: id, tone: .running,
        progress: nil, activityAt: 0, waitingParticipant: id == "wait" ? id : nil,
        needsReview: review, dueDate: due, hasPersonHold: hold)
    }
    let boards = [objective("obj-1"), objective("wait"), objective("late", due: "1969-01-01"),
      objective("review", due: "1969-02-01", review: true), objective("hold", review: true, hold: true)]
    func ask(_ id: String, at: Int64) -> AttentionRequest {
      var value = Self.makeAskRequest(id: id, ownerId: "cmd-1")
      value.askAt = at
      return value
    }
    let desc = AttentionRequest.Payload.description(proposerId: "cmd-1", before: "", after: "new", replaced: false)
    let requests = [AttentionRequest(id: "d2", ownerId: "cmd-1", payload: desc),
      Self.makeComputerRequest(id: "later", expiresAt: 80), ask("a", at: 20), ask("b", at: 10),
      AttentionRequest(id: "d1", ownerId: "cmd-1", payload: desc), Self.makeComputerRequest(id: "first", expiresAt: 50)]
    let items = requests.map { AttentionItemState(selection: .init(scope: Self.makeScope(), request: $0, revision: 1),
      phase: .ready, canSubmit: true) }
    let cache = AttentionProjectionCache()
    func snapshot(_ now: Int64) -> AttentionProjection {
      cache.projection(items: items, objectives: boards, commodores: [owner("turn")], now: now, english: true)
    }
    let initial = snapshot(1)
    XCTAssertEqual(initial.selections.map(\.request.id), ["first", "later", "d2", "d1"])
    XCTAssertEqual(initial.rows.map(\.id), ["approval:first", "approval:later", "approval:d2", "approval:d1",
      "plugin:commodore:cmd-1:b", "plugin:commodore:cmd-1:a", "plugin:objectives:hold", "plugin:objectives:review", "op:wait"])
    XCTAssertEqual(initial.counts, AttentionCountsSnapshot(total: 9, flowAttention: 5, approvalsOnly: 4,
      byOwnerId: ["cmd-1": 9], hasUrgent: true))
    XCTAssertEqual(initial.counts.moreTab(summaryVisible: true), 0)
    XCTAssertEqual(initial.counts.moreTab(summaryVisible: false), 9)
    XCTAssertEqual(initial.counts.avatarState(for: owner("turn")), "decision")
    XCTAssertEqual(initial.counts.avatarState(for: owner("retrying")), "error")
    XCTAssertTrue(snapshot(49) === initial)
    XCTAssertEqual(snapshot(50).counts.total, 8)
    XCTAssertFalse(snapshot(80).counts.hasUrgent)
  }

  func testApprovalPanelConsumesOutsideTapsAndAllowsExplicitDismissal() {
    let home = MobileHomeStateStore()
    home.openApprovalPanel()
    let panel = AttentionApprovalPanelView(selections: [], onDecision: { _, _ in XCTFail("Unexpected decision") },
      onClose: home.closeApprovalPanel)
    panel.dismiss(.outsideTap)
    XCTAssertTrue(home.isApprovalPanelOpen)
    panel.dismiss(.escape)
    XCTAssertFalse(home.isApprovalPanelOpen)
    home.openApprovalPanel()
    panel.dismiss(.closeButton)
    XCTAssertFalse(home.isApprovalPanelOpen)
  }

  func testWordDiffPreservesSpacingAndBoundsLongDescriptions() {
    let diff = ApprovalDiff(before: "A  red car", after: "A  blue car")
    XCTAssertEqual(diff.before.filter(\.changed).map(\.text), ["red"])
    XCTAssertEqual(diff.after.filter(\.changed).map(\.text), ["blue"])
    XCTAssertEqual(diff.after.map(\.text).joined(), "A  blue car")
    let prefix = String(repeating: "단어 ", count: 250)
    let coarse = ApprovalDiff(before: prefix + "이전 끝", after: prefix + "이후 끝")
    XCTAssertEqual(coarse.before.filter(\.changed).map(\.text), ["이전"])
    XCTAssertEqual(coarse.after.filter(\.changed).map(\.text), ["이후"])
    XCTAssertEqual(AttentionComputerCardView.holdSeconds, 240)
    XCTAssertEqual(AttentionComputerCardView.lowThresholdSeconds, 30)
  }

  // MARK: - 1. Cross-Window Lock & Distinct Request Isolation

  func testCrossWindowLockPreventsDoubleSendAndAllowsDistinctId() async throws {
    let clock = VirtualClock(1_000)
    let transport = FakeAttentionTransport()
    let gate = AsyncSignalGate()
    transport.submitGate = gate
    transport.nextSubmitOutcome = .accepted(.always)

    let store = AttentionStore(transport: transport, now: { clock.now })
    let scope = Self.makeScope()
    let req1 = Self.makeComputerRequest(id: "req-1", expiresAt: 5_000)
    let req2 = Self.makeComputerRequest(id: "req-2", expiresAt: 5_000)

    store.activateSession(scope: scope, access: .full)
    store.receive(.approvalSnapshot(scope: scope, requests: [req2, req1]))
    // Original snapshot ordering is preserved for downstream feed/views.
    XCTAssertEqual(store.activeRequests.map(\.id), ["req-2", "req-1"])

    let sel1 = try XCTUnwrap(store.selection(kind: .computer, id: "req-1"))
    let sel2 = try XCTUnwrap(store.selection(kind: .computer, id: "req-2"))

    let windowA = Task { await store.submit(sel1, decision: .always) }
    await gate.waitUntilEntered()

    // Second window / double-tap on the exact same lock key is blocked with 0 extra sends.
    let windowB = await store.submit(sel1, decision: .always)
    XCTAssertEqual(windowB, .blocked(.inFlight))
    XCTAssertEqual(transport.submitCalls.count, 1)

    // A distinct request ID is independent and can proceed once unblocked.
    gate.open()
    let resultA = await windowA.value
    XCTAssertEqual(resultA, .accepted(.always))

    // Another surface tapping the same selection after completion sends 0.
    let lateTap = await store.submit(sel1, decision: .always)
    XCTAssertEqual(lateTap, .blocked(.alreadyResolved(.always)))
    XCTAssertEqual(transport.submitCalls.count, 1)

    // Session tombstone: even if a late snapshot re-emits req-1, it cannot be resurrected or resent.
    store.receive(.approvalSnapshot(scope: scope, requests: [req2, req1]))
    XCTAssertNil(store.selection(kind: .computer, id: "req-1"))
    let resurrectTap = await store.submit(sel1, decision: .always)
    XCTAssertEqual(resurrectTap, .blocked(.alreadyResolved(.always)))
    XCTAssertEqual(transport.submitCalls.count, 1)

    // New ID req-2 succeeds independently.
    let result2 = await store.submit(sel2, decision: .declined)
    XCTAssertEqual(result2, .accepted(.always))
    XCTAssertEqual(transport.submitCalls.count, 2)
    XCTAssertEqual(transport.submitCalls.map(\.selection.request.id), ["req-1", "req-2"])
  }

  // MARK: - 2. A -> B -> A Invalidation, Permission Round-Trip & accepts Contract

  func testSelectionInvalidatedOnFieldAndPermissionRoundTrip() async throws {
    let clock = VirtualClock(1_000)
    let transport = FakeAttentionTransport()
    let store = AttentionStore(transport: transport, now: { clock.now })
    let scope = Self.makeScope()

    let base = Self.makeComputerRequest(
      id: "req-aba",
      tools: ["click"],
      requestedBy: ["agent-1"],
      expiresAt: 5_000
    )
    let mutated = Self.makeComputerRequest(
      id: "req-aba",
      tools: ["click", "type"],
      requestedBy: ["agent-2"],
      expiresAt: 8_000
    )

    store.activateSession(scope: scope, access: .full)
    store.receive(.approvalSnapshot(scope: scope, requests: [base]))
    let firstSelection = try XCTUnwrap(store.selection(kind: .computer, id: "req-aba"))

    // Mutate tools/requestedBy/expiresAt, then revert to the exact original payload (A -> B -> A).
    store.receive(.approvalSnapshot(scope: scope, requests: [mutated]))
    store.receive(.approvalSnapshot(scope: scope, requests: [base]))

    let abaResult = await store.submit(firstSelection, decision: .always)
    XCTAssertEqual(abaResult, .blocked(.staleSelection))
    XCTAssertEqual(transport.submitCalls.count, 0)

    // Capture fresh selection, then toggle access full -> monitoring -> full.
    let prePermSelection = try XCTUnwrap(store.selection(kind: .computer, id: "req-aba"))
    store.receive(.accessChanged(scope: scope, access: .monitoring))
    store.receive(.accessChanged(scope: scope, access: .full))

    let permRoundTripResult = await store.submit(prePermSelection, decision: .always)
    XCTAssertEqual(permRoundTripResult, .blocked(.staleSelection))
    XCTAssertEqual(transport.submitCalls.count, 0)

    // `accepts` rejects mismatched decisions and unloaded description `before == nil`.
    let unloadedDesc = AttentionRequest(
      id: "desc-1",
      ownerId: "cmd-1",
      payload: .description(proposerId: "agent-1", before: nil, after: "new", replaced: false)
    )
    let ask = Self.makeAskRequest(id: "ask-1", ownerId: "cmd-1")
    store.receive(.approvalSnapshot(scope: scope, requests: [base, unloadedDesc]))
    store.receive(.ownerQuestions(scope: scope, ownerId: "cmd-1", requests: [ask]))

    let freshComputer = try XCTUnwrap(store.selection(kind: .computer, id: "req-aba"))
    let descSel = try XCTUnwrap(store.selection(kind: .description, id: "desc-1"))
    let askSel = try XCTUnwrap(store.selection(kind: .ask, id: "ask-1"))

    let wrongComputerDecision = await store.submit(freshComputer, decision: .approve)
    let unloadedDescResult = await store.submit(descSel, decision: .approve)
    let emptyAskResult = await store.submit(askSel, decision: .answers([]))

    XCTAssertEqual(wrongComputerDecision, .blocked(.invalidDecision))
    XCTAssertEqual(unloadedDescResult, .blocked(.invalidDecision))
    XCTAssertEqual(emptyAskResult, .blocked(.invalidDecision))
    XCTAssertEqual(transport.submitCalls.count, 0)
  }

  // MARK: - 3. Two-Source Conflict, Query Inversion & Advisory Resolution Notice

  func testTwoSourceConflictBlocksSubmissionUntilReconciledAndLatestStateWins() async throws {
    let clock = VirtualClock(1_000)
    let transport = FakeAttentionTransport()
    let store = AttentionStore(transport: transport, now: { clock.now })
    let scope = Self.makeScope()

    let reqA = Self.makeComputerRequest(id: "req-1", tools: ["click"], expiresAt: 5_000)
    let reqB = Self.makeComputerRequest(id: "req-1", tools: ["click", "type"], expiresAt: 5_000)

    store.activateSession(scope: scope, access: .full)
    store.receive(.approvalSnapshot(scope: scope, requests: [reqA], sequence: 10))
    store.receive(.usageSnapshot(scope: scope, requests: [reqA], sequence: 10))

    let selBeforeConflict = try XCTUnwrap(store.selection(kind: .computer, id: "req-1"))

    // Two sources disagree: usage reports reqB while approval still holds reqA.
    // Keep fetch gated so conflict state is observed before reconciliation finishes.
    let fetchGate = AsyncSignalGate()
    transport.fetchApprovalsGate = fetchGate
    transport.nextApprovalsFetchOutcome = .loaded([reqB])

    store.receive(.usageSnapshot(scope: scope, requests: [reqB], sequence: 11))
    XCTAssertEqual(store.itemState(kind: .computer, id: "req-1")?.phase, .conflicted)
    XCTAssertEqual(store.itemState(kind: .computer, id: "req-1")?.canSubmit, false)

    let blockedConflict = await store.submit(selBeforeConflict, decision: .always)
    XCTAssertEqual(blockedConflict, .blocked(.sourceConflict))
    XCTAssertEqual(transport.submitCalls.count, 0)

    // Complete reconciliation: both sources now agree on reqB.
    await fetchGate.waitUntilEntered()
    fetchGate.open()
    await store.waitForReconciliations()

    XCTAssertEqual(store.itemState(kind: .computer, id: "req-1")?.phase, .ready)
    XCTAssertEqual(store.itemState(kind: .computer, id: "req-1")?.selection.request, reqB)

    // Query inversion: a slow refreshApprovals returning stale reqA is discarded when
    // usageSnapshot, approvalSnapshot, notice, or access changes while it is in flight.
    let slowFetchGate = AsyncSignalGate()
    transport.fetchApprovalsGate = slowFetchGate
    transport.nextApprovalsFetchOutcome = .loaded([reqA])

    let slowRefresh = Task { await store.refreshApprovals() }
    await slowFetchGate.waitUntilEntered()

    store.receive(.usageSnapshot(scope: scope, requests: [reqB], sequence: 12))
    slowFetchGate.open()
    let applied = await slowRefresh.value
    XCTAssertFalse(applied)
    XCTAssertEqual(store.itemState(kind: .computer, id: "req-1")?.selection.request, reqB)

    // Resolution notice is advisory, not a ledger: a stale sequence notice is ignored,
    // and a newer authoritative snapshot wins over an earlier notice.
    store.receive(.resolutionNotice(AttentionResolutionNotice(
      scope: scope, kind: .computer, id: "req-1", outcome: .declined, sequence: 5
    )))
    XCTAssertEqual(store.itemState(kind: .computer, id: "req-1")?.phase, .ready)

    transport.fetchApprovalsGate = nil
    transport.nextApprovalsFetchOutcome = .loaded([reqB])
    store.receive(.resolutionNotice(AttentionResolutionNotice(
      scope: scope, kind: .computer, id: "req-1", outcome: .declined
    )))
    await store.waitForReconciliations()
    XCTAssertEqual(store.itemState(kind: .computer, id: "req-1")?.phase, .ready)
  }

  // MARK: - 4. Monitoring 0 Calls, 403 vs 401 & Session Replacement Isolation

  func testMonitoringZeroRequests403PreservesLogin401InvalidatesOnlyItsSessionAndReplacementIsolates() async throws {
    let clock = VirtualClock(1_000)
    let transport = FakeAttentionTransport()
    var unauthorizedScopes: [AttentionScope] = []
    let store = AttentionStore(
      transport: transport,
      now: { clock.now },
      onUnauthorized: { unauthorizedScopes.append($0) }
    )

    let scope1 = Self.makeScope(sessionKey: "sess-1")
    let req1 = Self.makeComputerRequest(id: "req-1", expiresAt: 5_000)
    let ask1 = Self.makeAskRequest(id: "ask-1", ownerId: "cmd-1")

    // Monitoring mode: 0 approval list, owner question, or submit calls.
    store.activateSession(scope: scope1, access: .monitoring)
    store.receive(.usageSnapshot(scope: scope1, requests: [req1]))
    store.receive(.ownerQuestions(scope: scope1, ownerId: "cmd-1", requests: [ask1]))
    store.receive(.resolutionNotice(AttentionResolutionNotice(scope: scope1, kind: .ask, id: "ask-1", ownerId: "cmd-1", outcome: .withdrawn)))
    store.receive(.reconnected(scope: scope1))
    _ = await store.refreshApprovals()
    _ = await store.refreshOwnerQuestions(ownerId: "cmd-1")
    let monSel = try XCTUnwrap(store.selection(kind: .computer, id: "req-1"))
    let monSubmit = await store.submit(monSel, decision: .always)
    await store.waitForReconciliations()

    XCTAssertEqual(monSubmit, .blocked(.monitoringReadOnly))
    XCTAssertEqual(transport.submitCalls.count, 0)
    XCTAssertEqual(transport.fetchApprovalsCalls.count, 0)
    XCTAssertEqual(transport.fetchOwnerQuestionsCalls.count, 0)

    // 403 downgrades to monitoring while preserving the logged-in session (no onUnauthorized).
    store.activateSession(scope: scope1, access: .full)
    store.receive(.approvalSnapshot(scope: scope1, requests: [req1]))
    let selFull = try XCTUnwrap(store.selection(kind: .computer, id: "req-1"))
    transport.nextSubmitOutcome = .forbidden
    let forbiddenResult = await store.submit(selFull, decision: .always)

    XCTAssertEqual(forbiddenResult, .forbidden)
    XCTAssertTrue(store.isSessionValid)
    XCTAssertEqual(store.scope, scope1)
    XCTAssertEqual(store.access, .monitoring)
    XCTAssertTrue(unauthorizedScopes.isEmpty)

    // Session replacement isolates in-flight 401 from old session so new session stays intact.
    let scope2 = Self.makeScope(sessionKey: "sess-2")
    store.activateSession(scope: scope2, access: .full)
    store.receive(.approvalSnapshot(scope: scope2, requests: [req1]))
    let selScope2 = try XCTUnwrap(store.selection(kind: .computer, id: "req-1"))

    let gate = AsyncSignalGate()
    transport.submitGate = gate
    transport.nextSubmitOutcome = .unauthorized
    let oldInFlight = Task { await store.submit(selScope2, decision: .always) }
    await gate.waitUntilEntered()

    let scope3 = Self.makeScope(sessionKey: "sess-3")
    store.activateSession(scope: scope3, access: .full)
    gate.open()
    let obsoleteOutcome = await oldInFlight.value

    XCTAssertEqual(obsoleteOutcome, .blocked(.scopeMismatch))
    XCTAssertTrue(store.isSessionValid)
    XCTAssertEqual(store.scope, scope3)
    XCTAssertEqual(store.access, .full)
    XCTAssertTrue(unauthorizedScopes.isEmpty)

    // Old selection and old-scope resolution notice cannot affect scope3.
    store.receive(.approvalSnapshot(scope: scope3, requests: [req1]))
    store.receive(.resolutionNotice(AttentionResolutionNotice(
      scope: scope2, kind: .computer, id: "req-1", outcome: .declined
    )))
    XCTAssertEqual(store.itemState(kind: .computer, id: "req-1")?.phase, .ready)
    let crossScopeResult = await store.submit(selScope2, decision: .always)
    XCTAssertEqual(crossScopeResult, .blocked(.scopeMismatch))

    // Active 401 invalidates only scope3 and fires onUnauthorized once.
    transport.submitGate = nil
    transport.nextSubmitOutcome = .unauthorized
    let selScope3 = try XCTUnwrap(store.selection(kind: .computer, id: "req-1"))
    let unauthResult = await store.submit(selScope3, decision: .always)

    XCTAssertEqual(unauthResult, .unauthorized)
    XCTAssertFalse(store.isSessionValid)
    XCTAssertNil(store.scope)
    XCTAssertEqual(unauthorizedScopes, [scope3])
  }

  // MARK: - 5. Uncertain, 404/409, Reconnect, Expiry, Withdrawal & Single Ask Refetch

  func testUncertainConflictReconnectExpiryWithdrawalAndTerminatedAskSingleRefetch() async throws {
    let clock = VirtualClock(1_000)
    let transport = FakeAttentionTransport()
    let store = AttentionStore(transport: transport, now: { clock.now })
    let scope = Self.makeScope()

    let req1 = Self.makeComputerRequest(id: "req-1", expiresAt: 2_000)
    let ask1 = Self.makeAskRequest(id: "ask-1", ownerId: "cmd-1")

    store.activateSession(scope: scope, access: .full)
    store.receive(.approvalSnapshot(scope: scope, requests: [req1]))
    store.receive(.ownerQuestions(scope: scope, ownerId: "cmd-1", requests: [ask1]))

    // Uncertain response: never auto-resends, never assumes success, reconciles fresh state.
    let sel1 = try XCTUnwrap(store.selection(kind: .computer, id: "req-1"))
    transport.nextSubmitOutcome = .uncertain(reason: "timeout")
    transport.nextApprovalsFetchOutcome = .loaded([req1])
    let uncertainResult = await store.submit(sel1, decision: .always)
    await store.waitForReconciliations()

    XCTAssertEqual(uncertainResult, .uncertain(reason: "timeout"))
    XCTAssertEqual(transport.submitCalls.count, 1)
    XCTAssertEqual(transport.fetchApprovalsCalls.count, 1)
    // Old selection is invalidated even though req1 is still pending after reconcile.
    let retryOldSel = await store.submit(sel1, decision: .always)
    XCTAssertEqual(retryOldSel, .blocked(.staleSelection))
    XCTAssertEqual(transport.submitCalls.count, 1)

    // Reconnect immediately invalidates all selections and blocks submission until fresh state lands.
    let selBeforeReconnect = try XCTUnwrap(store.selection(kind: .computer, id: "req-1"))
    let reconnectGate = AsyncSignalGate()
    transport.fetchApprovalsGate = reconnectGate
    transport.nextOwnerQuestionsFetchOutcome = .loaded([ask1])
    store.receive(.reconnected(scope: scope))
    XCTAssertEqual(store.itemState(kind: .computer, id: "req-1")?.phase, .reconciling)
    let duringReconnect = await store.submit(selBeforeReconnect, decision: .always)
    XCTAssertEqual(duringReconnect, .blocked(.reconciling))
    XCTAssertEqual(transport.submitCalls.count, 1)

    await reconnectGate.waitUntilEntered()
    reconnectGate.open()
    await store.waitForReconciliations()
    transport.fetchApprovalsGate = nil
    XCTAssertEqual(transport.submitCalls.count, 1)
    XCTAssertEqual(transport.fetchApprovalsCalls.count, 2)
    // Pre-reconnect selection remains stale even after fresh state confirms req-1.
    let staleAfterReconnect = await store.submit(selBeforeReconnect, decision: .always)
    XCTAssertEqual(staleAfterReconnect, .blocked(.staleSelection))
    XCTAssertEqual(transport.submitCalls.count, 1)

    // Virtual clock passes expiry: submit sends 0 and records `.expired`.
    let freshSel1 = try XCTUnwrap(store.selection(kind: .computer, id: "req-1"))
    clock.now = 2_000
    let expiredResult = await store.submit(freshSel1, decision: .always)
    await store.waitForReconciliations()

    XCTAssertEqual(expiredResult, .blocked(.expired))
    XCTAssertEqual(transport.submitCalls.count, 1)
    XCTAssertEqual(store.terminalOutcomes[AttentionItemKey(kind: .computer, id: "req-1")], .expired)

    // Terminated ask (404/409 + repeated withdrawal notice) refetches owner questions AT MOST ONCE
    // and never resends.
    let askSel = try XCTUnwrap(store.selection(kind: .ask, id: "ask-1"))
    let validAnswers = [AttentionAnswer(questionId: "q1", selectedOptionIds: ["opt-1"], text: "")]
    let beforeAskFetchCount = transport.fetchOwnerQuestionsCalls.count

    transport.nextSubmitOutcome = .conflictOrNotFound(status: 409, outcome: .withdrawn)
    transport.nextOwnerQuestionsFetchOutcome = .loaded([])
    let ask409 = await store.submit(askSel, decision: .answers(validAnswers))
    await store.waitForReconciliations()

    XCTAssertEqual(ask409, .conflictOrNotFound(status: 409, outcome: .withdrawn))
    XCTAssertEqual(store.terminalOutcomes[AttentionItemKey(kind: .ask, id: "ask-1")], .withdrawn)
    XCTAssertEqual(transport.fetchOwnerQuestionsCalls.count, beforeAskFetchCount + 1)

    // Duplicate withdrawal notice for the same terminated ask must NOT trigger another refetch.
    store.receive(.resolutionNotice(AttentionResolutionNotice(
      scope: scope, kind: .ask, id: "ask-1", ownerId: "cmd-1", outcome: .withdrawn
    )))
    await store.waitForReconciliations()
    XCTAssertEqual(transport.fetchOwnerQuestionsCalls.count, beforeAskFetchCount + 1)

    // Re-tapping the withdrawn ask (even if a late snapshot re-emits it) sends 0.
    store.receive(.ownerQuestions(scope: scope, ownerId: "cmd-1", requests: [ask1]))
    XCTAssertNil(store.selection(kind: .ask, id: "ask-1"))
    let retryAsk = await store.submit(askSel, decision: .answers(validAnswers))
    XCTAssertEqual(retryAsk, .blocked(.alreadyResolved(.withdrawn)))
    XCTAssertEqual(transport.submitCalls.count, 2)

    // Tapping an old card of a vanished ask sends 0 and refetches its owner at most once.
    let ask2 = Self.makeAskRequest(id: "ask-2", ownerId: "cmd-2")
    store.receive(.ownerQuestions(scope: scope, ownerId: "cmd-2", requests: [ask2]))
    let oldAsk2Sel = try XCTUnwrap(store.selection(kind: .ask, id: "ask-2"))
    store.receive(.ownerQuestions(scope: scope, ownerId: "cmd-2", requests: []))
    let beforeVanishedFetch = transport.fetchOwnerQuestionsCalls.count
    let vanishedTap1 = await store.submit(oldAsk2Sel, decision: .answers(validAnswers))
    await store.waitForReconciliations()
    let vanishedTap2 = await store.submit(oldAsk2Sel, decision: .answers(validAnswers))
    await store.waitForReconciliations()
    XCTAssertEqual(vanishedTap1, .blocked(.requestNotFound))
    XCTAssertEqual(vanishedTap2, .blocked(.requestNotFound))
    XCTAssertEqual(transport.submitCalls.count, 2)
    XCTAssertEqual(transport.fetchOwnerQuestionsCalls.count, beforeVanishedFetch + 1)

    // Recoverable approval 409 (e.g. experiment_disabled) leaves the request pending across reconciliation.
    let recoverable = Self.makeComputerRequest(id: "req-409", expiresAt: 5_000)
    store.receive(.approvalSnapshot(scope: scope, requests: [recoverable]))
    let recoverableSel = try XCTUnwrap(store.selection(kind: .computer, id: "req-409"))
    transport.nextSubmitOutcome = .conflictOrNotFound(status: 409, outcome: .unknown)
    transport.nextApprovalsFetchOutcome = .loaded([recoverable])
    let conflict409 = await store.submit(recoverableSel, decision: .always)
    await store.waitForReconciliations()
    XCTAssertEqual(conflict409, .conflictOrNotFound(status: 409, outcome: .unknown))
    let reconciledSel = try XCTUnwrap(store.selection(kind: .computer, id: "req-409"))
    XCTAssertNotEqual(reconciledSel.revision, recoverableSel.revision)
    transport.nextSubmitOutcome = .accepted(.declined)
    let declinedAfter409 = await store.submit(reconciledSel, decision: .declined)
    XCTAssertEqual(declinedAfter409, .accepted(.declined))
    XCTAssertNil(store.selection(kind: .computer, id: "req-409"))
  }

  // MARK: - Test Fixtures

  private static func makeScope(
    consoleId: String = "console-1",
    accountKey: String = "acct-1",
    sessionKey: String = "sess-1"
  ) -> AttentionScope {
    AttentionScope(consoleId: consoleId, accountKey: accountKey, sessionKey: sessionKey)
  }

  private static func makeComputerRequest(
    id: String,
    ownerId: String = "cmd-1",
    objectiveId: String = "obj-1",
    tools: [String] = ["click"],
    requestedBy: [String] = ["agent-1"],
    expiresAt: Int64
  ) -> AttentionRequest {
    AttentionRequest(
      id: id,
      ownerId: ownerId,
      payload: .computer(
        objectiveId: objectiveId,
        tools: tools,
        requestedBy: requestedBy,
        expiresAt: expiresAt
      )
    )
  }

  private static func makeAskRequest(id: String, ownerId: String) -> AttentionRequest {
    AttentionRequest(
      id: id,
      ownerId: ownerId,
      payload: .ask(
        reason: "Confirm direction",
        questions: [
          AttentionQuestion(
            id: "q1",
            header: "Choice",
            text: "Pick one",
            options: [AttentionQuestion.Option(id: "opt-1", label: "Yes", description: nil)],
            multiSelect: false
          ),
        ]
      )
    )
  }
}

// MARK: - Deterministic Test Doubles

private final class VirtualClock: @unchecked Sendable {
  private let lock = NSLock()
  private var value: Int64

  init(_ initial: Int64) {
    self.value = initial
  }

  var now: Int64 {
    get { lock.withLock { value } }
    set { lock.withLock { value = newValue } }
  }
}

private final class AsyncSignalGate: @unchecked Sendable {
  private let lock = NSLock()
  private var entered = false
  private var opened = false
  private var enterContinuations: [CheckedContinuation<Void, Never>] = []
  private var openContinuations: [CheckedContinuation<Void, Never>] = []

  func enterAndWait() async {
    let toResume: [CheckedContinuation<Void, Never>] = lock.withLock {
      entered = true
      let list = enterContinuations
      enterContinuations.removeAll()
      return list
    }
    toResume.forEach { $0.resume() }

    let alreadyOpen = lock.withLock { opened }
    if alreadyOpen { return }

    await withCheckedContinuation { continuation in
      let resumeImmediately = lock.withLock { () -> Bool in
        if opened { return true }
        openContinuations.append(continuation)
        return false
      }
      if resumeImmediately {
        continuation.resume()
      }
    }
  }

  func waitUntilEntered() async {
    let alreadyEntered = lock.withLock { entered }
    if alreadyEntered { return }

    await withCheckedContinuation { continuation in
      let resumeImmediately = lock.withLock { () -> Bool in
        if entered { return true }
        enterContinuations.append(continuation)
        return false
      }
      if resumeImmediately {
        continuation.resume()
      }
    }
  }

  func open() {
    let toResume: [CheckedContinuation<Void, Never>] = lock.withLock {
      opened = true
      let list = openContinuations
      openContinuations.removeAll()
      return list
    }
    toResume.forEach { $0.resume() }
  }
}

private final class FakeAttentionTransport: AttentionTransport, @unchecked Sendable {
  struct SubmitCall: Equatable, Sendable {
    let selection: AttentionSelection
    let decision: AttentionDecision
  }

  struct OwnerFetchCall: Equatable, Sendable {
    let scope: AttentionScope
    let ownerId: String
  }

  private let lock = NSLock()
  private var _submitCalls: [SubmitCall] = []
  private var _fetchApprovalsCalls: [AttentionScope] = []
  private var _fetchOwnerQuestionsCalls: [OwnerFetchCall] = []

  var submitGate: AsyncSignalGate?
  var fetchApprovalsGate: AsyncSignalGate?
  var nextSubmitOutcome: AttentionSubmitOutcome = .accepted(.approved)
  var nextApprovalsFetchOutcome: AttentionFetchOutcome = .loaded([])
  var nextOwnerQuestionsFetchOutcome: AttentionFetchOutcome = .loaded([])

  var submitCalls: [SubmitCall] { lock.withLock { _submitCalls } }
  var fetchApprovalsCalls: [AttentionScope] { lock.withLock { _fetchApprovalsCalls } }
  var fetchOwnerQuestionsCalls: [OwnerFetchCall] { lock.withLock { _fetchOwnerQuestionsCalls } }

  func submit(selection: AttentionSelection, decision: AttentionDecision) async -> AttentionSubmitOutcome {
    let (gate, outcome) = lock.withLock { () -> (AsyncSignalGate?, AttentionSubmitOutcome) in
      _submitCalls.append(SubmitCall(selection: selection, decision: decision))
      return (submitGate, nextSubmitOutcome)
    }
    if let gate {
      await gate.enterAndWait()
    }
    return outcome
  }

  func fetchApprovals(scope: AttentionScope) async -> AttentionFetchOutcome {
    let (gate, outcome) = lock.withLock { () -> (AsyncSignalGate?, AttentionFetchOutcome) in
      _fetchApprovalsCalls.append(scope)
      return (fetchApprovalsGate, nextApprovalsFetchOutcome)
    }
    if let gate {
      await gate.enterAndWait()
    }
    return outcome
  }

  func fetchOwnerQuestions(scope: AttentionScope, ownerId: String) async -> AttentionFetchOutcome {
    let outcome = lock.withLock { () -> AttentionFetchOutcome in
      _fetchOwnerQuestionsCalls.append(OwnerFetchCall(scope: scope, ownerId: ownerId))
      return nextOwnerQuestionsFetchOutcome
    }
    return outcome
  }
}

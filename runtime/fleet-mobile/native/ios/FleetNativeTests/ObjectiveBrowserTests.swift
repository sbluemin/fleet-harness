import Foundation
import XCTest
@testable import FleetNative

@MainActor
final class ObjectiveBrowserTests: XCTestCase {

  // MARK: - 1. Wire Contract Decoding, Filtering & Flow Column Classification

  func testDecodeStateFiltersArchivedRemovedUnrecordedAndClassifiesFlowColumns() async throws {
    let json = """
    {
      "objectives": [
        {
          "id": "obj-fresh",
          "commodoreId": "c1",
          "theaterId": "t1",
          "title": "Fresh Objective",
          "createdAt": 1700000000000,
          "hasSession": false,
          "commenced": false,
          "planning": false,
          "note": "Brief summary for fresh objective.",
          "commander": { "sessionName": null, "started": false },
          "done": null,
          "awaitingHandoff": false,
          "awaitingReview": false,
          "handoff": null,
          "dueDate": "2026-12-20",
          "today": true,
          "criteria": [
            { "id": "cr1", "text": "Criterion A", "met": "Verified in logs" },
            { "id": "cr2", "text": "Criterion B" }
          ],
          "criteriaProposals": [],
          "members": [{ "id": "m1", "role": "Implementer", "sessionName": "s-m1" }],
          "missions": [
            { "id": "ms1", "title": "First", "text": "Do first", "done": true, "prerequisites": [], "member": "m1", "records": [{ "id": "r1", "at": 1700000001000, "lines": ["Done"] }], "seen": 1 },
            { "id": "ms2", "text": "Do second", "done": false, "prerequisites": ["ms1"], "member": null, "records": [], "seen": 0 }
          ],
          "decisions": [
            {
              "id": "d1",
              "question": { "header": "Scope", "text": "Ship read-only first?", "options": [{ "id": "o1", "label": "Yes" }], "multiSelect": false },
              "answer": { "selectedOptionIds": ["o1"], "text": "Confirmed" },
              "at": 1700000002000
            }
          ],
          "results": [
            {
              "kind": "pr", "id": "res-pr", "createdAt": 1, "updatedAt": 1,
              "url": "https://github.com/org/repo/pull/42", "host": "github.com",
              "owner": "org", "repo": "repo", "number": 42,
              "observation": { "state": "open", "checkedAt": 2, "stale": false, "title": "Add browser" }
            },
            {
              "kind": "evidence", "id": "res-ev", "createdAt": 1, "updatedAt": 1,
              "evidenceId": "ev1", "name": "screen.png", "mediaType": "image/png", "bytes": 2048, "sha256": "abc", "capturedAt": 1
            },
            {
              "kind": "artifact", "id": "res-art", "createdAt": 1, "updatedAt": 1,
              "label": "Spec", "url": "https://example.com/spec"
            }
          ],
          "personHolds": [],
          "followups": [],
          "removed": null
        },
        {
          "id": "obj-active",
          "commodoreId": "c1",
          "theaterId": "t1",
          "title": "Active Objective",
          "createdAt": 1700000001000,
          "hasSession": true,
          "commenced": true,
          "planning": false,
          "note": "",
          "commander": { "sessionName": "cmd", "started": true },
          "done": null,
          "awaitingHandoff": false,
          "awaitingReview": false,
          "handoff": null,
          "today": false,
          "criteria": [],
          "criteriaProposals": [],
          "members": [],
          "missions": [],
          "decisions": [],
          "results": [],
          "personHolds": [],
          "followups": [],
          "removed": null
        },
        {
          "id": "obj-review-hold",
          "commodoreId": "c1",
          "theaterId": "t1",
          "title": "Review Objective",
          "createdAt": 1700000002000,
          "hasSession": true,
          "commenced": true,
          "planning": false,
          "note": "",
          "commander": { "sessionName": "cmd2", "started": true },
          "done": null,
          "awaitingHandoff": false,
          "awaitingReview": false,
          "handoff": null,
          "today": false,
          "criteria": [],
          "criteriaProposals": [{ "id": "p1", "kind": "add", "text": "Check" }],
          "members": [],
          "missions": [],
          "decisions": [],
          "results": [],
          "personHolds": [{ "target": "criteria", "reason": "Approve criteria", "at": 1700000002500, "settled": null }],
          "followups": [],
          "removed": null
        },
        {
          "id": "obj-done",
          "commodoreId": "c1",
          "theaterId": "t1",
          "title": "Done Objective",
          "createdAt": 1700000003000,
          "hasSession": true,
          "commenced": true,
          "planning": false,
          "note": "",
          "commander": { "sessionName": "cmd3", "started": true },
          "done": { "at": 1700000004000 },
          "awaitingHandoff": false,
          "awaitingReview": false,
          "handoff": {
            "at": 1700000003900,
            "retrospective": {
              "wentWell": [{ "point": "Clean split", "because": "Clear contracts" }],
              "fellShort": [{ "point": "Late check", "ifOnly": "Earlier parse" }]
            }
          },
          "today": false,
          "criteria": [],
          "criteriaProposals": [],
          "members": [],
          "missions": [],
          "decisions": [],
          "results": [],
          "personHolds": [],
          "followups": [],
          "removed": null
        },
        {
          "id": "obj-archived",
          "commodoreId": "c1",
          "theaterId": "t1",
          "title": "Archived",
          "createdAt": 1,
          "archived": true,
          "commenced": true,
          "planning": false,
          "note": "",
          "commander": { "sessionName": null, "started": true },
          "done": { "at": 2 },
          "awaitingHandoff": false,
          "awaitingReview": false,
          "handoff": null,
          "today": false,
          "criteria": [],
          "criteriaProposals": [],
          "members": [],
          "missions": [],
          "decisions": [],
          "results": [],
          "personHolds": [],
          "followups": [],
          "removed": null
        },
        {
          "id": "obj-removed",
          "commodoreId": "c1",
          "theaterId": "t1",
          "title": "Removed",
          "createdAt": 1,
          "commenced": false,
          "planning": false,
          "note": "",
          "commander": { "sessionName": null, "started": false },
          "done": null,
          "awaitingHandoff": false,
          "awaitingReview": false,
          "handoff": null,
          "today": false,
          "criteria": [],
          "criteriaProposals": [],
          "members": [],
          "missions": [],
          "decisions": [],
          "results": [],
          "personHolds": [],
          "followups": [],
          "removed": { "at": 5 }
        },
        {
          "id": "obj-unrecorded",
          "commodoreId": "c1",
          "theaterId": "t1",
          "title": "Standalone Session",
          "createdAt": 1,
          "recorded": false,
          "commenced": false,
          "planning": false,
          "note": "",
          "commander": { "sessionName": null, "started": false },
          "done": null,
          "awaitingHandoff": false,
          "awaitingReview": false,
          "handoff": null,
          "today": false,
          "criteria": [],
          "criteriaProposals": [],
          "members": [],
          "missions": [],
          "decisions": [],
          "results": [],
          "personHolds": [],
          "followups": [],
          "removed": null
        }
      ],
      "launch": { "available": true }
    }
    """

    let decoded = try ObjectiveStateTransport.decode(ConsoleJSONResponse(status: 200, body: Data(json.utf8)))
    let scope = Self.makeScope(sessionKey: "s1", commodores: [Self.makeCommodore(id: "c1", label: "Alpha")])
    let store = ObjectiveBrowserStore(strings: ObjectiveStrings(isKorean: true), coalesceDelayNanoseconds: 0)

    store.rebind(scope: scope, fetcher: { _, _ in decoded })
    await Self.waitUntil { store.phase == .loaded }

    XCTAssertEqual(store.activeTab, .fresh)
    XCTAssertEqual(store.allObjectives.map(\.id), ["obj-fresh", "obj-active", "obj-review-hold", "obj-done"])
    XCTAssertEqual(store.count(in: .fresh), 1)
    XCTAssertEqual(store.count(in: .active), 1)
    XCTAssertEqual(store.count(in: .review), 1)
    XCTAssertEqual(store.count(in: .done), 1)

    let fresh = try XCTUnwrap(store.objective(for: ObjectiveTargetKey(commodoreId: "c1", objectiveId: "obj-fresh")))
    XCTAssertEqual(fresh.missionProgressText, "1/2")
    XCTAssertEqual(fresh.metCriteriaCount, 1)
    XCTAssertEqual(fresh.decisions.first?.formattedAnswer(declinedLabel: "결정 안 함"), "Yes\nConfirmed")
    XCTAssertEqual(fresh.results.count, 3)

    // Cross-owner lookup with same objective ID must never resolve.
    XCTAssertNil(store.objective(for: ObjectiveTargetKey(commodoreId: "c2", objectiveId: "obj-fresh")))
  }

  // MARK: - 2. Immediate Block on Monitoring, 401/403, Foreign Commodore, and Session Replacement

  func testImmediateBlockOnMonitoring401403ForeignCommodoreAndSessionReplacement() async throws {
    var authBlockedReasons: [ObjectiveBlockReason] = []
    let store = ObjectiveBrowserStore(
      strings: ObjectiveStrings(isKorean: false),
      coalesceDelayNanoseconds: 0,
      onAuthBlocked: { authBlockedReasons.append($0) }
    )

    let fixture = ObjectiveFetchFixture()

    // Monitoring grade fails closed immediately without issuing a request.
    let monitorScope = Self.makeScope(
      sessionKey: "s-mon",
      accessGrade: .monitoring,
      commodores: [Self.makeCommodore(id: "c1", label: "Alpha")]
    )
    store.rebind(scope: monitorScope, fetcher: fixture.makeFetcher())
    XCTAssertEqual(store.phase, .blocked(.forbidden))
    XCTAssertEqual(fixture.fetchCount(for: "c1"), 0)
    XCTAssertEqual(authBlockedReasons, [.forbidden])

    // Foreign commodoreId in payload fails closed and exposes zero items.
    fixture.setBoard("c1", [Self.makeObjective(id: "o1", commodoreId: "c-foreign", title: "Foreign")])
    let fullScope = Self.makeScope(sessionKey: "s-full", commodores: [Self.makeCommodore(id: "c1", label: "Alpha")])
    store.rebind(scope: fullScope, fetcher: fixture.makeFetcher())
    await Self.waitUntil { store.phase == .blocked(.commodoreMismatch) }
    XCTAssertTrue(store.allObjectives.isEmpty)

    // A direct reference must not subscribe to a non-roster owner, even on a full session.
    let absent = ObjectiveBrowserStore(
      initialTarget: ObjectiveTargetKey(commodoreId: "c-foreign", objectiveId: "o1"),
      strings: ObjectiveStrings(isKorean: false)
    )
    let directFeed = FakeObjectiveFeed(isReady: true)
    absent.rebind(scope: fullScope, fetcher: fixture.makeFetcher(), eventFeed: directFeed.asEventFeed())
    XCTAssertEqual(absent.phase, .blocked(.commodoreRemoved))
    XCTAssertEqual(directFeed.activeSubscriptionCount, 0)
    XCTAssertEqual(fixture.fetchCount(for: "c-foreign"), 0)

    // Load valid data, open detail, then hit 401 on refresh -> immediate clear & block.
    fixture.setBoard("c1", [Self.makeObjective(id: "o1", commodoreId: "c1", title: "Valid")])
    let validScope = Self.makeScope(sessionKey: "s-valid", commodores: [Self.makeCommodore(id: "c1", label: "Alpha")])
    store.rebind(scope: validScope, fetcher: fixture.makeFetcher())
    await Self.waitUntil { store.phase == .loaded }
    let target = ObjectiveTargetKey(commodoreId: "c1", objectiveId: "o1")
    store.openObjective(target)
    XCTAssertNotNil(store.selectedObjective)

    fixture.setError("c1", .unauthorized)
    store.refresh(reason: .manual)
    await Self.waitUntil { store.phase == .blocked(.unauthorized) }
    XCTAssertTrue(store.allObjectives.isEmpty)
    XCTAssertNil(store.selectedObjective)
    XCTAssertEqual(store.detailUnavailableReason, .unauthorized)
    XCTAssertEqual(authBlockedReasons, [.forbidden, .unauthorized])

    // Session replacement synchronously clears board, selection, and unsubscribes feed.
    fixture.setError("c1", nil)
    fixture.setBoard("c1", [Self.makeObjective(id: "oA", commodoreId: "c1", title: "A")])
    let feed = FakeObjectiveFeed(isReady: true)
    let sessionA = Self.makeScope(sessionKey: "s-a", commodores: [Self.makeCommodore(id: "c1", label: "Alpha")])
    store.rebind(scope: sessionA, fetcher: fixture.makeFetcher(), eventFeed: feed.asEventFeed())
    await Self.waitUntil { store.phase == .loaded }
    XCTAssertEqual(feed.activeSubscriptionCount, 1)

    store.invalidateSession()
    XCTAssertEqual(store.phase, .blocked(.sessionReplaced))
    XCTAssertTrue(store.allObjectives.isEmpty)
    XCTAssertEqual(feed.activeSubscriptionCount, 0)
  }

  // MARK: - 3. Stale Response Races (Session & Board vs Single-Owner), Partial Failure & Retry

  func testStaleResponseDroppedHiddenPreservesOtherOwnersAndPartialFailureRecovers() async throws {
    let gateC1 = ObjectiveAsyncGate()
    let c1 = Self.makeCommodore(id: "c1", label: "Alpha")
    let c2 = Self.makeCommodore(id: "c2", label: "Beta")

    let fixtureA = ObjectiveFetchFixture()
    fixtureA.setBoard("c1", [Self.makeObjective(id: "stale-c1", commodoreId: "c1", title: "Stale C1")])
    fixtureA.setBoard("c2", [Self.makeObjective(id: "stale-c2", commodoreId: "c2", title: "Stale C2")])
    fixtureA.setGate("c1", gateC1)

    let store = ObjectiveBrowserStore(strings: ObjectiveStrings(isKorean: true), maxConcurrency: 2, coalesceDelayNanoseconds: 0)

    // Session 1 hangs on c1; before it finishes, replace session with Session 2.
    store.rebind(scope: Self.makeScope(sessionKey: "s-1", commodores: [c1, c2]), fetcher: fixtureA.makeFetcher())
    await fulfillment(of: [gateC1.entered], timeout: 2)

    let fixtureB = ObjectiveFetchFixture()
    fixtureB.setBoard("c1", [Self.makeObjective(id: "live-c1", commodoreId: "c1", title: "Live C1")])
    fixtureB.setBoard("c2", [Self.makeObjective(id: "live-c2", commodoreId: "c2", title: "Live C2")])
    fixtureB.setFailOnce("c2", .client(.unreachable))

    store.rebind(scope: Self.makeScope(sessionKey: "s-2", commodores: [c1, c2]), fetcher: fixtureB.makeFetcher())
    await Self.waitUntil { store.phase == .loaded }

    // Release delayed Session 1 response; it must be completely ignored.
    gateC1.open()
    try await Task.sleep(nanoseconds: 30_000_000)

    XCTAssertEqual(store.allObjectives.map(\.id), ["live-c1"])
    XCTAssertEqual(store.failedCommodoreIds, ["c2"])
    XCTAssertNotNil(store.partialError)

    // Retry recovers only the failed commodore and clears partial error.
    store.retry()
    await Self.waitUntil { store.failedCommodoreIds.isEmpty && store.allObjectives.count == 2 }
    XCTAssertNil(store.partialError)
    XCTAssertEqual(Set(store.allObjectives.map(\.id)), ["live-c1", "live-c2"])

    // Verify race between an in-flight board-wide fetch and a newer single-owner `.objective(hidden: true)`:
    // c1's stale board result must be discarded, while c2 from the same board fetch must NOT be lost.
    let boardGateC1 = ObjectiveAsyncGate()
    let boardGateC2 = ObjectiveAsyncGate()
    let raceFeed = FakeObjectiveFeed(isReady: true)
    let raceFixture = ObjectiveFetchFixture()
    raceFixture.setBoard("c1", [
      Self.makeObjective(id: "o1-old", commodoreId: "c1", title: "Old"),
      Self.makeObjective(id: "o1-keep", commodoreId: "c1", title: "Keep"),
    ])
    raceFixture.setBoard("c2", [Self.makeObjective(id: "o2-init", commodoreId: "c2", title: "C2 Init")])
    raceFixture.setGate("c1", boardGateC1)
    raceFixture.setGate("c2", boardGateC2)

    let raceStore = ObjectiveBrowserStore(strings: ObjectiveStrings(isKorean: true), maxConcurrency: 2, coalesceDelayNanoseconds: 0)
    raceStore.rebind(
      scope: Self.makeScope(sessionKey: "s-race", commodores: [c1, c2]),
      fetcher: raceFixture.makeFetcher(),
      eventFeed: raceFeed.asEventFeed()
    )
    await fulfillment(of: [boardGateC1.entered, boardGateC2.entered], timeout: 2)

    // Update c1 server state (o1-old deleted) and clear c1's gate for the targeted refresh, then emit hidden.
    raceFixture.setGate("c1", nil)
    raceFixture.setBoard("c1", [Self.makeObjective(id: "o1-keep", commodoreId: "c1", title: "Keep")])
    raceFeed.emit(.objective(commodoreId: "c1", objectiveId: "o1-old", hidden: true), to: "c1")
    await Self.waitUntil { raceStore.allObjectives.map(\.id) == ["o1-keep"] }

    // Now release the earlier board fetch for both c1 (stale) and c2 (valid initial load).
    boardGateC1.open()
    boardGateC2.open()
    await Self.waitUntil { Set(raceStore.allObjectives.map(\.id)) == ["o1-keep", "o2-init"] }
    XCTAssertFalse(raceStore.allObjectives.contains { $0.id == "o1-old" })
  }

  // MARK: - 4. Feed Dedup, Gap Clears Cache, Commodore Removal & Return Preservation

  func testFeedDedupGapClearsStaleCacheRemovalPreservesOthersAndReturnPreservesState() async throws {
    let feed = FakeObjectiveFeed(isReady: false)
    let c1 = Self.makeCommodore(id: "c1", label: "Alpha")
    let c2 = Self.makeCommodore(id: "c2", label: "Beta")
    let scope = Self.makeScope(sessionKey: "s-live", commodores: [c1, c2])

    let fixture = ObjectiveFetchFixture()
    fixture.setBoard("c1", [
      Self.makeObjective(id: "o1", commodoreId: "c1", title: "One", started: true),
      Self.makeObjective(id: "o2", commodoreId: "c1", title: "Two", started: true),
    ])
    fixture.setBoard("c2", [
      Self.makeObjective(id: "o3", commodoreId: "c2", title: "Three", started: true),
    ])

    let store = ObjectiveBrowserStore(strings: ObjectiveStrings(isKorean: true), coalesceDelayNanoseconds: 0)
    store.rebind(scope: scope, fetcher: fixture.makeFetcher(), eventFeed: feed.asEventFeed())

    // Initial subscription sees isReady == false -> hides content in reconnecting state.
    XCTAssertEqual(store.phase, .reconnecting)
    XCTAssertTrue(store.isContentHidden)

    // Hub broadcasts `.opened` to ALL subscriptions; deduplication ensures only ONE fetch per owner.
    feed.isReady = true
    feed.broadcast(.opened)
    await Self.waitUntil { store.phase == .loaded && store.allObjectives.count == 3 }
    XCTAssertEqual(fixture.fetchCount(for: "c1"), 1)
    XCTAssertEqual(fixture.fetchCount(for: "c2"), 1)

    // Switch tab & filter, open detail, then return -> tab, filter, scroll, and focus are preserved.
    store.selectTab(.active)
    store.selectCommodoreFilter("c1")
    let target = ObjectiveTargetKey(commodoreId: "c1", objectiveId: "o2")
    store.openObjective(target)
    XCTAssertEqual(store.selectedTarget, target)

    store.returnToList()
    XCTAssertNil(store.selectedTarget)
    XCTAssertEqual(store.activeTab, .active)
    XCTAssertEqual(store.selectedCommodoreFilterId, "c1")
    XCTAssertEqual(store.scrollAnchorKey, target)
    XCTAssertEqual(store.consumeFocusReturnKey(), target)

    // Privacy cover hides content & clears cache while preserving tab, filter, and scroll anchor until recovery fetch.
    store.handlePrivacyCover()
    XCTAssertTrue(store.isContentHidden)
    XCTAssertTrue(store.objectivesByCommodore.isEmpty)
    XCTAssertEqual(store.activeTab, .active)
    XCTAssertEqual(store.selectedCommodoreFilterId, "c1")
    XCTAssertEqual(store.scrollAnchorKey, target)
    store.handleResume()
    await Self.waitUntil { store.phase == .loaded && store.allObjectives.count == 3 }
    XCTAssertEqual(store.activeTab, .active)
    XCTAssertEqual(store.selectedCommodoreFilterId, "c1")
    XCTAssertEqual(store.scrollAnchorKey, target)

    // `.gap` broadcast clears cached data immediately so a failed owner on reconnect never leaks pre-gap data.
    feed.isReady = false
    feed.broadcast(.gap)
    XCTAssertEqual(store.phase, .reconnecting)
    XCTAssertTrue(store.isContentHidden)
    XCTAssertTrue(store.objectivesByCommodore.isEmpty)
    store.refresh()
    store.retry()
    XCTAssertEqual(store.phase, .reconnecting)
    XCTAssertFalse(store.isRefreshing)

    fixture.setError("c2", .client(.unreachable))
    feed.isReady = true
    feed.broadcast(.opened)
    await Self.waitUntil { store.phase == .loaded }
    XCTAssertEqual(Set(store.allObjectives.map(\.id)), ["o1", "o2"])
    XCTAssertEqual(store.failedCommodoreIds, ["c2"])
    XCTAssertNil(store.objective(for: ObjectiveTargetKey(commodoreId: "c2", objectiveId: "o3")))

    // Recover c2, open detail for c2, then remove c2 via `.data(removed)`:
    // c1's data stays intact, c2's detail is blocked with `.commodoreRemoved`, and filter resets if needed.
    fixture.setError("c2", nil)
    store.retry()
    await Self.waitUntil { store.allObjectives.count == 3 }

    let c2Target = ObjectiveTargetKey(commodoreId: "c2", objectiveId: "o3")
    store.selectCommodoreFilter("c2")
    store.openObjective(c2Target)
    XCTAssertNotNil(store.selectedObjective)

    let removedWire = try JSONDecoder().decode(
      ConversationWireEvent.self,
      from: Data(#"{"op":"removed","commodoreId":"c2"}"#.utf8)
    )
    feed.emit(.data(removedWire), to: "c2")
    XCTAssertEqual(Set(store.allObjectives.map(\.id)), ["o1", "o2"])
    XCTAssertNil(store.selectedObjective)
    XCTAssertEqual(store.detailUnavailableReason, .commodoreRemoved)
    XCTAssertNil(store.selectedCommodoreFilterId)

    // Direct-detail mode blocks immediately when its target commodore is removed.
    fixture.setBoard("c2", [Self.makeObjective(id: "o3", commodoreId: "c2", title: "Three")])
    let directFeed = FakeObjectiveFeed(isReady: true)
    let directStore = ObjectiveBrowserStore(
      initialTarget: c2Target,
      strings: ObjectiveStrings(isKorean: true),
      coalesceDelayNanoseconds: 0
    )
    directStore.rebind(scope: scope, fetcher: fixture.makeFetcher(), eventFeed: directFeed.asEventFeed())
    await Self.waitUntil { directStore.phase == .loaded }
    XCTAssertEqual(directStore.selectedObjective?.id, "o3")

    // A reference can resolve before it has a Home chip. A namesake cannot replace it on archive.
    XCTAssertEqual(directStore.selectedObjective?.flowColumn, .fresh)
    let namesake = Self.makeObjective(id: "other", commodoreId: "c2", title: "Three")
    fixture.setBoard("c2", [namesake])
    directFeed.emit(.objective(commodoreId: "c2", objectiveId: "o3", hidden: true), to: "c2")
    XCTAssertNil(directStore.selectedObjective)
    await Self.waitUntil { directStore.allObjectives.map(\.id) == ["other"] }
    XCTAssertEqual(directStore.allObjectives.map(\.id), ["other"])
    XCTAssertEqual(directStore.selectedTarget, c2Target)
    XCTAssertNil(directStore.selectedObjective)
    // The real restore endpoint can recreate a dormant session without starting the commander; it stays fresh.
    let restored = ObjectiveItem(
      id: "o3", commodoreId: "c2", theaterId: "t1", title: "Three", createdAt: 1700000000000,
      hasSession: true, commenced: false, commander: ObjectiveCommanderInfo(started: false)
    )
    fixture.setBoard("c2", [namesake, restored])
    directFeed.emit(.objective(commodoreId: "c2", objectiveId: "o3", hidden: false), to: "c2")
    await Self.waitUntil { directStore.selectedObjective?.targetKey == c2Target }
    XCTAssertEqual(directStore.selectedObjective?.targetKey, c2Target)
    XCTAssertEqual(directStore.selectedObjective?.flowColumn, .fresh)
    XCTAssertEqual(directStore.selectedObjective?.commander.started, false)
    XCTAssertNil(directStore.detailUnavailableReason)

    directFeed.emit(.data(removedWire), to: "c2")
    XCTAssertEqual(directStore.phase, .blocked(.commodoreRemoved))
    XCTAssertNil(directStore.selectedObjective)

    store.teardown()
    directStore.teardown()
    XCTAssertEqual(feed.activeSubscriptionCount, 0)
    XCTAssertEqual(directFeed.activeSubscriptionCount, 0)
  }

  @MainActor
  func testPrivacyCoverLatchSuppressesOpenedFeedAndRefreshUntilVerifiedResume() async {
    let c1 = Self.makeCommodore(id: "c1", label: "Mobile")
    let scope = ObjectiveSessionScope(
      activeConsoleId: "con-1",
      accountKey: "acc-1",
      sessionKey: "sess-1",
      accessGrade: .full,
      commodores: [c1]
    )
    let feed = FakeObjectiveFeed(isReady: true)
    let counter = FetchCounter()
    let gate = ToggleFailureGate()

    let store = ObjectiveBrowserStore(strings: ObjectiveStrings(isKorean: true), coalesceDelayNanoseconds: 0)
    store.rebind(
      scope: scope,
      fetcher: { cid, _ in
        await counter.record(cid)
        if await gate.shouldFail() {
          throw ObjectiveLoadError.client(.unreachable)
        }
        return ObjectiveBoardResponse(
          objectives: [Self.makeObjective(id: "o1", commodoreId: cid, title: "Visible")],
          launch: nil
        )
      },
      eventFeed: feed.asEventFeed()
    )

    try? await Task.sleep(nanoseconds: 80_000_000)
    XCTAssertEqual(store.phase, .loaded)
    XCTAssertFalse(store.isContentHidden)
    XCTAssertEqual(store.objectivesByCommodore["c1"]?.count, 1)
    let initialFetches = await counter.count(for: "c1")
    XCTAssertEqual(initialFetches, 1)

    // Privacy cover / unverified roster latches suppression and clears content immediately.
    store.handlePrivacyCover()
    XCTAssertTrue(store.isContentHidden)
    XCTAssertTrue(store.objectivesByCommodore.isEmpty)
    XCTAssertNil(store.objective(for: ObjectiveTargetKey(commodoreId: "c1", objectiveId: "o1")))

    // While suppressed, .gap -> .opened, .objective updates, manual refresh, and retry must NOT fetch or unmask.
    feed.emit(.gap, to: "c1")
    feed.isReady = true
    feed.emit(.opened, to: "c1")
    feed.emit(.objective(commodoreId: "c1", objectiveId: "o1", hidden: false), to: "c1")
    store.refresh(reason: .manual)
    store.retry()
    try? await Task.sleep(nanoseconds: 80_000_000)

    let fetchesWhileSuppressed = await counter.count(for: "c1")
    XCTAssertEqual(fetchesWhileSuppressed, initialFetches)
    XCTAssertTrue(store.isContentHidden)
    XCTAssertTrue(store.objectivesByCommodore.isEmpty)

    // Resume once after foreground + roster verification -> exactly ONE recovery fetch.
    await gate.setFail(true)
    store.handleResume()
    try? await Task.sleep(nanoseconds: 80_000_000)
    let fetchesAfterFailedResume = await counter.count(for: "c1")
    XCTAssertEqual(fetchesAfterFailedResume, initialFetches + 1)
    if case .failed = store.phase {
      // Transient failure within same generation allows explicit retry.
    } else {
      XCTFail("Expected transient .failed phase, got \(store.phase)")
    }

    // Same-generation retry succeeds and restores content.
    await gate.setFail(false)
    store.retry()
    try? await Task.sleep(nanoseconds: 80_000_000)
    let fetchesAfterRetry = await counter.count(for: "c1")
    XCTAssertEqual(fetchesAfterRetry, initialFetches + 2)
    XCTAssertEqual(store.phase, .loaded)
    XCTAssertFalse(store.isContentHidden)
    XCTAssertEqual(store.objectivesByCommodore["c1"]?.first?.id, "o1")

    // Calling handleResume() again when already active & loaded does not duplicate fetch.
    store.handleResume()
    try? await Task.sleep(nanoseconds: 60_000_000)
    let fetchesAfterNoopResume = await counter.count(for: "c1")
    XCTAssertEqual(fetchesAfterNoopResume, initialFetches + 2)

    store.teardown()
  }

  private actor FetchCounter {
    private var counts: [String: Int] = [:]
    func record(_ id: String) { counts[id, default: 0] += 1 }
    func count(for id: String) -> Int { counts[id, default: 0] }
  }

  private actor ToggleFailureGate {
    private var fail = false
    func setFail(_ value: Bool) { fail = value }
    func shouldFail() -> Bool { fail }
  }

  // MARK: - Nonisolated Test Helpers

  private nonisolated static func makeCommodore(id: String, label: String) -> CommodoreSummary {
    CommodoreSummary(
      commodoreId: id,
      alias: nil,
      label: label,
      theaters: [CommodoreTheaterSummary(theaterId: "t1", label: "Main", status: "available")],
      active: true,
      run: CommodoreRunStatus(phase: "idle", step: nil, reason: nil, nextWakeAt: nil),
      last: nil
    )
  }

  private nonisolated static func makeScope(
    sessionKey: String,
    accessGrade: ConsoleAccessGrade = .full,
    commodores: [CommodoreSummary]
  ) -> ObjectiveSessionScope {
    ObjectiveSessionScope(
      activeConsoleId: "console-1",
      accountKey: "acct-1",
      sessionKey: sessionKey,
      accessGrade: accessGrade,
      commodores: commodores
    )
  }

  private nonisolated static func makeObjective(
    id: String,
    commodoreId: String,
    title: String,
    started: Bool = false
  ) -> ObjectiveItem {
    ObjectiveItem(
      id: id,
      commodoreId: commodoreId,
      theaterId: "t1",
      title: title,
      createdAt: 1700000000000,
      hasSession: started,
      commenced: started,
      commander: ObjectiveCommanderInfo(started: started)
    )
  }

  private static func waitUntil(
    timeoutSeconds: TimeInterval = 2.0,
    condition: @MainActor () -> Bool
  ) async {
    let deadline = Date().addingTimeInterval(timeoutSeconds)
    while !condition() && Date() < deadline {
      try? await Task.sleep(nanoseconds: 10_000_000)
    }
  }

  /// F10: Decodes real `fleet-protocol` ObjectiveFollowupBatch payloads where `at` is a numeric
  /// timestamp, `by` is an actor string or object, and item titles live under `snapshot.title`,
  /// alongside `open`/`selected`/`discarded` candidates and all 6 batch item states.
  func testDecodeNonEmptyFollowupBatchesAndCandidateStates() throws {
    let json = #"""
    {
      "id": "obj-1",
      "commodoreId": "c-1",
      "theaterId": "t-1",
      "title": "Inbox follow-up",
      "createdAt": 1765700000000,
      "archived": false,
      "commander": { "started": true },
      "followups": [
        { "id": "f-open", "rev": 2, "state": "open", "title": "Resume upload", "summary": "Retry stuck upload", "userImpact": "Unblocks users" },
        { "id": "f-sel", "rev": 1, "state": "selected", "title": "Picked item", "summary": "Already selected" },
        { "id": "f-disc", "state": "discarded", "title": "Dropped item", "summary": "Discarded trace" }
      ],
      "followupBatches": [
        {
          "id": "batch-num",
          "by": { "kind": "commodore", "commodoreId": "c-1" },
          "at": 1765700005000,
          "items": [
            {
              "candidateId": "f-sel",
              "rev": 1,
              "snapshot": { "title": "Picked item", "summary": "Already selected", "userImpact": "", "fromMission": "m1", "brief": "b", "evidence": [] },
              "state": "failed",
              "objectiveId": null,
              "error": "launch_failed",
              "attempts": 1,
              "settledAt": null
            },
            {
              "candidateId": "f-conf",
              "rev": 1,
              "snapshot": { "title": "Confirming item", "summary": "", "userImpact": "", "fromMission": "m1", "brief": "b", "evidence": [] },
              "state": "confirming",
              "objectiveId": null,
              "error": "request_timeout",
              "attempts": 1,
              "settledAt": null
            }
          ]
        },
        {
          "id": "batch-str",
          "by": "human",
          "at": 1765700010000,
          "items": [
            {
              "candidateId": "f-done",
              "rev": 1,
              "snapshot": { "title": "Created item", "summary": "", "userImpact": "", "fromMission": "m1", "brief": "b", "evidence": [] },
              "state": "created",
              "objectiveId": "obj-child",
              "error": null,
              "attempts": 1,
              "settledAt": 1765700011000
            }
          ]
        }
      ]
    }
    """#

    let decoded = try JSONDecoder().decode(ObjectiveItem.self, from: Data(json.utf8))
    XCTAssertEqual(decoded.followups.map(\.state), ["open", "selected", "discarded"])
    XCTAssertEqual(decoded.followupBatches.count, 2)
    XCTAssertEqual(decoded.followupBatches[0].id, "batch-num")
    XCTAssertEqual(decoded.followupBatches[0].items.map(\.title), ["Picked item", "Confirming item"])
    XCTAssertTrue(decoded.followupBatches[0].items[0].isRetryable)
    XCTAssertTrue(decoded.followupBatches[0].items[1].isRetryable)
    XCTAssertFalse(decoded.followupBatches[0].items[0].isSettled)
    XCTAssertEqual(decoded.followupBatches[1].items[0].title, "Created item")
    XCTAssertFalse(decoded.followupBatches[1].items[0].isRetryable)
    XCTAssertTrue(decoded.followupBatches[1].items[0].isSettled)
  }

  func testDirectObjectiveFallbackOpensArchivedObjectivesAndEnforcesBoundaries() async {
    let endpoint = ConsoleEndpoint(
      origin: "https://127.0.0.1:44321",
      hostname: "127.0.0.1",
      port: 44321,
      label: "Test",
      fingerprint: String(repeating: "A", count: 64)
    )
    let client = PinnedHTTPClient()
    let fullSession = ConsoleSessionHandle(
      activeConsoleId: "c-console",
      accountKey: "acct-1",
      sessionKey: "sess-fb",
      accessGrade: .full,
      endpoint: endpoint,
      client: client,
      onUnauthorized: { _ in }
    )
    let monitoringSession = ConsoleSessionHandle(
      activeConsoleId: "c-console",
      accountKey: "acct-1",
      sessionKey: "sess-ro",
      accessGrade: .monitoring,
      endpoint: endpoint,
      client: client,
      onUnauthorized: { _ in }
    )
    func objectiveBody(
      id: String,
      commodoreId: String,
      archived: Bool,
      done: Bool = false,
      removed: Bool = false
    ) -> Data {
      let doneFragment = done ? #"{"at": 1765000000000, "by": "human"}"# : "null"
      let removedFragment = removed ? #"{"at": 1765000000000, "by": "human"}"# : "null"
      let json = """
      {"objective": {"id": "\(id)", "commodoreId": "\(commodoreId)", "theaterId": "t1", "title": "Goal \(id)", "archived": \(archived), "done": \(doneFragment), "removed": \(removedFragment), "commander": {"started": false}}}
      """
      return Data(json.utf8)
    }

    // Completed archived objective owned by c1 opens read-only.
    let doneBody = objectiveBody(id: "obj-done-arch", commodoreId: "c1", archived: true, done: true)
    let doneResult = await ObjectiveStateTransport.fetchDirectObjective(
      session: fullSession,
      target: ObjectiveTargetKey(commodoreId: "c1", objectiveId: "obj-done-arch"),
      postObjectiveGet: { _ in
        ConsoleJSONResponse(status: 200, body: doneBody)
      }
    )
    if case .archived(let item) = doneResult {
      XCTAssertEqual(item.id, "obj-done-arch")
      XCTAssertTrue(item.isArchived)
      XCTAssertTrue(item.isDone)
    } else {
      XCTFail("Expected .archived, got \(doneResult)")
    }

    // Unfinished archived objective owned by c1 also opens read-only.
    let openBody = objectiveBody(id: "obj-open-arch", commodoreId: "c1", archived: true, done: false)
    let openResult = await ObjectiveStateTransport.fetchDirectObjective(
      session: fullSession,
      target: ObjectiveTargetKey(commodoreId: "c1", objectiveId: "obj-open-arch"),
      postObjectiveGet: { _ in
        ConsoleJSONResponse(status: 200, body: openBody)
      }
    )
    if case .archived(let item) = openResult {
      XCTAssertEqual(item.id, "obj-open-arch")
      XCTAssertFalse(item.isDone)
    } else {
      XCTFail("Expected .archived, got \(openResult)")
    }

    // Foreign owner, removed objective, invalid ID, and 404 fail closed as .missing.
    let foreignBody = objectiveBody(id: "obj-foreign", commodoreId: "c2", archived: true)
    let foreignResult = await ObjectiveStateTransport.fetchDirectObjective(
      session: fullSession,
      target: ObjectiveTargetKey(commodoreId: "c1", objectiveId: "obj-foreign"),
      postObjectiveGet: { _ in
        ConsoleJSONResponse(status: 200, body: foreignBody)
      }
    )
    XCTAssertEqual(foreignResult, .missing)

    let removedBody = objectiveBody(id: "obj-rem", commodoreId: "c1", archived: true, removed: true)
    let removedResult = await ObjectiveStateTransport.fetchDirectObjective(
      session: fullSession,
      target: ObjectiveTargetKey(commodoreId: "c1", objectiveId: "obj-rem"),
      postObjectiveGet: { _ in
        ConsoleJSONResponse(status: 200, body: removedBody)
      }
    )
    XCTAssertEqual(removedResult, .missing)

    let invalidIdResult = await ObjectiveStateTransport.fetchDirectObjective(
      session: fullSession,
      target: ObjectiveTargetKey(commodoreId: "c1", objectiveId: ".."),
      postObjectiveGet: { _ in
        XCTFail("must not send network request for invalid id")
        return ConsoleJSONResponse(status: 500, body: Data())
      }
    )
    XCTAssertEqual(invalidIdResult, .missing)

    let notFoundResult = await ObjectiveStateTransport.fetchDirectObjective(
      session: fullSession,
      target: ObjectiveTargetKey(commodoreId: "c1", objectiveId: "obj-gone"),
      postObjectiveGet: { _ in
        ConsoleJSONResponse(status: 404, body: Data(#"{"error":"unknown_objective"}"#.utf8))
      }
    )
    XCTAssertEqual(notFoundResult, .missing)

    // 401 and monitoring-only sessions fail closed as .blocked.
    let unauthResult = await ObjectiveStateTransport.fetchDirectObjective(
      session: fullSession,
      target: ObjectiveTargetKey(commodoreId: "c1", objectiveId: "obj-401"),
      postObjectiveGet: { _ in ConsoleJSONResponse(status: 401, body: Data()) }
    )
    XCTAssertEqual(unauthResult, .blocked(.unauthorized))

    let roResult = await ObjectiveStateTransport.fetchDirectObjective(
      session: monitoringSession,
      target: ObjectiveTargetKey(commodoreId: "c1", objectiveId: "obj-ro"),
      postObjectiveGet: { _ in
        XCTFail("must not send network request for monitoring session")
        return ConsoleJSONResponse(status: 500, body: Data())
      }
    )
    XCTAssertEqual(roResult, .blocked(.forbidden))

    // Link index recognizes archived objectives for the matching owner only.
    let archiveData = ArchiveSearchDataInput(
      archiveSnapshot: ArchiveSnapshotInput(
        revision: 1,
        total: 2,
        entries: [
          ArchiveEntryInput(
            targetId: "obj-arch-1", rootObjectiveId: "obj-arch-1", commodoreId: "c1",
            theaterId: "t1", theaterLabel: nil, title: "Archived One", archivedAtMs: 1000,
            location: "archived", isCompleted: true, avatarBaseId: 1, avatarTone: nil
          ),
          ArchiveEntryInput(
            targetId: "obj-arch-2", rootObjectiveId: "obj-arch-2", commodoreId: "c2",
            theaterId: "t2", theaterLabel: nil, title: "Foreign Archived", archivedAtMs: 1000,
            location: "archived", isCompleted: false, avatarBaseId: 1, avatarTone: nil
          ),
        ]
      )
    )
    XCTAssertTrue(CommodoreObjectiveLinkIndex.owns(commodoreId: "c1", objectiveId: "obj-arch-1", objectiveStore: nil, archiveData: archiveData))
    XCTAssertFalse(CommodoreObjectiveLinkIndex.owns(commodoreId: "c1", objectiveId: "obj-arch-2", objectiveStore: nil, archiveData: archiveData))
    XCTAssertEqual(
      CommodoreObjectiveLinkIndex.preview(commodoreId: "c1", objectiveId: "obj-arch-1", objectiveStore: nil, archiveData: archiveData)?.title,
      "Archived One"
    )
  }

  func testFlowInitialTabPriorityPreservesUserSelectionFilterAndBackNavigation() async throws {
    let reviewObj = ObjectiveItem(
      id: "o-review", commodoreId: "c1", theaterId: "t1", title: "Review",
      createdAt: 1, hasSession: true, commenced: true,
      commander: ObjectiveCommanderInfo(started: true), awaitingReview: true
    )
    let activeObj = Self.makeObjective(id: "o-active", commodoreId: "c2", title: "Active", started: true)
    let freshObj = Self.makeObjective(id: "o-fresh", commodoreId: "c2", title: "Fresh", started: false)
    let doneObj = ObjectiveItem(
      id: "o-done", commodoreId: "c2", theaterId: "t1", title: "Done",
      createdAt: 1, hasSession: true, commenced: true,
      commander: ObjectiveCommanderInfo(started: true), done: ObjectiveCompletion(at: 2)
    )

    XCTAssertEqual(ObjectiveBrowserScreenState.preferredTab(for: [doneObj, freshObj, activeObj, reviewObj]), .review)
    XCTAssertEqual(ObjectiveBrowserScreenState.preferredTab(for: [doneObj, freshObj, activeObj]), .active)
    XCTAssertEqual(ObjectiveBrowserScreenState.preferredTab(for: [doneObj, freshObj]), .fresh)
    XCTAssertEqual(ObjectiveBrowserScreenState.preferredTab(for: [doneObj]), .done)
    XCTAssertEqual(ObjectiveBrowserScreenState.preferredTab(for: []), .fresh)

    let c1 = Self.makeCommodore(id: "c1", label: "Alpha")
    let c2 = Self.makeCommodore(id: "c2", label: "Beta")
    let scope = Self.makeScope(sessionKey: "s-tab", commodores: [c1, c2])
    let fixture = ObjectiveFetchFixture()
    // Initial sync picks active when only active exists, and stays stable when a new review arrives later.
    fixture.setBoard("c1", [])
    fixture.setBoard("c2", [activeObj])

    let store = ObjectiveBrowserStore(strings: ObjectiveStrings(isKorean: true), coalesceDelayNanoseconds: 0)
    store.rebind(scope: scope, fetcher: fixture.makeFetcher())
    await Self.waitUntil { store.phase == .loaded }

    let screenState = ObjectiveBrowserScreenState()
    screenState.syncInitialTabIfNeeded(from: store)
    XCTAssertEqual(screenState.activeTab, .active)
    XCTAssertTrue(screenState.hasResolvedInitialTab)

    fixture.setBoard("c1", [reviewObj])
    store.refresh(reason: .manual)
    await Self.waitUntil { store.count(in: .review) == 1 }
    screenState.syncInitialTabIfNeeded(from: store)
    XCTAssertEqual(screenState.activeTab, .active)

    // Before a manual tab pick, switching commodore filter re-resolves once for that filter.
    screenState.selectCommodoreFilter("c1", roster: [c1, c2])
    XCTAssertFalse(screenState.hasResolvedInitialTab)
    screenState.syncInitialTabIfNeeded(from: store)
    XCTAssertEqual(screenState.activeTab, .review)

    // Manual tab pick stays fixed across filter changes and board updates.
    screenState.selectTab(.done)
    screenState.selectCommodoreFilter("c2", roster: [c1, c2])
    screenState.syncInitialTabIfNeeded(from: store)
    XCTAssertEqual(screenState.activeTab, .done)
    XCTAssertTrue(screenState.hasUserPickedTab)

    // Opening detail from an auto-selected tab and returning preserves tab, filter, and scroll anchor.
    let reentryState = ObjectiveBrowserScreenState()
    reentryState.selectCommodoreFilter("c2", roster: [c1, c2])
    reentryState.syncInitialTabIfNeeded(from: store)
    XCTAssertEqual(reentryState.activeTab, .active)

    let target = ObjectiveTargetKey(commodoreId: "c2", objectiveId: "o-active")
    reentryState.openObjective(target)
    reentryState.returnToList()
    reentryState.syncInitialTabIfNeeded(from: store)
    XCTAssertEqual(reentryState.activeTab, .active)
    XCTAssertEqual(reentryState.selectedCommodoreFilterId, "c2")
    XCTAssertEqual(reentryState.scrollAnchorKey, target)

    // Session change clears manual pick and resolution latch so the next session auto-selects again.
    reentryState.resetOnSessionChange()
    XCTAssertEqual(reentryState.activeTab, .fresh)
    XCTAssertFalse(reentryState.hasUserPickedTab)
    XCTAssertFalse(reentryState.hasResolvedInitialTab)
    reentryState.syncInitialTabIfNeeded(from: store)
    XCTAssertEqual(reentryState.activeTab, .review)

    store.teardown()
  }

  // MARK: - 13. Board Search, Quick Filters & Multi-Commodore Filter (B-10)

  func testBoardSearchQuickConditionsMultiCommodoreAndQuickBarRetapToggle() async throws {
    let today = "2026-12-22"
    let overdueActive = ObjectiveItem(
      id: "o-overdue", commodoreId: "c1", title: "Ship release notes",
      commenced: true, note: "Prepare changelog for iOS parity",
      commander: ObjectiveCommanderInfo(started: true),
      dueDate: "2026-12-20"
    )
    let futureDue = ObjectiveItem(
      id: "o-due", commodoreId: "c2", title: "Audit accessibility",
      commenced: true, note: "Dynamic Type review",
      commander: ObjectiveCommanderInfo(started: true),
      dueDate: "2026-12-30"
    )
    let reviewNoDue = ObjectiveItem(
      id: "o-review", commodoreId: "c2", title: "Approve criteria",
      commenced: true, note: "Criteria hold note",
      commander: ObjectiveCommanderInfo(started: true),
      awaitingReview: true
    )
    let donePastDue = ObjectiveItem(
      id: "o-done", commodoreId: "c3", title: "Completed past due",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      done: ObjectiveCompletion(at: 100), dueDate: "2026-12-01"
    )

    let c1 = Self.makeCommodore(id: "c1", label: "Alpha")
    let c2 = Self.makeCommodore(id: "c2", label: "Beta")
    let c3 = Self.makeCommodore(id: "c3", label: "Gamma")
    let scope = Self.makeScope(sessionKey: "s-filter", commodores: [c1, c2, c3])
    let fixture = ObjectiveFetchFixture()
    fixture.setBoard("c1", [overdueActive])
    fixture.setBoard("c2", [futureDue, reviewNoDue])
    fixture.setBoard("c3", [donePastDue])

    let store = ObjectiveBrowserStore(strings: ObjectiveStrings(isKorean: true), coalesceDelayNanoseconds: 0)
    store.rebind(scope: scope, fetcher: fixture.makeFetcher())
    await Self.waitUntil { store.phase == .loaded }

    // 1) Quick conditions match console semantics (done items do not count as due/overdue).
    var filter = ObjectiveBoardFilter()
    filter.onlyAttention = true
    XCTAssertEqual(Set(store.filteredObjectives(filter: filter, today: today).map(\.id)), ["o-overdue", "o-review"])

    filter = ObjectiveBoardFilter()
    filter.onlyDue = true
    XCTAssertEqual(Set(store.filteredObjectives(filter: filter, today: today).map(\.id)), ["o-overdue", "o-due"])

    filter = ObjectiveBoardFilter()
    filter.onlyOverdue = true
    XCTAssertEqual(store.filteredObjectives(filter: filter, today: today).map(\.id), ["o-overdue"])

    // 2) Multi-commodore selection + search matching across title, brief, and commodore name.
    filter = ObjectiveBoardFilter()
    filter.selectedCommodoreIds = ["c1", "c2"]
    XCTAssertEqual(Set(store.filteredObjectives(filter: filter, today: today).map(\.id)), ["o-overdue", "o-due", "o-review"])

    // Per-commodore counts ignore commodore filter while respecting search/conditions.
    filter.searchQuery = "changelog"
    XCTAssertEqual(store.filteredObjectives(filter: filter, today: today).map(\.id), ["o-overdue"])
    XCTAssertEqual(store.commodoreObjectiveCounts(filter: filter, today: today), ["c1": 1])

    // Search match excerpt returns brief context only when title/owner did not match directly.
    let briefExcerpt = ObjectiveSearchMatch.cardContextExcerpt(
      title: overdueActive.title,
      note: overdueActive.trimmedNote,
      owner: "Alpha",
      query: "changelog",
      briefLabel: "브리핑",
      contextLabel: "맥락"
    )
    XCTAssertEqual(briefExcerpt?.label, "브리핑")
    XCTAssertTrue(briefExcerpt?.text.contains("changelog") == true)
    XCTAssertNil(
      ObjectiveSearchMatch.cardContextExcerpt(
        title: overdueActive.title,
        note: overdueActive.trimmedNote,
        owner: "Alpha",
        query: "release",
        briefLabel: "브리핑",
        contextLabel: "맥락"
      )
    )

    // 3) Quick commodore bar re-tap clears selection even with a single-commodore roster.
    let screenState = ObjectiveBrowserScreenState()
    screenState.tapQuickCommodore("c1", roster: [c1])
    XCTAssertEqual(screenState.filter.selectedCommodoreIds, ["c1"])
    screenState.tapQuickCommodore("c1", roster: [c1])
    XCTAssertTrue(screenState.filter.selectedCommodoreIds.isEmpty)

    // Multi-select toggle + clearAll + roster reconciliation.
    screenState.toggleCommodoreFilter("c1", roster: [c1, c2, c3])
    screenState.toggleCommodoreFilter("c2", roster: [c1, c2, c3])
    XCTAssertEqual(screenState.filter.selectedCommodoreIds, ["c1", "c2"])
    screenState.reconcileRoster([c1])
    XCTAssertEqual(screenState.filter.selectedCommodoreIds, ["c1"])
    screenState.filter.onlyOverdue = true
    screenState.filter.searchQuery = "ship"
    XCTAssertEqual(screenState.filter.activeFilterCount, 3)
    screenState.clearAllFilters()
    XCTAssertFalse(screenState.filter.isActive)

    store.teardown()
  }

  // MARK: - 14. Board Review Queue Ordering, Filter Parity & Decision Packet State (B-13)

  func testTriageQueueOrderingFilterParityAndLiveAskFeedIsolation() async throws {
    let today = "2026-12-22"

    // Open asks: sorted by `at` ascending, tie-broken by `id` ascending.
    let askLater = ObjectiveOpenAsk(
      id: "ask-b", commodoreId: "c1", at: 200, reason: "Scope check", objectiveId: "o-review",
      questions: [ObjectiveOpenAskQuestion(id: "q1", text: "Include iOS parity?")]
    )
    let askTieB = ObjectiveOpenAsk(
      id: "ask-2", commodoreId: "c2", at: 100, reason: "Confirm rollout", objectiveId: nil,
      questions: [ObjectiveOpenAskQuestion(id: "q1", text: "Roll out today?")]
    )
    let askTieA = ObjectiveOpenAsk(
      id: "ask-1", commodoreId: "c1", at: 100, reason: "Release window", objectiveId: nil,
      questions: [ObjectiveOpenAskQuestion(id: "q1", text: "Pick window")]
    )

    // Triage objectives: personHolds first -> overdue first -> dueDate asc -> no dueDate -> updatedAt desc.
    let objHoldOverdue = ObjectiveItem(
      id: "o-hold-overdue", commodoreId: "c1", title: "Hold overdue",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      awaitingReview: true, dueDate: "2026-12-19", boardUpdatedAt: 10,
      personHolds: [ObjectivePersonHold(target: "review", requestId: nil, reason: "Decide now", at: 10, settled: nil)]
    )
    let objHoldNoDue = ObjectiveItem(
      id: "o-hold-nodue", commodoreId: "c2", title: "Hold no due",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      boardUpdatedAt: 500,
      criteriaProposals: [ObjectiveCriterionProposal(id: "p1", kind: "add", target: nil, text: "New criterion", reason: nil)],
      personHolds: [ObjectivePersonHold(target: "criteria", requestId: nil, reason: "Approve criteria", at: 500, settled: nil)]
    )
    let objOverdueEarly = ObjectiveItem(
      id: "o-overdue-early", commodoreId: "c1", title: "Overdue 12/18",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      dueDate: "2026-12-18", boardUpdatedAt: 20
    )
    let objOverdueLate = ObjectiveItem(
      id: "o-overdue-late", commodoreId: "c2", title: "Overdue 12/20",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      dueDate: "2026-12-20", boardUpdatedAt: 999
    )
    let objReviewDue = ObjectiveItem(
      id: "o-review-due", commodoreId: "c1", title: "Review future due",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      awaitingReview: true, dueDate: "2026-12-28", boardUpdatedAt: 30
    )
    let objReviewNoDueNew = ObjectiveItem(
      id: "o-review-new", commodoreId: "c1", title: "Review no due new",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      awaitingReview: true, boardUpdatedAt: 400
    )
    let objReviewNoDueOld = ObjectiveItem(
      id: "o-review-old", commodoreId: "c2", title: "Review no due old",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      awaitingReview: true, boardUpdatedAt: 100
    )
    let objDoneNotTriage = ObjectiveItem(
      id: "o-done", commodoreId: "c1", title: "Finished",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      done: ObjectiveCompletion(at: 500), dueDate: "2026-12-01"
    )

    let c1 = Self.makeCommodore(id: "c1", label: "Alpha")
    let c2 = Self.makeCommodore(id: "c2", label: "Beta")
    let scope = Self.makeScope(sessionKey: "s-triage", commodores: [c1, c2])
    let fixture = ObjectiveFetchFixture()
    fixture.setBoard("c1", [objReviewNoDueNew, objOverdueEarly, objReviewDue, objHoldOverdue, objDoneNotTriage])
    fixture.setBoard("c2", [objReviewNoDueOld, objOverdueLate, objHoldNoDue])

    let feed = FakeObjectiveFeed(isReady: true)
    let store = ObjectiveBrowserStore(strings: ObjectiveStrings(isKorean: true), coalesceDelayNanoseconds: 0)
    store.rebind(
      scope: scope,
      fetcher: fixture.makeFetcher(),
      eventFeed: feed.asEventFeed(),
      asksFetcher: { cid in
        cid == "c1" ? [askLater, askTieA] : [askTieB]
      }
    )
    await Self.waitUntil { store.phase == .loaded && store.allOpenAsks.count == 3 }

    // 1) Exact ordering: asks (at asc, id asc) -> personHolds -> overdue -> dueDate asc -> updatedAt desc.
    let unfiltered = store.triageSnapshot(filter: ObjectiveBoardFilter(), today: today)
    XCTAssertEqual(unfiltered.unfilteredTotal, 10)
    XCTAssertEqual(unfiltered.filteredTotal, 10)
    XCTAssertEqual(unfiltered.steps.map(\.key), [
      "ask:c1:ask-1",
      "ask:c2:ask-2",
      "ask:c1:ask-b",
      "objective:c1:o-hold-overdue",
      "objective:c2:o-hold-nodue",
      "objective:c1:o-overdue-early",
      "objective:c2:o-overdue-late",
      "objective:c1:o-review-due",
      "objective:c1:o-review-new",
      "objective:c2:o-review-old",
    ])

    // 2) `onlyDue` / `onlyOverdue` MUST exclude open asks so badge & list totals match.
    var dueFilter = ObjectiveBoardFilter()
    dueFilter.onlyDue = true
    let dueSnap = store.triageSnapshot(filter: dueFilter, today: today)
    XCTAssertTrue(dueSnap.asks.isEmpty)
    XCTAssertEqual(dueSnap.filteredTotal, 4)
    XCTAssertEqual(dueSnap.unfilteredTotal, 10)

    var overdueFilter = ObjectiveBoardFilter()
    overdueFilter.onlyOverdue = true
    let overdueSnap = store.triageSnapshot(filter: overdueFilter, today: today)
    XCTAssertTrue(overdueSnap.asks.isEmpty)
    XCTAssertEqual(overdueSnap.objectives.map(\.id), ["o-hold-overdue", "o-overdue-early", "o-overdue-late"])

    // 3) Commodore + search filter applies consistently to asks & objectives, and countsByCommodore ignores commodore filter.
    var searchFilter = ObjectiveBoardFilter()
    searchFilter.selectedCommodoreIds = ["c2"]
    searchFilter.searchQuery = "rollout"
    let searchSnap = store.triageSnapshot(filter: searchFilter, today: today)
    XCTAssertEqual(searchSnap.asks.map(\.ask.id), ["ask-2"])
    XCTAssertTrue(searchSnap.objectives.isEmpty)
    XCTAssertEqual(searchSnap.countsByCommodore, ["c2": 1])

    // 4) Live `.attention(.commodoreState)` feed updates asks and rejects mismatched commodoreId.
    let updatedAskJSON = """
    {"commodoreId":"c1","state":{"asks":[{"id":"ask-live","at":300,"reason":"Live check","objectiveId":null,"questions":[{"id":"q1","text":"Approve?"}]}]}}
    """
    feed.emit(.attention(.commodoreState(commodoreId: "c1", change: "asks", data: Data(updatedAskJSON.utf8))), to: "c1")
    XCTAssertEqual(store.openAsksByCommodore["c1"]?.map(\.id), ["ask-live"])

    let spoofedJSON = """
    {"commodoreId":"c2","state":{"asks":[{"id":"spoof","at":1,"reason":"Bad","questions":[{"id":"q1","text":"X"}]}]}}
    """
    feed.emit(.attention(.commodoreState(commodoreId: "c1", change: "asks", data: Data(spoofedJSON.utf8))), to: "c1")
    XCTAssertEqual(store.openAsksByCommodore["c1"]?.map(\.id), ["ask-live"])

    store.teardown()
  }

  func testDecisionPacketAutoAdvanceResumeWrapGuardAndSubmittingLock() async throws {
    let stepA = ObjectiveTriageStep.objective(ObjectiveItem(
      id: "o-a", commodoreId: "c1", title: "First",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      awaitingReview: true, dueDate: "2026-12-18",
      personHolds: [ObjectivePersonHold(target: "review", requestId: nil, reason: "Review A", at: 1, settled: nil)]
    ))
    let stepB = ObjectiveTriageStep.objective(ObjectiveItem(
      id: "o-b", commodoreId: "c1", title: "Second",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      awaitingReview: true
    ))
    let stepC = ObjectiveTriageStep.objective(ObjectiveItem(
      id: "o-c", commodoreId: "c1", title: "Third",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      awaitingReview: true
    ))

    // Verify default transition guard is at least 500ms.
    XCTAssertGreaterThanOrEqual(ObjectiveDecisionPacketState.defaultTransitionGuardNanoseconds, 500_000_000)

    // Use a fast guard (40ms) to deterministically assert lock-on-transition and automatic release.
    let packet = ObjectiveDecisionPacketState(
      transitionGuardNanoseconds: 40_000_000,
      advancedNoticeNanoseconds: 500_000_000
    )

    packet.start(steps: [stepA, stepB, stepC], focusStepKey: stepB.key, filterSignature: "f1")
    XCTAssertEqual(packet.activeStepKey, stepB.key)
    XCTAssertTrue(packet.isTransitionGuardActive)
    await Self.waitUntil { !packet.isTransitionGuardActive }

    // While submitting, sync MUST NOT auto-advance even if the snapshot drops the current item.
    packet.isSubmitting = true
    packet.sync(steps: [stepA, stepC], filterSignature: "f1")
    XCTAssertEqual(packet.activeStepKey, stepB.key)
    XCTAssertEqual(packet.resolvedCount, 0)

    // Once submission finishes, sync advances to the surviving item at the same index (`stepC`) and re-arms guard.
    packet.isSubmitting = false
    packet.sync(steps: [stepA, stepC], filterSignature: "f1")
    XCTAssertEqual(packet.activeStepKey, stepC.key)
    XCTAssertEqual(packet.resolvedCount, 1)
    XCTAssertTrue(packet.advancedNotice)
    XCTAssertTrue(packet.isTransitionGuardActive)
    await Self.waitUntil { !packet.isTransitionGuardActive }

    // When the last item (`stepC`) is resolved/disappears remotely, wrap around to index 0 (`stepA`).
    packet.sync(steps: [stepA], filterSignature: "f1")
    XCTAssertEqual(packet.activeStepKey, stepA.key)
    XCTAssertEqual(packet.resolvedCount, 2)
    XCTAssertTrue(packet.isTransitionGuardActive)
    await Self.waitUntil { !packet.isTransitionGuardActive }

    // Filter switch removing the active item reconciles WITHOUT incrementing resolvedCount or showing advancedNotice.
    packet.sync(steps: [stepB], filterSignature: "f2")
    XCTAssertEqual(packet.activeStepKey, stepB.key)
    XCTAssertEqual(packet.resolvedCount, 2)
    XCTAssertFalse(packet.advancedNotice)

    // Already-resolved error classification distinguishes 404/unknown_* from objective_busy/transient failures.
    XCTAssertTrue(ObjectiveTriageQueue.isAlreadyResolvedError(.serverCode("unknown_proposal")))
    XCTAssertTrue(ObjectiveTriageQueue.isAlreadyResolvedError(.serverCode("objective_done")))
    XCTAssertTrue(ObjectiveTriageQueue.isAlreadyResolvedError(.load(.httpStatus(404))))
    XCTAssertFalse(ObjectiveTriageQueue.isAlreadyResolvedError(.serverCode("objective_busy")))
    XCTAssertFalse(ObjectiveTriageQueue.isAlreadyResolvedError(.serverCode("followup_changed")))
    XCTAssertFalse(ObjectiveTriageQueue.isAlreadyResolvedError(.load(.client(.unreachable))))

    // Stale skip advances quietly to nil when the final item is skipped.
    packet.skipStaleStep(in: [stepB], filterSignature: "f2")
    XCTAssertNil(packet.activeStepKey)
    XCTAssertEqual(packet.resolvedCount, 3)

    // Direct resumeReviewKey wrap-around verification.
    XCTAssertEqual(
      ObjectiveTriageQueue.resumeReviewKey(keys: ["k0", "k1", "k2"], index: 2, available: ["k0", "k1"]),
      "k0"
    )
    XCTAssertNil(ObjectiveTriageQueue.resumeReviewKey(keys: ["k0", "k1"], index: 0, available: []))
  }

  // MARK: - 15. B-22 Followups/Origin, B-20 Annotations/Source/Links & Detail Folding

  func testFollowupEvidenceOriginCriterionSourceLinksAndDetailFolding() throws {
    let json = """
    {
      "objectives": [
        {
          "id": "obj-child",
          "commodoreId": "c1",
          "theaterId": "t1",
          "title": "Child follow-up",
          "createdAt": 1000,
          "commenced": true,
          "planning": false,
          "note": "Brief body",
          "commander": { "sessionName": "cmd", "started": true },
          "done": null,
          "awaitingHandoff": false,
          "awaitingReview": true,
          "handoff": null,
          "today": false,
          "origin": {
            "objectiveId": "obj-parent",
            "title": "Parent objective",
            "candidateId": "cand-0",
            "userImpact": "Users keep draft state across retries"
          },
          "criteria": [
            { "id": "cr-add", "text": "Verify https://example.com/spec passes", "by": "commander" },
            { "id": "cr-rev", "text": "Keep retry batch id", "by": "commander", "met": "Checked in test" }
          ],
          "criteriaProposals": [
            {
              "id": "p1",
              "kind": "add",
              "text": "New check",
              "reason": "Needed for safety",
              "annotation": "Keep threshold strict",
              "annotationBy": "human"
            }
          ],
          "actions": [
            {
              "id": "act-1",
              "at": 1100,
              "by": { "kind": "commodore", "commodoreId": "c1" },
              "kind": "criteria-approved",
              "proposal": { "id": "old-p1", "kind": "add", "text": "Verify https://example.com/spec passes" }
            },
            {
              "id": "act-2",
              "at": 1200,
              "by": "human",
              "kind": "criteria-approved",
              "proposal": { "id": "old-p2", "kind": "revise", "target": "cr-rev", "text": "Keep retry batch id" }
            }
          ],
          "personHolds": [
            { "target": "criteria", "reason": "Threshold is human call", "at": 1300, "settled": null },
            { "target": "review", "reason": "Verify user impact", "at": 1350, "settled": null },
            { "target": "followup", "reason": "Pick next priority", "at": 1400, "settled": null }
          ],
          "followups": [
            {
              "id": "f1",
              "state": "open",
              "title": "Harden upload resume",
              "summary": "Keep chunk offset",
              "rev": 2,
              "userImpact": "No lost uploads on reconnect",
              "brief": "Preserve chunk cursor across reconnects.",
              "evidence": [
                { "kind": "file", "path": "src/upload.swift", "line": 42, "note": "Retry loop" },
                { "kind": "command", "text": "xcodebuild test", "note": "Repro command" },
                { "kind": "file", "path": "/etc/passwd", "note": "Unsafe absolute" },
                { "kind": "file", "path": "../escape.txt", "note": "Unsafe traversal" },
                { "kind": "artifact", "path": "~/home.log", "note": "Unsafe home" }
              ]
            },
            {
              "id": "f2",
              "state": "discarded",
              "title": "Old idea",
              "summary": "Dropped",
              "userImpact": "Should be stripped",
              "brief": "Should be stripped",
              "evidence": [{ "kind": "command", "text": "echo hi" }]
            }
          ],
          "followupBatches": [
            {
              "id": "b-old",
              "at": 100,
              "items": [{ "candidateId": "c-old", "title": "Older", "state": "created", "objectiveId": "obj-next-1" }]
            },
            {
              "id": "b-new",
              "at": 200,
              "items": [{ "candidateId": "c-new", "title": "Newer", "state": "failed", "error": "request_timeout" }]
            }
          ],
          "members": [],
          "missions": [],
          "decisions": [],
          "results": [],
          "removed": null
        }
      ],
      "launch": { "available": true }
    }
    """

    let decoded = try ObjectiveStateTransport.decode(ConsoleJSONResponse(status: 200, body: Data(json.utf8)))
    let item = try XCTUnwrap(decoded.objectives.first)

    // B-22: origin + sanitized follow-up evidence + stripped discarded details.
    XCTAssertEqual(item.origin?.objectiveId, "obj-parent")
    XCTAssertEqual(item.origin?.trimmedTitle, "Parent objective")
    XCTAssertEqual(item.origin?.trimmedUserImpact, "Users keep draft state across retries")

    let openFollowup = try XCTUnwrap(item.followups.first { $0.id == "f1" })
    XCTAssertEqual(openFollowup.evidence.count, 2)
    XCTAssertEqual(openFollowup.evidence[0].displayCode, "src/upload.swift:42")
    XCTAssertEqual(openFollowup.evidence[1].displayCode, "xcodebuild test")

    let discardedFollowup = try XCTUnwrap(item.followups.first { $0.id == "f2" })
    XCTAssertNil(discardedFollowup.trimmedBrief)
    XCTAssertNil(discardedFollowup.trimmedUserImpact)
    XCTAssertTrue(discardedFollowup.evidence.isEmpty)

    // B-22: order-independent batch key for idempotent retry on multi-select.
    let target = ObjectiveTargetKey(commodoreId: "c1", objectiveId: "obj-child")
    let key1 = ObjectiveCompleteConfirmationSheet.batchKey(
      target: target,
      selections: [ObjectiveFollowupSelection(id: "f2", rev: 1), ObjectiveFollowupSelection(id: "f1", rev: 2)]
    )
    let key2 = ObjectiveCompleteConfirmationSheet.batchKey(
      target: target,
      selections: [ObjectiveFollowupSelection(id: "f1", rev: 2), ObjectiveFollowupSelection(id: "f2", rev: 1)]
    )
    XCTAssertEqual(key1, key2)

    // B-20: criterion proposal annotation decoding + 300-char cap + empty-string delete payload.
    XCTAssertEqual(item.criteriaProposals.first?.trimmedAnnotation, "Keep threshold strict")
    let longAnnotation = String(repeating: "a", count: 350)
    let cappedReq = ObjectiveCriterionAnnotateRequest(
      objectiveId: "obj-child",
      proposalId: "p1",
      annotation: longAnnotation,
      language: "ko"
    )
    XCTAssertEqual(cappedReq.annotation.count, 300)
    let deleteReq = ObjectiveCriterionAnnotateRequest(
      objectiveId: "obj-child",
      proposalId: "p1",
      annotation: "   ",
      language: "en"
    )
    XCTAssertEqual(deleteReq.annotation, "")

    // B-20: criterion source & approver attribution + livePersonHoldEntries preserving every target's reason.
    let koStrings = ObjectiveStrings(isKorean: true)
    let enStrings = ObjectiveStrings(isKorean: false)
    let crAdd = item.criteria[0]
    let crRev = item.criteria[1]
    XCTAssertEqual(
      koStrings.criterionSourceLabel(by: crAdd.by, approver: item.criterionApprover(for: crAdd)),
      "지휘관 제안 · 사령관이 승인함"
    )
    XCTAssertEqual(
      enStrings.criterionSourceLabel(by: crAdd.by, approver: item.criterionApprover(for: crAdd)),
      "Proposed by Commander · Approved by Commodore"
    )
    XCTAssertEqual(
      koStrings.criterionSourceLabel(by: crRev.by, approver: item.criterionApprover(for: crRev)),
      "지휘관 제안"
    )
    XCTAssertEqual(item.livePersonHoldEntries.map(\.target), ["criteria", "review", "followup"])
    XCTAssertEqual(item.livePersonHoldEntries.map(\.reason), [
      "Threshold is human call",
      "Verify user impact",
      "Pick next priority",
    ])

    // B-20: safe external linkification rejects paired console origin and non-http schemes.
    let linked = ObjectiveLinkText.attributed(
      "Docs https://example.com/spec and console https://console.local:47470/secret",
      pairedConsoleOrigin: "https://console.local:47470"
    )
    let extractedLinks = linked.runs.compactMap(\.link).map(\.absoluteString)
    XCTAssertEqual(extractedLinks, ["https://example.com/spec"])

    // Detail folding defaults match command-board-detail-fold.ts + auto-expand on criteria proposals/holds.
    let freshObj = ObjectiveItem(id: "o1", commodoreId: "c1", title: "Fresh")
    let activeObj = ObjectiveItem(id: "o2", commodoreId: "c1", title: "Active", commenced: true, commander: ObjectiveCommanderInfo(started: true))
    let activeWithProposal = ObjectiveItem(
      id: "o3", commodoreId: "c1", title: "Active + Proposal",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      criteriaProposals: [ObjectiveCriterionProposal(id: "p1", kind: "add", text: "Check")]
    )
    let doneObj = ObjectiveItem(id: "o4", commodoreId: "c1", title: "Done", commenced: true, commander: ObjectiveCommanderInfo(started: true), done: ObjectiveCompletion(at: 10))

    var fold = ObjectiveDetailFoldState()
    XCTAssertTrue(fold.isOpen(.brief, for: freshObj))
    XCTAssertFalse(fold.isOpen(.evidence, for: freshObj))
    XCTAssertFalse(fold.isOpen(.brief, for: activeObj))
    XCTAssertFalse(fold.isOpen(.criteria, for: activeObj))
    XCTAssertTrue(fold.isOpen(.missions, for: activeObj))
    XCTAssertTrue(fold.isOpen(.criteria, for: activeWithProposal))
    XCTAssertFalse(fold.isOpen(.missions, for: doneObj))
    XCTAssertTrue(fold.isOpen(.evidence, for: doneObj))

    // Toggling back to default clears the override so column transitions keep following defaults.
    fold.toggle(.brief, for: activeObj)
    XCTAssertTrue(fold.isOpen(.brief, for: activeObj))
    XCTAssertEqual(fold.overrides[.brief], true)
    fold.toggle(.brief, for: activeObj)
    XCTAssertNil(fold.overrides[.brief])
  }

  // MARK: - 16. B-19 Mission States & B-18 Member Roster / Launch Wire Contracts

  func testMissionStatesParityAndMemberRosterLaunchContracts() throws {
    let m1Done = ObjectiveMission(id: "ms1", title: "Setup", text: "Done", done: true)
    let m2ReadyFirst = ObjectiveMission(id: "ms2", title: "Implement", text: "First ready for worker", done: false, prerequisites: ["ms1"], member: "mem-1")
    let m3ReadySecond = ObjectiveMission(id: "ms3", title: "Polish", text: "Second ready for same worker", done: false, prerequisites: ["ms1"], member: "mem-1")
    let m4Blocked = ObjectiveMission(id: "ms4", title: "Ship", text: "Waiting on ms2", done: false, prerequisites: ["ms2"], member: "mem-1")
    let m5Unplaced = ObjectiveMission(id: "ms5", title: "Unplaced", text: "No prereqs yet", done: false, member: "mem-1", unplaced: true)
    let m6FailedOwner = ObjectiveMission(id: "ms6", title: "Audit", text: "Ready but owner failed", done: false, prerequisites: ["ms1"], member: "mem-fail")

    let worker = ObjectiveMember(id: "mem-1", role: "Worker", sessionName: "s-1", model: "opus", effort: "high")
    let failedWorker = ObjectiveMember(
      id: "mem-fail",
      role: "Auditor",
      sessionName: "s-2",
      outcome: "failed",
      failure: ObjectiveMemberFailure(error: "turn_error", errorDetails: "OOM", consecutiveFailures: 2),
      noReportTool: true
    )

    let obj = ObjectiveItem(
      id: "obj-1",
      commodoreId: "c1",
      title: "Parity test",
      commenced: true,
      commander: ObjectiveCommanderInfo(sessionName: "cmd", model: "opus", effort: "high", started: true),
      members: [worker, failedWorker],
      missions: [m1Done, m2ReadyFirst, m3ReadySecond, m4Blocked, m5Unplaced, m6FailedOwner]
    )

    // 1) `resolveDockStates`: only the FIRST ready mission for a running/background owner gets `.running`,
    //    second ready mission stays `.ready`, blocked stays `.blocked`, unplaced stays `.unplaced`,
    //    and a ready mission whose owner has `outcome == "failed"` promotes to `.error`.
    let states = ObjectiveMissionStates.resolveDockStates(for: obj) { ownerId in
      if ownerId == "mem-1" { return "background" }
      return "idle"
    }
    XCTAssertEqual(states["ms1"], .done)
    XCTAssertEqual(states["ms2"], .running)
    XCTAssertEqual(states["ms3"], .ready)
    XCTAssertEqual(states["ms4"], .blocked)
    XCTAssertEqual(states["ms5"], .unplaced)
    XCTAssertEqual(states["ms6"], .error)

    // Awaiting activity maps to `.awaiting` on the first ready mission only.
    let awaitingStates = ObjectiveMissionStates.resolveDockStates(for: obj) { ownerId in
      ownerId == "mem-1" ? "awaiting" : "idle"
    }
    XCTAssertEqual(awaitingStates["ms2"], .awaiting)
    XCTAssertEqual(awaitingStates["ms3"], .ready)

    // 2) `ObjectiveMemberPatchRequest` encodes explicit JSON `null` for `.clear` (routing / clear brief) and omits `.omit`.
    let clearLaunchData = try JSONEncoder().encode(
      ObjectiveMemberPatchRequest(objectiveId: "obj-1", memberId: "mem-1", launch: .clear, language: "ko")
    )
    let clearLaunchObj = try XCTUnwrap(try JSONSerialization.jsonObject(with: clearLaunchData) as? [String: Any])
    let clearPatch = try XCTUnwrap(clearLaunchObj["patch"] as? [String: Any])
    XCTAssertTrue(clearPatch["launch"] is NSNull)
    XCTAssertNil(clearPatch["role"])
    XCTAssertNil(clearPatch["brief"])

    let setLaunchData = try JSONEncoder().encode(
      ObjectiveMemberPatchRequest(
        objectiveId: "obj-1",
        memberId: "mem-1",
        brief: .clear,
        launch: .set(ObjectiveMemberLaunch(model: "sonnet", effort: "medium")),
        language: "en"
      )
    )
    let setLaunchObj = try XCTUnwrap(try JSONSerialization.jsonObject(with: setLaunchData) as? [String: Any])
    let setPatch = try XCTUnwrap(setLaunchObj["patch"] as? [String: Any])
    XCTAssertTrue(setPatch["brief"] is NSNull)
    let launchDict = try XCTUnwrap(setPatch["launch"] as? [String: Any])
    XCTAssertEqual(launchDict["mode"] as? String, "model")
    XCTAssertEqual(launchDict["model"] as? String, "sonnet")
    XCTAssertEqual(launchDict["effort"] as? String, "medium")

    // 3) Launch model roster parsing & display label formatting.
    let rosterJSON = """
    {
      "roster": [
        {
          "id": "anthropic",
          "label": "Claude",
          "rows": [
            {
              "id": "claude-opus",
              "label": "Opus",
              "launch": { "model": "opus", "effort": "high" },
              "chips": [
                { "id": "low", "label": "LOW", "launch": { "effort": "low" } },
                { "id": "high", "label": "HIGH", "launch": { "effort": "high" } }
              ]
            }
          ]
        }
      ]
    }
    """
    let roster = try ObjectiveLaunchRosterParser.parse(from: Data(rosterJSON.utf8))
    XCTAssertEqual(roster.count, 1)
    XCTAssertEqual(
      ObjectiveLaunchRosterParser.displayLabel(
        model: "claude-gateway--opus",
        effort: "high",
        roster: roster,
        defaultModelLabel: "기본",
        autoEffortLabel: "자동"
      ),
      "Opus · HIGH"
    )
    XCTAssertEqual(
      ObjectiveLaunchRosterParser.displayLabel(
        model: nil,
        effort: nil,
        roster: roster,
        defaultModelLabel: "기본",
        autoEffortLabel: "자동"
      ),
      "기본 · 자동"
    )

    // 4) Member diagnostics & next switch failure cause decoding.
    let memberJSON = """
    {
      "objectives": [
        {
          "id": "obj-diag",
          "commodoreId": "c1",
          "title": "Diag",
          "commander": {
            "sessionName": "cmd",
            "model": "opus",
            "effort": "high",
            "started": true,
            "next": {
              "model": "sonnet",
              "effort": "medium",
              "failed": "coordinates_apply_failed",
              "cause": { "message": "context window exceeded", "errorClass": "control_request_failed", "exitCode": 1 }
            }
          },
          "members": [
            {
              "id": "m-err",
              "role": "Verifier",
              "brief": "Check edge cases",
              "sessionName": "s-err",
              "model": "opus",
              "effort": "high",
              "outcome": "failed",
              "launch": { "mode": "model", "model": "opus", "effort": "high" },
              "failure": {
                "error": "rate_limit",
                "error_details": "429 too many requests",
                "last_assistant_message": "Retrying...",
                "consecutiveFailures": 3
              },
              "noReportTool": true
            }
          ]
        }
      ]
    }
    """
    let diagDecoded = try ObjectiveStateTransport.decode(ConsoleJSONResponse(status: 200, body: Data(memberJSON.utf8)))
    let diagObj = try XCTUnwrap(diagDecoded.objectives.first)
    XCTAssertEqual(diagObj.commander.next?.isFailed, true)
    XCTAssertEqual(diagObj.commander.next?.cause?.message, "context window exceeded")
    XCTAssertEqual(diagObj.commander.next?.cause?.metadataSummary, "control_request_failed · exit 1")
    let diagMember = try XCTUnwrap(diagObj.members.first)
    XCTAssertTrue(diagMember.hasDiagnosticWarning)
    XCTAssertEqual(diagMember.failure?.consecutiveFailures, 3)
    XCTAssertTrue(diagMember.failure?.rawDiagnosticText.contains("429 too many requests") == true)
    XCTAssertEqual(diagMember.noReportTool, true)
  }

  // MARK: - 17. Due Date Patch, Retro Refs Resolution, PR Meta & Archived Finished Fail-Closed (Stage 4)

  func testStage4DueDatePatchRetroRefsAndArchivedFinishedFailClosed() async throws {
    // 0) ObjectiveRecordCreateRequest includes session.harness = "claude-code" without model/account overrides.
    let createReq = ObjectiveRecordCreateRequest(
      commodoreId: "c1",
      theaterId: "t1",
      title: "Launch ready",
      language: "ko"
    )
    let createData = try JSONEncoder().encode(createReq)
    let createObj = try XCTUnwrap(JSONSerialization.jsonObject(with: createData) as? [String: Any])
    XCTAssertEqual(createObj["dormantBorn"] as? Bool, true)
    XCTAssertEqual(createObj["objectiveLanguage"] as? String, "ko")
    let createSession = try XCTUnwrap(createObj["session"] as? [String: Any])
    XCTAssertEqual(createSession["harness"] as? String, "claude-code")
    XCTAssertEqual(createSession.keys.sorted(), ["harness"])

    // 1) ObjectivePatchPayload encodes dueDate as explicit null on .clear, string on .set, omitted on .omit.
    let clearData = try JSONEncoder().encode(ObjectivePatchPayload(dueDate: .clear))
    let clearObj = try XCTUnwrap(JSONSerialization.jsonObject(with: clearData) as? [String: Any])
    XCTAssertTrue(clearObj.keys.contains("dueDate"))
    XCTAssertTrue(clearObj["dueDate"] is NSNull)

    let setData = try JSONEncoder().encode(ObjectivePatchPayload(dueDate: .set("2026-12-31")))
    let setObj = try XCTUnwrap(JSONSerialization.jsonObject(with: setData) as? [String: Any])
    XCTAssertEqual(setObj["dueDate"] as? String, "2026-12-31")

    let omitData = try JSONEncoder().encode(ObjectivePatchPayload(title: "Keep due"))
    let omitObj = try XCTUnwrap(JSONSerialization.jsonObject(with: omitData) as? [String: Any])
    XCTAssertFalse(omitObj.keys.contains("dueDate"))

    // 2) Decoding attachments, retrospectiveRefs, extensions, handoff.by, and PR observation error/stale/mission link.
    let wireJSON = """
    {
      "objectives": [
        {
          "id": "obj-cur",
          "commodoreId": "c1",
          "theaterId": "t1",
          "title": "Current Objective",
          "commenced": false,
          "note": "## Scope\\n- Item A",
          "attachments": [
            { "id": "att-1", "n": 1, "name": "wire.png", "type": "image/png", "bytes": 4096, "width": 800, "height": 600, "at": 100 }
          ],
          "retrospectiveRefs": [
            { "sourceObjectiveId": "obj-src", "handoffAt": 1000, "index": 0 },
            { "sourceObjectiveId": "obj-src", "handoffAt": 2000, "index": 0 },
            { "sourceObjectiveId": "obj-src", "handoffAt": 2000, "index": 9 }
          ],
          "missions": [
            { "id": "m1", "title": "First done", "text": "body", "done": true },
            { "id": "m2", "title": "Second done", "text": "body", "done": true }
          ],
          "results": [
            {
              "id": "r-pr",
              "kind": "pr",
              "sourceMissionId": "m2",
              "url": "https://github.com/org/repo/pull/42",
              "owner": "org",
              "repo": "repo",
              "number": 42,
              "observation": {
                "state": "error",
                "checkedAt": 500,
                "stale": true,
                "error": { "code": "rate_limited" },
                "lastSuccess": { "state": "open", "checkedAt": 400 }
              }
            }
          ],
          "handoff": { "at": 3000, "by": "human" }
        },
        {
          "id": "obj-src",
          "commodoreId": "c1",
          "title": "Source Objective",
          "archived": true,
          "done": { "at": 2500 },
          "handoff": {
            "at": 2000,
            "by": "commander",
            "retrospective": {
              "wentWell": [],
              "fellShort": [
                { "point": "Missed empty state", "ifOnly": "Check zero items first" }
              ]
            }
          },
          "extensions": [
            {
              "n": 1,
              "at": 1500,
              "previousHandoff": {
                "at": 1000,
                "retrospective": {
                  "wentWell": [],
                  "fellShort": [
                    { "point": "Late verification", "ifOnly": "Run simulator earlier" }
                  ]
                }
              }
            }
          ]
        }
      ]
    }
    """
    let decoded = try ObjectiveStateTransport.decode(ConsoleJSONResponse(status: 200, body: Data(wireJSON.utf8)))
    let current = try XCTUnwrap(decoded.objectives.first { $0.id == "obj-cur" })
    let source = try XCTUnwrap(decoded.objectives.first { $0.id == "obj-src" })

    XCTAssertEqual(current.attachments.count, 1)
    XCTAssertEqual(current.attachments.first?.n, 1)
    XCTAssertEqual(current.latestCompletedMissionTitle, "Second done")
    XCTAssertTrue(current.shouldShowRetroRefsBadge)
    XCTAssertEqual(current.missionNumber(for: "m2"), 2)
    XCTAssertEqual(current.handoff?.isByCommander, false)
    XCTAssertEqual(current.results.first?.observation?.stale, true)
    XCTAssertEqual(current.results.first?.observation?.errorCode, "rate_limited")
    XCTAssertEqual(current.results.first?.observation?.lastSuccess?.state, "open")
    XCTAssertTrue(ObjectiveDetailFoldState.defaultOpen(for: .retroRefs, objective: current))

    // 3) Retro refs resolution across current handoff & extensions.previousHandoff + missing index accounting.
    let groups = ObjectiveRetroRefsResolver.groupBySource(current.retrospectiveRefs)
    XCTAssertEqual(groups.count, 1)
    XCTAssertTrue(ObjectiveRetroRefsResolver.isValidSource(source, for: current))
    XCTAssertFalse(ObjectiveRetroRefsResolver.isValidSource(current, for: current))
    let resolved = ObjectiveRetroRefsResolver.resolveSourcePairs(source: source, refs: groups[0].refs)
    XCTAssertEqual(resolved.pairs.map(\.point), ["Late verification", "Missed empty state"])
    XCTAssertEqual(resolved.missingCount, 1)

    // 4) Archived completed objectives load, filter active/foreign rows, and clear fail-closed on gap.
    let c1 = Self.makeCommodore(id: "c1", label: "Alpha")
    let scope = Self.makeScope(sessionKey: "s-finished", commodores: [c1])
    let activeDone = ObjectiveItem(
      id: "o-active-done", commodoreId: "c1", title: "Active Done",
      commenced: true, commander: ObjectiveCommanderInfo(started: true),
      done: ObjectiveCompletion(at: 100)
    )
    let archivedDone = ObjectiveItem(
      id: "o-arch-done", commodoreId: "c1", title: "Archived Done",
      archived: true, commenced: true, commander: ObjectiveCommanderInfo(started: true),
      done: ObjectiveCompletion(at: 200)
    )
    let foreignDone = ObjectiveItem(
      id: "o-foreign-done", commodoreId: "c2", title: "Foreign Done",
      archived: true, commenced: true, commander: ObjectiveCommanderInfo(started: true),
      done: ObjectiveCompletion(at: 300)
    )

    let fixture = ObjectiveFetchFixture()
    fixture.setBoard("c1", [activeDone])
    let feed = FakeObjectiveFeed(isReady: true)
    let store = ObjectiveBrowserStore(strings: ObjectiveStrings(isKorean: true), coalesceDelayNanoseconds: 0)
    store.rebind(
      scope: scope,
      fetcher: fixture.makeFetcher(),
      eventFeed: feed.asEventFeed(),
      finishedFetcher: { _, _ in [activeDone, archivedDone, foreignDone] }
    )
    await Self.waitUntil { store.phase == .loaded }

    store.loadFinishedObjectives(commodoreId: "c1")
    await Self.waitUntil { store.archivedFinishedObjectives(for: "c1").map(\.id) == ["o-arch-done"] }
    XCTAssertEqual(store.archivedFinishedObjectives(for: "c1").map(\.id), ["o-arch-done"])

    feed.broadcast(.gap)
    await Self.waitUntil { store.phase == .reconnecting }
    XCTAssertTrue(store.archivedFinishedObjectives(for: "c1").isEmpty)
    XCTAssertTrue(store.finishedArchivedByCommodore.isEmpty)

    store.teardown()
  }
}

// MARK: - Concurrency-Safe Test Doubles

private final class ObjectiveFetchFixture: @unchecked Sendable {
  private let lock = NSLock()
  private var boards: [String: [ObjectiveItem]] = [:]
  private var errors: [String: ObjectiveLoadError] = [:]
  private var failOnceErrors: [String: ObjectiveLoadError] = [:]
  private var gates: [String: ObjectiveAsyncGate] = [:]
  private var counts: [String: Int] = [:]

  func setBoard(_ commodoreId: String, _ items: [ObjectiveItem]) {
    lock.withLock { boards[commodoreId] = items }
  }

  func setError(_ commodoreId: String, _ error: ObjectiveLoadError?) {
    lock.withLock { errors[commodoreId] = error }
  }

  func setFailOnce(_ commodoreId: String, _ error: ObjectiveLoadError) {
    lock.withLock { failOnceErrors[commodoreId] = error }
  }

  func setGate(_ commodoreId: String, _ gate: ObjectiveAsyncGate?) {
    lock.withLock { gates[commodoreId] = gate }
  }

  func fetchCount(for commodoreId: String) -> Int {
    lock.withLock { counts[commodoreId] ?? 0 }
  }

  func makeFetcher() -> ObjectiveStateFetcher {
    { [self] commodoreId, _ in
      let (gate, error, failOnce, items) = lock.withLock {
        counts[commodoreId, default: 0] += 1
        let once = failOnceErrors.removeValue(forKey: commodoreId)
        return (gates[commodoreId], errors[commodoreId], once, boards[commodoreId] ?? [])
      }
      if let gate {
        await gate.wait()
      }
      if let failOnce {
        throw failOnce
      }
      if let error {
        throw error
      }
      return ObjectiveBoardResponse(objectives: items, launch: ObjectiveLaunchAvailability(available: true))
    }
  }
}

@MainActor
private final class FakeObjectiveFeed {
  var isReady: Bool
  private var listeners: [UUID: (commodoreId: String, receive: @MainActor @Sendable (ConversationEvent) -> Void)] = [:]

  var activeSubscriptionCount: Int { listeners.count }

  init(isReady: Bool) {
    self.isReady = isReady
  }

  func asEventFeed() -> ObjectiveEventFeed {
    ObjectiveEventFeed(
      isReady: { [weak self] in self?.isReady ?? false },
      subscribe: { [weak self] commodoreId, receive in
        let token = UUID()
        self?.listeners[token] = (commodoreId, receive)
        return { [weak self] in
          self?.listeners.removeValue(forKey: token)
        }
      }
    )
  }

  func emit(_ event: ConversationEvent, to commodoreId: String) {
    for listener in listeners.values where listener.commodoreId == commodoreId {
      listener.receive(event)
    }
  }

  func broadcast(_ event: ConversationEvent) {
    for listener in Array(listeners.values) {
      listener.receive(event)
    }
  }
}

private final class ObjectiveAsyncGate: @unchecked Sendable {
  private let lock = NSLock()
  private var isOpen = false
  private var continuations: [CheckedContinuation<Void, Never>] = []
  let entered = XCTestExpectation(description: "objective fetch started")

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
    for continuation in pending {
      continuation.resume()
    }
  }
}

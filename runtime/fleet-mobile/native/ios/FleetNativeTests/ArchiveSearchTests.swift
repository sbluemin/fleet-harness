import Foundation
import XCTest
@testable import FleetNative

@MainActor
final class ArchiveSearchTests: XCTestCase {

  // MARK: - Test Helpers

  private func makeScope(
    consoleId: String = "console-1",
    accountKey: String = "acct-1",
    generation: String = "gen-1"
  ) -> ArchiveSearchScopeKey {
    ArchiveSearchScopeKey(consoleId: consoleId, accountKey: accountKey, sessionGeneration: generation)
  }

  private func makeContext(
    scope: ArchiveSearchScopeKey? = nil,
    isSessionValid: Bool = true,
    hasFullAccess: Bool = true,
    isMonitoring: Bool = false,
    isForegroundActive: Bool = true,
    isWindowFocused: Bool = true,
    isConnected: Bool = true,
    validCommodoreIds: Set<String> = ["cmd-1", "cmd-2"]
  ) -> ArchiveSearchAccessContext {
    ArchiveSearchAccessContext(
      scope: scope ?? makeScope(),
      isSessionValid: isSessionValid,
      hasFullAccess: hasFullAccess,
      isMonitoring: isMonitoring,
      isForegroundActive: isForegroundActive,
      isWindowFocused: isWindowFocused,
      isConnected: isConnected,
      validCommodoreIds: validCommodoreIds
    )
  }

  private func makeCallbacks(
    onOpenCommodore: @escaping @MainActor (String, String?) -> Void = { _, _ in },
    onOpenTaskForce: @escaping @MainActor (String) -> Void = { _ in },
    onOpenObjectiveConversation: @escaping @MainActor (String, String) -> Void = { _, _ in },
    onOpenFreshObjectiveInfo: @escaping @MainActor (String, String) -> Void = { _, _ in },
    onOpenArchivedFinishedReadOnly: @escaping @MainActor (String, String) -> Void = { _, _ in },
    onOpenArchiveFromReceipt: @escaping @MainActor () -> Void = {},
    onReturnToDeparture: @escaping @MainActor (ArchiveSearchDeparture) -> Void = { _ in },
    onRefreshArchive: @escaping @Sendable (ArchiveSearchScopeKey) async throws -> ArchiveSnapshotInput = { _ in
      ArchiveSnapshotInput(revision: 1, total: 0, entries: [])
    },
    onRefreshGeneralObjectives: @escaping @Sendable (ArchiveSearchScopeKey) async -> Void = { _ in },
    onRestoreCluster: @escaping @Sendable (ArchiveRestoreRequest, ArchiveSearchScopeKey) async throws -> ArchiveRestoreOutcome = { req, _ in
      ArchiveRestoreOutcome(targetId: req.targetId, rootObjectiveId: req.rootObjectiveId, restoredIds: [req.targetId])
    },
    onArchiveStandaloneObjective: @escaping @Sendable (String, String, ArchiveSearchScopeKey) async throws -> Void = { _, _, _ in },
    onArchiveRootRecord: @escaping @Sendable (String, String, String, ArchiveSearchScopeKey) async throws -> ArchiveReceipt = { commodoreId, targetId, title, scope in
      ArchiveReceipt(commodoreId: commodoreId, targetId: targetId, archiveId: "arch-1", title: title, scope: scope)
    },
    onUndoRootArchive: @escaping @Sendable (String, String, String, ArchiveSearchScopeKey) async throws -> Void = { _, _, _, _ in }
  ) -> ArchiveSearchCallbacks {
    ArchiveSearchCallbacks(
      onOpenCommodore: onOpenCommodore,
      onOpenTaskForce: onOpenTaskForce,
      onOpenObjectiveConversation: onOpenObjectiveConversation,
      onOpenFreshObjectiveInfo: onOpenFreshObjectiveInfo,
      onOpenArchivedFinishedReadOnly: onOpenArchivedFinishedReadOnly,
      onOpenArchiveFromReceipt: onOpenArchiveFromReceipt,
      onReturnToDeparture: onReturnToDeparture,
      onRefreshArchive: onRefreshArchive,
      onRefreshGeneralObjectives: onRefreshGeneralObjectives,
      onRestoreCluster: onRestoreCluster,
      onArchiveStandaloneObjective: onArchiveStandaloneObjective,
      onArchiveRootRecord: onArchiveRootRecord,
      onUndoRootArchive: onUndoRootArchive
    )
  }

  // MARK: - 1. Global Search & Archive-in-Search Matching Boundaries

  func testGlobalSearchMatchingRecentCapAndArchiveTitleOnlyBoundary() {
    let context = makeContext(validCommodoreIds: ["cmd-1", "cmd-2", "cmd-3", "cmd-4", "cmd-5"])
    let commodores = (1...5).map { idx in
      ArchiveSearchCommodoreInput(
        commodoreId: "cmd-\(idx)",
        displayName: "Admiral \(idx)",
        theaters: [ArchiveSearchTheaterInput(theaterId: "th-\(idx)", label: "Dock \(idx)", isAvailable: true)],
        previewText: "secret-preview-only-\(idx)",
        lastMessageAtMs: Double(idx * 100),
        avatarBaseId: idx,
        avatarTone: nil
      )
    }
    let conversations = (1...5).map { idx in
      ArchiveSearchConversationInput(
        objectiveId: "obj-\(idx)",
        commodoreId: "cmd-\(idx)",
        ownerDisplayName: "Admiral \(idx)",
        theaterLabel: "Dock \(idx)",
        title: "Mission \(idx)",
        updatedAtMs: Double(idx * 100 + 50),
        face: .running,
        isCluster: true,
        avatarBaseId: idx,
        avatarTone: nil
      )
    }
    let freshClusters = [
      ArchiveSearchFreshClusterInput(
        objectiveId: "fresh-ok",
        commodoreId: "cmd-1",
        ownerDisplayName: "Admiral 1",
        title: "Draft Plan",
        hasRootConversation: false,
        hasRow: true,
        isCommodoreRow: false,
        isDone: false,
        avatarBaseId: 1,
        avatarTone: nil
      ),
      ArchiveSearchFreshClusterInput(
        objectiveId: "fresh-done-excluded",
        commodoreId: "cmd-1",
        ownerDisplayName: "Admiral 1",
        title: "Draft Done",
        hasRootConversation: false,
        hasRow: true,
        isCommodoreRow: false,
        isDone: true,
        avatarBaseId: 1,
        avatarTone: nil
      ),
    ]
    let taskForces = [
      ArchiveSearchTaskForceInput(
        id: "tf-1",
        name: "Alpha Ops",
        topic: "Release Readiness",
        previewText: "tf-preview-hidden",
        memberAvatarBaseIds: [1, 2]
      )
    ]
    let archiveSnapshot = ArchiveSnapshotInput(
      revision: 3,
      total: 2,
      entries: [
        ArchiveEntryInput(
          targetId: "arch-child",
          rootObjectiveId: "arch-root",
          commodoreId: "cmd-1",
          theaterId: "th-1",
          theaterLabel: "Dock 1",
          title: "Legacy Cleanup",
          archivedAtMs: 500,
          location: "archive",
          isCompleted: false,
          avatarBaseId: 2,
          avatarTone: nil
        ),
        ArchiveEntryInput(
          targetId: "arch-2",
          rootObjectiveId: "arch-2",
          commodoreId: "cmd-2",
          theaterId: "th-2",
          theaterLabel: "Dock 2",
          title: "Older Archive",
          archivedAtMs: 400,
          location: "archive",
          isCompleted: true,
          avatarBaseId: 3,
          avatarTone: nil
        ),
      ]
    )
    let data = ArchiveSearchDataInput(
      commodores: commodores,
      taskForces: taskForces,
      conversations: conversations,
      freshClusters: freshClusters,
      archiveSnapshot: archiveSnapshot,
      archiveLoadState: .loaded
    )
    let strings = ArchiveSearchStrings(isKorean: false)

    // Empty query + .all returns at most 8 mixed recent cards sorted by timestamp desc.
    let allEmpty = ArchiveSearchEngine.globalSearch(
      query: "   ",
      filter: .all,
      data: data,
      restoredTargetIds: [],
      context: context,
      strings: strings
    )
    XCTAssertEqual(allEmpty.recentCards.count, 8)
    XCTAssertEqual(allEmpty.recentCards.first?.id, "conv:cmd-5:obj-5")
    XCTAssertEqual(allEmpty.freshClusters.map(\.objectiveId), ["fresh-ok"])

    // Preview text is display-only and never matched.
    let previewQuery = ArchiveSearchEngine.globalSearch(
      query: "secret-preview-only",
      filter: .all,
      data: data,
      restoredTargetIds: [],
      context: context,
      strings: strings
    )
    XCTAssertFalse(previewQuery.hasAnyResults)
    XCTAssertTrue(previewQuery.recentCards.isEmpty)

    // Commodore filter includes TaskForce topic matches.
    let tfTopic = ArchiveSearchEngine.globalSearch(
      query: "  READINESS ",
      filter: .commodore,
      data: data,
      restoredTargetIds: [],
      context: context,
      strings: strings
    )
    XCTAssertEqual(tfTopic.taskForces.map(\.id), ["tf-1"])
    XCTAssertTrue(tfTopic.recentCards.isEmpty)

    // Archive-in-search matches title ONLY (not theaterLabel) and excludes restored IDs.
    let byTheater = ArchiveSearchEngine.archiveSearch(
      query: "Dock 1",
      snapshot: archiveSnapshot,
      restoredTargetIds: [],
      context: context
    )
    XCTAssertTrue(byTheater.isEmpty)

    let byTitle = ArchiveSearchEngine.archiveSearch(
      query: "legacy",
      snapshot: archiveSnapshot,
      restoredTargetIds: [],
      context: context
    )
    XCTAssertEqual(byTitle.map(\.targetId), ["arch-child"])

    let afterRestored = ArchiveSearchEngine.archiveSearch(
      query: "legacy",
      snapshot: archiveSnapshot,
      restoredTargetIds: ["arch-child"],
      context: context
    )
    XCTAssertTrue(afterRestored.isEmpty)
  }

  func testLocalResultsSurvivePartialServerFailureAndReopeningClearsSearch() async {
    let local = ArchiveSearchConversationInput(
      objectiveId: "live", commodoreId: "cmd-1", ownerDisplayName: "서윤", theaterLabel: nil,
      title: "발행 Review Inbox", updatedAtMs: 100, face: .running, isCluster: true, avatarBaseId: 1, avatarTone: nil
    )
    var callbacks = makeCallbacks()
    callbacks.onSearch = { owner, _, _, _ in
      if owner == "cmd-2" { throw ArchiveActionError.failed("offline") }
      return ["live", "older"].map {
        PaletteObjective(id: ObjectiveTargetKey(commodoreId: owner, objectiveId: $0),
                         title: "발행", done: true, archived: $0 == "older")
      }
    }
    let store = ArchiveSearchStore(accessContext: makeContext(), data: ArchiveSearchDataInput(conversations: [local]),
                                   callbacks: callbacks)
    store.openGlobalSearch()
    store.globalQuery = "서윤 발행"
    XCTAssertEqual(store.globalResults.conversations, [local])
    store.globalQuery = "rvw Inbox"
    XCTAssertEqual(store.globalResults.conversations, [local])
    store.globalQuery = "발행"
    XCTAssertEqual(store.globalResults.conversations, [local])
    await store.loadSupplementalResults(store.searchKey)
    XCTAssertEqual(store.globalResults.conversations, [local])
    XCTAssertEqual(store.supplementalResults.map(\.id.objectiveId), ["older"])
    store.globalFilter = .archived
    store.closeToDeparture()
    store.openGlobalSearch()
    XCTAssertTrue(store.globalQuery.isEmpty)
    XCTAssertEqual(store.globalFilter, .all)
    XCTAssertTrue(store.supplementalResults.isEmpty)
  }

  // MARK: - 2. TaskForce Duplicate Name, Disappeared Room, Rapid Tap & Return Reservation

  func testTaskForceSelectionRespectsExactIdDisappearanceRapidTapAndNoCloseCall() {
    var openedTaskForces: [String] = []
    var returnedDepartures: [ArchiveSearchDeparture] = []

    let data = ArchiveSearchDataInput(
      taskForces: [
        ArchiveSearchTaskForceInput(id: "tf-a", name: "Ops Room", topic: "First", previewText: nil, memberAvatarBaseIds: []),
        ArchiveSearchTaskForceInput(id: "tf-b", name: "Ops Room", topic: "Second", previewText: nil, memberAvatarBaseIds: []),
      ]
    )
    let store = ArchiveSearchStore(
      accessContext: makeContext(),
      data: data,
      callbacks: makeCallbacks(
        onOpenTaskForce: { openedTaskForces.append($0) },
        onReturnToDeparture: { returnedDepartures.append($0) }
      )
    )

    store.openGlobalSearch(from: .more)
    XCTAssertEqual(store.pendingReturnDeparture, .more)

    // Duplicate name routes strictly by exact ID; rapid double-tap fires once; close fires 0 times.
    XCTAssertTrue(store.selectTaskForce(id: "tf-b"))
    XCTAssertFalse(store.selectTaskForce(id: "tf-b"))
    XCTAssertEqual(openedTaskForces, ["tf-b"])
    XCTAssertTrue(returnedDepartures.isEmpty)
    XCTAssertNil(store.pendingReturnDeparture)

    // Disappeared room is never substituted by another room with the same name.
    store.openGlobalSearch(from: .more)
    store.updateData(
      ArchiveSearchDataInput(
        taskForces: [
          ArchiveSearchTaskForceInput(id: "tf-a", name: "Ops Room", topic: "First", previewText: nil, memberAvatarBaseIds: [])
        ]
      )
    )
    XCTAssertFalse(store.selectTaskForce(id: "tf-b"))
    XCTAssertEqual(openedTaskForces, ["tf-b"])
    XCTAssertTrue(returnedDepartures.isEmpty)

    // Stale-generation late tap is rejected even when the SAME TaskForce ID exists in the new generation.
    let gen1 = store.interactionGeneration
    store.updateAccessContext(makeContext(scope: makeScope(generation: "gen-2")))
    store.updateData(data)
    store.openGlobalSearch(from: .more)
    XCTAssertFalse(store.selectTaskForce(id: "tf-a", expectedGeneration: gen1))
    XCTAssertEqual(openedTaskForces, ["tf-b"])

    // Closing without selection returns to recorded departure; archive-in-search closes to archive first.
    store.closeToDeparture()
    XCTAssertEqual(returnedDepartures, [.more])

    store.openArchive(from: .more)
    store.openArchiveSearch()
    XCTAssertTrue(store.isArchiveSearchOpen)
    store.closeToDeparture()
    XCTAssertFalse(store.isArchiveSearchOpen)
    XCTAssertEqual(returnedDepartures, [.more])
    store.closeToDeparture()
    XCTAssertEqual(returnedDepartures, [.more, .more])
  }

  // MARK: - 3. Destination Routing (Conversation vs Fresh Info vs Archived Finished Read-Only)

  func testObjectiveConversationFreshInfoAndArchivedFinishedReadOnlyRouting() {
    var openedConversations: [(String, String)] = []
    var openedFresh: [(String, String)] = []
    var openedArchivedFinished: [(String, String)] = []
    var restoreCallCount = 0

    let data = ArchiveSearchDataInput(
      conversations: [
        ArchiveSearchConversationInput(
          objectiveId: "obj-live",
          commodoreId: "cmd-1",
          ownerDisplayName: "Admiral 1",
          theaterLabel: nil,
          title: "Live Mission",
          updatedAtMs: 1000,
          face: .running,
          isCluster: true,
          avatarBaseId: 1,
          avatarTone: nil
        )
      ],
      freshClusters: [
        ArchiveSearchFreshClusterInput(
          objectiveId: "obj-fresh",
          commodoreId: "cmd-1",
          ownerDisplayName: "Admiral 1",
          title: "Not Started",
          hasRootConversation: false,
          hasRow: true,
          isCommodoreRow: false,
          isDone: false,
          avatarBaseId: 2,
          avatarTone: nil
        )
      ],
      archivedFinishedByCommodore: [
        "cmd-1": [
          ArchivedFinishedItemInput(
            objectiveId: "obj-done-archived",
            commodoreId: "cmd-1",
            title: "Shipped Feature",
            detail: "Completed",
            completedAtMs: 900,
            avatarBaseId: 3,
            avatarTone: nil
          )
        ]
      ]
    )

    let store = ArchiveSearchStore(
      accessContext: makeContext(),
      data: data,
      callbacks: makeCallbacks(
        onOpenObjectiveConversation: { openedConversations.append(($0, $1)) },
        onOpenFreshObjectiveInfo: { openedFresh.append(($0, $1)) },
        onOpenArchivedFinishedReadOnly: { openedArchivedFinished.append(($0, $1)) },
        onRestoreCluster: { req, _ in
          await MainActor.run { restoreCallCount += 1 }
          return ArchiveRestoreOutcome(targetId: req.targetId, rootObjectiveId: req.rootObjectiveId, restoredIds: [])
        }
      )
    )

    store.openGlobalSearch(from: .home)
    XCTAssertTrue(store.selectObjectiveConversation(commodoreId: "cmd-1", objectiveId: "obj-live"))
    XCTAssertEqual(openedConversations.count, 1)
    XCTAssertEqual(openedConversations.first?.0, "cmd-1")
    XCTAssertEqual(openedConversations.first?.1, "obj-live")

    store.openGlobalSearch(from: .home)
    XCTAssertTrue(store.selectFreshCluster(commodoreId: "cmd-1", objectiveId: "obj-fresh"))
    XCTAssertEqual(openedFresh.count, 1)
    XCTAssertEqual(openedFresh.first?.0, "cmd-1")
    XCTAssertEqual(openedFresh.first?.1, "obj-fresh")

    // Archived finished opens read-only with zero restore calls.
    XCTAssertTrue(store.openArchivedFinishedReadOnly(commodoreId: "cmd-1", objectiveId: "obj-done-archived"))
    XCTAssertEqual(openedArchivedFinished.count, 1)
    XCTAssertEqual(restoreCallCount, 0)
  }

  // MARK: - 4. Single Restore Lock, targetId/rootObjectiveId, Empty restoredIds & Failure Retention

  func testSingleSharedRestoreLockAndEmptyRestoredIdsAndFailureRetention() async {
    let entry1 = ArchiveEntryInput(
      targetId: "child-1",
      rootObjectiveId: "root-1",
      commodoreId: "cmd-1",
      theaterId: "th-1",
      theaterLabel: "Dock 1",
      title: "Archived Child",
      archivedAtMs: 1000,
      location: "archive",
      isCompleted: false,
      avatarBaseId: 1,
      avatarTone: nil
    )
    let entry2 = ArchiveEntryInput(
      targetId: "root-2",
      rootObjectiveId: "root-2",
      commodoreId: "cmd-1",
      theaterId: "th-1",
      theaterLabel: "Dock 1",
      title: "Archived Second",
      archivedAtMs: 900,
      location: "archive",
      isCompleted: false,
      avatarBaseId: 2,
      avatarTone: nil
    )

    var receivedRequests: [ArchiveRestoreRequest] = []
    var generalRefreshes = 0
    var gateContinuation: CheckedContinuation<ArchiveRestoreOutcome, Error>?

    let store = ArchiveSearchStore(
      accessContext: makeContext(),
      data: ArchiveSearchDataInput(
        archiveSnapshot: ArchiveSnapshotInput(revision: 1, total: 2, entries: [entry1, entry2]),
        archiveLoadState: .loaded
      ),
      callbacks: makeCallbacks(
        onRefreshArchive: { _ in ArchiveSnapshotInput(revision: 2, total: 1, entries: [entry2]) },
        onRefreshGeneralObjectives: { _ in await MainActor.run { generalRefreshes += 1 } },
        onRestoreCluster: { req, _ in
          await MainActor.run { receivedRequests.append(req) }
          return try await withCheckedThrowingContinuation { continuation in
            Task { @MainActor in gateContinuation = continuation }
          }
        }
      )
    )

    store.openArchive()
    let firstTask = Task { await store.restore(entry: entry1) }
    while gateContinuation == nil {
      await Task.yield()
    }

    // Concurrent restore on a second entry is rejected by the single shared lock.
    let secondResult = await store.restore(entry: entry2)
    XCTAssertFalse(secondResult)
    XCTAssertEqual(receivedRequests.count, 1)
    XCTAssertEqual(receivedRequests.first?.targetId, "child-1")
    XCTAssertEqual(receivedRequests.first?.rootObjectiveId, "root-1")
    XCTAssertEqual(receivedRequests.first?.intent, ArchiveRestoreRequest.ensureActiveIntent)

    // Empty restoredIds (already active) still succeeds and refreshes general + archive.
    let firstCont = gateContinuation
    gateContinuation = nil
    firstCont?.resume(returning: ArchiveRestoreOutcome(targetId: "child-1", rootObjectiveId: "root-1", restoredIds: []))
    let firstResult = await firstTask.value
    XCTAssertTrue(firstResult)
    XCTAssertNil(store.restoringTargetId)
    XCTAssertEqual(generalRefreshes, 1)
    XCTAssertEqual(store.archiveRows, [entry1, entry2])
    XCTAssertEqual(store.restoredRows[entry1.id], entry1)
    store.openArchiveSearch()
    store.archiveQuery = "Archived Child"
    XCTAssertEqual(store.archiveSearchEntries, [entry1])
    store.closeArchiveSearch()
    XCTAssertEqual(store.visibleArchiveEntries.map(\.targetId), ["root-2"])

    // Repeat tap on already-restored/hidden entry is rejected without issuing a request.
    let repeatAfterSuccess = await store.restore(entry: entry1)
    XCTAssertFalse(repeatAfterSuccess)
    XCTAssertEqual(receivedRequests.count, 1)

    // Nil owner or mismatched root against latest snapshot is rejected before network call.
    let nilOwnerEntry = ArchiveEntryInput(
      targetId: "nil-owner",
      rootObjectiveId: "nil-owner",
      commodoreId: nil,
      theaterId: "th-1",
      theaterLabel: "Dock 1",
      title: "Orphan",
      archivedAtMs: 800,
      location: "archive",
      isCompleted: false,
      avatarBaseId: 3,
      avatarTone: nil
    )
    store.updateData(
      ArchiveSearchDataInput(
        archiveSnapshot: ArchiveSnapshotInput(revision: 2, total: 2, entries: [entry2, nilOwnerEntry]),
        archiveLoadState: .loaded
      )
    )
    let nilOwnerResult = await store.restore(entry: nilOwnerEntry)
    XCTAssertFalse(nilOwnerResult)
    let wrongRootEntry = ArchiveEntryInput(
      targetId: "root-2",
      rootObjectiveId: "wrong-root",
      commodoreId: "cmd-1",
      theaterId: "th-1",
      theaterLabel: "Dock 1",
      title: "Archived Second",
      archivedAtMs: 900,
      location: "archive",
      isCompleted: false,
      avatarBaseId: 2,
      avatarTone: nil
    )
    let wrongRootResult = await store.restore(entry: wrongRootEntry)
    XCTAssertFalse(wrongRootResult)
    XCTAssertEqual(receivedRequests.count, 1)

    // Stale revision (1 < 2) cannot overwrite revision 2; newer revision (3) re-exposes re-archived ID.
    store.updateData(
      ArchiveSearchDataInput(
        archiveSnapshot: ArchiveSnapshotInput(revision: 1, total: 1, entries: [entry1]),
        archiveLoadState: .loaded
      )
    )
    XCTAssertEqual(store.data.archiveSnapshot?.revision, 2)
    store.updateData(
      ArchiveSearchDataInput(
        archiveSnapshot: ArchiveSnapshotInput(revision: 3, total: 2, entries: [entry1, entry2]),
        archiveLoadState: .loaded
      )
    )
    XCTAssertEqual(store.data.archiveSnapshot?.revision, 3)
    XCTAssertEqual(store.visibleArchiveEntries.map(\.targetId), ["child-1", "root-2"])

    // Failure keeps the row visible for retry.
    let failTask = Task { await store.restore(entry: entry2) }
    while gateContinuation == nil {
      await Task.yield()
    }
    let failCont = gateContinuation
    gateContinuation = nil
    failCont?.resume(throwing: ArchiveActionError.failed("network"))
    let failResult = await failTask.value
    XCTAssertFalse(failResult)
    XCTAssertEqual(store.visibleArchiveEntries.map(\.targetId), ["child-1", "root-2"])
    XCTAssertEqual(store.toast?.kind, .restoreFailed)
  }

  func testBatchRestoreRequiresCurrentSelectionAndVerifiedResponse() async throws {
    let context = makeContext()
    let entries = ["a", "b"].map {
      ArchiveEntryInput(targetId: $0, rootObjectiveId: $0, commodoreId: "cmd-1", theaterId: nil,
                        theaterLabel: nil, title: $0, archivedAtMs: 1, location: "archived",
                        isCompleted: true, avatarBaseId: 1, avatarTone: nil)
    }
    var sent = 0
    let api = ArchiveRecordsAPI(scope: context.scope, context: { context }, presentation: { _, _, _ in
      .init(ownerName: "Owner", theaterLabel: nil, face: .done, isCluster: true, avatarBaseId: 1, avatarTone: nil)
    }, send: { request in
      sent += 1
      if request.path == "/api/v1/objectives/records/a/access" {
        let body = try JSONSerialization.data(withJSONObject: [
          "targetId": "a", "rootObjectiveId": "a", "restoredIds": ["a"],
          "objectiveRecords": [["id": "a", "title": "a", "theaterId": "th", "commodoreId": "cmd-1", "ts": ["updatedAt": 10]]]
        ])
        return ConsoleJSONResponse(status: 200, body: body)
      }
      XCTAssertEqual(request.path, "/api/v1/objectives/records/archive/restore")
      let payload = try JSONSerialization.jsonObject(with: XCTUnwrap(request.body)) as? [String: Any]
      XCTAssertEqual(payload?["targetId"] as? String, "a")
      XCTAssertEqual(payload?["objectiveIds"] as? [String], ["a", "b"])
      XCTAssertEqual(payload?["revision"] as? Int, 7)
      let records: [[String: Any]] = entries.map {
        ["id": $0.id, "title": $0.title, "theaterId": "th", "commodoreId": "cmd-1",
         "ts": ["updatedAt": 10], "restoredDormant": true]
      }
      let body = try JSONSerialization.data(withJSONObject: ["revision": 8, "objectiveRecords": records])
      return ConsoleJSONResponse(status: 200, body: body)
    })
    let single = try await api.restore(ArchiveRestoreRequest(targetId: "a", rootObjectiveId: "a", commodoreId: "cmd-1"))
    XCTAssertEqual(single.restoredIds, ["a"])
    sent = 0
    var callbacks = makeCallbacks(onRefreshArchive: { _ in ArchiveSnapshotInput(revision: 8, total: 0, entries: []) })
    callbacks.onRestoreBatch = { entries, revision, _ in try await api.restoreBatch(entries, revision: revision) }
    let snapshot = ArchiveSnapshotInput(revision: 7, total: 2, entries: entries)
    let store = ArchiveSearchStore(accessContext: context, data: ArchiveSearchDataInput(archiveSnapshot: snapshot),
                                   callbacks: callbacks)
    store.openArchive()
    let visit = store.visitID
    let stale = await store.restoreBatch(ids: ["a", "b"], revision: 6, visit: visit)
    XCTAssertFalse(stale)
    XCTAssertEqual(sent, 0)
    let restored = await store.restoreBatch(ids: ["a", "b"], revision: 7, visit: visit)
    XCTAssertTrue(restored)
    XCTAssertEqual(store.archiveBadgeCount, 0)
    store.updateAccessContext(makeContext(isMonitoring: true))
    let denied = await store.restoreBatch(ids: ["a", "b"], revision: 7, visit: visit)
    XCTAssertFalse(denied)
    XCTAssertEqual(sent, 1)
  }

  // MARK: - 5. Root Archive 8-Second Undo Receipt, Clock Rollback, Re-Archive & Standalone Separation

  func testRootArchiveReceiptEightSecondBoundaryClockRollbackAndStandaloneSeparation() async {
    let baseTime = Date(timeIntervalSince1970: 1_700_000_000)
    var currentTime = baseTime
    var archiveSequence = 0
    var undoCalls: [(String, String, String)] = []
    weak var observedStore: ArchiveSearchStore?

    let store = ArchiveSearchStore(
      accessContext: makeContext(),
      callbacks: makeCallbacks(
        onArchiveRootRecord: { commodoreId, targetId, title, scope in
          let seq = await MainActor.run { () -> Int in
            archiveSequence += 1
            return archiveSequence
          }
          return ArchiveReceipt(
            commodoreId: commodoreId,
            targetId: targetId,
            archiveId: "arch-\(seq)",
            title: title,
            scope: scope,
            issuedAt: baseTime
          )
        },
        onUndoRootArchive: { commodoreId, targetId, archiveId, _ in
          await MainActor.run {
            XCTAssertNil(observedStore?.activeReceipt, "A second tap must not reuse an in-flight receipt")
            undoCalls.append((commodoreId, targetId, archiveId))
          }
        }
      ),
      nowProvider: { currentTime }
    )
    observedStore = store

    // Standalone objective archive never issues an undo receipt.
    let standaloneOk = await store.archiveStandaloneObjective(
      commodoreId: "cmd-1",
      objectiveId: "obj-standalone",
      title: "Standalone"
    )
    XCTAssertTrue(standaloneOk)
    XCTAssertNil(store.activeReceipt)

    // Root archive issues receipt #1.
    let receipt1 = await store.archiveRootRecord(commodoreId: "cmd-1", targetId: "rec-1", title: "Root 1")
    XCTAssertEqual(receipt1?.archiveId, "arch-1")
    XCTAssertEqual(receipt1?.commodoreId, "cmd-1")

    // Re-archiving supersedes receipt #1 with #2; undoing with #1 fails with .receiptMismatch.
    let receipt2 = await store.archiveRootRecord(commodoreId: "cmd-1", targetId: "rec-1", title: "Root 1")
    XCTAssertEqual(receipt2?.archiveId, "arch-2")
    let mismatch = await store.undoRootArchive(commodoreId: "cmd-1", targetId: "rec-1", archiveId: "arch-1")
    if case .failure(let error) = mismatch {
      XCTAssertEqual(error, .receiptMismatch)
    } else {
      XCTFail("Expected receiptMismatch")
    }

    // Clock rollback (now < issuedAt) is rejected.
    currentTime = baseTime.addingTimeInterval(-1.0)
    let rollback = await store.undoRootArchive(commodoreId: "cmd-1", targetId: "rec-1", archiveId: "arch-2")
    if case .failure(let error) = rollback {
      XCTAssertEqual(error, .receiptExpired)
    } else {
      XCTFail("Expected receiptExpired on clock rollback")
    }
    XCTAssertTrue(undoCalls.isEmpty)

    // Exact 8.0s boundary (now == expiresAt) is rejected (strictly < expiresAt).
    currentTime = baseTime
    _ = await store.archiveRootRecord(commodoreId: "cmd-1", targetId: "rec-1", title: "Root 1")
    currentTime = baseTime.addingTimeInterval(8.0)
    let atBoundary = await store.undoRootArchive(commodoreId: "cmd-1", targetId: "rec-1", archiveId: "arch-3")
    if case .failure(let error) = atBoundary {
      XCTAssertEqual(error, .receiptExpired)
    } else {
      XCTFail("Expected receiptExpired at exact 8.0s boundary")
    }
    XCTAssertTrue(undoCalls.isEmpty)

    // Within [issuedAt, expiresAt) succeeds.
    currentTime = baseTime
    _ = await store.archiveRootRecord(commodoreId: "cmd-1", targetId: "rec-1", title: "Root 1")
    currentTime = baseTime.addingTimeInterval(7.99)
    let validUndo = await store.undoRootArchive(commodoreId: "cmd-1", targetId: "rec-1", archiveId: "arch-4")
    if case .failure(let error) = validUndo {
      XCTFail("Expected valid undo to succeed, got \(error)")
    }
    XCTAssertEqual(undoCalls.count, 1)
    XCTAssertEqual(undoCalls.first?.0, "cmd-1")
    XCTAssertEqual(undoCalls.first?.2, "arch-4")
  }

  // MARK: - 6. Monitoring Block, Scope Replacement, Connection Gap & Late Response Suppression

  func testMonitoringConnectionGapAndLateResponseAfterScopeSwitchAreBlocked() async {
    let entry = ArchiveEntryInput(
      targetId: "arch-1",
      rootObjectiveId: "arch-1",
      commodoreId: "cmd-1",
      theaterId: "th-1",
      theaterLabel: "Dock 1",
      title: "Sensitive Objective",
      archivedAtMs: 1000,
      location: "archive",
      isCompleted: false,
      avatarBaseId: 1,
      avatarTone: nil
    )

    var restoreContinuation: CheckedContinuation<ArchiveRestoreOutcome, Error>?
    let store = ArchiveSearchStore(
      accessContext: makeContext(scope: makeScope(consoleId: "console-A", generation: "g1")),
      data: ArchiveSearchDataInput(
        archiveSnapshot: ArchiveSnapshotInput(revision: 1, total: 1, entries: [entry]),
        archiveLoadState: .loaded
      ),
      callbacks: makeCallbacks(
        onRestoreCluster: { _, _ in
          try await withCheckedThrowingContinuation { continuation in
            Task { @MainActor in restoreContinuation = continuation }
          }
        }
      )
    )
    XCTAssertEqual(store.archiveBadgeCount, 1)

    // Start restore on console-A, then switch to console-B before it finishes.
    let lateRestoreTask = Task { await store.restore(entry: entry) }
    while restoreContinuation == nil {
      await Task.yield()
    }

    store.updateAccessContext(makeContext(scope: makeScope(consoleId: "console-B", generation: "g2")))
    XCTAssertNil(store.restoringTargetId)
    XCTAssertEqual(store.archiveBadgeCount, 0)
    XCTAssertTrue(store.visibleArchiveEntries.isEmpty)

    // Late completion from console-A must not mutate console-B or show a toast.
    let cont = restoreContinuation
    restoreContinuation = nil
    cont?.resume(returning: ArchiveRestoreOutcome(targetId: "arch-1", rootObjectiveId: "arch-1", restoredIds: ["arch-1"]))
    let lateResult = await lateRestoreTask.value
    XCTAssertFalse(lateResult)
    XCTAssertNil(store.toast)
    XCTAssertTrue(store.restoredTargetIds.isEmpty)

    // Owner removal, empty roster, and foreground/focus loss clear data, queries, reservation & receipt.
    store.updateData(
      ArchiveSearchDataInput(
        archiveSnapshot: ArchiveSnapshotInput(revision: 1, total: 1, entries: [entry]),
        archiveLoadState: .loaded
      )
    )
    store.openGlobalSearch(from: .more)
    store.globalQuery = "sensitive"
    store.archiveQuery = "secret"
    store.updateAccessContext(
      makeContext(scope: makeScope(consoleId: "console-B", generation: "g2"), isForegroundActive: false)
    )
    XCTAssertEqual(store.blockReason, .inactiveContext)
    XCTAssertTrue(store.globalQuery.isEmpty)
    XCTAssertTrue(store.archiveQuery.isEmpty)
    XCTAssertNil(store.pendingReturnDeparture)
    XCTAssertTrue(store.visibleArchiveEntries.isEmpty)

    // Empty roster is not allowed.
    store.updateAccessContext(
      makeContext(scope: makeScope(consoleId: "console-B", generation: "g2"), validCommodoreIds: [])
    )
    XCTAssertEqual(store.blockReason, .ownerRemoved)
    XCTAssertFalse(store.accessContext.canReadAndAct)

    // Monitoring downgrade blocks search results, badge, and mutations.
    store.updateData(
      ArchiveSearchDataInput(
        archiveSnapshot: ArchiveSnapshotInput(revision: 1, total: 1, entries: [entry]),
        archiveLoadState: .loaded
      )
    )
    store.updateAccessContext(
      makeContext(scope: makeScope(consoleId: "console-B", generation: "g2"), isMonitoring: true)
    )
    XCTAssertEqual(store.blockReason, .monitoringBlocked)
    XCTAssertEqual(store.archiveBadgeCount, 0)
    XCTAssertFalse(store.globalResults.hasAnyResults)

    let archive = await store.archiveStandaloneObjective(commodoreId: "cmd-1", objectiveId: "arch-1", title: entry.title)
    let root = await store.archiveRootRecord(commodoreId: "cmd-1", targetId: "arch-1", title: entry.title)
    let restore = await store.restore(entry: entry)
    XCTAssertFalse(archive)
    XCTAssertNil(root)
    XCTAssertFalse(restore)

    // Connection gap via single socket clears data immediately.
    store.updateAccessContext(makeContext(scope: makeScope(consoleId: "console-B", generation: "g2")))
    store.updateData(
      ArchiveSearchDataInput(
        archiveSnapshot: ArchiveSnapshotInput(revision: 1, total: 1, entries: [entry]),
        archiveLoadState: .loaded
      )
    )
    await store.handleSocketSignal(.connectionGap)
    XCTAssertEqual(store.blockReason, .connectionGap)
    XCTAssertEqual(store.archiveBadgeCount, 0)
    XCTAssertTrue(store.visibleArchiveEntries.isEmpty)
  }
}

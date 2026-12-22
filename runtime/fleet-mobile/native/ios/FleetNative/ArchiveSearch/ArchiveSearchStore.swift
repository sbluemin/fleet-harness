import Foundation

@MainActor
final class ArchiveSearchStore: ObservableObject {
  @Published private(set) var accessContext: ArchiveSearchAccessContext
  @Published private(set) var data: ArchiveSearchDataInput
  @Published var globalQuery: String = ""
  @Published var globalFilter: GlobalSearchFilter = .all
  @Published var archiveQuery: String = ""
  @Published private(set) var retention: ArchiveRetention = .unknown
  @Published private(set) var restoredRows: [String: ArchiveEntryInput] = [:]
  @Published private var remote: [PaletteObjective] = []
  private var remoteKey: SearchKey?
  private var surfaceID = UUID()

  /// Single restore lock shared across Archive, Global Search, and Archive-in-Search.
  @Published private(set) var restoringTargetId: String?
  @Published private(set) var restoredTargetIds: Set<String> = []
  @Published private(set) var activeReceipt: ArchiveReceipt?
  @Published private(set) var toast: ArchiveToastMessage?
  @Published private(set) var isRefreshingArchive: Bool = false
  @Published private(set) var isArchiveSearchOpen: Bool = false
  @Published private(set) var pendingReturnDeparture: ArchiveSearchDeparture?
  @Published private(set) var interactionGeneration: UInt64 = 0

  let strings: ArchiveSearchStrings
  private let callbacks: ArchiveSearchCallbacks
  private let nowProvider: () -> Date

  private var inFlightArchiveKeys: Set<String> = []
  private var hasPendingArchiveRefresh: Bool = false
  private var minimumArchiveRevision = -1
  @Published private var pendingArchiveTotal: Int?
  @Published private(set) var visitID: UUID?
  @Published private(set) var taskForceDirectoryGeneration: UUID?
  @Published private(set) var taskForceDirectoryVisitToken: UUID?
  private var hasCommittedSelection: Bool = false
  private var receiptExpiryTask: Task<Void, Never>?

  init(
    accessContext: ArchiveSearchAccessContext,
    data: ArchiveSearchDataInput = ArchiveSearchDataInput(),
    callbacks: ArchiveSearchCallbacks,
    strings: ArchiveSearchStrings = .current,
    nowProvider: @escaping () -> Date = Date.init
  ) {
    self.accessContext = accessContext
    self.data = accessContext.canReadAndAct ? data : ArchiveSearchDataInput()
    self.callbacks = callbacks
    self.strings = strings
    self.nowProvider = nowProvider
  }

  deinit {
    receiptExpiryTask?.cancel()
  }

  // MARK: - Supplemental requests

  struct SearchKey: Equatable {
    let visit: UUID?
    let query: String
    let owners: Set<String>
  }

  var searchKey: SearchKey {
    SearchKey(visit: visitID, query: globalQuery.trimmingCharacters(in: .whitespacesAndNewlines),
              owners: accessContext.validCommodoreIds)
  }

  /// Local results stay independent. Publish each owner's additional hits as they arrive.
  func loadSupplementalResults(_ key: SearchKey) async {
    guard key == searchKey else { return }
    remoteKey = key
    remote = []
    guard let search = callbacks.onSearch, accessContext.canReadAndAct, key.visit != nil,
          (1...200).contains(key.query.utf16.count), !key.query.hasPrefix(">") else { return }
    let scope = accessContext.scope
    let language = strings.isKorean ? "ko" : "en"
    do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
    guard key == searchKey, accessContext.canReadAndAct else { return }
    await withTaskGroup(of: [PaletteObjective].self) { group in
      var owners = key.owners.sorted().makeIterator()
      func submitNext() {
        guard let owner = owners.next() else { return }
        group.addTask {
          guard !Task.isCancelled else { return [] }
          return (try? await search(owner, key.query, language, scope)) ?? []
        }
      }
      for _ in 0..<min(4, key.owners.count) { submitNext() }
      for await hits in group {
        guard !Task.isCancelled, key == searchKey, accessContext.canReadAndAct else {
          group.cancelAll()
          return
        }
        if !hits.isEmpty { remote += hits }
        submitNext()
      }
    }
  }

  var supplementalResults: [PaletteObjective] {
    guard accessContext.canReadAndAct, remoteKey == searchKey, !remote.isEmpty,
          globalFilter != .commodore else { return [] }
    var seen = Set(data.conversations.map { ObjectiveTargetKey(commodoreId: $0.commodoreId, objectiveId: $0.id) })
    for row in data.freshClusters where row.isEligibleFreshCluster {
      seen.insert(ObjectiveTargetKey(commodoreId: row.commodoreId, objectiveId: row.id))
    }
    for row in data.archiveSnapshot?.entries ?? [] {
      if let owner = row.commodoreId { seen.insert(ObjectiveTargetKey(commodoreId: owner, objectiveId: row.id)) }
    }
    return remote.filter {
      accessContext.ownsCommodore($0.id.commodoreId) && restoredRows[$0.id.objectiveId] == nil &&
        (globalFilter == .all || $0.archived == (globalFilter == .archived)) && seen.insert($0.id).inserted
    }
  }

  func loadRetention() async {
    guard accessContext.canReadAndAct, let read = callbacks.onRetention else { return }
    let surface = surfaceID
    retention = .loading
    let value = try? await read(accessContext.scope)
    guard !Task.isCancelled, surfaceID == surface, accessContext.canReadAndAct else { return }
    retention = value ?? .unknown
  }

  func notifyMissingArchive() {
    toast = ArchiveToastMessage(kind: .noLongerArchived)
  }

  // MARK: - Derived Read Models

  var blockReason: ArchiveSearchBlockReason? { accessContext.blockReason }
  var isRestoreBusy: Bool { restoringTargetId != nil }
  var hasActiveVisit: Bool { visitID != nil }

  /// Restored rows belong to the current screen only. Never put them back into
  /// the server snapshot used to authorize a restore or compute the badge.
  private var presentedData: ArchiveSearchDataInput {
    guard !restoredRows.isEmpty else { return data }
    var presented = data
    let snapshot = data.archiveSnapshot
    let entries = (snapshot?.entries ?? []).filter { restoredRows[$0.id] == nil } + restoredRows.values
    presented.archiveSnapshot = ArchiveSnapshotInput(revision: snapshot?.revision ?? -1, total: entries.count, entries: entries)
    return presented
  }

  var globalResults: GlobalSearchResults {
    ArchiveSearchEngine.globalSearch(
      query: globalQuery,
      filter: globalFilter,
      data: presentedData,
      restoredTargetIds: restoredTargetIds.subtracting(restoredRows.keys),
      context: accessContext,
      strings: strings
    )
  }

  var visibleArchiveEntries: [ArchiveEntryInput] {
    ArchiveSearchEngine.archiveSearch(
      query: "",
      snapshot: data.archiveSnapshot,
      restoredTargetIds: restoredTargetIds,
      context: accessContext
    )
  }

  var archiveRows: [ArchiveEntryInput] {
    ArchiveSearchEngine.archiveSearch(query: "", snapshot: presentedData.archiveSnapshot,
                                      restoredTargetIds: restoredTargetIds.subtracting(restoredRows.keys), context: accessContext)
  }

  var archiveSearchEntries: [ArchiveEntryInput] {
    ArchiveSearchEngine.archiveSearch(
      query: archiveQuery,
      snapshot: presentedData.archiveSnapshot,
      restoredTargetIds: restoredTargetIds.subtracting(restoredRows.keys),
      context: accessContext
    )
  }

  var archiveBadgeCount: Int {
    guard accessContext.canReadAndAct else { return 0 }
    // An event total already accounts for server-side restores. Do not subtract local IDs twice.
    if let pendingArchiveTotal { return pendingArchiveTotal }
    guard let snapshot = data.archiveSnapshot else { return 0 }
    if !snapshot.entries.isEmpty {
      let visibleCount = snapshot.entries.filter { !restoredTargetIds.contains($0.targetId) }.count
      return max(0, max(visibleCount, snapshot.total - restoredTargetIds.count))
    }
    return max(0, snapshot.total - restoredTargetIds.count)
  }

  func archivedFinishedItems(for commodoreId: String) -> [ArchivedFinishedItemInput] {
    ArchiveSearchEngine.archivedFinishedItems(
      for: commodoreId,
      data: data,
      context: accessContext
    )
  }

  // MARK: - Context & Data Synchronization

  func updateTaskForces(
    _ taskForces: [ArchiveSearchTaskForceInput],
    directoryGeneration: UUID?,
    directoryVisitToken: UUID? = nil
  ) {
    guard accessContext.canReadAndAct else { return }
    data.taskForces = taskForces
    taskForceDirectoryGeneration = directoryGeneration
    taskForceDirectoryVisitToken = directoryVisitToken
  }

  func updateData(_ newData: ArchiveSearchDataInput) {
    guard accessContext.canReadAndAct else { return }
    let incomingSnapshot = newData.archiveSnapshot
    let previousSnapshot = data.archiveSnapshot

    data.commodores = newData.commodores
    data.taskForces = newData.taskForces
    data.conversations = newData.conversations
    data.freshClusters = newData.freshClusters
    data.archivedFinishedByCommodore = newData.archivedFinishedByCommodore

    if let incomingSnapshot {
      applyArchiveSnapshot(incomingSnapshot, loadState: newData.archiveLoadState)
    } else if previousSnapshot == nil {
      data.archiveLoadState = newData.archiveLoadState
    }
  }

  func updateAccessContext(_ newContext: ArchiveSearchAccessContext) {
    let scopeChanged = accessContext.scope != newContext.scope
    let ownerRemoved = !accessContext.validCommodoreIds.isSubset(of: newContext.validCommodoreIds)
      || newContext.validCommodoreIds.isEmpty
    let lostAccess = !newContext.canReadAndAct

    if scopeChanged || ownerRemoved || lostAccess {
      // Never publish a new login alongside the previous login's count or dismissal target.
      invalidateAllState()
      accessContext = newContext
      return
    }
    accessContext = newContext

    if let receipt = activeReceipt,
       !receipt.isValid(at: nowProvider(), scope: newContext.scope) || !newContext.ownsCommodore(receipt.commodoreId) {
      clearActiveReceipt()
    }
  }

  private func invalidateAllState() {
    interactionGeneration &+= 1
    receiptExpiryTask?.cancel()
    receiptExpiryTask = nil

    data = ArchiveSearchDataInput()
    resetSurface()
    retention = .unknown
    globalQuery = ""
    archiveQuery = ""
    restoringTargetId = nil
    restoredTargetIds.removeAll()
    activeReceipt = nil
    toast = nil
    isRefreshingArchive = false
    hasPendingArchiveRefresh = false
    minimumArchiveRevision = -1
    pendingArchiveTotal = nil
    visitID = nil
    taskForceDirectoryGeneration = nil
    taskForceDirectoryVisitToken = nil
    isArchiveSearchOpen = false
    pendingReturnDeparture = nil
    inFlightArchiveKeys.removeAll()
    hasCommittedSelection = false
  }

  func noteArchiveChanged(revision: Int, total: Int) {
    guard accessContext.canReadAndAct, total >= 0 else { return }
    guard revision > max(minimumArchiveRevision, data.archiveSnapshot?.revision ?? -1) else { return }
    minimumArchiveRevision = revision
    pendingArchiveTotal = total
    data.archiveSnapshot = nil
    data.archivedFinishedByCommodore.removeAll()
    data.archiveLoadState = .loading
    restoredTargetIds.removeAll()
  }

  private func applyArchiveSnapshot(_ incoming: ArchiveSnapshotInput, loadState: ArchiveLoadState = .loaded) {
    let current = data.archiveSnapshot?.revision ?? -1
    guard incoming.revision >= max(current, minimumArchiveRevision) else { return }
    if incoming.revision > current {
      for row in incoming.entries { restoredRows.removeValue(forKey: row.id) }
      restoredTargetIds.removeAll()
    } else {
      restoredTargetIds.formIntersection(incoming.entries.map(\.targetId))
    }
    minimumArchiveRevision = incoming.revision
    data.archiveSnapshot = incoming
    pendingArchiveTotal = nil
    data.archiveLoadState = loadState
  }

  // MARK: - Navigation & Return Rules

  func openGlobalSearch(from departure: ArchiveSearchDeparture = .home) {
    guard accessContext.canReadAndAct else { return }
    globalQuery = ""
    globalFilter = .all
    beginVisit(from: departure)
  }

  func openArchive(from departure: ArchiveSearchDeparture = .home) {
    guard accessContext.canReadAndAct else { return }
    beginVisit(from: departure)
  }

  private func resetSurface() {
    surfaceID = UUID()
    restoredRows = [:]
    remote = []
    remoteKey = nil
  }

  private func beginVisit(from departure: ArchiveSearchDeparture) {
    resetSurface()
    visitID = UUID()
    pendingReturnDeparture = departure
    hasCommittedSelection = false
    isArchiveSearchOpen = false
  }

  func openArchiveSearch() {
    guard accessContext.canReadAndAct else { return }
    visitID = UUID()
    archiveQuery = ""
    isArchiveSearchOpen = true
  }

  // Bind when rendering, not when the dismissal animation finishes. A login can have many visits.
  var closeToDeparture: @MainActor () -> Void { closeAction(archiveSearchOnly: false) }
  var closeArchiveSearch: @MainActor () -> Void { closeAction(archiveSearchOnly: true) }

  private func closeAction(archiveSearchOnly: Bool) -> @MainActor () -> Void {
    let visit = visitID
    let generation = interactionGeneration
    return { [weak self] in
      guard let self, let visit, visit == self.visitID, generation == self.interactionGeneration,
            self.accessContext.canReadAndAct, !self.hasCommittedSelection else { return }
      if self.isArchiveSearchOpen {
        // Going back to the archive creates a fresh close target, preserving its original departure.
        self.visitID = UUID()
        self.archiveQuery = ""
        self.isArchiveSearchOpen = false
      } else if !archiveSearchOnly {
        let destination = self.pendingReturnDeparture ?? .home
        self.clearReturnReservation()
        self.callbacks.onReturnToDeparture(destination)
      }
    }
  }

  func clearReturnReservation() {
    resetSurface()
    visitID = nil
    taskForceDirectoryGeneration = nil
    taskForceDirectoryVisitToken = nil
    pendingReturnDeparture = nil
  }

  func resetSelectionGate() {
    hasCommittedSelection = false
  }

  // MARK: - Result Selection (Generation-Guarded, Single-Fire, Exact ID)

  @discardableResult
  func selectCommodore(
    id commodoreId: String,
    expectedGeneration: UInt64? = nil,
    expectedVisitID: UUID? = nil,
    requireVisit: Bool = false
  ) -> Bool {
    guard isGenerationValid(expectedGeneration),
          isVisitValid(expectedVisitID, required: requireVisit),
          accessContext.canReadAndAct,
          !hasCommittedSelection else {
      return false
    }
    guard accessContext.ownsCommodore(commodoreId),
          let commodore = data.commodores.first(where: { $0.commodoreId == commodoreId }) else {
      return false
    }
    hasCommittedSelection = true
    clearReturnReservation()
    callbacks.onOpenCommodore(commodore.commodoreId, commodore.firstAvailableTheaterId)
    return true
  }

  @discardableResult
  func selectTaskForce(
    id taskForceId: String,
    expectedGeneration: UInt64? = nil,
    expectedVisitID: UUID? = nil,
    requireVisit: Bool = false,
    expectedDirectoryGeneration: UUID? = nil,
    expectedDirectoryVisitToken: UUID? = nil,
    enforceDirectorySnapshot: Bool = false
  ) -> Bool {
    guard isGenerationValid(expectedGeneration),
          isVisitValid(expectedVisitID, required: requireVisit),
          isDirectorySnapshotValid(
            generation: expectedDirectoryGeneration,
            visitToken: expectedDirectoryVisitToken,
            enforced: enforceDirectorySnapshot
          ),
          accessContext.canReadAndAct,
          !hasCommittedSelection else {
      return false
    }
    guard let match = data.taskForces.first(where: { $0.taskForceId == taskForceId }) else {
      return false
    }
    hasCommittedSelection = true
    clearReturnReservation()
    callbacks.onOpenTaskForce(match.taskForceId)
    return true
  }

  @discardableResult
  func selectObjectiveConversation(
    commodoreId: String,
    objectiveId: String,
    expectedGeneration: UInt64? = nil,
    expectedVisitID: UUID? = nil,
    requireVisit: Bool = false
  ) -> Bool {
    guard isGenerationValid(expectedGeneration),
          isVisitValid(expectedVisitID, required: requireVisit),
          accessContext.canReadAndAct,
          !hasCommittedSelection else {
      return false
    }
    guard accessContext.ownsCommodore(commodoreId),
          data.conversations.contains(where: { $0.commodoreId == commodoreId && $0.objectiveId == objectiveId }) else {
      return false
    }
    hasCommittedSelection = true
    clearReturnReservation()
    callbacks.onOpenObjectiveConversation(commodoreId, objectiveId)
    return true
  }

  @discardableResult
  func selectFreshCluster(
    commodoreId: String,
    objectiveId: String,
    expectedGeneration: UInt64? = nil,
    expectedVisitID: UUID? = nil,
    requireVisit: Bool = false
  ) -> Bool {
    guard isGenerationValid(expectedGeneration),
          isVisitValid(expectedVisitID, required: requireVisit),
          accessContext.canReadAndAct,
          !hasCommittedSelection else {
      return false
    }
    guard accessContext.ownsCommodore(commodoreId),
          data.freshClusters.contains(where: {
            $0.isEligibleFreshCluster && $0.commodoreId == commodoreId && $0.objectiveId == objectiveId
          }) else {
      return false
    }
    hasCommittedSelection = true
    clearReturnReservation()
    callbacks.onOpenFreshObjectiveInfo(commodoreId, objectiveId)
    return true
  }

  @discardableResult
  func selectRecentCard(
    _ card: SearchRecentCard,
    expectedGeneration: UInt64? = nil,
    expectedVisitID: UUID? = nil,
    requireVisit: Bool = false
  ) -> Bool {
    guard isGenerationValid(expectedGeneration),
          isVisitValid(expectedVisitID, required: requireVisit) else { return false }
    switch card.destination {
    case .commodore(let commodoreId, _):
      return selectCommodore(id: commodoreId, expectedGeneration: expectedGeneration, expectedVisitID: expectedVisitID, requireVisit: requireVisit)
    case .taskForce(let taskForceId):
      return selectTaskForce(
        id: taskForceId,
        expectedGeneration: expectedGeneration,
        expectedVisitID: expectedVisitID,
        requireVisit: requireVisit,
        expectedDirectoryGeneration: taskForceDirectoryGeneration,
        expectedDirectoryVisitToken: taskForceDirectoryVisitToken,
        enforceDirectorySnapshot: true
      )
    case .objectiveConversation(let commodoreId, let objectiveId):
      return selectObjectiveConversation(
        commodoreId: commodoreId,
        objectiveId: objectiveId,
        expectedGeneration: expectedGeneration,
        expectedVisitID: expectedVisitID,
        requireVisit: requireVisit
      )
    case .freshObjectiveInfo(let commodoreId, let objectiveId):
      return selectFreshCluster(
        commodoreId: commodoreId,
        objectiveId: objectiveId,
        expectedGeneration: expectedGeneration,
        expectedVisitID: expectedVisitID,
        requireVisit: requireVisit
      )
    case .archivedFinishedReadOnly(let commodoreId, let objectiveId):
      return openArchivedFinishedReadOnly(
        commodoreId: commodoreId,
        objectiveId: objectiveId,
        expectedGeneration: expectedGeneration
      )
    }
  }

  @discardableResult
  func openArchivedFinishedReadOnly(
    commodoreId: String,
    objectiveId: String,
    expectedGeneration: UInt64? = nil
  ) -> Bool {
    guard isGenerationValid(expectedGeneration),
          accessContext.canReadAndAct,
          accessContext.ownsCommodore(commodoreId) else {
      return false
    }
    let items = data.archivedFinishedByCommodore[commodoreId] ?? []
    guard items.contains(where: { $0.commodoreId == commodoreId && $0.objectiveId == objectiveId }) else {
      return false
    }
    callbacks.onOpenArchivedFinishedReadOnly(commodoreId, objectiveId)
    return true
  }

  // MARK: - Archive Refresh & Single-Socket Signals

  func refreshArchive() async {
    guard accessContext.canReadAndAct else { return }
    if isRefreshingArchive {
      hasPendingArchiveRefresh = true
      return
    }

    let originScope = accessContext.scope
    let originGeneration = interactionGeneration
    isRefreshingArchive = true
    if data.archiveSnapshot == nil {
      data.archiveLoadState = .loading
    }

    defer {
      if isStillCurrent(scope: originScope, generation: originGeneration) {
        isRefreshingArchive = false
      }
    }

    do {
      let snapshot = try await callbacks.onRefreshArchive(originScope)
      guard isStillCurrent(scope: originScope, generation: originGeneration),
            accessContext.canReadAndAct else {
        return
      }
      applyArchiveSnapshot(snapshot, loadState: .loaded)
    } catch {
      guard isStillCurrent(scope: originScope, generation: originGeneration),
            accessContext.canReadAndAct else {
        return
      }
      let failure = mapError(error)
      switch failure {
      case .unauthorized, .forbidden, .monitoringBlocked, .sessionReplaced, .connectionGap, .ownerRemoved, .inactiveContext:
        invalidateAllState()
      default: break
      }
      data.archiveLoadState = .failed(failure)
    }

    if hasPendingArchiveRefresh,
       isStillCurrent(scope: originScope, generation: originGeneration),
       accessContext.canReadAndAct {
      hasPendingArchiveRefresh = false
      isRefreshingArchive = false
      await refreshArchive()
    }
  }

  func handleSocketSignal(_ signal: ArchiveSocketSignal) async {
    switch signal {
    case .connectionGap:
      updateAccessContext(
        ArchiveSearchAccessContext(
          scope: accessContext.scope,
          isSessionValid: accessContext.isSessionValid,
          hasFullAccess: accessContext.hasFullAccess,
          isMonitoring: accessContext.isMonitoring,
          isForegroundActive: accessContext.isForegroundActive,
          isWindowFocused: accessContext.isWindowFocused,
          isConnected: false,
          validCommodoreIds: accessContext.validCommodoreIds
        )
      )

    case .reconnected:
      guard accessContext.canReadAndAct else { return }
      await refreshArchive()

    case .archiveChanged(let revision, let total):
      guard accessContext.canReadAndAct, total >= 0 else { return }
      guard revision > max(minimumArchiveRevision, data.archiveSnapshot?.revision ?? -1) else { return }
      // Publish the new count before discarding stale rows; never re-enable their restore buttons.
      minimumArchiveRevision = revision
      pendingArchiveTotal = total
      data.archiveSnapshot = nil
      data.archivedFinishedByCommodore.removeAll()
      await refreshArchive()

    case .clusterChanged:
      guard accessContext.canReadAndAct else { return }
      await refreshArchive()

    case .objectiveChanged(let commodoreId):
      guard accessContext.canReadAndAct, accessContext.ownsCommodore(commodoreId) else { return }
      await callbacks.onRefreshGeneralObjectives(accessContext.scope)
    }
  }

  // MARK: - Explicit Restore (Single Shared Lock, Latest Snapshot Verification)

  @discardableResult
  func restore(
    entry: ArchiveEntryInput,
    expectedGeneration: UInt64? = nil,
    expectedVisitID: UUID? = nil,
    requireVisit: Bool = false
  ) async -> Bool {
    guard isGenerationValid(expectedGeneration),
          isVisitValid(expectedVisitID, required: requireVisit),
          accessContext.canReadAndAct,
          restoringTargetId == nil,
          !restoredTargetIds.contains(entry.targetId) else {
      return false
    }

    // Re-verify target, root, and non-nil owner against the latest snapshot right before restoring.
    guard let latest = data.archiveSnapshot?.entries.first(where: { $0.targetId == entry.targetId }),
          latest.rootObjectiveId == entry.rootObjectiveId,
          let ownerId = latest.commodoreId,
          !ownerId.isEmpty,
          ownerId == entry.commodoreId,
          accessContext.ownsCommodore(ownerId) else {
      return false
    }

    let originScope = accessContext.scope
    let originGeneration = interactionGeneration
    let surface = surfaceID
    restoringTargetId = latest.targetId

    let request = ArchiveRestoreRequest(
      targetId: latest.targetId,
      rootObjectiveId: latest.rootObjectiveId,
      commodoreId: ownerId
    )

    do {
      _ = try await callbacks.onRestoreCluster(request, originScope)
      guard isStillCurrent(scope: originScope, generation: originGeneration),
            accessContext.canReadAndAct,
            accessContext.ownsCommodore(ownerId) else {
        return false
      }

      if surface == surfaceID, hasActiveVisit {
        restoredRows[latest.id] = latest
      }
      finishRestore([latest])

      await callbacks.onRefreshGeneralObjectives(originScope)
      if isStillCurrent(scope: originScope, generation: originGeneration),
         accessContext.canReadAndAct {
        await refreshArchive()
      }
      return true
    } catch {
      guard isStillCurrent(scope: originScope, generation: originGeneration),
            accessContext.canReadAndAct else {
        return false
      }
      restoringTargetId = nil
      if activeReceipt == nil { toast = ArchiveToastMessage(kind: .restoreFailed) }
      return false
    }
  }

  private func finishRestore(_ entries: [ArchiveEntryInput]) {
    restoringTargetId = nil
    let ids = Set(entries.map(\.id))
    if let receipt = activeReceipt, ids.contains(receipt.targetId) { clearActiveReceipt() }
    restoredTargetIds.formUnion(ids.intersection(data.archiveSnapshot?.entries.map(\.id) ?? []))
    remote.removeAll { ids.contains($0.id.objectiveId) }
    if activeReceipt == nil { toast = ArchiveToastMessage(kind: .restored) }
  }

  @discardableResult
  func restoreBatch(ids: Set<String>, revision: Int, visit: UUID?) async -> Bool {
    guard let visit, visit == visitID, accessContext.canReadAndAct, !isRestoreBusy,
          let restore = callbacks.onRestoreBatch, let snapshot = data.archiveSnapshot,
          revision == snapshot.revision, !ids.isEmpty, ids.isDisjoint(with: restoredTargetIds) else { return false }
    let entries = snapshot.entries.filter { ids.contains($0.id) }
    guard entries.count == ids.count, entries.allSatisfy({
      $0.id == $0.rootObjectiveId && $0.commodoreId.map(accessContext.ownsCommodore) == true
    }) else { return false }
    if entries.count == 1, let entry = entries.first {
      return await self.restore(entry: entry, expectedVisitID: visit, requireVisit: true)
    }
    let scope = accessContext.scope
    let generation = interactionGeneration
    restoringTargetId = entries.first?.id
    do {
      try await restore(entries, revision, scope)
      guard isStillCurrent(scope: scope, generation: generation), accessContext.canReadAndAct else { return false }
      finishRestore(entries)
      await callbacks.onRefreshGeneralObjectives(scope)
      if isStillCurrent(scope: scope, generation: generation) { await refreshArchive() }
      return true
    } catch {
      guard isStillCurrent(scope: scope, generation: generation), accessContext.canReadAndAct else { return false }
      restoringTargetId = nil
      if activeReceipt == nil { toast = ArchiveToastMessage(kind: .restoreFailed) }
      await refreshArchive()
      return false
    }
  }

  // MARK: - Two Archive Entry Points & 8-Second Undo Receipt

  /// Standalone objective archive (`restorable: true`). Never issues an undo receipt.
  @discardableResult
  func archiveStandaloneObjective(commodoreId: String, objectiveId: String, title: String) async -> Bool {
    guard accessContext.canReadAndAct, accessContext.ownsCommodore(commodoreId) else { return false }
    let originScope = accessContext.scope
    let originGeneration = interactionGeneration

    let key = "\(originScope.consoleId):\(objectiveId)"
    guard inFlightArchiveKeys.insert(key).inserted else { return false }
    defer {
      if isStillCurrent(scope: originScope, generation: originGeneration) { inFlightArchiveKeys.remove(key) }
    }
    do {
      try await callbacks.onArchiveStandaloneObjective(commodoreId, objectiveId, originScope)
      guard isStillCurrent(scope: originScope, generation: originGeneration),
            accessContext.canReadAndAct,
            accessContext.ownsCommodore(commodoreId) else {
        return false
      }
      if activeReceipt == nil { toast = ArchiveToastMessage(kind: .standaloneArchived(title: title)) }
      await callbacks.onRefreshGeneralObjectives(originScope)
      if isStillCurrent(scope: originScope, generation: originGeneration),
         accessContext.canReadAndAct {
        await refreshArchive()
      }
      return true
    } catch {
      if isStillCurrent(scope: originScope, generation: originGeneration), accessContext.canReadAndAct, activeReceipt == nil {
        toast = ArchiveToastMessage(kind: .archiveFailed)
      }
      return false
    }
  }

  /// Root record archive. Deduplicates `(consoleId, targetId)` and binds an 8-second undo receipt.
  @discardableResult
  func archiveRootRecord(commodoreId: String, targetId: String, title: String) async -> ArchiveReceipt? {
    guard accessContext.canReadAndAct, accessContext.ownsCommodore(commodoreId) else { return nil }
    let originScope = accessContext.scope
    let originGeneration = interactionGeneration
    let dedupeKey = "\(originScope.consoleId):\(targetId)"
    guard !inFlightArchiveKeys.contains(dedupeKey) else { return nil }
    inFlightArchiveKeys.insert(dedupeKey)

    defer {
      if isStillCurrent(scope: originScope, generation: originGeneration) {
        inFlightArchiveKeys.remove(dedupeKey)
      }
    }

    do {
      let receipt = try await callbacks.onArchiveRootRecord(commodoreId, targetId, title, originScope)
      guard isStillCurrent(scope: originScope, generation: originGeneration),
            accessContext.canReadAndAct,
            accessContext.ownsCommodore(commodoreId),
            receipt.commodoreId == commodoreId,
            receipt.targetId == targetId,
            receipt.isValid(at: nowProvider(), scope: originScope) else {
        return nil
      }

      setActiveReceipt(receipt)
      toast = ArchiveToastMessage(kind: .archivedWithUndo(receipt))
      await callbacks.onRefreshGeneralObjectives(originScope)
      if isStillCurrent(scope: originScope, generation: originGeneration),
         accessContext.canReadAndAct {
        await refreshArchive()
      }
      return receipt
    } catch {
      if isStillCurrent(scope: originScope, generation: originGeneration), accessContext.canReadAndAct, activeReceipt == nil {
        toast = ArchiveToastMessage(kind: .archiveFailed)
      }
      return nil
    }
  }

  @discardableResult
  func undoRootArchive(
    commodoreId: String,
    targetId: String,
    archiveId: String,
    expectedGeneration: UInt64? = nil
  ) async -> Result<Void, ArchiveActionError> {
    guard isGenerationValid(expectedGeneration) else {
      return .failure(.sessionReplaced)
    }
    guard accessContext.canReadAndAct else {
      return .failure(mapBlockToError(accessContext.blockReason))
    }
    guard accessContext.ownsCommodore(commodoreId) else {
      clearActiveReceipt()
      return .failure(.ownerRemoved)
    }
    guard let receipt = activeReceipt,
          receipt.commodoreId == commodoreId,
          receipt.targetId == targetId,
          receipt.archiveId == archiveId else {
      return .failure(.receiptMismatch)
    }
    guard receipt.isValid(at: nowProvider(), scope: accessContext.scope) else {
      clearActiveReceipt()
      return .failure(.receiptExpired)
    }

    let originScope = accessContext.scope
    let originGeneration = interactionGeneration

    guard !isRestoreBusy else { return .failure(.busy) }
    restoringTargetId = targetId
    defer {
      if isStillCurrent(scope: originScope, generation: originGeneration) { restoringTargetId = nil }
    }
    // Consume before the first suspension. A later archive may issue a new receipt while we wait.
    clearActiveReceipt()
    do {
      try await callbacks.onUndoRootArchive(commodoreId, targetId, archiveId, originScope)
      guard isStillCurrent(scope: originScope, generation: originGeneration),
            accessContext.canReadAndAct,
            accessContext.ownsCommodore(commodoreId) else {
        return .failure(.sessionReplaced)
      }
      if activeReceipt == nil { toast = ArchiveToastMessage(kind: .undone) }
      await callbacks.onRefreshGeneralObjectives(originScope)
      if isStillCurrent(scope: originScope, generation: originGeneration),
         accessContext.canReadAndAct {
        await refreshArchive()
      }
      return .success(())
    } catch {
      guard isStillCurrent(scope: originScope, generation: originGeneration),
            accessContext.canReadAndAct else {
        return .failure(.sessionReplaced)
      }
      if activeReceipt == nil { toast = ArchiveToastMessage(kind: .undoFailed) }
      return .failure(mapError(error))
    }
  }

  func openArchiveFromReceiptToast() {
    guard accessContext.canReadAndAct else { return }
    dismissToast()
    callbacks.onOpenArchiveFromReceipt()
  }

  func dismissToast() {
    toast = nil
  }

  func expireReceiptIfNeeded() {
    guard let receipt = activeReceipt else { return }
    if !receipt.isValid(at: nowProvider(), scope: accessContext.scope)
        || !accessContext.ownsCommodore(receipt.commodoreId) {
      clearActiveReceipt()
    }
  }

  // MARK: - Internal Helpers

  private func setActiveReceipt(_ receipt: ArchiveReceipt) {
    receiptExpiryTask?.cancel()
    activeReceipt = receipt

    let remaining = max(0, receipt.expiresAt.timeIntervalSince(nowProvider()))
    let targetArchiveId = receipt.archiveId
    let originGeneration = interactionGeneration

    receiptExpiryTask = Task { [weak self] in
      let nanos = UInt64(remaining * 1_000_000_000)
      try? await Task.sleep(nanoseconds: nanos)
      guard !Task.isCancelled else { return }
      await MainActor.run {
        guard let self,
              self.interactionGeneration == originGeneration,
              self.activeReceipt?.archiveId == targetArchiveId else { return }
        self.clearActiveReceipt()
      }
    }
  }

  private func clearActiveReceipt() {
    receiptExpiryTask?.cancel()
    receiptExpiryTask = nil
    if case .archivedWithUndo = toast?.kind {
      toast = nil
    }
    activeReceipt = nil
  }

  private func isGenerationValid(_ expected: UInt64?) -> Bool {
    guard let expected else { return true }
    return expected == interactionGeneration
  }

  private func isVisitValid(_ expected: UUID?, required: Bool) -> Bool {
    if required {
      guard let expected, let current = visitID else { return false }
      return expected == current
    }
    guard let expected else { return true }
    return visitID == expected
  }

  private func isDirectorySnapshotValid(
    generation: UUID?,
    visitToken: UUID?,
    enforced: Bool
  ) -> Bool {
    if enforced {
      guard let generation,
            let currentGen = taskForceDirectoryGeneration,
            generation == currentGen,
            visitToken == taskForceDirectoryVisitToken else {
        return false
      }
      return true
    }
    if let generation, generation != taskForceDirectoryGeneration {
      return false
    }
    if let visitToken, visitToken != taskForceDirectoryVisitToken {
      return false
    }
    return true
  }

  private func isStillCurrent(scope: ArchiveSearchScopeKey, generation: UInt64) -> Bool {
    accessContext.scope == scope && interactionGeneration == generation
  }

  private func mapBlockToError(_ reason: ArchiveSearchBlockReason?) -> ArchiveActionError {
    switch reason {
    case .unauthorized: return .unauthorized
    case .forbidden: return .forbidden
    case .monitoringBlocked: return .monitoringBlocked
    case .sessionReplaced: return .sessionReplaced
    case .connectionGap: return .connectionGap
    case .ownerRemoved: return .ownerRemoved
    case .inactiveContext: return .inactiveContext
    case nil: return .failed("blocked")
    }
  }

  private func mapError(_ error: Error) -> ArchiveActionError {
    if let actionError = error as? ArchiveActionError {
      return actionError
    }
    return .failed(error.localizedDescription)
  }
}

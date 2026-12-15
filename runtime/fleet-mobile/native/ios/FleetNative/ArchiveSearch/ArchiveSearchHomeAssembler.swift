import Combine
import Foundation
import SwiftUI

@MainActor
struct ArchiveSearchTaskForcePort {
  let currentSnapshot: @MainActor () -> TaskForceDirectoryState
  let snapshots: AnyPublisher<TaskForceDirectoryState, Never>
  let openTaskForce: @MainActor (_ taskForceId: String, _ sourceGeneration: UUID) -> Bool
}

/// Single-instance Home/More assembly point pinned to ONE login scope (`originScope`).
/// Preserves ONE `ArchiveSearchStore` (shared badge, 8s undo receipt, single restore lock)
/// across all visits, connects Commodore selection directly to `MobileHomeRootView`'s real
/// `MobileHomeStateStore` -> `CommodoreConversationView` flow (independent of TF directory state),
/// observes the Home-injected `ArchiveSearchTaskForcePort` with per-snapshot generation validation,
/// and retires permanently on logout or session/scope replacement.
@MainActor
final class ArchiveSearchHomeAssembler: ObservableObject {
  @Published private(set) var activeSurface: ArchiveSearchHostSurface?
  @Published private(set) var activeVisitToken: UUID?
  @Published private(set) var isRetired: Bool = false

  let originScope: ArchiveSearchScopeKey
  let objectiveStore: ObjectiveBrowserStore
  let coordinator: ArchiveSearchHostCoordinator
  private(set) var searchStore: ArchiveSearchStore!

  private var taskForce: ArchiveSearchTaskForcePort?
  private let strings: ArchiveSearchStrings
  private let avatarBaseIdForMember: @MainActor (String) -> Int?
  private let onRefreshGeneralObjectives: @Sendable (_ scope: ArchiveSearchScopeKey) async -> Void
  private let onReturnToDepartureOverride: (@MainActor (_ departure: ArchiveSearchDeparture) -> Void)?
  private let onExitObjectiveDestinationOverride: (@MainActor () -> Void)?

  private weak var boundHomeStore: MobileHomeStateStore?
  private var openOwner: (@MainActor (CommodoreSummary) -> Void)?
  private var liveCommodores: [CommodoreSummary] = []
  private var isSplit: Bool = false

  private var onWillOpenArchiveFromReceipt: (@MainActor () -> Void)?
  private var currentAccessContext: ArchiveSearchAccessContext
  var onHomeAccessRestored: (@MainActor () -> Void)?
  private var lastHomeAccessContext: ArchiveSearchAccessContext?
  private var lastProviderAccessContext: ArchiveSearchAccessContext?
  private var activeDirectorySourceGeneration: UUID?
  private var activeDirectoryOriginVisit: TaskForceVisit?

  private var directoryCancellable: AnyCancellable?
  private var storeForwardCancellable: AnyCancellable?

  var archiveBadgeCount: Int { isRetired ? 0 : searchStore.archiveBadgeCount }
  var isOverlayPresented: Bool { !isRetired && (activeSurface != nil || coordinator.activeDestination != nil) }

  init(
    homeStore: MobileHomeStateStore? = nil,
    objectiveStore: ObjectiveBrowserStore,
    taskForce: ArchiveSearchTaskForcePort? = nil,
    accessContext: ArchiveSearchAccessContext,
    presentation: @escaping @MainActor (_ owner: String, _ id: String, _ theater: String?) -> ArchiveRecordsAPI.Presentation,
    sendArchiveRequest: @escaping @MainActor (ArchiveRecordsRequest) async throws -> ConsoleJSONResponse,
    onRefreshGeneralObjectives: @escaping @Sendable (_ scope: ArchiveSearchScopeKey) async -> Void,
    avatarBaseIdForMember: @escaping @MainActor (String) -> Int? = { _ in nil },
    strings: ArchiveSearchStrings = .current,
    onReturnToDeparture: (@MainActor (_ departure: ArchiveSearchDeparture) -> Void)? = nil,
    onExitObjectiveDestination: (@MainActor () -> Void)? = nil
  ) {
    self.originScope = accessContext.scope
    self.boundHomeStore = homeStore
    self.objectiveStore = objectiveStore
    self.taskForce = taskForce
    self.currentAccessContext = accessContext
    self.strings = strings
    self.avatarBaseIdForMember = avatarBaseIdForMember
    self.onRefreshGeneralObjectives = onRefreshGeneralObjectives
    self.onReturnToDepartureOverride = onReturnToDeparture
    self.onExitObjectiveDestinationOverride = onExitObjectiveDestination

    var exitBox: (@MainActor () -> Void)?
    var returnBox: (@MainActor (ArchiveSearchDeparture) -> Void)?

    self.coordinator = ArchiveSearchHostCoordinator(
      objectiveStore: objectiveStore,
      presentation: presentation,
      sendArchiveRequest: sendArchiveRequest,
      onReturnToDeparture: { departure in returnBox?(departure) },
      onExitObjectiveDestination: { exitBox?() }
    )

    var openCommodoreBox: (@MainActor (String, String?) -> Void)?
    var openTaskForceBox: (@MainActor (String) -> Void)?
    var openArchiveBox: (@MainActor () -> Void)?

    let realCallbacks = self.coordinator.makeCallbacks(
      onOpenCommodore: { id, theater in openCommodoreBox?(id, theater) },
      onOpenTaskForce: { id in openTaskForceBox?(id) },
      onOpenArchiveFromReceipt: { openArchiveBox?() },
      onRefreshGeneralObjectives: onRefreshGeneralObjectives
    )

    let singleStore = ArchiveSearchStore(
      accessContext: accessContext,
      data: ArchiveSearchDataInput(),
      callbacks: realCallbacks,
      strings: strings
    )
    self.searchStore = singleStore
    self.coordinator.attach(searchStore: singleStore)

    openCommodoreBox = { [weak self] commodoreId, _ in
      self?.handleOpenCommodore(commodoreId: commodoreId)
    }
    openTaskForceBox = { [weak self] taskForceId in
      self?.handleOpenTaskForce(taskForceId: taskForceId)
    }
    openArchiveBox = { [weak self] in
      guard let self, !self.isRetired else { return }
      self.onWillOpenArchiveFromReceipt?()
      _ = self.presentArchive(from: .home)
    }
    exitBox = { [weak self] in
      self?.handleExitObjectiveDestination()
    }
    returnBox = { [weak self] departure in
      self?.handleExplicitReturn(departure)
    }

    self.storeForwardCancellable = singleStore.objectWillChange.sink { [weak self] _ in
      self?.objectWillChange.send()
    }

    if let taskForce {
      bindTaskForce(taskForce)
    }
  }

  /// Installs or replaces the Home-supplied TaskForce port (e.g. from `MobileHomeRootView.taskForce`)
  /// without creating any `self` retain cycle.
  func bindTaskForce(_ port: ArchiveSearchTaskForcePort) {
    guard !isRetired else { return }
    directoryCancellable?.cancel()
    self.taskForce = port
    syncDirectory(port.currentSnapshot())
    self.directoryCancellable = port.snapshots.sink { [weak self] snapshot in
      self?.syncDirectory(snapshot)
    }
  }

  /// Called by `MobileHomeRootView` on appear and whenever live roster or split layout changes.
  func updateHomeRuntime(
    homeStore: MobileHomeStateStore,
    commodores: [CommodoreSummary],
    isSplit: Bool,
    openOwner: (@MainActor (CommodoreSummary) -> Void)? = nil
  ) {
    guard !isRetired else { return }
    self.boundHomeStore = homeStore
    self.liveCommodores = commodores
    self.isSplit = isSplit
    self.openOwner = openOwner
  }

  func updateData(_ data: ArchiveSearchDataInput) {
    guard !isRetired, currentAccessContext.canReadAndAct else { return }
    let snapshot = taskForce?.currentSnapshot()
    var merged = data
    merged.taskForces = snapshot.map { mappedTaskForces(from: $0) } ?? []
    if merged.archivedFinishedByCommodore.isEmpty && !searchStore.data.archivedFinishedByCommodore.isEmpty {
      merged.archivedFinishedByCommodore = searchStore.data.archivedFinishedByCommodore
    }
    searchStore.updateData(merged)
    searchStore.updateTaskForces(
      merged.taskForces,
      directoryGeneration: snapshot?.phase == .ready ? snapshot?.generation : nil,
      directoryVisitToken: snapshot?.visit?.token
    )
  }

  /// Updates the provider-side access context and intersects it with any Home-side context
  /// so neither Home nor Provider can unmask hiding enforced by the other.
  func updateProviderAccessContext(_ providerContext: ArchiveSearchAccessContext) {
    guard !isRetired else { return }
    if providerContext.scope != originScope {
      retire()
      return
    }
    lastProviderAccessContext = providerContext
    applyEffectiveContext(intersectContexts(home: lastHomeAccessContext, provider: lastProviderAccessContext))
  }

  /// Pinned strictly to `originScope`. Any session/console/account replacement permanently retires
  /// this assembler instead of applying a new login's credentials to an old instance.
  func updateAccessContext(_ nextContext: ArchiveSearchAccessContext) {
    guard !isRetired else { return }
    if nextContext.scope != originScope {
      retire()
      return
    }
    let wasBlocked = lastHomeAccessContext?.canReadAndAct == false
    lastHomeAccessContext = nextContext
    applyEffectiveContext(intersectContexts(home: lastHomeAccessContext, provider: lastProviderAccessContext))
    if wasBlocked && currentAccessContext.canReadAndAct { onHomeAccessRestored?() }
  }

  private func intersectContexts(
    home: ArchiveSearchAccessContext?,
    provider: ArchiveSearchAccessContext?
  ) -> ArchiveSearchAccessContext {
    switch (home, provider) {
    case (.some(let h), .some(let p)):
      return ArchiveSearchAccessContext(
        scope: originScope,
        isSessionValid: h.isSessionValid && p.isSessionValid,
        hasFullAccess: h.hasFullAccess && p.hasFullAccess,
        isMonitoring: h.isMonitoring || p.isMonitoring,
        isForegroundActive: h.isForegroundActive && p.isForegroundActive,
        isWindowFocused: h.isWindowFocused && p.isWindowFocused,
        isConnected: h.isConnected && p.isConnected,
        validCommodoreIds: h.validCommodoreIds.intersection(p.validCommodoreIds)
      )
    case (.some(let h), .none):
      return h
    case (.none, .some(let p)):
      return p
    case (.none, .none):
      return currentAccessContext
    }
  }

  private func applyEffectiveContext(_ effective: ArchiveSearchAccessContext) {
    let ownerRemoved = !currentAccessContext.validCommodoreIds.isSubset(of: effective.validCommodoreIds)
      || effective.validCommodoreIds.isEmpty
    currentAccessContext = effective
    searchStore.updateAccessContext(effective)

    if ownerRemoved || !effective.canReadAndAct {
      dismissOverlayAndInvalidate()
    }
  }

  func suspendHome() {
    guard !isRetired else { return }
    directoryCancellable?.cancel()
    directoryCancellable = nil
    taskForce = nil
    boundHomeStore = nil
    openOwner = nil
    onWillOpenArchiveFromReceipt = nil
    liveCommodores = []
    updateAccessContext(ArchiveSearchAccessContext(
      scope: originScope, isSessionValid: false, hasFullAccess: false, isMonitoring: false,
      isForegroundActive: false, isWindowFocused: false, isConnected: false, validCommodoreIds: []
    ))
  }

  func retire() {
    guard !isRetired else { return }
    suspendHome()
    onHomeAccessRestored = nil
    isRetired = true
  }

  // MARK: - Thin Entry Boundary (Shared by Home & More)

  @discardableResult
  func presentGlobalSearch(from departure: ArchiveSearchDeparture) -> UUID? {
    present(surface: .globalSearch(departure: departure), departure: departure, isArchive: false)
  }

  @discardableResult
  func presentArchive(from departure: ArchiveSearchDeparture) -> UUID? {
    present(surface: .archive(departure: departure), departure: departure, isArchive: true)
  }

  func dismissActiveVisit() {
    guard !isRetired else { return }
    if let destination = coordinator.activeDestination {
      coordinator.closeActiveDestination(matching: destination)
      return
    }
    searchStore.closeToDeparture()
  }

  /// Registers a host hook invoked right before presenting Archive from the 8s receipt toast
  /// (e.g., to dismiss `ObjectiveBrowserView` first so Archive and Objectives never overlap).
  func setOnWillOpenArchiveFromReceipt(_ handler: (@MainActor () -> Void)?) {
    self.onWillOpenArchiveFromReceipt = handler
  }

  /// Dismisses any presented search/archive surface and active destination when the general Objective
  /// overlay opens, without blocking archive/archived-finished operations or allowing the old visit to revive.
  func dismissOverlayForObjectiveOverlay() {
    guard !isRetired else { return }
    if activeSurface != nil || activeVisitToken != nil || coordinator.activeDestination != nil {
      searchStore.clearReturnReservation()
      dismissOverlayAndInvalidate()
    }
  }

  /// Standalone objective archive (`POST /objective/archive`, `restorable: true`, no undo receipt).
  func archiveStandaloneObjective(_ objective: ObjectiveItem) async -> Bool {
    guard !isRetired, currentAccessContext.canReadAndAct else { return false }
    return await searchStore.archiveStandaloneObjective(
      commodoreId: objective.commodoreId,
      objectiveId: objective.id,
      title: objective.title
    )
  }

  /// Root record archive (`POST /records/:id/archive`), issuing the 8-second undo/archive toast receipt.
  func archiveRootRecord(commodoreId: String, targetId: String, title: String) async -> Bool {
    guard !isRetired, currentAccessContext.canReadAndAct else { return false }
    return await searchStore.archiveRootRecord(
      commodoreId: commodoreId,
      targetId: targetId,
      title: title
    ) != nil
  }

  func openArchivedFinished(commodoreId: String) {
    guard !isRetired, currentAccessContext.canReadAndAct else { return }
    coordinator.loadArchivedFinishedList(for: commodoreId)
  }

  func makeHostView(
    surface: ArchiveSearchHostSurface,
    avatarBook: [String: MongleLook] = [:],
    objectiveStrings: ObjectiveStrings = .current,
    embedded: Bool = false
  ) -> ArchiveSearchHostView {
    ArchiveSearchHostView(
      surface: surface,
      searchStore: searchStore,
      objectiveStore: objectiveStore,
      coordinator: coordinator,
      avatarBook: avatarBook,
      objectiveStrings: objectiveStrings,
      embedded: embedded
    )
  }

  // MARK: - Visit Construction (Idempotent on Same Surface, Never Rewinds Store Data)

  private func present(
    surface: ArchiveSearchHostSurface,
    departure: ArchiveSearchDeparture,
    isArchive: Bool
  ) -> UUID? {
    guard !isRetired, currentAccessContext.canReadAndAct else { return nil }

    // Idempotent when the exact same surface is already presented with no destination covering it.
    if activeSurface == surface, let existingToken = activeVisitToken, coordinator.activeDestination == nil {
      return existingToken
    }

    // If re-entering while a destination is open, tear down the prior destination cleanly first.
    if coordinator.activeDestination != nil {
      coordinator.invalidateAll()
    }

    let snapshot = taskForce?.currentSnapshot()
    let visitToken = UUID()
    activeVisitToken = visitToken
    activeDirectorySourceGeneration = snapshot?.phase == .ready ? snapshot?.generation : nil
    activeDirectoryOriginVisit = snapshot?.visit
    activeSurface = surface

    // Sync only live TaskForces without rewinding fresher archiveSnapshot / archivedFinished in store.
    searchStore.updateTaskForces(
      snapshot.map { mappedTaskForces(from: $0) } ?? [],
      directoryGeneration: activeDirectorySourceGeneration,
      directoryVisitToken: activeDirectoryOriginVisit?.token
    )

    if isArchive {
      searchStore.openArchive(from: departure)
    } else {
      searchStore.openGlobalSearch(from: departure)
    }
    return visitToken
  }

  // MARK: - Destination Handlers

  private func handleOpenCommodore(commodoreId: String) {
    guard !isRetired,
          activeVisitToken != nil,
          currentAccessContext.canReadAndAct,
          currentAccessContext.ownsCommodore(commodoreId),
          let homeStore = boundHomeStore else {
      return
    }
    guard let owner = liveCommodores.first(where: { $0.commodoreId == commodoreId }) else { return }
    clearVisitOverlayState()
    if let openOwner { openOwner(owner) }
    else { homeStore.openCommodore(commodoreId, isSplit: isSplit) }
  }

  private func handleOpenTaskForce(taskForceId: String) {
    guard !isRetired,
          let taskForce,
          activeVisitToken != nil,
          currentAccessContext.canReadAndAct,
          let sourceGeneration = activeDirectorySourceGeneration else {
      restoreCloseableStateAfterRejectedSelection()
      return
    }
    let snapshot = taskForce.currentSnapshot()
    guard snapshot.phase == .ready,
          snapshot.generation == sourceGeneration,
          snapshot.visit == activeDirectoryOriginVisit else {
      restoreCloseableStateAfterRejectedSelection()
      return
    }
    if taskForce.openTaskForce(taskForceId, sourceGeneration) {
      clearVisitOverlayState()
    } else {
      restoreCloseableStateAfterRejectedSelection()
    }
  }

  private func restoreCloseableStateAfterRejectedSelection() {
    guard let surface = activeSurface else { return }
    let departure: ArchiveSearchDeparture
    switch surface {
    case .globalSearch(let dep), .archive(let dep): departure = dep
    case .archivedFinished: departure = .home
    }
    searchStore.openGlobalSearch(from: departure)
  }

  private func handleExplicitReturn(_ departure: ArchiveSearchDeparture) {
    guard !isRetired else { return }
    clearVisitOverlayState()
    if let override = onReturnToDepartureOverride {
      override(departure)
      return
    }
    if departure == .more {
      boundHomeStore?.selectTab(.more, isSplit: isSplit)
    }
  }

  private func handleExitObjectiveDestination() {
    guard !isRetired else { return }
    clearVisitOverlayState()
    onExitObjectiveDestinationOverride?()
  }

  private func clearVisitOverlayState() {
    activeVisitToken = nil
    activeSurface = nil
    activeDirectorySourceGeneration = nil
    activeDirectoryOriginVisit = nil
  }

  private func dismissOverlayAndInvalidate() {
    clearVisitOverlayState()
    coordinator.invalidateAll()
  }

  // MARK: - Directory Observation

  private func syncDirectory(_ snapshot: TaskForceDirectoryState) {
    guard !isRetired else { return }
    let mapped = mappedTaskForces(from: snapshot)
    let nextGen: UUID? = snapshot.phase == .ready ? snapshot.generation : nil
    activeDirectorySourceGeneration = nextGen
    activeDirectoryOriginVisit = snapshot.visit
    searchStore.updateTaskForces(
      mapped,
      directoryGeneration: nextGen,
      directoryVisitToken: snapshot.visit?.token
    )
  }

  private func mappedTaskForces(from snapshot: TaskForceDirectoryState) -> [ArchiveSearchTaskForceInput] {
    guard snapshot.phase == .ready else { return [] }
    return snapshot.rows.map { row in
      ArchiveSearchTaskForceInput(
        id: row.id,
        name: row.name,
        topic: row.topic,
        previewText: row.preview?.text,
        memberAvatarBaseIds: row.members.prefix(4).compactMap(avatarBaseIdForMember)
      )
    }
  }
}

struct ArchiveSearchAssemblerOverlay: View {
  @ObservedObject var assembler: ArchiveSearchHomeAssembler
  let avatarBook: [String: MongleLook]
  let isScopeAligned: Bool
  let isAuthorized: Bool
  var isCoveredByObjectiveOverlay: Bool = false
  var onWillOpenArchiveFromToast: (@MainActor () -> Void)? = nil
  @Binding var isPresented: Bool

  private var canDisplaySurface: Bool {
    !assembler.isRetired && isScopeAligned && isAuthorized && !isCoveredByObjectiveOverlay && assembler.isOverlayPresented
  }

  var body: some View {
    ZStack(alignment: .bottom) {
      if canDisplaySurface, let surface = assembler.activeSurface {
        assembler.makeHostView(surface: surface, avatarBook: avatarBook, embedded: false)
          .transition(.opacity)
      } else if !assembler.isRetired, isScopeAligned, isAuthorized, let toast = assembler.searchStore.toast {
        ArchiveToastBanner(toast: toast, store: assembler.searchStore)
          .padding(.horizontal, 16)
          .padding(.bottom, 16)
      }
    }
    .onAppear {
      assembler.setOnWillOpenArchiveFromReceipt(onWillOpenArchiveFromToast)
      isPresented = canDisplaySurface
    }
    .onChange(of: canDisplaySurface) { _, next in isPresented = next }
  }
}

/// Embeddable per-commodore "Archived completed N" read-only entry using the shared `ArchiveSearchStore`
/// and shared `ObjectiveBrowserStore` (creates no second board).
struct ArchiveSearchArchivedFinishedSlotView: View {
  @ObservedObject var assembler: ArchiveSearchHomeAssembler
  let commodoreId: String
  let avatarBook: [String: MongleLook]
  let objectiveStrings: ObjectiveStrings

  var body: some View {
    if !assembler.isRetired {
      assembler.makeHostView(
        surface: .archivedFinished(commodoreId: commodoreId),
        avatarBook: avatarBook,
        objectiveStrings: objectiveStrings,
        embedded: true
      )
      .id(commodoreId)
    }
  }
}

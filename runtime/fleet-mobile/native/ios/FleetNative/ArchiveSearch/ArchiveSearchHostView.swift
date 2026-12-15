import SwiftUI

enum ArchiveSearchHostSurface: Equatable {
  case globalSearch(departure: ArchiveSearchDeparture)
  case archive(departure: ArchiveSearchDeparture)
  case archivedFinished(commodoreId: String)
}

enum ArchiveSearchLandingDestination: Equatable {
  case freshObjectiveInfo(target: ObjectiveTargetKey, generation: UInt64, token: UUID)
  case commanderChat(target: ObjectiveTargetKey, generation: UInt64, token: UUID)
  case archivedFinishedReadOnly(target: ObjectiveTargetKey, generation: UInt64, token: UUID)

  var target: ObjectiveTargetKey {
    switch self {
    case .freshObjectiveInfo(let target, _, _),
         .commanderChat(let target, _, _),
         .archivedFinishedReadOnly(let target, _, _):
      return target
    }
  }

  var generation: UInt64 {
    switch self {
    case .freshObjectiveInfo(_, let generation, _),
         .commanderChat(_, let generation, _),
         .archivedFinishedReadOnly(_, let generation, _):
      return generation
    }
  }

  var token: UUID {
    switch self {
    case .freshObjectiveInfo(_, _, let token),
         .commanderChat(_, _, let token),
         .archivedFinishedReadOnly(_, _, let token):
      return token
    }
  }
}

enum ArchivedFinishedListLoadState: Equatable {
  case idle
  case loading
  case loaded
  case failed(String)
}

enum ArchivedFinishedReadState: Equatable {
  case idle
  case loading
  case loaded(ObjectiveItem)
  case failed(String)
}

/// Bridges `ArchiveSearchStore`, `ObjectiveBrowserStore`, `ArchiveRecordsAPI`, and the real
/// Objective Info / `CommanderChatDestination` screens.
/// Session transport, TaskForce navigation, departure return, and objective-path exit are all
/// required external injections (no fake destinations, dummies, approval, or TF implementation).
@MainActor
final class ArchiveSearchHostCoordinator: ObservableObject {
  @Published private(set) var activeDestination: ArchiveSearchLandingDestination?
  @Published private(set) var archivedFinishedListState: ArchivedFinishedListLoadState = .idle
  @Published private(set) var finishedReadState: ArchivedFinishedReadState = .idle

  private let objectiveStore: ObjectiveBrowserStore
  private let presentation: @MainActor (_ owner: String, _ id: String, _ theater: String?) -> ArchiveRecordsAPI.Presentation
  private let sendArchiveRequest: @MainActor (ArchiveRecordsRequest) async throws -> ConsoleJSONResponse
  /// Explicit search/archive close without a selected result returns to pending departure.
  private let onReturnToDeparture: @MainActor (_ departure: ArchiveSearchDeparture) -> Void
  /// Closing an objective info/chat landing after a search selection exits the objective's own path
  /// without forcing a return to the cleared search departure (e.g. More).
  private let onExitObjectiveDestination: @MainActor () -> Void

  private weak var searchStore: ArchiveSearchStore?
  private var finishedListTask: Task<Void, Never>?
  private var finishedReadTask: Task<Void, Never>?

  init(
    objectiveStore: ObjectiveBrowserStore,
    presentation: @escaping @MainActor (_ owner: String, _ id: String, _ theater: String?) -> ArchiveRecordsAPI.Presentation,
    sendArchiveRequest: @escaping @MainActor (ArchiveRecordsRequest) async throws -> ConsoleJSONResponse,
    onReturnToDeparture: @escaping @MainActor (_ departure: ArchiveSearchDeparture) -> Void,
    onExitObjectiveDestination: @escaping @MainActor () -> Void
  ) {
    self.objectiveStore = objectiveStore
    self.presentation = presentation
    self.sendArchiveRequest = sendArchiveRequest
    self.onReturnToDeparture = onReturnToDeparture
    self.onExitObjectiveDestination = onExitObjectiveDestination
  }

  deinit {
    finishedListTask?.cancel()
    finishedReadTask?.cancel()
  }

  func attach(searchStore: ArchiveSearchStore) {
    self.searchStore = searchStore
  }

  func makeCallbacks(
    onOpenCommodore: @escaping @MainActor (_ commodoreId: String, _ preferredTheaterId: String?) -> Void,
    onOpenTaskForce: @escaping @MainActor (_ taskForceId: String) -> Void,
    onOpenArchiveFromReceipt: @escaping @MainActor () -> Void,
    onRefreshGeneralObjectives: @escaping @Sendable (_ scope: ArchiveSearchScopeKey) async -> Void
  ) -> ArchiveSearchCallbacks {
    ArchiveSearchCallbacks(
      onOpenCommodore: onOpenCommodore,
      onOpenTaskForce: onOpenTaskForce,
      onOpenObjectiveConversation: { [weak self] commodoreId, objectiveId in
        self?.openCommanderChat(commodoreId: commodoreId, objectiveId: objectiveId)
      },
      onOpenFreshObjectiveInfo: { [weak self] commodoreId, objectiveId in
        self?.openFreshObjectiveInfo(commodoreId: commodoreId, objectiveId: objectiveId)
      },
      onOpenArchivedFinishedReadOnly: { [weak self] commodoreId, objectiveId in
        self?.openArchivedFinishedReadOnly(commodoreId: commodoreId, objectiveId: objectiveId)
      },
      onOpenArchiveFromReceipt: onOpenArchiveFromReceipt,
      onReturnToDeparture: onReturnToDeparture,
      onRefreshArchive: { [weak self] scope in
        guard let self else { throw CancellationError() }
        return try await self.runRefreshArchive(scope: scope)
      },
      onRefreshGeneralObjectives: onRefreshGeneralObjectives,
      onRestoreCluster: { [weak self] request, scope in
        guard let self else { throw CancellationError() }
        return try await self.runRestoreCluster(request: request, scope: scope)
      },
      onArchiveStandaloneObjective: { [weak self] commodoreId, objectiveId, scope in
        guard let self else { throw CancellationError() }
        try await self.runArchiveStandalone(commodoreId: commodoreId, objectiveId: objectiveId, scope: scope)
      },
      onArchiveRootRecord: { [weak self] commodoreId, targetId, title, scope in
        guard let self else { throw CancellationError() }
        return try await self.runArchiveRoot(commodoreId: commodoreId, targetId: targetId, title: title, scope: scope)
      },
      onUndoRootArchive: { [weak self] commodoreId, targetId, archiveId, scope in
        guard let self else { throw CancellationError() }
        try await self.runUndoRoot(commodoreId: commodoreId, targetId: targetId, archiveId: archiveId, scope: scope)
      }
    )
  }

  // MARK: - Scope & Target Verification

  /// Verifies that search access context and `ObjectiveBrowserStore.scope` match on console,
  /// account, sessionKey, and `.full` access grade.
  func verifyScopeAlignment(in store: ArchiveSearchStore) -> Bool {
    guard store.accessContext.canReadAndAct,
          let boardScope = objectiveStore.scope,
          boardScope.activeConsoleId == store.accessContext.scope.consoleId,
          boardScope.accountKey == store.accessContext.scope.accountKey,
          boardScope.sessionKey == store.accessContext.scope.sessionGeneration,
          boardScope.accessGrade == .full else {
      return false
    }
    return !objectiveStore.isContentHidden
  }

  func verifyOwnerAndObjectiveId(
    commodoreId: String,
    objectiveId: String,
    in store: ArchiveSearchStore
  ) -> Bool {
    let cleanOwner = commodoreId.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanId = objectiveId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleanOwner.isEmpty,
          !cleanId.isEmpty,
          verifyScopeAlignment(in: store),
          store.accessContext.ownsCommodore(cleanOwner),
          objectiveStore.scope?.commodore(for: cleanOwner) != nil else {
      return false
    }
    return true
  }

  func isDestinationValidAtRender(
    _ destination: ArchiveSearchLandingDestination,
    in store: ArchiveSearchStore
  ) -> Bool {
    guard destination.generation == store.interactionGeneration,
          verifyOwnerAndObjectiveId(
            commodoreId: destination.target.commodoreId,
            objectiveId: destination.target.objectiveId,
            in: store
          ) else {
      return false
    }
    switch destination {
    case .freshObjectiveInfo(let target, _, _), .commanderChat(let target, _, _):
      if objectiveStore.phase == .loaded {
        guard let row = objectiveStore.objective(for: target) else { return false }
        if case .freshObjectiveInfo = destination { return !row.isDone && row.hasSession != true }
        return objectiveStore.chatSession(for: target) != nil
      }
      return objectiveStore.phase == .loading || objectiveStore.phase == .idle
    case .archivedFinishedReadOnly(let target, _, _):
      if case .loaded(let item) = finishedReadState {
        return item.id == target.objectiveId && item.commodoreId == target.commodoreId
      }
      return true
    }
  }

  // MARK: - Archived Finished List (`api.finished`, Active IDs Excluded)

  func loadArchivedFinishedList(for commodoreId: String) {
    guard let store = searchStore,
          verifyScopeAlignment(in: store),
          store.accessContext.ownsCommodore(commodoreId),
          objectiveStore.scope?.commodore(for: commodoreId) != nil else {
      archivedFinishedListState = .idle
      return
    }

    let originScope = store.accessContext.scope
    let originGeneration = store.interactionGeneration
    let activeIDs = Set((objectiveStore.objectivesByCommodore[commodoreId] ?? []).map(\.id))

    finishedListTask?.cancel()
    archivedFinishedListState = .loading

    finishedListTask = Task { [weak self] in
      guard let self else { return }
      do {
        let api = try self.makeAPI(for: originScope)
        let items = try await api.finished(owner: commodoreId, activeIDs: activeIDs)
        guard !Task.isCancelled,
              let currentStore = self.searchStore,
              currentStore.interactionGeneration == originGeneration,
              currentStore.accessContext.scope == originScope,
              self.verifyScopeAlignment(in: currentStore),
              currentStore.accessContext.ownsCommodore(commodoreId) else {
          return
        }
        var nextData = currentStore.data
        nextData.archivedFinishedByCommodore[commodoreId] = items
        currentStore.updateData(nextData)
        self.archivedFinishedListState = .loaded
      } catch {
        guard !Task.isCancelled,
              let currentStore = self.searchStore,
              currentStore.interactionGeneration == originGeneration,
              currentStore.accessContext.scope == originScope,
              self.verifyScopeAlignment(in: currentStore) else {
          return
        }
        self.archivedFinishedListState = .failed(currentStore.strings.archiveLoadFailed)
      }
    }
  }

  // MARK: - Verified Direct Landings

  func openFreshObjectiveInfo(commodoreId: String, objectiveId: String) {
    guard let store = searchStore,
          verifyOwnerAndObjectiveId(commodoreId: commodoreId, objectiveId: objectiveId, in: store) else {
      return
    }
    finishedReadTask?.cancel()
    finishedReadTask = nil
    finishedReadState = .idle
    let target = ObjectiveTargetKey(commodoreId: commodoreId, objectiveId: objectiveId)
    activeDestination = .freshObjectiveInfo(target: target, generation: store.interactionGeneration, token: UUID())
  }

  func openCommanderChat(commodoreId: String, objectiveId: String) {
    guard let store = searchStore,
          verifyOwnerAndObjectiveId(commodoreId: commodoreId, objectiveId: objectiveId, in: store) else {
      return
    }
    finishedReadTask?.cancel()
    finishedReadTask = nil
    finishedReadState = .idle
    let target = ObjectiveTargetKey(commodoreId: commodoreId, objectiveId: objectiveId)
    activeDestination = .commanderChat(target: target, generation: store.interactionGeneration, token: UUID())
  }

  func openArchivedFinishedReadOnly(commodoreId: String, objectiveId: String) {
    guard let store = searchStore,
          verifyOwnerAndObjectiveId(commodoreId: commodoreId, objectiveId: objectiveId, in: store) else {
      return
    }
    let generation = store.interactionGeneration
    let target = ObjectiveTargetKey(commodoreId: commodoreId, objectiveId: objectiveId)
    let token = UUID()
    let destination = ArchiveSearchLandingDestination.archivedFinishedReadOnly(
      target: target,
      generation: generation,
      token: token
    )
    activeDestination = destination
    reloadArchivedFinished(target: target, generation: generation, token: token)
  }

  func reloadArchivedFinished(target: ObjectiveTargetKey, generation: UInt64, token: UUID) {
    let expectedDestination = ArchiveSearchLandingDestination.archivedFinishedReadOnly(
      target: target,
      generation: generation,
      token: token
    )
    guard let store = searchStore,
          activeDestination == expectedDestination,
          store.interactionGeneration == generation,
          verifyOwnerAndObjectiveId(commodoreId: target.commodoreId, objectiveId: target.objectiveId, in: store) else {
      return
    }

    let originScope = store.accessContext.scope
    finishedReadTask?.cancel()
    finishedReadState = .loading

    finishedReadTask = Task { [weak self] in
      guard let self else { return }
      do {
        let api = try self.makeAPI(for: originScope)
        let item = try await api.readFinishedObjective(owner: target.commodoreId, id: target.objectiveId)
        // Ignore stale or cancelled results without tearing down any newer destination.
        guard !Task.isCancelled,
              self.activeDestination == expectedDestination,
              let currentStore = self.searchStore,
              currentStore.interactionGeneration == generation,
              currentStore.accessContext.scope == originScope,
              self.verifyOwnerAndObjectiveId(commodoreId: target.commodoreId, objectiveId: target.objectiveId, in: currentStore),
              item.id == target.objectiveId,
              item.commodoreId == target.commodoreId else {
          return
        }
        self.finishedReadState = .loaded(item)
      } catch {
        guard !Task.isCancelled,
              self.activeDestination == expectedDestination,
              let currentStore = self.searchStore,
              currentStore.interactionGeneration == generation,
              currentStore.accessContext.scope == originScope,
              self.verifyScopeAlignment(in: currentStore) else {
          return
        }
        self.finishedReadState = .failed(currentStore.strings.archiveLoadFailed)
      }
    }
  }

  func closeActiveDestination(matching expected: ArchiveSearchLandingDestination? = nil) {
    if let expected, activeDestination != expected {
      return
    }
    let previous = activeDestination
    finishedReadTask?.cancel()
    finishedReadTask = nil
    finishedReadState = .idle
    activeDestination = nil

    switch previous {
    case .freshObjectiveInfo, .commanderChat:
      searchStore?.resetSelectionGate()
      onExitObjectiveDestination()
    case .archivedFinishedReadOnly, .none:
      break
    }
  }

  func invalidateArchivedFinishedDetailIfOpen() {
    if case .archivedFinishedReadOnly = activeDestination {
      finishedReadTask?.cancel()
      finishedReadTask = nil
      finishedReadState = .idle
      activeDestination = nil
    }
  }

  func invalidateAll() {
    finishedListTask?.cancel()
    finishedListTask = nil
    finishedReadTask?.cancel()
    finishedReadTask = nil
    archivedFinishedListState = .idle
    finishedReadState = .idle
    activeDestination = nil
  }

  // MARK: - API Calls

  private func runRefreshArchive(scope: ArchiveSearchScopeKey) async throws -> ArchiveSnapshotInput {
    try await makeAPI(for: scope).snapshot()
  }

  private func runRestoreCluster(request: ArchiveRestoreRequest, scope: ArchiveSearchScopeKey) async throws -> ArchiveRestoreOutcome {
    try await makeAPI(for: scope).restore(request)
  }

  private func runArchiveStandalone(commodoreId: String, objectiveId: String, scope: ArchiveSearchScopeKey) async throws {
    try await makeAPI(for: scope).archiveStandalone(owner: commodoreId, id: objectiveId)
  }

  private func runArchiveRoot(commodoreId: String, targetId: String, title: String, scope: ArchiveSearchScopeKey) async throws -> ArchiveReceipt {
    let archiveId = try await makeAPI(for: scope).archiveRoot(owner: commodoreId, id: targetId)
    return ArchiveReceipt(
      commodoreId: commodoreId,
      targetId: targetId,
      archiveId: archiveId,
      title: title,
      scope: scope
    )
  }

  private func runUndoRoot(commodoreId: String, targetId: String, archiveId: String, scope: ArchiveSearchScopeKey) async throws {
    try await makeAPI(for: scope).undo(owner: commodoreId, target: targetId, archiveId: archiveId)
  }

  private func makeAPI(for scope: ArchiveSearchScopeKey) throws -> ArchiveRecordsAPI {
    guard let store = searchStore,
          store.accessContext.scope == scope,
          verifyScopeAlignment(in: store) else {
      throw CancellationError()
    }
    return ArchiveRecordsAPI(
      scope: scope,
      context: { [weak store] in store?.accessContext },
      presentation: presentation,
      send: sendArchiveRequest
    )
  }
}

// MARK: - SwiftUI Host View

struct ArchiveSearchHostView: View {
  let surface: ArchiveSearchHostSurface
  @ObservedObject var searchStore: ArchiveSearchStore
  @ObservedObject var objectiveStore: ObjectiveBrowserStore
  @ObservedObject var coordinator: ArchiveSearchHostCoordinator
  let avatarBook: [String: MongleLook]
  let objectiveStrings: ObjectiveStrings
  let embedded: Bool

  @Environment(\.scenePhase) private var scenePhase
  @State private var hasOpenedVisit = false

  init(
    surface: ArchiveSearchHostSurface,
    searchStore: ArchiveSearchStore,
    objectiveStore: ObjectiveBrowserStore,
    coordinator: ArchiveSearchHostCoordinator,
    avatarBook: [String: MongleLook] = [:],
    objectiveStrings: ObjectiveStrings = .current,
    embedded: Bool = false
  ) {
    self.surface = surface
    self.searchStore = searchStore
    self.objectiveStore = objectiveStore
    self.coordinator = coordinator
    self.avatarBook = avatarBook
    self.objectiveStrings = objectiveStrings
    self.embedded = embedded
  }

  private var embeddedArchivedFinishedDestination: Binding<Bool> {
    let displayed = coordinator.activeDestination
    return Binding(
      get: {
        guard embedded, case .archivedFinished(let owner) = surface,
              case .archivedFinishedReadOnly(let target, _, _) = displayed,
              owner == target.commodoreId, coordinator.activeDestination == displayed else {
          return false
        }
        return true
      },
      set: { isPresented in
        if !isPresented, let displayed, case .archivedFinishedReadOnly = displayed {
          coordinator.closeActiveDestination(matching: displayed)
        }
      }
    )
  }

  var body: some View {
    Group {
      if embedded, case .archivedFinished = surface {
        surfaceView
          .sheet(isPresented: embeddedArchivedFinishedDestination) {
            if let destination = coordinator.activeDestination,
               case .archivedFinishedReadOnly = destination {
              destinationView(destination)
            }
          }
      } else if let destination = coordinator.activeDestination {
        destinationView(destination)
      } else {
        surfaceView
      }
    }
    .onAppear {
      coordinator.attach(searchStore: searchStore)
      guard !hasOpenedVisit else { return }
      hasOpenedVisit = true
      switch surface {
      case .globalSearch(let departure):
        if !searchStore.hasActiveVisit {
          searchStore.openGlobalSearch(from: departure)
        }
      case .archive(let departure):
        if !searchStore.hasActiveVisit {
          searchStore.openArchive(from: departure)
        }
      case .archivedFinished(let commodoreId):
        coordinator.loadArchivedFinishedList(for: commodoreId)
      }
    }
    .onChange(of: searchStore.interactionGeneration) { _, _ in
      coordinator.invalidateAll()
    }
    .onChange(of: objectiveStore.scope) { _, _ in
      if !coordinator.verifyScopeAlignment(in: searchStore) {
        coordinator.invalidateAll()
      }
    }
    .onChange(of: searchStore.data.archiveSnapshot?.revision) { _, _ in
      coordinator.invalidateArchivedFinishedDetailIfOpen()
      if case .archivedFinished(let owner) = surface {
        coordinator.loadArchivedFinishedList(for: owner)
      }
    }
    .onChange(of: scenePhase) { _, nextPhase in
      if nextPhase != .active {
        coordinator.invalidateAll()
      }
    }
  }

  @ViewBuilder
  private var surfaceView: some View {
    switch surface {
    case .globalSearch:
      GlobalSearchView(store: searchStore, embedded: embedded)
    case .archive:
      ArchiveListView(store: searchStore, embedded: embedded)
    case .archivedFinished(let commodoreId):
      archivedFinishedSurface(commodoreId: commodoreId)
    }
  }

  @ViewBuilder
  private func archivedFinishedSurface(commodoreId: String) -> some View {
    if !coordinator.verifyScopeAlignment(in: searchStore) || !searchStore.accessContext.ownsCommodore(commodoreId) {
      EmptyView()
    } else {
      switch coordinator.archivedFinishedListState {
      case .loading:
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text(searchStore.strings.loadingLabel)
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)

      case .failed(let message):
        HStack(spacing: 10) {
          Text(message)
            .font(.footnote)
            .foregroundStyle(.secondary)
          Spacer(minLength: 8)
          Button(searchStore.strings.retryLabel) {
            coordinator.loadArchivedFinishedList(for: commodoreId)
          }
          .font(.footnote.weight(.medium))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)

      case .idle, .loaded:
        ArchivedFinishedSectionView(commodoreId: commodoreId, store: searchStore)
      }
    }
  }

  @ViewBuilder
  private func destinationView(_ destination: ArchiveSearchLandingDestination) -> some View {
    if !coordinator.isDestinationValidAtRender(destination, in: searchStore) {
      ObjectiveBlockedStateView(
        reason: mapBlockReason(searchStore.blockReason ?? .ownerRemoved),
        strings: objectiveStrings,
        onReturn: { coordinator.closeActiveDestination(matching: destination) }
      )
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(MobileHomePalette.canvas)
    } else {
      switch destination {
      case .freshObjectiveInfo(let target, _, _):
        NavigationStack {
          ObjectiveDetailView(
            store: objectiveStore,
            target: target,
            avatarBook: avatarBook,
            strings: objectiveStrings,
            showBackButton: true,
            onBack: { coordinator.closeActiveDestination(matching: destination) },
            allowChat: false,
            onArchiveStandalone: { item in
              await searchStore.archiveStandaloneObjective(
                commodoreId: item.commodoreId,
                objectiveId: item.id,
                title: item.title
              )
            }
          )
        }

      case .commanderChat(let target, _, _):
        CommanderChatDestination(
          store: objectiveStore,
          target: target,
          avatarBook: avatarBook,
          strings: objectiveStrings,
          onArchiveRootRecord: { commodoreId, targetId, title in
            await searchStore.archiveRootRecord(
              commodoreId: commodoreId,
              targetId: targetId,
              title: title
            ) != nil
          },
          close: { coordinator.closeActiveDestination(matching: destination) }
        )

      case .archivedFinishedReadOnly(let target, let generation, let token):
        NavigationStack {
          archivedFinishedDetailBody(target: target, generation: generation, token: token, destination: destination)
        }
      }
    }
  }

  @ViewBuilder
  private func archivedFinishedDetailBody(
    target: ObjectiveTargetKey,
    generation: UInt64,
    token: UUID,
    destination: ArchiveSearchLandingDestination
  ) -> some View {
    switch coordinator.finishedReadState {
    case .idle, .loading:
      VStack(spacing: 12) {
        ProgressView()
        Text(objectiveStrings.loadingObjectives)
          .font(.subheadline)
          .foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(MobileHomePalette.canvas)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button {
            coordinator.closeActiveDestination(matching: destination)
          } label: {
            HStack(spacing: 4) {
              Image(systemName: "chevron.backward")
              Text(objectiveStrings.backToOrigin)
            }
          }
          .accessibilityIdentifier("archivedFinishedLoadingBackButton")
        }
      }

    case .loaded(let item):
      ObjectiveDetailView(
        store: objectiveStore,
        target: target,
        avatarBook: avatarBook,
        strings: objectiveStrings,
        showBackButton: true,
        onBack: { coordinator.closeActiveDestination(matching: destination) },
        allowChat: false,
        readonlyObjective: item,
        onRefreshReadOnly: {
          coordinator.reloadArchivedFinished(target: target, generation: generation, token: token)
        }
      )

    case .failed(let message):
      ContentUnavailableView {
        Label(objectiveStrings.detailUnavailableTitle, systemImage: "exclamationmark.triangle")
      } description: {
        Text(message)
      } actions: {
        Button(objectiveStrings.retry) {
          coordinator.reloadArchivedFinished(target: target, generation: generation, token: token)
        }
        .buttonStyle(.borderedProminent)
        Button(objectiveStrings.backToOrigin) {
          coordinator.closeActiveDestination(matching: destination)
        }
        .buttonStyle(.bordered)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(MobileHomePalette.canvas)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button {
            coordinator.closeActiveDestination(matching: destination)
          } label: {
            HStack(spacing: 4) {
              Image(systemName: "chevron.backward")
              Text(objectiveStrings.backToOrigin)
            }
          }
          .accessibilityIdentifier("archivedFinishedErrorBackButton")
        }
      }
    }
  }

  private func mapBlockReason(_ reason: ArchiveSearchBlockReason) -> ObjectiveBlockReason {
    switch reason {
    case .unauthorized: return .unauthorized
    case .forbidden, .monitoringBlocked: return .forbidden
    case .sessionReplaced, .connectionGap, .inactiveContext: return .sessionReplaced
    case .ownerRemoved: return .commodoreRemoved
    }
  }
}

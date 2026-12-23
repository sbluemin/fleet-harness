import Combine
import Foundation

/// Login-scoped provider owning ONE `ArchiveSearchHomeAssembler` per authenticated session.
/// Observes the shared `ObjectiveBrowserStore` (never creates, binds, or stops it),
/// routes authenticated requests through `session.archiveRecords(_:)`,
/// watches single-socket `ArchiveSocketSignal` events via `watchArchiveSearch`,
/// maps `activeRecords`, `snapshot`, and board `fresh` clusters, and auto-invalidates on
/// session invalidation, scope mismatch, permission loss, connection gap, or `dispose()`.
@MainActor
final class ArchiveSearchSessionProvider: ObservableObject {
  let originScope: ArchiveSearchScopeKey
  let assembler: ArchiveSearchHomeAssembler
  @Published private(set) var isDisposed: Bool = false

  private let objectiveStore: ObjectiveBrowserStore
  private let isSessionValid: @MainActor () -> Bool
  private let accessGrade: @MainActor () -> ConsoleAccessGrade
  private let isEventFeedReady: @MainActor () -> Bool
  private let sendArchiveRequest: @MainActor (ArchiveRecordsRequest) async throws -> ConsoleJSONResponse

  private var commodores: [CommodoreSummary] = []
  private var avatarBook: [String: MongleLook]
  private var isRosterVerified: Bool = false
  private var isForegroundActive: Bool = false
  private var isWindowFocused: Bool = false
  private var isOccluded: Bool = false
  private var isConnected: Bool = false
  private var hasConnectionGap: Bool = false
  private var hasLoadedOnceInActiveState: Bool = false

  private var latestConversations: [ArchiveSearchConversationInput] = []
  private var latestArchiveSnapshot: ArchiveSnapshotInput?
  private var latestArchiveLoadState: ArchiveLoadState = .idle
  private var minimumArchiveRevision: Int = -1
  private var observedBoardPhase: ObjectiveBrowserStore.Phase
  private var observedBoardObjectives: [String: [ObjectiveItem]]

  private var loadGeneration: UInt64 = 0
  private var refreshTask: Task<Void, Never>?
  private var boardCancellables: Set<AnyCancellable> = []
  private var unregisterInvalidation: (@Sendable () -> Void)?
  private var unwatchSignals: (() -> Void)?

  convenience init(
    session: ConsoleSessionHandle,
    objectiveStore: ObjectiveBrowserStore,
    avatarBook: [String: MongleLook] = [:],
    strings: ArchiveSearchStrings = .current,
    onReturnToDeparture: (@MainActor (_ departure: ArchiveSearchDeparture) -> Void)? = nil,
    onExitObjectiveDestination: (@MainActor () -> Void)? = nil
  ) {
    let scope = ArchiveSearchScopeKey(
      consoleId: session.activeConsoleId,
      accountKey: session.accountKey,
      sessionGeneration: session.sessionKey
    )
    self.init(
      scope: scope,
      isSessionValid: { [weak session] in session?.isValid ?? false },
      accessGrade: { [weak session] in session?.accessGrade ?? .monitoring },
      isEventFeedReady: { [weak session] in session?.conversationEvents.isReady ?? false },
      registerInvalidation: { handler in session.onInvalidate(handler) },
      watchSignals: { [weak session] receive in
        guard let session else { return {} }
        return session.conversationEvents.watchArchiveSearch(receive)
      },
      sendArchiveRequest: { [weak session] request in
        guard let session, session.isValid else { throw CancellationError() }
        return try await session.archiveRecords(request)
      },
      objectiveStore: objectiveStore,
      avatarBook: avatarBook,
      strings: strings,
      onReturnToDeparture: onReturnToDeparture,
      onExitObjectiveDestination: onExitObjectiveDestination
    )
  }

  init(
    scope: ArchiveSearchScopeKey,
    isSessionValid: @escaping @MainActor () -> Bool,
    accessGrade: @escaping @MainActor () -> ConsoleAccessGrade,
    isEventFeedReady: @escaping @MainActor () -> Bool,
    registerInvalidation: (@escaping @Sendable () -> Void) -> @Sendable () -> Void,
    watchSignals: @escaping @MainActor (@escaping @MainActor (ArchiveSocketSignal) -> Void) -> () -> Void,
    sendArchiveRequest: @escaping @MainActor (ArchiveRecordsRequest) async throws -> ConsoleJSONResponse,
    objectiveStore: ObjectiveBrowserStore,
    avatarBook: [String: MongleLook] = [:],
    strings: ArchiveSearchStrings = .current,
    onReturnToDeparture: (@MainActor (_ departure: ArchiveSearchDeparture) -> Void)? = nil,
    onExitObjectiveDestination: (@MainActor () -> Void)? = nil
  ) {
    self.originScope = scope
    self.objectiveStore = objectiveStore
    self.isSessionValid = isSessionValid
    self.accessGrade = accessGrade
    self.isEventFeedReady = isEventFeedReady
    self.sendArchiveRequest = sendArchiveRequest
    self.avatarBook = avatarBook
    self.observedBoardPhase = objectiveStore.phase
    self.observedBoardObjectives = objectiveStore.objectivesByCommodore

    let initialContext = ArchiveSearchAccessContext(
      scope: scope,
      isSessionValid: isSessionValid(),
      hasFullAccess: accessGrade() == .full,
      isMonitoring: accessGrade() == .monitoring,
      isForegroundActive: false,
      isWindowFocused: false,
      isConnected: false,
      validCommodoreIds: []
    )

    var presentationBox: (@MainActor (String, String, String?) -> ArchiveRecordsAPI.Presentation)?
    var memberAvatarBox: (@MainActor (String) -> Int?)?

    self.assembler = ArchiveSearchHomeAssembler(
      homeStore: nil,
      objectiveStore: objectiveStore,
      taskForce: nil,
      accessContext: initialContext,
      presentation: { owner, id, theater in
        presentationBox?(owner, id, theater) ?? ArchiveRecordsAPI.Presentation(
          ownerName: owner,
          theaterLabel: theater,
          face: .idle,
          isCluster: true,
          avatarBaseId: 1,
          avatarTone: nil
        )
      },
      sendArchiveRequest: sendArchiveRequest,
      onRefreshGeneralObjectives: { [weak objectiveStore] scope in
        guard let objectiveStore else { return }
        await MainActor.run {
          guard objectiveStore.scope?.sessionKey == scope.sessionGeneration else { return }
          objectiveStore.refresh(reason: .manual)
        }
      },
      avatarBaseIdForMember: { memberId in
        memberAvatarBox?(memberId)
      },
      strings: strings,
      onReturnToDeparture: onReturnToDeparture,
      onExitObjectiveDestination: onExitObjectiveDestination
    )

    presentationBox = { [weak self] owner, id, theater in
      self?.resolvePresentation(owner: owner, objectiveId: id, theaterId: theater)
        ?? ArchiveRecordsAPI.Presentation(
          ownerName: owner,
          theaterLabel: theater,
          face: .idle,
          isCluster: true,
          avatarBaseId: 1,
          avatarTone: nil
        )
    }

    memberAvatarBox = { [weak self] memberId in
      self?.resolveAvatarLook(forCommodoreId: memberId).base
    }

    // Closing an occluding Home layer does not itself publish a new roster or board.
    assembler.onHomeAccessRestored = { [weak self] in
      guard let self, !self.isDisposed else { return }
      self.syncMappedData()
      self.triggerRefresh()
    }

    // Publish initial provider context so Home and Provider intersect mutually from frame 0.
    self.assembler.updateProviderAccessContext(initialContext)

    self.unregisterInvalidation = registerInvalidation { [weak self] in
      Task { @MainActor [weak self] in
        self?.dispose()
      }
    }

    self.unwatchSignals = watchSignals { [weak self] signal in
      self?.handleSocketSignal(signal)
    }

    observeSharedBoard()
  }

  deinit {
    refreshTask?.cancel()
    unregisterInvalidation?()
  }

  // MARK: - Runtime Update & Lifecycle

  func update(
    commodores: [CommodoreSummary],
    isRosterVerified: Bool,
    isForegroundActive: Bool,
    isWindowFocused: Bool,
    isOccluded: Bool = false,
    isConnected: Bool,
    avatarBook: [String: MongleLook]? = nil
  ) {
    guard !isDisposed else { return }

    if hasBoardScopeDiverged() {
      dispose()
      return
    }

    let previousIds = Set(self.commodores.map(\.commodoreId))
    self.commodores = commodores
    self.isRosterVerified = isRosterVerified
    self.isForegroundActive = isForegroundActive
    self.isWindowFocused = isWindowFocused
    self.isOccluded = isOccluded
    self.isConnected = isConnected
    if let avatarBook {
      self.avatarBook = avatarBook
    }
    if !isConnected {
      hasConnectionGap = true
    } else if isEventFeedReady() {
      hasConnectionGap = false
    }

    let context = buildProviderContext()
    assembler.updateProviderAccessContext(context)

    if !context.canReadAndAct {
      clearCachedPayloadsAndCancelLoads()
      return
    }

    syncMappedData()

    let nextIds = Set(commodores.map(\.commodoreId))
    if !hasLoadedOnceInActiveState || previousIds != nextIds {
      hasLoadedOnceInActiveState = true
      triggerRefresh()
    }
  }

  func dispose() {
    guard !isDisposed else { return }
    isDisposed = true
    loadGeneration &+= 1
    refreshTask?.cancel()
    refreshTask = nil
    boardCancellables.removeAll()
    unwatchSignals?()
    unwatchSignals = nil
    unregisterInvalidation?()
    unregisterInvalidation = nil
    latestConversations = []
    latestArchiveSnapshot = nil
    latestArchiveLoadState = .idle
    minimumArchiveRevision = -1
    observedBoardObjectives = [:]
    hasLoadedOnceInActiveState = false
    assembler.retire()
  }

  // MARK: - Shared Board Observation (Read-Only, willSet-Safe)

  private func observeSharedBoard() {
    // Combine @Published fires on willSet; capture the new value directly rather than reading stale properties.
    objectiveStore.$objectivesByCommodore
      .dropFirst()
      .sink { [weak self] nextObjectives in
        guard let self, !self.isDisposed else { return }
        self.observedBoardObjectives = nextObjectives
        if self.hasBoardScopeDiverged() {
          self.dispose()
          return
        }
        if self.buildProviderContext().canReadAndAct {
          self.syncMappedData()
        }
      }
      .store(in: &boardCancellables)

    objectiveStore.$phase
      .dropFirst()
      .sink { [weak self] nextPhase in
        guard let self, !self.isDisposed else { return }
        self.observedBoardPhase = nextPhase
        if self.hasBoardScopeDiverged() {
          self.dispose()
          return
        }
        // Apply blocking/hiding immediately on willSet; defer unblocking re-evaluation to next MainActor tick.
        if Self.isPhaseBlocking(nextPhase) {
          self.clearCachedPayloadsAndCancelLoads()
          self.assembler.updateProviderAccessContext(self.buildProviderContext())
        } else {
          Task { @MainActor [weak self] in
            guard let self, !self.isDisposed else { return }
            self.observedBoardPhase = self.objectiveStore.phase
            self.observedBoardObjectives = self.objectiveStore.objectivesByCommodore
            self.reapplyContextAndMaybeRefresh()
          }
        }
      }
      .store(in: &boardCancellables)
  }

  private static func isPhaseBlocking(_ phase: ObjectiveBrowserStore.Phase) -> Bool {
    switch phase {
    case .blocked, .reconnecting:
      return true
    case .idle, .loading, .loaded, .failed:
      return false
    }
  }

  // MARK: - Single-Socket Signal Handling

  private func handleSocketSignal(_ signal: ArchiveSocketSignal) {
    guard !isDisposed else { return }
    switch signal {
    case .connectionGap:
      hasConnectionGap = true
      clearCachedPayloadsAndCancelLoads()
      assembler.updateProviderAccessContext(buildProviderContext())

    case .reconnected:
      hasConnectionGap = false
      let context = buildProviderContext()
      assembler.updateProviderAccessContext(context)
      if context.canReadAndAct {
        syncMappedData()
        triggerRefresh()
      }

    case .archiveChanged(let revision, let total):
      let currentFloor = max(minimumArchiveRevision, latestArchiveSnapshot?.revision ?? -1)
      guard buildProviderContext().canReadAndAct, revision > currentFloor else { return }
      minimumArchiveRevision = revision
      latestArchiveSnapshot = nil
      latestArchiveLoadState = .loading
      assembler.searchStore.noteArchiveChanged(revision: revision, total: total)
      triggerRefresh()

    case .clusterChanged:
      guard buildProviderContext().canReadAndAct else { return }
      triggerRefresh()

    case .objectiveChanged:
      // Shared ObjectiveBrowserStore handles general objective refreshes; only re-sync fresh mapping.
      if buildProviderContext().canReadAndAct {
        syncMappedData()
      }
    }
  }

  // MARK: - Authenticated Fetch (`activeRecords` + `snapshot`, Late-Response Guarded)

  func triggerRefresh() {
    let context = buildProviderContext()
    guard !isDisposed, context.canReadAndAct else { return }

    loadGeneration &+= 1
    let currentLoadGen = loadGeneration
    let originInteractionGen = assembler.searchStore.interactionGeneration

    refreshTask?.cancel()
    if latestArchiveSnapshot == nil {
      latestArchiveLoadState = .loading
      syncMappedData()
    }

    refreshTask = Task { [weak self] in
      guard let self else { return }
      let api = ArchiveRecordsAPI(
        scope: self.originScope,
        context: { [weak self] in
          guard let self, !self.isDisposed else { return nil }
          return self.buildProviderContext()
        },
        presentation: { [weak self] owner, id, theater in
          self?.resolvePresentation(owner: owner, objectiveId: id, theaterId: theater)
            ?? ArchiveRecordsAPI.Presentation(
              ownerName: owner,
              theaterLabel: theater,
              face: .idle,
              isCluster: true,
              avatarBaseId: 1,
              avatarTone: nil
            )
        },
        send: self.sendArchiveRequest
      )

      do {
        async let recordsTask = api.activeRecords()
        async let snapshotTask = api.snapshot()
        let (records, snapshot) = try await (recordsTask, snapshotTask)

        guard !Task.isCancelled,
              !self.isDisposed,
              self.loadGeneration == currentLoadGen,
              self.assembler.searchStore.interactionGeneration == originInteractionGen,
              self.buildProviderContext().canReadAndAct else {
          return
        }

        self.latestConversations = records
        let floor = max(self.minimumArchiveRevision, self.latestArchiveSnapshot?.revision ?? -1)
        if snapshot.revision >= floor {
          self.minimumArchiveRevision = max(self.minimumArchiveRevision, snapshot.revision)
          self.latestArchiveSnapshot = snapshot
          self.latestArchiveLoadState = .loaded
        }
        self.syncMappedData()
      } catch {
        guard !Task.isCancelled,
              !self.isDisposed,
              self.loadGeneration == currentLoadGen,
              self.assembler.searchStore.interactionGeneration == originInteractionGen,
              self.buildProviderContext().canReadAndAct else {
          return
        }
        let actionError = (error as? ArchiveActionError) ?? .failed(error.localizedDescription)
        if actionError == .unauthorized || actionError == .forbidden {
          self.dispose()
          return
        }
        self.latestArchiveLoadState = .failed(actionError)
        self.syncMappedData()
      }
    }
  }

  // MARK: - Context & Data Mapping Helpers

  private func hasBoardScopeDiverged() -> Bool {
    guard let boardScope = objectiveStore.scope else { return false }
    return boardScope.activeConsoleId != originScope.consoleId
      || boardScope.accountKey != originScope.accountKey
      || boardScope.sessionKey != originScope.sessionGeneration
  }

  private func buildProviderContext() -> ArchiveSearchAccessContext {
    let grade = accessGrade()
    let sessionAlive = !isDisposed && isSessionValid()
    let boardBlocked: Bool = Self.isPhaseBlocking(observedBoardPhase) || objectiveStore.isContentHidden
    // Fail closed when objectiveStore.scope == nil, diverged, non-full, or blocked/hidden.
    let boardAligned: Bool = {
      guard let boardScope = objectiveStore.scope else { return false }
      return boardScope.activeConsoleId == originScope.consoleId
        && boardScope.accountKey == originScope.accountKey
        && boardScope.sessionKey == originScope.sessionGeneration
        && boardScope.accessGrade == .full
    }()
    let validIds: Set<String> = (sessionAlive && isRosterVerified && boardAligned)
      ? Set(commodores.map(\.commodoreId))
      : []

    return ArchiveSearchAccessContext(
      scope: originScope,
      isSessionValid: sessionAlive,
      hasFullAccess: sessionAlive && grade == .full && boardAligned && !boardBlocked,
      isMonitoring: grade == .monitoring,
      isForegroundActive: isForegroundActive && !isOccluded && !boardBlocked,
      isWindowFocused: isWindowFocused,
      isConnected: isConnected && !hasConnectionGap && isEventFeedReady(),
      validCommodoreIds: validIds
    )
  }

  private func reapplyContextAndMaybeRefresh() {
    let context = buildProviderContext()
    assembler.updateProviderAccessContext(context)
    if !context.canReadAndAct {
      clearCachedPayloadsAndCancelLoads()
    } else {
      syncMappedData()
      if !hasLoadedOnceInActiveState {
        hasLoadedOnceInActiveState = true
        triggerRefresh()
      }
    }
  }

  private func clearCachedPayloadsAndCancelLoads() {
    loadGeneration &+= 1
    refreshTask?.cancel()
    refreshTask = nil
    latestConversations = []
    latestArchiveSnapshot = nil
    latestArchiveLoadState = .idle
    minimumArchiveRevision = -1
    hasLoadedOnceInActiveState = false
  }

  private func syncMappedData() {
    let context = buildProviderContext()
    guard !isDisposed,
          context.canReadAndAct,
          assembler.searchStore.accessContext.canReadAndAct else { return }

    let mappedCommodores = commodores
      .filter { context.ownsCommodore($0.commodoreId) }
      .map { commodore -> ArchiveSearchCommodoreInput in
        let look = resolveAvatarLook(forCommodoreId: commodore.commodoreId)
        return ArchiveSearchCommodoreInput(
          commodoreId: commodore.commodoreId,
          displayName: commodore.displayName,
          theaters: commodore.theaters.map {
            ArchiveSearchTheaterInput(
              theaterId: $0.theaterId,
              label: $0.label,
              isAvailable: $0.status == "available"
            )
          },
          previewText: commodore.last?.text,
          lastMessageAtMs: commodore.last?.at,
          avatarBaseId: look.base,
          avatarTone: look.tone
        )
      }

    let nameById = Dictionary(uniqueKeysWithValues: commodores.map { ($0.commodoreId, $0.displayName) })

    let activeConversationKeys = Set(
      latestConversations.map { ObjectiveTargetKey(commodoreId: $0.commodoreId, objectiveId: $0.objectiveId) }
    )

    // The board can arrive before /records, or remain available when a refresh fails.
    // Keep its started and completed objectives searchable as well as fresh clusters.
    var conversations = latestConversations
    var freshClusters: [ArchiveSearchFreshClusterInput] = []
    for (ownerId, items) in observedBoardObjectives where context.ownsCommodore(ownerId) {
      for item in items where item.commodoreId == ownerId && item.isActiveListed {
        let key = ObjectiveTargetKey(commodoreId: ownerId, objectiveId: item.id)
        guard !activeConversationKeys.contains(key) else { continue }
        if item.hasSession == true || item.isDone {
          let info = resolvePresentation(owner: ownerId, objectiveId: item.id, theaterId: item.theaterId)
          conversations.append(ArchiveSearchConversationInput(
            objectiveId: item.id, commodoreId: ownerId, ownerDisplayName: info.ownerName,
            theaterLabel: info.theaterLabel, title: item.title,
            updatedAtMs: item.boardUpdatedAt ?? item.done?.at ?? item.createdAt,
            face: item.isDone ? .done : info.face, isCluster: true,
            avatarBaseId: info.avatarBaseId, avatarTone: info.avatarTone,
            executionMode: item.executionMode
          ))
          continue
        }
        let look = resolveAvatarLook(forObjectiveId: item.id)
        freshClusters.append(
          ArchiveSearchFreshClusterInput(
            objectiveId: item.id,
            commodoreId: ownerId,
            ownerDisplayName: nameById[ownerId],
            title: item.title,
            hasRootConversation: false,
            hasRow: true,
            isCommodoreRow: false,
            isDone: false,
            avatarBaseId: look.base,
            avatarTone: look.tone,
            executionMode: item.executionMode
          )
        )
      }
    }
    freshClusters.sort { ($0.commodoreId, $0.objectiveId) < ($1.commodoreId, $1.objectiveId) }

    assembler.updateData(
      ArchiveSearchDataInput(
        commodores: mappedCommodores,
        taskForces: assembler.searchStore.data.taskForces,
        conversations: conversations,
        freshClusters: freshClusters,
        archiveSnapshot: latestArchiveSnapshot,
        archiveLoadState: latestArchiveLoadState,
        archivedFinishedByCommodore: assembler.searchStore.data.archivedFinishedByCommodore
      )
    )
  }

  private func resolvePresentation(
    owner: String,
    objectiveId: String,
    theaterId: String?
  ) -> ArchiveRecordsAPI.Presentation {
    let commodore = commodores.first { $0.commodoreId == owner }
    let ownerName = commodore?.displayName ?? owner
    let theaterLabel = theaterId.flatMap { tid in
      commodore?.theaters.first(where: { $0.theaterId == tid })?.label
    }
    let boardItem = objectiveStore.objectivesByCommodore[owner]?.first { $0.id == objectiveId }
    let face: ArchiveSearchObjectiveFace = {
      guard let boardItem else { return .idle }
      if boardItem.isDone { return .done }
      switch boardItem.flowColumn {
      case .fresh: return .fresh
      case .active: return .running
      case .review: return .review
      case .done: return .done
      }
    }()
    let look = resolveAvatarLook(forObjectiveId: objectiveId)
    return ArchiveRecordsAPI.Presentation(
      ownerName: ownerName,
      theaterLabel: theaterLabel,
      face: face,
      isCluster: true,
      avatarBaseId: look.base,
      avatarTone: look.tone
    )
  }

  private func resolveAvatarLook(forCommodoreId commodoreId: String) -> MongleLook {
    if let spec = MongleSpec.shared {
      return spec.resolveLook(forCommodoreId: commodoreId, in: avatarBook)
    }
    return MongleLook(base: 1, tone: nil)
  }

  private func resolveAvatarLook(forObjectiveId objectiveId: String) -> MongleLook {
    let key = "objective:\(objectiveId)"
    if let stored = avatarBook[key] {
      return stored
    }
    if let spec = MongleSpec.shared {
      return MongleLook(base: spec.fallbackBase(forKey: key), tone: nil)
    }
    return MongleLook(base: 1, tone: nil)
  }
}

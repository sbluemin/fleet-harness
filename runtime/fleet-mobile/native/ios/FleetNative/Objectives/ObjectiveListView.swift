import SwiftUI

// MARK: - Root Overlay Route & Coordinator

enum ObjectiveOverlayRoute: Hashable, Equatable, Sendable {
  case all(sessionKey: String, commodoreId: String? = nil)

  var initialCommodoreFilter: String? {
    if case .all(_, let owner) = self { return owner }
    return nil
  }
  case direct(target: ObjectiveTargetKey, sessionKey: String)

  var sessionKey: String {
    switch self {
    case .all(let key, _), .direct(_, let key):
      return key
    }
  }

  var initialTarget: ObjectiveTargetKey? {
    switch self {
    case .all:
      return nil
    case .direct(let target, _):
      return target
    }
  }
}

/// Coordinates Objective overlay presentation above Home/Conversation without tearing down
/// the underlying conversation identity, draft, or scroll position.
@MainActor
final class ObjectiveOverlayRouter: ObservableObject {
  @Published private(set) var route: ObjectiveOverlayRoute?
  private(set) var suppressTransition = false

  func openAll(session: ConsoleSessionHandle, commodoreId: String? = nil) {
    guard session.isValid, session.accessGrade == .full else { return }
    suppressTransition = false
    route = .all(sessionKey: session.sessionKey, commodoreId: commodoreId)
  }

  func openDirect(
    commodoreId: String,
    objectiveId: String,
    session: ConsoleSessionHandle,
    commodores: [CommodoreSummary]
  ) {
    let cleanId = objectiveId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleanId.isEmpty,
          session.isValid,
          session.accessGrade == .full,
          commodores.contains(where: { $0.commodoreId == commodoreId }) else { return }
    suppressTransition = false
    route = .direct(
      target: ObjectiveTargetKey(commodoreId: commodoreId, objectiveId: cleanId),
      sessionKey: session.sessionKey
    )
  }

  func close() {
    suppressTransition = false
    route = nil
  }

  /// Immediate zero-animation teardown for security invalidation, downgrade, or removed owner.
  func closeImmediately() {
    suppressTransition = true
    var transaction = Transaction()
    transaction.disablesAnimations = true
    withTransaction(transaction) {
      route = nil
    }
  }

  func revalidate(
    session: ConsoleSessionHandle?,
    commodores: [CommodoreSummary],
    isRosterVerified: Bool = true
  ) {
    guard let active = route else { return }
    guard let session,
          session.isValid,
          session.accessGrade == .full,
          session.sessionKey == active.sessionKey else {
      closeImmediately()
      return
    }
    if isRosterVerified,
       case .direct(let target, _) = active,
       !commodores.contains(where: { $0.commodoreId == target.commodoreId }) {
      closeImmediately()
    }
  }
}

// MARK: - Per-Screen Browser Navigation & Filter State

enum ObjectiveBoardMode: String, Hashable, Sendable {
  case board
  case triage
}

enum ObjectiveTriagePresentation: String, Hashable, Sendable {
  case list
  case packet
}

/// Holds UI navigation, filter, scroll anchor, and focus-return state per screen instance
/// so multiple surfaces (Flow browser, Search/Archive) can share one session-owned
/// `ObjectiveBrowserStore` without clobbering each other's UI state or tearing down the board.
@MainActor
final class ObjectiveBrowserScreenState: ObservableObject {
  @Published var boardMode: ObjectiveBoardMode = .board
  @Published var triagePresentation: ObjectiveTriagePresentation = .list
  @Published var activeTab: ObjectiveFlowColumn
  @Published var filter: ObjectiveBoardFilter
  @Published private(set) var hasUserPickedTab: Bool = false
  @Published private(set) var hasResolvedInitialTab: Bool
  @Published var selectedTarget: ObjectiveTargetKey? = nil
  @Published var scrollAnchorKey: ObjectiveTargetKey? = nil
  @Published var focusReturnKey: ObjectiveTargetKey? = nil

  var selectedCommodoreFilterId: String? {
    get { filter.singleSelectedCommodoreId }
    set {
      if let id = newValue {
        filter.selectedCommodoreIds = [id]
      } else {
        filter.selectedCommodoreIds = []
      }
    }
  }

  init(
    initialCommodoreFilter: String? = nil,
    initialTab: ObjectiveFlowColumn = .fresh,
    hasResolvedInitialTab: Bool = false
  ) {
    self.activeTab = initialTab
    var initialFilter = ObjectiveBoardFilter()
    if let initialCommodoreFilter {
      initialFilter.selectedCommodoreIds = [initialCommodoreFilter]
    }
    self.filter = initialFilter
    self.hasResolvedInitialTab = hasResolvedInitialTab
  }

  /// Single-pass preference order matching Android: review -> active -> fresh -> done, fallback fresh.
  static func preferredTab(for objectives: [ObjectiveItem]) -> ObjectiveFlowColumn {
    var hasActive = false
    var hasFresh = false
    var hasDone = false
    for item in objectives {
      switch item.flowColumn {
      case .review:
        return .review
      case .active:
        hasActive = true
      case .fresh:
        hasFresh = true
      case .done:
        hasDone = true
      }
    }
    if hasActive { return .active }
    if hasFresh { return .fresh }
    if hasDone { return .done }
    return .fresh
  }

  func syncInitialTabIfNeeded(from store: ObjectiveBrowserStore) {
    guard !hasUserPickedTab, !hasResolvedInitialTab, selectedTarget == nil,
          store.phase == .loaded, !store.isContentHidden else {
      return
    }
    let preferred = Self.preferredTab(
      for: store.filteredObjectives(filter: filter)
    )
    hasResolvedInitialTab = true
    if activeTab != preferred {
      activeTab = preferred
    }
  }

  func selectTab(_ column: ObjectiveFlowColumn) {
    hasUserPickedTab = true
    hasResolvedInitialTab = true
    activeTab = column
  }

  func selectCommodoreFilter(_ commodoreId: String?, roster: [CommodoreSummary]) {
    let resolved: Set<String>
    if let commodoreId, roster.contains(where: { $0.commodoreId == commodoreId }) {
      resolved = [commodoreId]
    } else {
      resolved = []
    }
    guard filter.selectedCommodoreIds != resolved else { return }
    filter.selectedCommodoreIds = resolved
    if !hasUserPickedTab {
      hasResolvedInitialTab = false
    }
  }

  /// Quick commodore bar tap: re-tapping the sole selected commodore clears selection back to All;
  /// tapping a member of a multi-selection toggles it off; tapping another switches to it.
  func tapQuickCommodore(_ commodoreId: String, roster: [CommodoreSummary]) {
    guard roster.contains(where: { $0.commodoreId == commodoreId }) else { return }
    if filter.selectedCommodoreIds == [commodoreId] {
      filter.selectedCommodoreIds = []
    } else if filter.selectedCommodoreIds.count > 1 && filter.selectedCommodoreIds.contains(commodoreId) {
      filter.selectedCommodoreIds.remove(commodoreId)
    } else {
      filter.selectedCommodoreIds = [commodoreId]
    }
    if !hasUserPickedTab {
      hasResolvedInitialTab = false
    }
  }

  func toggleCommodoreFilter(_ commodoreId: String, roster: [CommodoreSummary]) {
    guard roster.contains(where: { $0.commodoreId == commodoreId }) else { return }
    if filter.selectedCommodoreIds.contains(commodoreId) {
      filter.selectedCommodoreIds.remove(commodoreId)
    } else {
      filter.selectedCommodoreIds.insert(commodoreId)
    }
    if !hasUserPickedTab {
      hasResolvedInitialTab = false
    }
  }

  func clearAllFilters() {
    guard filter.isActive else { return }
    filter.clearAll()
    if !hasUserPickedTab {
      hasResolvedInitialTab = false
    }
  }

  func reconcileRoster(_ roster: [CommodoreSummary]) {
    let validIds = Set(roster.map(\.commodoreId))
    let pruned = filter.selectedCommodoreIds.intersection(validIds)
    if pruned != filter.selectedCommodoreIds {
      filter.selectedCommodoreIds = pruned
      if !hasUserPickedTab {
        hasResolvedInitialTab = false
      }
    }
  }

  func openObjective(_ target: ObjectiveTargetKey) {
    hasUserPickedTab = true
    hasResolvedInitialTab = true
    scrollAnchorKey = target
    focusReturnKey = target
    selectedTarget = target
  }

  func returnToList() {
    selectedTarget = nil
  }

  func consumeFocusReturnKey() -> ObjectiveTargetKey? {
    let key = focusReturnKey
    focusReturnKey = nil
    return key
  }

  func selectBoardMode(_ mode: ObjectiveBoardMode) {
    boardMode = mode
    if mode == .board {
      triagePresentation = .list
    }
  }

  func resetOnSessionChange() {
    boardMode = .board
    triagePresentation = .list
    activeTab = .fresh
    hasUserPickedTab = false
    hasResolvedInitialTab = false
    filter = ObjectiveBoardFilter()
    selectedTarget = nil
    scrollAnchorKey = nil
    focusReturnKey = nil
  }
}

// MARK: - Objective Browser Entry Container

/// Read-only Objective browser backed by a single session-owned `ObjectiveBrowserStore`.
/// - `initialTarget == nil` (`onOpenObjectives()`): Flow board across all commodores
///   (commodore filter + 4 count tabs: Not started, In progress, Review, Done;
///   initially selecting the first non-empty tab in Review -> In progress -> Not started -> Done order)
///   with list -> detail -> back preserving tab, filter, scroll position, and accessibility focus.
/// - `initialTarget != nil` (`onOpenObjective(commodoreId, objectiveId)`): opens that detail directly
///   and returns straight to the departure screen via `onReturnToOrigin`.
struct ObjectiveBrowserView: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let avatarBook: [String: MongleLook]
  let initialTarget: ObjectiveTargetKey?
  let strings: ObjectiveStrings
  let onArchiveStandalone: ((_ objective: ObjectiveItem) async -> Bool)?
  let onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)?
  let archivedFinishedSection: ((_ commodoreId: String) -> AnyView)?
  let onOpenCommodoreChat: ((_ commodoreId: String, _ askId: String?) -> Void)?
  let onReturnToOrigin: (() -> Void)?

  @StateObject private var screenState: ObjectiveBrowserScreenState

  init(
    store: ObjectiveBrowserStore,
    avatarBook: [String: MongleLook] = [:],
    initialTarget: ObjectiveTargetKey? = nil,
    initialCommodoreFilter: String? = nil,
    strings: ObjectiveStrings = .current,
    onArchiveStandalone: ((_ objective: ObjectiveItem) async -> Bool)? = nil,
    onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)? = nil,
    archivedFinishedSection: ((_ commodoreId: String) -> AnyView)? = nil,
    onOpenCommodoreChat: ((_ commodoreId: String, _ askId: String?) -> Void)? = nil,
    onReturnToOrigin: (() -> Void)? = nil
  ) {
    self.store = store
    self.avatarBook = avatarBook
    self.initialTarget = initialTarget
    let initialState: ObjectiveBrowserScreenState
    if initialTarget == nil, store.phase == .loaded, !store.isContentHidden {
      initialState = ObjectiveBrowserScreenState(
        initialCommodoreFilter: initialCommodoreFilter,
        initialTab: ObjectiveBrowserScreenState.preferredTab(
          for: store.filteredObjectives(commodoreFilterId: initialCommodoreFilter)
        ),
        hasResolvedInitialTab: true
      )
    } else {
      initialState = ObjectiveBrowserScreenState(
        initialCommodoreFilter: initialCommodoreFilter
      )
    }
    _screenState = StateObject(wrappedValue: initialState)
    self.strings = strings
    self.onArchiveStandalone = onArchiveStandalone
    self.onArchiveRootRecord = onArchiveRootRecord
    self.archivedFinishedSection = archivedFinishedSection
    self.onOpenCommodoreChat = onOpenCommodoreChat
    self.onReturnToOrigin = onReturnToOrigin
  }

  var body: some View {
    Group {
      if let directTarget = initialTarget {
        NavigationStack {
          DirectObjectiveDetailContainer(
            store: store,
            target: directTarget,
            avatarBook: avatarBook,
            strings: strings,
            onArchiveStandalone: onArchiveStandalone,
            onArchiveRootRecord: onArchiveRootRecord,
            onReturnToOrigin: onReturnToOrigin
          )
        }
      } else {
        ObjectiveListDetailStack(
          store: store,
          screenState: screenState,
          avatarBook: avatarBook,
          strings: strings,
          onArchiveStandalone: onArchiveStandalone,
          onArchiveRootRecord: onArchiveRootRecord,
          archivedFinishedSection: archivedFinishedSection,
          onOpenCommodoreChat: onOpenCommodoreChat,
          onReturnToOrigin: onReturnToOrigin
        )
      }
    }
    .onChange(of: store.scope?.sessionKey) { oldKey, newKey in
      if oldKey != newKey {
        screenState.resetOnSessionChange()
      }
    }
    .onChange(of: store.rosterCommodores.map(\.commodoreId)) { _, _ in
      screenState.reconcileRoster(store.rosterCommodores)
    }
  }
}

/// Direct objective detail host that falls back to `POST /api/v1/objectives/objective/get`
/// in read-only mode when the target is omitted from the active board (such as an archived objective).
struct DirectObjectiveDetailContainer: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let target: ObjectiveTargetKey
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  var showBackButton: Bool = true
  let onArchiveStandalone: ((_ objective: ObjectiveItem) async -> Bool)?
  let onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)?
  let onReturnToOrigin: (() -> Void)?

  @State private var fallback: DirectObjectiveFallbackResult = .loading
  @State private var reloadTick: Int = 0

  private var needsDirectFallback: Bool {
    guard store.phase == .loaded,
          store.objective(for: target) == nil,
          !store.failedCommodoreIds.contains(target.commodoreId),
          store.scope?.commodore(for: target.commodoreId) != nil,
          store.detailSession != nil else {
      return false
    }
    return true
  }

  private var fallbackTaskKey: String {
    "\(store.scope?.sessionKey ?? "")|\(target.commodoreId)|\(target.objectiveId)|\(needsDirectFallback)|\(reloadTick)"
  }

  var body: some View {
    Group {
      if needsDirectFallback {
        fallbackContent
      } else {
        ObjectiveDetailView(
          store: store,
          target: target,
          avatarBook: avatarBook,
          strings: strings,
          showBackButton: showBackButton,
          onBack: showBackButton ? { onReturnToOrigin?() } : nil,
          onArchiveStandalone: onArchiveStandalone,
          onArchiveRootRecord: onArchiveRootRecord
        )
      }
    }
    .task(id: fallbackTaskKey) {
      guard needsDirectFallback, let session = store.detailSession else {
        fallback = .loading
        return
      }
      fallback = .loading
      let result = await ObjectiveStateTransport.fetchDirectObjective(
        session: session,
        target: target,
        strings: strings
      )
      guard !Task.isCancelled else { return }
      guard store.detailSession === session,
            store.scope?.commodore(for: target.commodoreId) != nil else {
        fallback = .blocked(.sessionReplaced)
        return
      }
      fallback = result
      if case .unarchived = result {
        store.refresh(reason: .manual)
      }
    }
  }

  @ViewBuilder
  private var fallbackContent: some View {
    switch fallback {
    case .loading:
      VStack(spacing: 12) {
        ProgressView()
        Text(strings.loadingObjectives)
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.secondary)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(MobileHomePalette.canvas)
      .navigationTitle(strings.objectivesTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if showBackButton {
          ToolbarItem(placement: .topBarLeading) {
            Button { onReturnToOrigin?() } label: {
              HStack(spacing: 4) {
                Image(systemName: "chevron.backward")
                Text(strings.backToOrigin)
              }
            }
            .accessibilityIdentifier("objectiveDetailDirectBackButton")
          }
        }
      }
      .accessibilityIdentifier("objectiveDetailLoading")

    case .archived(let item), .unarchived(let item):
      ObjectiveDetailView(
        store: store,
        target: target,
        avatarBook: avatarBook,
        strings: strings,
        showBackButton: showBackButton,
        onBack: showBackButton ? { onReturnToOrigin?() } : nil,
        readonlyObjective: item,
        onRefreshReadOnly: { reloadTick += 1 }
      )

    case .missing:
      ObjectiveBlockedStateView(
        reason: .objectiveRemoved,
        strings: strings,
        onReturn: showBackButton ? { onReturnToOrigin?() } : nil
      )
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(MobileHomePalette.canvas)
      .navigationTitle(strings.objectivesTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if showBackButton {
          ToolbarItem(placement: .topBarLeading) {
            Button { onReturnToOrigin?() } label: {
              HStack(spacing: 4) {
                Image(systemName: "chevron.backward")
                Text(strings.backToOrigin)
              }
            }
            .accessibilityIdentifier("objectiveDetailDirectBackButton")
          }
        }
      }

    case .blocked(let reason):
      ObjectiveBlockedStateView(
        reason: reason,
        strings: strings,
        onReturn: { onReturnToOrigin?() }
      )
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(MobileHomePalette.canvas)
      .navigationTitle(strings.objectivesTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button { onReturnToOrigin?() } label: {
            HStack(spacing: 4) {
              Image(systemName: "chevron.backward")
              Text(strings.backToOrigin)
            }
          }
          .accessibilityIdentifier("objectiveDetailDirectBackButton")
        }
      }

    case .failed(let message):
      ContentUnavailableView {
        Label(strings.detailUnavailableTitle, systemImage: "exclamationmark.triangle")
          .fleetFont(.title2, weight: .semibold)
      } description: {
        Text(message)
          .fleetFont(.body)
      } actions: {
        Button(strings.retry) {
          reloadTick += 1
        }
        .fleetFont(.body)
        .buttonStyle(.borderedProminent)
        Button(strings.backToOrigin) {
          onReturnToOrigin?()
        }
        .fleetFont(.body)
        .buttonStyle(.bordered)
        .tint(.primary)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(MobileHomePalette.canvas)
      .navigationTitle(strings.objectivesTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button { onReturnToOrigin?() } label: {
            HStack(spacing: 4) {
              Image(systemName: "chevron.backward")
              Text(strings.backToOrigin)
            }
          }
          .accessibilityIdentifier("objectiveDetailDirectBackButton")
        }
      }
      .accessibilityIdentifier("objectiveDetailError")
    }
  }
}

// MARK: - List <-> Detail Navigation Stack

private struct ObjectiveListDetailStack: View {
  @ObservedObject var store: ObjectiveBrowserStore
  @ObservedObject var screenState: ObjectiveBrowserScreenState
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let onArchiveStandalone: ((_ objective: ObjectiveItem) async -> Bool)?
  let onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)?
  let archivedFinishedSection: ((_ commodoreId: String) -> AnyView)?
  let onOpenCommodoreChat: ((_ commodoreId: String, _ askId: String?) -> Void)?
  let onReturnToOrigin: (() -> Void)?

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var initialTabReady: Bool {
    !screenState.hasUserPickedTab
      && !screenState.hasResolvedInitialTab
      && screenState.selectedTarget == nil
      && store.phase == .loaded
      && !store.isContentHidden
  }

  // A system NavigationStack push can still slide with Reduce Motion enabled.
  // Use the same selection for a fade-only layer, keeping the list and its offset alive.
  private var pushedTarget: Binding<ObjectiveTargetKey?> {
    Binding(
      get: { reduceMotion ? nil : screenState.selectedTarget },
      set: { target in
        if target == nil, !reduceMotion, screenState.selectedTarget != nil { screenState.returnToList() }
      }
    )
  }

  var body: some View {
    let covered = reduceMotion && screenState.selectedTarget != nil
    NavigationStack {
      ObjectiveListView(
        store: store,
        screenState: screenState,
        avatarBook: avatarBook,
        strings: strings,
        onSelectObjective: { objective in
          if case .blocked = store.phase { return }
          if reduceMotion {
            withAnimation(.linear(duration: MobileHomeMotionSpec.reducedFadeDuration)) {
              screenState.openObjective(objective.targetKey)
            }
          } else {
            screenState.openObjective(objective.targetKey)
          }
        },
        onArchiveRootRecord: onArchiveRootRecord,
        archivedFinishedSection: archivedFinishedSection,
        onOpenCommodoreChat: onOpenCommodoreChat,
        onReturnToOrigin: onReturnToOrigin
      )
      .navigationDestination(item: pushedTarget) { target in
        detail(target, explicitBack: false)
      }
    }
    .allowsHitTesting(!covered)
    .accessibilityHidden(covered)
    .overlay {
      if reduceMotion, let target = screenState.selectedTarget {
        NavigationStack { detail(target, explicitBack: true) }
          .transition(.opacity)
      }
    }
    .transaction(value: reduceMotion) { $0.disablesAnimations = true }
    .onChange(of: initialTabReady, initial: true) { _, ready in
      if ready {
        screenState.syncInitialTabIfNeeded(from: store)
      }
    }
  }

  private func detail(_ target: ObjectiveTargetKey, explicitBack: Bool) -> some View {
    ObjectiveDetailView(
      store: store,
      target: target,
      avatarBook: avatarBook,
      strings: strings,
      showBackButton: explicitBack,
      onBack: {
        if explicitBack {
          withAnimation(.linear(duration: MobileHomeMotionSpec.reducedFadeDuration)) { screenState.returnToList() }
        } else {
          screenState.returnToList()
        }
      },
      onArchiveStandalone: onArchiveStandalone,
      onArchiveRootRecord: onArchiveRootRecord
    )
  }
}

// MARK: - Mobile Flow Objective List View (mirrors MobileCommandBoard)

struct ObjectiveListView: View {
  @ObservedObject var store: ObjectiveBrowserStore
  @ObservedObject var screenState: ObjectiveBrowserScreenState
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let onSelectObjective: (ObjectiveItem) -> Void
  var onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)? = nil
  var archivedFinishedSection: ((_ commodoreId: String) -> AnyView)? = nil
  var onOpenCommodoreChat: ((_ commodoreId: String, _ askId: String?) -> Void)? = nil
  let onReturnToOrigin: (() -> Void)?

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.objectiveOwnerPort) private var ownerPort
  @AccessibilityFocusState private var focusedRowKey: ObjectiveTargetKey?
  @FocusState private var isSearchFocused: Bool
  @Namespace private var tabUnderlineNamespace
  @State private var showingCreateSheet = false
  @State private var showingFilterSheet = false
  @State private var isArchivedCompletedExpanded = true
  @State private var selectedArchivedCompleted: ObjectiveItem?
  @StateObject private var packetState = ObjectiveDecisionPacketState()

  private var creatableCommodores: [CommodoreSummary] {
    store.rosterCommodores.filter { !$0.theaters.isEmpty }
  }

  /// Falls back to the injected `objectiveOwnerPort` so open asks in Review Queue can jump straight
  /// into the owning Commodore conversation without requiring caller-side wiring changes.
  private var resolvedOpenCommodoreChat: ((_ commodoreId: String, _ askId: String?) -> Void)? {
    if let onOpenCommodoreChat { return onOpenCommodoreChat }
    guard let ownerPort else { return nil }
    return { commodoreId, _ in
      guard ownerPort.canOpen(commodoreId) else { return }
      ownerPort.open(commodoreId)
    }
  }

  var body: some View {
    let today = ObjectiveDueDate.localTodayIso()
    let filteredAll = store.filteredObjectives(filter: screenState.filter, today: today)
    let triageSnapshot = store.triageSnapshot(filter: screenState.filter, today: today)
    let inTriage = screenState.boardMode == .triage
    let inTriagePacket = inTriage && screenState.triagePresentation == .packet
    let commodoreCounts = inTriage
      ? triageSnapshot.countsByCommodore
      : store.commodoreObjectiveCounts(filter: screenState.filter, today: today)
    let allScopeCount = commodoreCounts.values.reduce(0, +)

    VStack(spacing: 0) {
      flowHeaderBar

      if !store.isContentHidden {
        boardModeBar(triageSnapshot: triageSnapshot)

        if !inTriagePacket {
          boardSearchBar

          if !store.rosterCommodores.isEmpty {
            commodoreFilterBar(totalCount: allScopeCount, countsByCommodore: commodoreCounts)
          }
        }

        if screenState.filter.isActive {
          ObjectiveActiveFiltersBar(
            filter: screenState.filter,
            commodores: store.rosterCommodores,
            shownCount: inTriage ? triageSnapshot.filteredTotal : filteredAll.count,
            totalCount: inTriage ? triageSnapshot.unfilteredTotal : store.allObjectives.count,
            strings: strings,
            onRemoveCommodore: { cid in
              screenState.toggleCommodoreFilter(cid, roster: store.rosterCommodores)
            },
            onClearAttention: { screenState.filter.onlyAttention = false },
            onClearDue: { screenState.filter.onlyDue = false },
            onClearOverdue: { screenState.filter.onlyOverdue = false },
            onClearSearch: { screenState.filter.searchQuery = "" },
            onClearAll: { screenState.clearAllFilters() }
          )
        }

        if !inTriage {
          flowTabBar(filteredAll: filteredAll)
        }
        Rectangle()
          .fill(MobileHomePalette.hairline)
          .frame(height: 1)
      }

      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 0) {
            if let bannerMessage = store.partialError ?? store.inlineError, !store.isContentHidden {
              retryBanner(bannerMessage)
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 4)
            }

            contentBody(filteredAll: filteredAll, triageSnapshot: triageSnapshot, today: today)
          }
          .padding(.bottom, 24)
        }
        .background(MobileHomePalette.canvas)
        .refreshable {
          store.refresh(reason: .manual)
        }
        .onChange(of: screenState.selectedTarget) { previousTarget, nextTarget in
          guard previousTarget != nil, nextTarget == nil else { return }
          // NavigationStack retains the offset. Only reveal a row displaced by a live update;
          // specifying .center here would move a visible row on every return.
          if let anchor = screenState.scrollAnchorKey {
            proxy.scrollTo(anchor)
          }
          if let focusKey = screenState.consumeFocusReturnKey() {
            Task { @MainActor in
              focusedRowKey = focusKey
            }
          }
        }
      }
    }
    .background(MobileHomePalette.canvas)
    .navigationTitle(strings.flowTitle)
    .toolbar(.hidden, for: .navigationBar)
    .onChange(of: store.scope?.sessionKey) { oldKey, newKey in
      if oldKey != newKey {
        packetState.reset()
      }
    }
    .onChange(of: screenState.boardMode) { _, _ in
      isSearchFocused = false
    }
    .task(id: "\(screenState.boardMode.rawValue)#\(screenState.activeTab.rawValue)#\(screenState.selectedCommodoreFilterId ?? "")#\(store.scope?.sessionKey ?? "")#\(store.lastUpdatedAt?.timeIntervalSince1970 ?? 0)") {
      guard screenState.boardMode == .board,
            screenState.activeTab == .done,
            let selectedOwner = screenState.selectedCommodoreFilterId else {
        return
      }
      store.loadFinishedObjectives(commodoreId: selectedOwner)
    }
    .sheet(isPresented: $showingCreateSheet) {
      CreateObjectiveSheet(
        store: store,
        commodores: creatableCommodores,
        initialCommodoreId: screenState.selectedCommodoreFilterId,
        strings: strings
      ) { _, launchMode in
        screenState.selectBoardMode(.board)
        screenState.selectTab(launchMode == .registerOnly ? .fresh : .active)
      }
    }
    .sheet(item: $selectedArchivedCompleted) { archivedItem in
      NavigationStack {
        ObjectiveDetailView(
          store: store,
          target: archivedItem.targetKey,
          avatarBook: avatarBook,
          strings: strings,
          showBackButton: true,
          onBack: { selectedArchivedCompleted = nil },
          readonlyObjective: archivedItem
        )
      }
    }
    .sheet(isPresented: $showingFilterSheet) {
      let currentToday = ObjectiveDueDate.localTodayIso()
      let sheetCounts = screenState.boardMode == .triage
        ? store.triageSnapshot(filter: screenState.filter, today: currentToday).countsByCommodore
        : store.commodoreObjectiveCounts(filter: screenState.filter, today: currentToday)
      ObjectiveFilterSheet(
        filter: $screenState.filter,
        commodores: store.rosterCommodores,
        commodoreCounts: sheetCounts,
        quickCounts: store.quickConditionCounts(filter: screenState.filter, today: currentToday),
        avatarBook: avatarBook,
        strings: strings,
        onClearAll: { screenState.clearAllFilters() }
      )
    }
  }

  // MARK: - Board Mode Switcher (Board / Review Queue)

  private func boardModeBar(triageSnapshot: ObjectiveTriageSnapshot) -> some View {
    let showFilteredRatio = screenState.filter.isActive
      && triageSnapshot.filteredTotal != triageSnapshot.unfilteredTotal
    let badgeText: String? = showFilteredRatio
      ? "\(triageSnapshot.filteredTotal)/\(triageSnapshot.unfilteredTotal)"
      : (triageSnapshot.filteredTotal > 0 ? "\(triageSnapshot.filteredTotal)" : nil)

    return HStack(spacing: 6) {
      boardModeSegment(
        mode: .board,
        title: strings.boardModeBoard,
        badge: nil,
        badgeTint: FleetPalette.secondary,
        id: "objectiveBoardMode_board"
      )
      boardModeSegment(
        mode: .triage,
        title: strings.boardModeTriage,
        badge: badgeText,
        badgeTint: FleetPalette.apex,
        id: "objectiveBoardMode_triage"
      )
    }
    .padding(3)
    .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .padding(.horizontal, 16)
    .padding(.top, 4)
    .padding(.bottom, 6)
  }

  private func boardModeSegment(
    mode: ObjectiveBoardMode,
    title: String,
    badge: String?,
    badgeTint: Color,
    id: String
  ) -> some View {
    let isSelected = screenState.boardMode == mode
    return Button {
      screenState.selectBoardMode(mode)
    } label: {
      HStack(spacing: 6) {
        Text(title)
          .fleetFont(.subheadline, weight: isSelected ? .semibold : .medium)
          .foregroundStyle(isSelected ? FleetPalette.text : FleetPalette.secondary)
        if let badge {
          Text(badge)
            .fleetFont(.caption2, weight: .semibold)
            .monospacedDigit()
            .foregroundStyle(isSelected ? FleetPalette.canvas : badgeTint)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(
              isSelected ? badgeTint : badgeTint.opacity(0.14),
              in: Capsule()
            )
            .accessibilityIdentifier("\(id)_badge")
        }
      }
      .frame(maxWidth: .infinity)
      .padding(.vertical, 7)
      .background(
        isSelected ? MobileHomePalette.elevatedSurface : Color.clear,
        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(isSelected ? .isSelected : [])
    .accessibilityIdentifier(id)
  }

  // MARK: - Top Header Bar (mirrors 6272638ac MobileCommandBoard)

  private var flowHeaderBar: some View {
    let sheetFilterCount = screenState.filter.sheetFilterCount
    return HStack(spacing: 0) {
      if let onReturnToOrigin {
        Button(action: onReturnToOrigin) {
          Image(systemName: "chevron.backward")
            .font(.system(size: 18, weight: .medium))
            .foregroundStyle(FleetPalette.text)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.backToOrigin)
        .accessibilityIdentifier("objectiveListBackButton")
      } else {
        Color.clear.frame(width: 44, height: 44).accessibilityHidden(true)
      }

      Spacer(minLength: 8)

      Text(strings.flowTitle)
        .fleetFont(.headline, weight: .semibold)
        .foregroundStyle(FleetPalette.text)
        .lineLimit(1)
        .accessibilityAddTraits(.isHeader)
        .accessibilityLabel(strings.allObjectivesTitle)

      Spacer(minLength: 8)

      HStack(spacing: 0) {
        if !store.isContentHidden {
          Button {
            showingFilterSheet = true
          } label: {
            ZStack(alignment: .topTrailing) {
              Image(systemName: sheetFilterCount > 0 ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(sheetFilterCount > 0 ? FleetPalette.aurora : FleetPalette.text)
                .frame(width: 40, height: 44)
                .contentShape(Rectangle())
              if sheetFilterCount > 0 {
                Text("\(sheetFilterCount)")
                  .font(.system(size: 10, weight: .bold))
                  .monospacedDigit()
                  .foregroundStyle(FleetPalette.canvas)
                  .padding(.horizontal, 4)
                  .frame(minWidth: 16, minHeight: 16)
                  .background(FleetPalette.aurora, in: Capsule())
                  .offset(x: -2, y: 6)
              }
            }
          }
          .buttonStyle(.plain)
          .accessibilityLabel(sheetFilterCount > 0 ? "\(strings.filterButtonTitle), \(sheetFilterCount)" : strings.filterButtonTitle)
          .accessibilityIdentifier("objectiveListFilterButton")
        }

        if store.canWriteToSession && !creatableCommodores.isEmpty {
          Button {
            showingCreateSheet = true
          } label: {
            Image(systemName: "plus")
              .font(.system(size: 16, weight: .semibold))
              .foregroundStyle(FleetPalette.text)
              .frame(width: 40, height: 44)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(store.isMutating || store.isContentHidden)
          .accessibilityLabel(strings.createObjectiveAction)
          .accessibilityIdentifier("objectiveListCreateButton")
        }

        Button {
          store.refresh(reason: .manual)
        } label: {
          Group {
            if store.isRefreshing {
              ProgressView()
                .controlSize(.small)
            } else {
              Image(systemName: "arrow.clockwise")
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(FleetPalette.secondary)
            }
          }
          .frame(width: 40, height: 44)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(store.isRefreshing || store.isContentHidden)
        .accessibilityLabel(strings.refresh)
        .accessibilityIdentifier("objectiveListRefreshButton")
      }
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 4)
    .background(MobileHomePalette.canvas)
  }

  // MARK: - Board Search Bar

  private var boardSearchBar: some View {
    HStack(spacing: 8) {
      Image(systemName: "magnifyingglass")
        .font(.system(size: 14, weight: .medium))
        .foregroundStyle(FleetPalette.secondary)
        .accessibilityHidden(true)

      TextField(strings.boardSearchPlaceholder, text: $screenState.filter.searchQuery)
        .fleetFont(.subheadline)
        .foregroundStyle(FleetPalette.text)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled(true)
        .submitLabel(.search)
        .focused($isSearchFocused)
        .onSubmit { isSearchFocused = false }
        .accessibilityIdentifier("objectiveBoardSearchField")

      if !screenState.filter.searchQuery.isEmpty {
        Button {
          screenState.filter.searchQuery = ""
          isSearchFocused = false
        } label: {
          Image(systemName: "xmark.circle.fill")
            .font(.system(size: 16))
            .foregroundStyle(FleetPalette.secondary)
            .frame(width: 28, height: 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.clearSearchAccessibility)
        .accessibilityIdentifier("objectiveBoardSearchClear")
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .padding(.horizontal, 16)
    .padding(.top, 4)
    .padding(.bottom, 4)
  }

  // MARK: - Circular Commodore Filter Bar

  private func commodoreFilterBar(totalCount: Int, countsByCommodore: [String: Int]) -> some View {
    let hasSpecificFilter = !screenState.filter.selectedCommodoreIds.isEmpty

    return ScrollView(.horizontal, showsIndicators: false) {
      HStack(alignment: .top, spacing: 14) {
        allFilterCircle(count: totalCount, isSelected: !hasSpecificFilter)

        ForEach(store.rosterCommodores) { owner in
          let isSelected = screenState.filter.selectedCommodoreIds.contains(owner.commodoreId)
          commodoreFilterCircle(
            commodore: owner,
            count: countsByCommodore[owner.commodoreId] ?? 0,
            isSelected: isSelected,
            dimmed: hasSpecificFilter && !isSelected
          )
        }
      }
      .padding(.horizontal, 18)
      .padding(.top, 8)
      .padding(.bottom, 10)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(strings.filterLabel)
  }

  private func allFilterCircle(count: Int, isSelected: Bool) -> some View {
    Button {
      screenState.selectCommodoreFilter(nil, roster: store.rosterCommodores)
    } label: {
      VStack(spacing: 6) {
        Text("\(count)")
          .fleetFont(.subheadline, weight: .semibold)
          .monospacedDigit()
          .foregroundStyle(isSelected ? FleetPalette.canvas : Color.primary)
          .padding(.horizontal, 8)
          .frame(minWidth: 48, minHeight: 48)
          .background(isSelected ? Color.primary : MobileHomePalette.subtleFill, in: Capsule())
        Text(strings.filterAll)
          .fleetFont(.caption1, weight: isSelected ? .semibold : .regular)
          .foregroundStyle(isSelected ? .primary : .secondary)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
      }
      .frame(minWidth: 52)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(strings.filterAll), \(count)")
    .accessibilityAddTraits(isSelected ? .isSelected : [])
    .accessibilityIdentifier("objectiveFilter_all")
  }

  private func commodoreFilterCircle(
    commodore: CommodoreSummary,
    count: Int,
    isSelected: Bool,
    dimmed: Bool
  ) -> some View {
    Button {
      screenState.tapQuickCommodore(commodore.commodoreId, roster: store.rosterCommodores)
    } label: {
      VStack(spacing: 6) {
        ZStack(alignment: .bottomTrailing) {
          MongleAvatarView(
            input: ObjectiveAvatarResolver.commodoreInput(for: commodore, book: avatarBook, size: 44)
          )
          .frame(width: 48, height: 48)
          .overlay(
            Circle()
              .strokeBorder(isSelected ? Color.primary : Color.clear, lineWidth: 2)
          )

          Text("\(count)")
            .font(.system(size: 10, weight: .semibold))
            .monospacedDigit()
            .foregroundStyle(isSelected ? FleetPalette.canvas : FleetPalette.text)
            .padding(.horizontal, 5)
            .frame(minWidth: 18, minHeight: 16)
            .background(
              isSelected ? Color.primary : MobileHomePalette.elevatedSurface,
              in: Capsule()
            )
            .overlay(
              Capsule()
                .strokeBorder(MobileHomePalette.hairline, lineWidth: isSelected ? 0 : 1)
            )
            .offset(x: 4, y: 2)
        }
        .opacity(dimmed ? 0.5 : 1.0)

        Text(commodore.displayName)
          .fleetFont(.caption1, weight: isSelected ? .semibold : .regular)
          .foregroundStyle(isSelected ? .primary : .secondary)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
          .fixedSize(horizontal: true, vertical: false)
      }
      .frame(minWidth: 52)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(commodore.displayName), \(count)")
    .accessibilityAddTraits(isSelected ? .isSelected : [])
    .accessibilityIdentifier("objectiveFilter_\(commodore.commodoreId)")
  }

  // MARK: - Flow Status Tabs

  private func flowTabBar(filteredAll: [ObjectiveItem]) -> some View {
    var countsByColumn: [ObjectiveFlowColumn: Int] = [:]
    for item in filteredAll {
      countsByColumn[item.flowColumn, default: 0] += 1
    }

    return ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        ForEach(ObjectiveFlowColumn.allCases) { column in
          let isSelected = screenState.activeTab == column
          let count = countsByColumn[column] ?? 0

          Button {
            if reduceMotion {
              screenState.selectTab(column)
            } else {
              withAnimation(.easeOut(duration: 0.2)) {
                screenState.selectTab(column)
              }
            }
          } label: {
            VStack(spacing: 8) {
              HStack(spacing: 4) {
                Text(strings.flowColumnLabel(column))
                  .fleetFont(.subheadline, weight: isSelected ? .semibold : .regular)
                  .foregroundStyle(isSelected ? column.tint : FleetPalette.secondary)
                Text("\(count)")
                  .fleetFont(.subheadline, weight: isSelected ? .semibold : .regular)
                  .monospacedDigit()
                  .foregroundStyle(isSelected ? column.tint : FleetPalette.secondary)
              }
              .padding(.horizontal, 10)
              .padding(.top, 8)

              ZStack {
                Rectangle()
                  .fill(Color.clear)
                  .frame(height: 2)
                if isSelected {
                  Rectangle()
                    .fill(column.tint)
                    .frame(height: 2)
                    .matchedGeometryEffect(id: "flowTabUnderline", in: tabUnderlineNamespace)
                }
              }
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(isSelected ? .isSelected : [])
          .accessibilityLabel("\(strings.flowColumnLabel(column)), \(count)")
          .accessibilityIdentifier("objectiveFlowTab_\(column.rawValue)")
        }
      }
      .padding(.horizontal, 12)
    }
  }

  // MARK: - Banners & Content Body

  private func retryBanner(_ message: String) -> some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: "exclamationmark.triangle.fill")
        .foregroundStyle(FleetPalette.warn)
        .padding(.top, 2)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 6) {
        Text(message)
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.text)
        Button(strings.retry) {
          store.retry()
        }
        .fleetFont(.footnote, weight: .semibold)
      }
      Spacer(minLength: 0)
    }
    .padding(12)
    .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
    .accessibilityIdentifier("objectiveRetryBanner")
  }

  @ViewBuilder
  private func contentBody(
    filteredAll: [ObjectiveItem],
    triageSnapshot: ObjectiveTriageSnapshot,
    today: String
  ) -> some View {
    switch store.phase {
    case .idle, .loading:
      VStack(spacing: 12) {
        ProgressView()
        Text(strings.loadingObjectives)
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.secondary)
      }
      .frame(maxWidth: .infinity)
      .padding(.vertical, 48)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("objectiveListLoading")

    case .reconnecting:
      ContentUnavailableView {
        Label(strings.reconnectingTitle, systemImage: "arrow.triangle.2.circlepath")
          .fleetFont(.title2, weight: .semibold)
      } description: {
        Text(strings.reconnectingDescription)
          .fleetFont(.body)
      }
      .padding(.vertical, 32)
      .accessibilityIdentifier("objectiveListReconnecting")

    case .blocked(let reason):
      ObjectiveBlockedStateView(
        reason: reason,
        strings: strings,
        onReturn: onReturnToOrigin
      )
      .padding(.vertical, 24)

    case .failed(let message):
      ContentUnavailableView {
        Label(strings.allObjectivesTitle, systemImage: "exclamationmark.triangle")
          .fleetFont(.title2, weight: .semibold)
      } description: {
        Text(message)
          .fleetFont(.body)
      } actions: {
        Button(strings.retry) {
          store.retry()
        }
        .fleetFont(.body)
        .buttonStyle(.borderedProminent)
      }
      .padding(.vertical, 24)
      .accessibilityIdentifier("objectiveListError")

    case .loaded:
      if screenState.boardMode == .triage {
        if screenState.triagePresentation == .packet {
          ObjectiveDecisionPacketView(
            store: store,
            packetState: packetState,
            snapshot: triageSnapshot,
            filterSignature: screenState.filter.filterSignature,
            today: today,
            avatarBook: avatarBook,
            strings: strings,
            onOpenObjectiveDetail: { item in
              onSelectObjective(item)
            },
            onOpenCommodoreChat: resolvedOpenCommodoreChat,
            onBackToList: {
              screenState.triagePresentation = .list
            },
            onBackToBoard: {
              screenState.selectBoardMode(.board)
            }
          )
        } else {
          ObjectiveTriageListView(
            snapshot: triageSnapshot,
            store: store,
            searchQuery: screenState.filter.trimmedSearchQuery,
            today: today,
            avatarBook: avatarBook,
            strings: strings,
            reduceMotion: reduceMotion,
            hasActiveFilter: screenState.filter.isActive,
            onStartPacket: { focusKey in
              packetState.start(
                steps: triageSnapshot.steps,
                focusStepKey: focusKey,
                filterSignature: screenState.filter.filterSignature
              )
              screenState.triagePresentation = .packet
            },
            onSelectObjectiveDetail: { item in
              onSelectObjective(item)
            },
            onOpenCommodoreChat: resolvedOpenCommodoreChat,
            onResetFilters: {
              screenState.clearAllFilters()
            }
          )
        }
      } else {
        boardContent(filteredAll: filteredAll, today: today)
      }
    }
  }

  @ViewBuilder
  private func boardContent(filteredAll: [ObjectiveItem], today: String) -> some View {
    let rows = filteredAll
      .filter { $0.flowColumn == screenState.activeTab }
      .sorted(by: ObjectiveItem.flowSortOrder)
    let hasNoMatchesWithActiveFilter = !store.allObjectives.isEmpty && screenState.filter.isActive && filteredAll.isEmpty
    let searchQuery = screenState.filter.trimmedSearchQuery

    if hasNoMatchesWithActiveFilter {
      ContentUnavailableView {
        Label(
          searchQuery.isEmpty ? strings.filterNoMatchesTitle : strings.filterNoMatchesQueryTitle(searchQuery),
          systemImage: "line.3.horizontal.decrease.circle"
        )
          .fleetFont(.title2, weight: .semibold)
      } description: {
        Text(strings.filterNoMatchesDescription(total: store.allObjectives.count))
          .fleetFont(.body)
      } actions: {
        Button(strings.filterResetAction) {
          screenState.clearAllFilters()
        }
        .fleetFont(.body)
        .buttonStyle(.bordered)
      }
      .padding(.vertical, 28)
      .accessibilityIdentifier("objectiveListNoMatches")
    } else if rows.isEmpty {
      ContentUnavailableView {
        Label(
          filteredAll.isEmpty ? strings.emptyTitle : strings.flowColumnLabel(screenState.activeTab),
          systemImage: "target"
        )
          .fleetFont(.title2, weight: .semibold)
      } description: {
        Text(
          filteredAll.isEmpty
            ? strings.emptyDescription
            : strings.emptyColumnDescription(screenState.activeTab)
        )
          .fleetFont(.body)
      } actions: {
        Button(strings.refresh) {
          store.refresh(reason: .manual)
        }
        .fleetFont(.body)
        .buttonStyle(.bordered)
      }
      .padding(.vertical, 28)
      .accessibilityIdentifier("objectiveListEmpty")
    } else {
      ForEach(Array(rows.enumerated()), id: \.element.targetKey) { index, item in
        let key = item.targetKey
        let owner = store.scope?.commodore(for: item.commodoreId)
        let theaterLabel = store.scope?.theaterLabel(commodoreId: item.commodoreId, theaterId: item.theaterId)
        let canArchiveRow = !item.isArchived && (item.isDone || item.hasSession == true)
          && (onArchiveRootRecord != nil || store.canWriteToSession)
        let archiveAction: (() -> Void)? = canArchiveRow ? {
          if let onArchiveRootRecord, item.hasSession == true {
            Task { _ = await onArchiveRootRecord(item.commodoreId, item.id, item.title) }
          } else {
            Task { try? await store.archiveObjective(target: item.targetKey) }
          }
        } : nil

        ObjectiveRowView(
          objective: item,
          commodore: owner,
          commodoreName: store.scope?.commodoreName(for: item.commodoreId) ?? item.commodoreId,
          theaterLabel: theaterLabel,
          searchQuery: searchQuery,
          today: today,
          avatarBook: avatarBook,
          strings: strings,
          reduceMotion: reduceMotion,
          onArchive: archiveAction
        ) {
          onSelectObjective(item)
        }
        .id(key)
        .accessibilityFocused($focusedRowKey, equals: key)
        .contextMenu {
          if let archiveAction {
            Button(action: archiveAction) {
              Label(strings.archiveAction, systemImage: "archivebox")
            }
          }
        }

        if index < rows.count - 1 {
          Rectangle()
            .fill(MobileHomePalette.hairline)
            .frame(height: 1)
            .padding(.horizontal, 18)
        }
      }
    }
    if screenState.activeTab == .done, let selectedOwner = screenState.selectedCommodoreFilterId {
      archivedCompletedInlineSection(
        commodoreId: selectedOwner,
        searchQuery: searchQuery,
        today: today
      )
      .padding(.top, 12)
    }
  }

  @ViewBuilder
  private func archivedCompletedInlineSection(
    commodoreId: String,
    searchQuery: String,
    today: String
  ) -> some View {
    let rawItems = store.archivedFinishedObjectives(for: commodoreId)
    let ownerName = store.scope?.commodoreName(for: commodoreId) ?? commodoreId
    let owner = store.scope?.commodore(for: commodoreId)
    let items: [ObjectiveItem] = searchQuery.isEmpty ? rawItems : rawItems.filter { item in
      ObjectiveSearchMatch.cardSearchText(
        title: item.title,
        note: item.trimmedNote,
        owner: ownerName
      ).localizedCaseInsensitiveContains(searchQuery)
    }
    let isLoading = store.loadingFinishedCommodoreIds.contains(commodoreId)
    let errorText = store.finishedLoadErrorByCommodore[commodoreId]

    if isLoading && items.isEmpty {
      HStack(spacing: 8) {
        ProgressView().controlSize(.small)
        Text(strings.archivedCompletedLoading)
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.secondary)
      }
      .padding(.horizontal, 18)
      .padding(.vertical, 10)
      .accessibilityIdentifier("objectiveArchivedCompletedLoading")
    } else if let errorText, items.isEmpty {
      HStack(spacing: 10) {
        Text(errorText)
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.secondary)
        Spacer(minLength: 8)
        Button(strings.retry) {
          store.loadFinishedObjectives(commodoreId: commodoreId, force: true)
        }
        .fleetFont(.footnote, weight: .semibold)
      }
      .padding(.horizontal, 18)
      .padding(.vertical, 10)
    } else if !items.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        Button {
          if reduceMotion {
            isArchivedCompletedExpanded.toggle()
          } else {
            withAnimation(.easeOut(duration: 0.16)) {
              isArchivedCompletedExpanded.toggle()
            }
          }
        } label: {
          HStack(spacing: 8) {
            Image(systemName: "archivebox")
              .font(.caption)
              .foregroundStyle(FleetPalette.secondary)
            Text(strings.archivedCompletedHeader(count: items.count))
              .fleetFont(.caption1, weight: .semibold)
              .foregroundStyle(FleetPalette.secondary)
            Spacer(minLength: 4)
            Image(systemName: isArchivedCompletedExpanded ? "chevron.up" : "chevron.down")
              .font(.caption2.weight(.semibold))
              .foregroundStyle(FleetPalette.secondary)
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 11)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("objectiveArchivedCompletedToggle_\(commodoreId)")

        if isArchivedCompletedExpanded {
          Rectangle()
            .fill(MobileHomePalette.hairline)
            .frame(height: 1)

          ForEach(Array(items.enumerated()), id: \.element.targetKey) { index, item in
            let theaterLabel = store.scope?.theaterLabel(commodoreId: item.commodoreId, theaterId: item.theaterId)
            ObjectiveRowView(
              objective: item,
              commodore: owner,
              commodoreName: ownerName,
              theaterLabel: theaterLabel,
              searchQuery: searchQuery,
              today: today,
              avatarBook: avatarBook,
              strings: strings,
              reduceMotion: reduceMotion,
              onArchive: nil
            ) {
              selectedArchivedCompleted = item
            }
            .accessibilityIdentifier("objectiveArchivedCompletedRow_\(item.id)")

            if index < items.count - 1 {
              Rectangle()
                .fill(MobileHomePalette.hairline)
                .frame(height: 1)
                .padding(.horizontal, 16)
            }
          }
        }
      }
      .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
      )
      .padding(.horizontal, 16)
      .accessibilityIdentifier("objectiveArchivedCompletedSection_\(commodoreId)")
    }
  }
}

// MARK: - Flat Flow Objective Row View (mirrors 6272638ac MobileCommandBoard)

private struct ObjectiveRowView: View {
  let objective: ObjectiveItem
  let commodore: CommodoreSummary?
  let commodoreName: String
  let theaterLabel: String?
  let searchQuery: String
  let today: String
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let reduceMotion: Bool
  let onArchive: (() -> Void)?
  let onTap: () -> Void

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    let contextExcerpt = ObjectiveSearchMatch.cardContextExcerpt(
      title: objective.title,
      note: objective.trimmedNote,
      owner: commodoreName,
      query: searchQuery,
      briefLabel: strings.matchBriefLabel,
      contextLabel: strings.matchContextLabel
    )
    let overdue = objective.isOverdue(today: today)
    let hasBrief = !objective.trimmedNote.isEmpty
    let hasAttachments = !objective.attachments.isEmpty

    HStack(alignment: .top, spacing: 6) {
      Button(action: onTap) {
        VStack(alignment: .leading, spacing: 6) {
          SwarmAttributedTitleView(
            ObjectiveHighlightedText.make(objective.title, query: searchQuery),
            plainTitle: objective.title,
            mode: objective.executionMode,
            textStyle: .body
          )
            .fleetFont(.body, weight: .semibold)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
            .fixedSize(horizontal: false, vertical: true)

          if let contextExcerpt {
            HStack(spacing: 0) {
              Text("\(contextExcerpt.label) · \(contextExcerpt.hasLeadingEllipsis ? "…" : "")")
              Text(ObjectiveHighlightedText.make(contextExcerpt.text, query: searchQuery))
              if contextExcerpt.hasTrailingEllipsis {
                Text("…")
              }
            }
            .fleetFont(.caption1)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
          }

          if let review = objective.pendingReview {
            let label = review.title(ko: strings.isKorean)
            Text(strings.isKorean ? "내 차례 · \(label)" : "Your turn · \(label)")
              .fleetFont(.caption1, weight: .semibold)
              .foregroundStyle(FleetPalette.apex)
              .padding(.horizontal, 8)
              .padding(.vertical, 3)
              .background(FleetPalette.apex.opacity(0.12), in: Capsule())
            Text(review.summary(ko: strings.isKorean))
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
          }

          if let latestDone = objective.latestCompletedMissionTitle {
            Label(strings.latestCompletedMissionLine(latestDone), systemImage: "checkmark.circle")
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
          }

          if objective.isStopped || objective.hasDueDate || objective.shouldShowRetroRefsBadge || objective.isArchived {
            HStack(spacing: 6) {
              if objective.isStopped {
                Text(strings.stoppedStatusLabel)
                  .fleetFont(.caption2, weight: .semibold)
                  .foregroundStyle(FleetPalette.secondary)
                  .padding(.horizontal, 7)
                  .padding(.vertical, 2)
                  .background(MobileHomePalette.subtleFill, in: Capsule())
              }

              if objective.hasDueDate, let due = objective.trimmedDueDate {
                let short = ObjectiveDueDate.shortLabel(due)
                Text(overdue ? strings.dueOverdueBadge(short) : strings.dueShortBadge(short))
                  .fleetFont(.caption1, weight: overdue ? .semibold : .medium)
                  .foregroundStyle(overdue ? FleetPalette.coral : FleetPalette.secondary)
                  .padding(.horizontal, 8)
                  .padding(.vertical, 2)
                  .background(
                    (overdue ? FleetPalette.coral : FleetPalette.secondary).opacity(0.12),
                    in: Capsule()
                  )
              }

              if objective.shouldShowRetroRefsBadge {
                Text(strings.retroRefsCountBadge(objective.retrospectiveRefs.count))
                  .fleetFont(.caption2, weight: .medium)
                  .foregroundStyle(FleetPalette.secondary)
                  .padding(.horizontal, 7)
                  .padding(.vertical, 2)
                  .background(MobileHomePalette.subtleFill, in: Capsule())
              }

              if objective.isArchived {
                Text(strings.retroRefsArchivedBadge)
                  .fleetFont(.caption2, weight: .medium)
                  .foregroundStyle(FleetPalette.secondary)
                  .padding(.horizontal, 7)
                  .padding(.vertical, 2)
                  .background(MobileHomePalette.subtleFill, in: Capsule())
              }
            }
          }

          if let time = strings.formatTimestamp(objective.effectiveUpdatedAt) {
            Text(time)
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
          }

          HStack(spacing: 6) {
            if let commodore {
              MongleAvatarView(
                input: ObjectiveAvatarResolver.commodoreInput(for: commodore, book: avatarBook, size: 18)
              )
            }
            Text(ObjectiveHighlightedText.make(commodoreName, query: searchQuery))
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(1)

            if let theaterLabel, !theaterLabel.isEmpty {
              Text("· \(theaterLabel)")
                .fleetFont(.footnote)
                .foregroundStyle(FleetPalette.secondary)
                .lineLimit(1)
            }

            if let progressText = objective.missionProgressText {
              ObjectiveProgressRing(
                fraction: Double(objective.completedMissionCount) / Double(max(1, objective.totalMissionCount)),
                color: objective.flowColumn.tint
              )
              Text(progressText)
                .fleetFont(.footnote)
                .monospacedDigit()
                .foregroundStyle(FleetPalette.secondary)
            }

            if hasBrief {
              Image(systemName: "doc.text")
                .font(.caption2)
                .foregroundStyle(FleetPalette.tertiary)
                .accessibilityLabel(strings.rowHasBriefLabel)
            }

            if hasAttachments {
              Image(systemName: "photo")
                .font(.caption2)
                .foregroundStyle(FleetPalette.tertiary)
                .accessibilityHidden(true)
            }
          }
          .padding(.top, 2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
      }
      .buttonStyle(ObjectivePressButtonStyle(reduceMotion: reduceMotion))
      .accessibilityElement(children: .combine)
      .accessibilityLabel(accessibilityLabelText)
      .accessibilityIdentifier("objectiveRow_\(objective.commodoreId)_\(objective.id)")

      if let onArchive {
        Menu {
          Button(action: onArchive) {
            Label(strings.archiveAction, systemImage: "archivebox")
          }
        } label: {
          Image(systemName: "ellipsis")
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(FleetPalette.secondary)
            .frame(width: 32, height: 32)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(strings.rowMoreActionsAccessibility)
        .accessibilityIdentifier("objectiveRowOverflow_\(objective.id)")
      }
    }
    .padding(.horizontal, 18)
    .padding(.vertical, 16)
  }

  private var accessibilityLabelText: String {
    var parts: [String] = []
    if objective.isSwarm {
      parts.append(SwarmGlyphStrings.accessibilityLabel(isKorean: strings.isKorean))
    }
    parts.append(objective.title)
    parts.append(commodoreName)
    if let theaterLabel, !theaterLabel.isEmpty {
      parts.append(theaterLabel)
    }
    parts.append(objective.isStopped ? strings.stoppedStatusLabel : strings.flowColumnLabel(objective.flowColumn))
    if let review = objective.pendingReview {
      parts += [review.title(ko: strings.isKorean), review.summary(ko: strings.isKorean)]
    }
    if objective.totalMissionCount > 0 {
      parts.append(strings.missionProgress(done: objective.completedMissionCount, total: objective.totalMissionCount))
    }
    return parts.joined(separator: ", ")
  }
}

// MARK: - Shared Objective UI Helpers

struct ObjectiveBlockedStateView: View {
  let reason: ObjectiveBlockReason
  let strings: ObjectiveStrings
  let onReturn: (() -> Void)?

  var body: some View {
    ContentUnavailableView {
      Label(title, systemImage: symbolName)
        .fleetFont(.title2, weight: .semibold)
    } description: {
      Text(description)
        .fleetFont(.body)
    } actions: {
      if let onReturn {
        Button(strings.backToOrigin, action: onReturn)
          .fleetFont(.body)
          .buttonStyle(.bordered)
      }
    }
    .accessibilityIdentifier("objectiveBlockedState")
  }

  private var symbolName: String {
    switch reason {
    case .unauthorized: return "lock.slash"
    case .forbidden: return "hand.raised"
    case .sessionReplaced: return "arrow.triangle.swap"
    case .commodoreRemoved, .objectiveRemoved: return "eye.slash"
    case .commodoreMismatch: return "exclamationmark.shield"
    }
  }

  private var title: String {
    switch reason {
    case .unauthorized: return strings.unauthorizedTitle
    case .forbidden: return strings.forbiddenTitle
    case .sessionReplaced: return strings.sessionReplacedTitle
    case .commodoreRemoved: return strings.commodoreRemovedTitle
    case .commodoreMismatch, .objectiveRemoved: return strings.detailUnavailableTitle
    }
  }

  private var description: String {
    switch reason {
    case .unauthorized: return strings.unauthorizedDescription
    case .forbidden: return strings.forbiddenDescription
    case .sessionReplaced: return strings.sessionReplacedDescription
    case .commodoreRemoved: return strings.commodoreRemovedDescription
    case .commodoreMismatch: return strings.commodoreMismatchDescription
    case .objectiveRemoved: return strings.detailRemovedDescription
    }
  }
}

enum ObjectiveAvatarResolver {
  static func commodoreInput(
    for commodore: CommodoreSummary,
    book: [String: MongleLook],
    size: CGFloat
  ) -> MongleAvatarInput {
    if let spec = MongleSpec.shared {
      let look = spec.resolveLook(forCommodoreId: commodore.commodoreId, in: book)
      let preset = spec.preset(forBase: look.base)
      let state = spec.stateName(for: commodore.run.phase)
      let activity = spec.activityName(for: commodore.run, isQuaker: preset.morph > 0)
      return MongleAvatarInput(
        baseId: look.base,
        tone: look.tone,
        role: "commodore",
        state: state,
        activity: activity,
        size: size
      )
    }
    return MongleAvatarInput(baseId: 1, tone: nil, role: "commodore", state: "idle", activity: nil, size: size)
  }

  static func commanderInput(
    for objective: ObjectiveItem,
    book: [String: MongleLook],
    size: CGFloat
  ) -> MongleAvatarInput {
    resolve(objectiveId: objective.id, role: "commander", state: objective.avatarStateName, book: book, size: size)
  }

  static func memberInput(
    for member: ObjectiveMember,
    objectiveDone: Bool,
    book: [String: MongleLook],
    size: CGFloat
  ) -> MongleAvatarInput {
    let state: String
    if objectiveDone {
      state = "done"
    } else if member.outcome == "failed" {
      state = "error"
    } else if member.sessionName != nil {
      state = "idle"
    } else {
      state = "fresh"
    }
    return resolve(objectiveId: member.id, role: "member", state: state, book: book, size: size)
  }

  private static func resolve(
    objectiveId: String,
    role: String,
    state: String,
    book: [String: MongleLook],
    size: CGFloat
  ) -> MongleAvatarInput {
    let key = "objective:\(objectiveId)"
    if let spec = MongleSpec.shared {
      let base: Int
      let tone: String?
      if let stored = book[key], spec.isValidBase(stored.base) {
        base = stored.base
        let promoted = stored.base > spec.plainCount
        tone = (!promoted && stored.tone.flatMap { spec.pastel[$0] } != nil) ? stored.tone : nil
      } else {
        base = spec.fallbackBase(forKey: key)
        tone = nil
      }
      return MongleAvatarInput(
        baseId: base,
        tone: tone,
        role: role,
        state: state,
        activity: nil,
        size: size
      )
    }
    return MongleAvatarInput(
      baseId: 1,
      tone: nil,
      role: role,
      state: state,
      activity: nil,
      size: size
    )
  }
}

struct ObjectivePressButtonStyle: ButtonStyle {
  let reduceMotion: Bool

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(
        configuration.isPressed ? MobileHomePalette.selectedRowFill : Color.clear
      )
      .scaleEffect(reduceMotion ? 1.0 : (configuration.isPressed ? 0.99 : 1.0))
      .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: configuration.isPressed)
  }
}

// MARK: - Create Objective Sheet

private struct CreateObjectiveSheet: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let commodores: [CommodoreSummary]
  let initialCommodoreId: String?
  let strings: ObjectiveStrings
  let onCreated: (ObjectiveTargetKey, ObjectiveCreateLaunchMode) -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var selectedCommodoreId: String
  @State private var selectedTheaterId: String
  @State private var createdId: String?
  @State private var title: String = ""
  @State private var note: String = ""
  @State private var launchMode: ObjectiveCreateLaunchMode = .registerOnly
  @State private var hasDueDate: Bool = false
  @State private var dueDateValue: Date = Date()
  @State private var isSubmitting = false
  @State private var errorMessage: String?

  init(
    store: ObjectiveBrowserStore,
    commodores: [CommodoreSummary],
    initialCommodoreId: String?,
    strings: ObjectiveStrings,
    onCreated: @escaping (ObjectiveTargetKey, ObjectiveCreateLaunchMode) -> Void
  ) {
    self.store = store
    self.commodores = commodores
    self.initialCommodoreId = initialCommodoreId
    self.strings = strings
    self.onCreated = onCreated
    let initialCommodore = commodores.first(where: { $0.commodoreId == initialCommodoreId }) ?? commodores.first
    _selectedCommodoreId = State(initialValue: initialCommodore?.commodoreId ?? "")
    _selectedTheaterId = State(initialValue: initialCommodore?.theaters.first?.theaterId ?? "")
  }

  private var selectedCommodore: CommodoreSummary? {
    commodores.first { $0.commodoreId == selectedCommodoreId } ?? commodores.first
  }

  private var availableTheaters: [CommodoreTheaterSummary] {
    selectedCommodore?.theaters ?? []
  }

  private var canSubmit: Bool {
    !isSubmitting
      && !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && !selectedCommodoreId.isEmpty
      && !selectedTheaterId.isEmpty
  }

  var body: some View {
    NavigationStack {
      Form {
        if commodores.count > 1 {
          Section(strings.commodoreFieldLabel) {
            Picker(strings.commodoreFieldLabel, selection: $selectedCommodoreId) {
              ForEach(commodores) { owner in
                Text(owner.displayName).tag(owner.commodoreId)
              }
            }
            .pickerStyle(.menu)
            .disabled(isSubmitting || createdId != nil)
            .onChange(of: selectedCommodoreId) { _, newValue in
              let nextTheaters = commodores.first(where: { $0.commodoreId == newValue })?.theaters ?? []
              if !nextTheaters.contains(where: { $0.theaterId == selectedTheaterId }) {
                selectedTheaterId = nextTheaters.first?.theaterId ?? ""
              }
              errorMessage = nil
            }
          }
        }

        if availableTheaters.count > 1 {
          Section(strings.theaterFieldLabel) {
            Picker(strings.theaterFieldLabel, selection: $selectedTheaterId) {
              ForEach(availableTheaters) { theater in
                Text(theater.label.isEmpty ? theater.theaterId : theater.label).tag(theater.theaterId)
              }
            }
            .pickerStyle(.menu)
            .disabled(isSubmitting || createdId != nil)
          }
        } else if availableTheaters.isEmpty {
          Section {
            Text(strings.noTheaterAvailable)
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.secondary)
          }
        }

        Section(strings.titleFieldLabel) {
          TextField(strings.titlePlaceholder, text: $title)
            .disabled(isSubmitting)
            .onChange(of: title) { _, _ in errorMessage = nil }
        }

        Section(strings.briefFieldLabel) {
          TextEditor(text: $note)
            .frame(minHeight: 88)
            .disabled(isSubmitting)
        }

        Section(strings.createLaunchModeSection) {
          Picker(strings.createLaunchModeSection, selection: $launchMode) {
            ForEach(ObjectiveCreateLaunchMode.allCases) { mode in
              Text(strings.createLaunchModeLabel(mode)).tag(mode)
            }
          }
          .pickerStyle(.segmented)
          .disabled(isSubmitting)
          .accessibilityIdentifier("createObjectiveLaunchModePicker")

          if launchMode != .registerOnly && !store.isLaunchAvailable(for: selectedCommodoreId) {
            Text(strings.launchUnavailableReason)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
          }
        }

        Section(strings.dueDateSectionLabel) {
          Toggle(strings.dueDateToggleLabel, isOn: $hasDueDate)
            .disabled(isSubmitting)
            .accessibilityIdentifier("createObjectiveDueDateToggle")

          if hasDueDate {
            DatePicker(
              strings.dueDateSectionLabel,
              selection: $dueDateValue,
              displayedComponents: .date
            )
            .datePickerStyle(.compact)
            .disabled(isSubmitting)
            .accessibilityIdentifier("createObjectiveDueDatePicker")
          }
        }

        if let errorMessage {
          Section {
            Label(errorMessage, systemImage: "exclamationmark.triangle")
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.coral)
          }
        }
      }
      .navigationTitle(strings.createObjectiveTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.cancelButton) {
            dismiss()
          }
          .disabled(isSubmitting)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(isSubmitting ? strings.workingStatus : (createdId == nil ? strings.createButton : strings.saveButton)) {
            submit()
          }
          .disabled(!canSubmit)
        }
      }
    }
    .interactiveDismissDisabled(isSubmitting)
  }

  private func submit() {
    guard canSubmit else { return }
    let dueIso: String? = hasDueDate ? ObjectiveDueDate.isoString(from: dueDateValue) : nil
    isSubmitting = true
    errorMessage = nil
    Task {
      do {
        let key = try await store.createObjective(
          commodoreId: selectedCommodoreId,
          theaterId: selectedTheaterId,
          title: title,
          note: note,
          dueDate: dueIso,
          launchMode: launchMode,
          existingObjectiveId: createdId
        )
        await MainActor.run {
          isSubmitting = false
          onCreated(key, launchMode)
          dismiss()
        }
      } catch let actionError as ObjectiveActionError {
        await MainActor.run {
          isSubmitting = false
          if case .partialCreate(let id, _) = actionError { createdId = id }
          errorMessage = strings.describeActionError(actionError)
        }
      } catch is CancellationError {
        await MainActor.run {
          isSubmitting = false
        }
      } catch {
        await MainActor.run {
          isSubmitting = false
          errorMessage = strings.describeTransientError(.client(.unreachable))
        }
      }
    }
  }
}

extension ObjectiveFlowColumn {
  var tint: Color {
    switch self {
    case .fresh: return FleetPalette.text
    case .active: return FleetPalette.aurora
    case .review: return FleetPalette.apex
    case .done: return FleetPalette.positive
    }
  }
}

struct ObjectiveProgressRing: View {
  let fraction: Double
  let color: Color

  var body: some View {
    Circle()
      .stroke(color.opacity(0.22), lineWidth: 2)
      .overlay {
        Circle()
          .trim(from: 0, to: fraction)
          .stroke(color, style: StrokeStyle(lineWidth: 2, lineCap: .round))
          .rotationEffect(.degrees(-90))
      }
      .frame(width: 12, height: 12)
      .accessibilityHidden(true)
  }
}

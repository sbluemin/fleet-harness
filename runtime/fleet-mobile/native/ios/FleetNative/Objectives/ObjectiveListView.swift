import SwiftUI

// MARK: - Root Overlay Route & Coordinator

enum ObjectiveOverlayRoute: Hashable, Equatable, Sendable {
  case all(sessionKey: String)
  case direct(target: ObjectiveTargetKey, sessionKey: String)

  var sessionKey: String {
    switch self {
    case .all(let key), .direct(_, let key):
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

  func openAll(session: ConsoleSessionHandle) {
    guard session.isValid, session.accessGrade == .full else { return }
    suppressTransition = false
    route = .all(sessionKey: session.sessionKey)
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

/// Holds UI navigation, filter, scroll anchor, and focus-return state per screen instance
/// so multiple surfaces (Flow browser, Search/Archive) can share one session-owned
/// `ObjectiveBrowserStore` without clobbering each other's UI state or tearing down the board.
@MainActor
final class ObjectiveBrowserScreenState: ObservableObject {
  @Published var activeTab: ObjectiveFlowColumn = .fresh
  @Published var selectedCommodoreFilterId: String? = nil
  @Published var selectedTarget: ObjectiveTargetKey? = nil
  @Published var scrollAnchorKey: ObjectiveTargetKey? = nil
  @Published var focusReturnKey: ObjectiveTargetKey? = nil

  func selectTab(_ column: ObjectiveFlowColumn) {
    activeTab = column
  }

  func selectCommodoreFilter(_ commodoreId: String?, roster: [CommodoreSummary]) {
    if let commodoreId, !roster.contains(where: { $0.commodoreId == commodoreId }) {
      selectedCommodoreFilterId = nil
      return
    }
    selectedCommodoreFilterId = commodoreId
  }

  func reconcileRoster(_ roster: [CommodoreSummary]) {
    if let filterId = selectedCommodoreFilterId,
       !roster.contains(where: { $0.commodoreId == filterId }) {
      selectedCommodoreFilterId = nil
    }
  }

  func openObjective(_ target: ObjectiveTargetKey) {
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

  func resetOnSessionChange() {
    selectedCommodoreFilterId = nil
    selectedTarget = nil
    scrollAnchorKey = nil
    focusReturnKey = nil
  }
}

// MARK: - Objective Browser Entry Container

/// Read-only Objective browser backed by a single session-owned `ObjectiveBrowserStore`.
/// - `initialTarget == nil` (`onOpenObjectives()`): Flow board across all commodores
///   (commodore filter + 4 count tabs: Not started [default], In progress, Review, Done)
///   with list -> detail -> back preserving tab, filter, scroll position, and accessibility focus.
/// - `initialTarget != nil` (`onOpenObjective(commodoreId, objectiveId)`): opens that detail directly
///   and returns straight to the departure screen via `onReturnToOrigin`.
struct ObjectiveBrowserView: View {
  let attentionDestination: AttentionDestination?
  @ObservedObject var store: ObjectiveBrowserStore
  let avatarBook: [String: MongleLook]
  let initialTarget: ObjectiveTargetKey?
  let strings: ObjectiveStrings
  let onArchiveStandalone: ((_ objective: ObjectiveItem) async -> Bool)?
  let onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)?
  let archivedFinishedSection: ((_ commodoreId: String) -> AnyView)?
  let onReturnToOrigin: (() -> Void)?

  @StateObject private var screenState = ObjectiveBrowserScreenState()

  init(
    attentionDestination: AttentionDestination? = nil,
    store: ObjectiveBrowserStore,
    avatarBook: [String: MongleLook] = [:],
    initialTarget: ObjectiveTargetKey? = nil,
    strings: ObjectiveStrings = .current,
    onArchiveStandalone: ((_ objective: ObjectiveItem) async -> Bool)? = nil,
    onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)? = nil,
    archivedFinishedSection: ((_ commodoreId: String) -> AnyView)? = nil,
    onReturnToOrigin: (() -> Void)? = nil
  ) {
    self.attentionDestination = attentionDestination
    self.store = store
    self.avatarBook = avatarBook
    self.initialTarget = initialTarget
    self.strings = strings
    self.onArchiveStandalone = onArchiveStandalone
    self.onArchiveRootRecord = onArchiveRootRecord
    self.archivedFinishedSection = archivedFinishedSection
    self.onReturnToOrigin = onReturnToOrigin
  }

  var body: some View {
    Group {
      if let directTarget = initialTarget {
        if let attentionDestination {
          CommanderChatDestination(
            store: store,
            target: directTarget,
            avatarBook: avatarBook,
            strings: strings,
            attentionDestination: attentionDestination,
            onArchiveRootRecord: onArchiveRootRecord
          ) { onReturnToOrigin?() }
        } else {
          NavigationStack {
            ObjectiveDetailView(
              store: store,
              target: directTarget,
              avatarBook: avatarBook,
              strings: strings,
              showBackButton: true,
              onBack: { onReturnToOrigin?() },
              allowChat: true,
              onArchiveStandalone: onArchiveStandalone,
              onArchiveRootRecord: onArchiveRootRecord
            )
          }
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

// MARK: - List <-> Detail Navigation Stack

private struct ObjectiveListDetailStack: View {
  @ObservedObject var store: ObjectiveBrowserStore
  @ObservedObject var screenState: ObjectiveBrowserScreenState
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let onArchiveStandalone: ((_ objective: ObjectiveItem) async -> Bool)?
  let onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)?
  let archivedFinishedSection: ((_ commodoreId: String) -> AnyView)?
  let onReturnToOrigin: (() -> Void)?

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
      allowChat: true,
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
  let onReturnToOrigin: (() -> Void)?

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @AccessibilityFocusState private var focusedRowKey: ObjectiveTargetKey?
  @Namespace private var tabUnderlineNamespace

  var body: some View {
    VStack(spacing: 0) {
      flowHeaderBar

      if !store.isContentHidden && store.rosterCommodores.count > 1 {
        commodoreFilterBar
      }

      if !store.isContentHidden {
        flowTabBar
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

            contentBody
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
  }

  // MARK: - Top Header Bar (mirrors 6272638ac MobileCommandBoard)

  private var flowHeaderBar: some View {
    HStack(spacing: 0) {
      if let onReturnToOrigin {
        Button(action: onReturnToOrigin) {
          Image(systemName: "chevron.backward")
            .font(.system(size: 18, weight: .medium))
            .foregroundStyle(.primary)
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
        .foregroundStyle(.primary)
        .lineLimit(1)
        .accessibilityAddTraits(.isHeader)
        .accessibilityLabel(strings.allObjectivesTitle)

      Spacer(minLength: 8)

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
              .foregroundStyle(.secondary)
          }
        }
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(store.isRefreshing || store.isContentHidden)
      .accessibilityLabel(strings.refresh)
      .accessibilityIdentifier("objectiveListRefreshButton")
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 4)
    .background(MobileHomePalette.canvas)
  }

  // MARK: - Circular Commodore Filter Bar

  private var commodoreFilterBar: some View {
    let totalCount = store.allObjectives.count
    let hasSpecificFilter = screenState.selectedCommodoreFilterId != nil

    return ScrollView(.horizontal, showsIndicators: false) {
      HStack(alignment: .top, spacing: 14) {
        allFilterCircle(count: totalCount, isSelected: !hasSpecificFilter)

        ForEach(store.rosterCommodores) { owner in
          let isSelected = screenState.selectedCommodoreFilterId == owner.commodoreId
          commodoreFilterCircle(
            commodore: owner,
            isSelected: isSelected,
            dimmed: hasSpecificFilter && !isSelected
          )
        }
      }
      .padding(.horizontal, 18)
      .padding(.top, 10)
      .padding(.bottom, 12)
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
          .foregroundStyle(isSelected ? Color(uiColor: .systemBackground) : Color.primary)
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
    isSelected: Bool,
    dimmed: Bool
  ) -> some View {
    Button {
      screenState.selectCommodoreFilter(commodore.commodoreId, roster: store.rosterCommodores)
    } label: {
      VStack(spacing: 6) {
        ZStack {
          MongleAvatarView(
            input: ObjectiveAvatarResolver.commodoreInput(for: commodore, book: avatarBook, size: 44)
          )
          .frame(width: 48, height: 48)
          .overlay(
            Circle()
              .strokeBorder(isSelected ? Color.primary : Color.clear, lineWidth: 2)
          )
        }
        .opacity(dimmed ? 0.5 : 1.0)

        Text(commodore.displayName)
          .fleetFont(.caption1, weight: isSelected ? .semibold : .regular)
          .foregroundStyle(isSelected ? .primary : .secondary)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
          .frame(maxWidth: dynamicTypeSize.isAccessibilitySize ? 110 : 68)
      }
      .frame(minWidth: 52)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(commodore.displayName)
    .accessibilityAddTraits(isSelected ? .isSelected : [])
    .accessibilityIdentifier("objectiveFilter_\(commodore.commodoreId)")
  }

  // MARK: - Flow Status Tabs (4 count tabs with neutral underline)

  private var flowTabBar: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        ForEach(ObjectiveFlowColumn.allCases) { column in
          let isSelected = screenState.activeTab == column
          let count = store.count(in: column, commodoreFilterId: screenState.selectedCommodoreFilterId)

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
                  .foregroundStyle(isSelected ? .primary : .secondary)
                Text("\(count)")
                  .fleetFont(.subheadline, weight: isSelected ? .semibold : .regular)
                  .monospacedDigit()
                  .foregroundStyle(isSelected ? .primary : .secondary)
              }
              .padding(.horizontal, 10)
              .padding(.top, 8)

              ZStack {
                Rectangle()
                  .fill(Color.clear)
                  .frame(height: 2)
                if isSelected {
                  Rectangle()
                    .fill(Color.primary)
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
        .foregroundStyle(.orange)
        .padding(.top, 2)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 6) {
        Text(message)
          .fleetFont(.footnote)
          .foregroundStyle(.primary)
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
  private var contentBody: some View {
    switch store.phase {
    case .idle, .loading:
      VStack(spacing: 12) {
        ProgressView()
        Text(strings.loadingObjectives)
          .fleetFont(.subheadline)
          .foregroundStyle(.secondary)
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
      let filtered = store.filteredObjectives(commodoreFilterId: screenState.selectedCommodoreFilterId)
      let rows = store.objectives(in: screenState.activeTab, commodoreFilterId: screenState.selectedCommodoreFilterId)
      if rows.isEmpty {
        ContentUnavailableView {
          Label(
            filtered.isEmpty ? strings.emptyTitle : strings.flowColumnLabel(screenState.activeTab),
            systemImage: "target"
          )
            .fleetFont(.title2, weight: .semibold)
        } description: {
          Text(
            filtered.isEmpty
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
          ObjectiveRowView(
            objective: item,
            commodore: owner,
            commodoreName: store.scope?.commodoreName(for: item.commodoreId) ?? item.commodoreId,
            avatarBook: avatarBook,
            strings: strings,
            reduceMotion: reduceMotion
          ) {
            onSelectObjective(item)
          }
          .id(key)
          .accessibilityFocused($focusedRowKey, equals: key)
          .contextMenu {
            if item.hasSession == true, !item.isArchived, let onArchiveRootRecord {
              Button {
                Task { _ = await onArchiveRootRecord(item.commodoreId, item.id, item.title) }
              } label: {
                Label(strings.isKorean ? "보관" : "Archive", systemImage: "archivebox")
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
      if let selectedOwner = screenState.selectedCommodoreFilterId, let archivedFinishedSection {
        archivedFinishedSection(selectedOwner)
          .padding(.top, 10)
      }
    }
  }
}

// MARK: - Flat Flow Objective Row View (mirrors 6272638ac MobileCommandBoard)

private struct ObjectiveRowView: View {
  let objective: ObjectiveItem
  let commodore: CommodoreSummary?
  let commodoreName: String
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let reduceMotion: Bool
  let onTap: () -> Void

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    Button(action: onTap) {
      VStack(alignment: .leading, spacing: 6) {
        Text(objective.title)
          .fleetFont(.body, weight: .semibold)
          .foregroundStyle(.primary)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
          .fixedSize(horizontal: false, vertical: true)

        if let time = strings.formatTimestamp(objective.effectiveUpdatedAt) {
          Text(time)
            .fleetFont(.footnote)
            .foregroundStyle(.secondary)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
        }

        HStack(spacing: 6) {
          if let commodore {
            MongleAvatarView(
              input: ObjectiveAvatarResolver.commodoreInput(for: commodore, book: avatarBook, size: 18)
            )
          }
          Text(commodoreName)
            .fleetFont(.footnote)
            .foregroundStyle(.secondary)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)

          if let progressText = objective.missionProgressText {
            Text("·")
              .fleetFont(.footnote)
              .foregroundStyle(.tertiary)
              .accessibilityHidden(true)
            Text(progressText)
              .fleetFont(.footnote)
              .monospacedDigit()
              .foregroundStyle(.secondary)
          }
        }
        .padding(.top, 2)
      }
      .padding(.horizontal, 18)
      .padding(.vertical, 16)
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(ObjectivePressButtonStyle(reduceMotion: reduceMotion))
    .accessibilityElement(children: .combine)
    .accessibilityLabel(accessibilityLabelText)
    .accessibilityIdentifier("objectiveRow_\(objective.commodoreId)_\(objective.id)")
  }

  private var accessibilityLabelText: String {
    var parts = [objective.title, commodoreName, strings.flowColumnLabel(objective.flowColumn)]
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

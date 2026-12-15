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

// MARK: - Objective Browser Entry Container

/// Read-only Objective browser within one authenticated session.
/// - `initialTarget == nil` (`onOpenObjectives()`): Flow board across all commodores
///   (commodore filter + 4 count tabs: Not started [default], In progress, Review, Done)
///   with list -> detail -> back preserving tab, filter, scroll position, and accessibility focus.
/// - `initialTarget != nil` (`onOpenObjective(commodoreId, objectiveId)`): opens that detail directly
///   and returns straight to the departure screen via `onReturnToOrigin`.
struct ObjectiveBrowserView: View {
  let attentionDestination: AttentionDestination?
  let session: ConsoleSessionHandle?
  let commodores: [CommodoreSummary]
  let avatarBook: [String: MongleLook]
  let initialTarget: ObjectiveTargetKey?
  let isPrivacyCovered: Bool
  let strings: ObjectiveStrings
  let onReturnToOrigin: (() -> Void)?

  @StateObject private var store: ObjectiveBrowserStore
  @Environment(\.scenePhase) private var scenePhase
  @State private var wasPrivacyCovered = false

  init(
    attentionDestination: AttentionDestination? = nil,
    session: ConsoleSessionHandle?,
    commodores: [CommodoreSummary],
    avatarBook: [String: MongleLook] = [:],
    initialTarget: ObjectiveTargetKey? = nil,
    isPrivacyCovered: Bool = false,
    strings: ObjectiveStrings = .current,
    onReturnToOrigin: (() -> Void)? = nil
  ) {
    self.attentionDestination = attentionDestination
    self.session = session
    self.commodores = commodores
    self.avatarBook = avatarBook
    self.initialTarget = initialTarget
    self.isPrivacyCovered = isPrivacyCovered
    self.strings = strings
    self.onReturnToOrigin = onReturnToOrigin
    _store = StateObject(
      wrappedValue: ObjectiveBrowserStore(
        initialTarget: initialTarget,
        strings: strings
      )
    )
  }

  private var bindingKey: String {
    let rosterKey = commodores.map(\.commodoreId).joined(separator: ",")
    return [
      session?.activeConsoleId ?? "",
      session?.accountKey ?? "",
      session?.sessionKey ?? "",
      rosterKey,
      initialTarget?.id ?? "",
    ].joined(separator: "|")
  }

  var body: some View {
    Group {
      if let directTarget = initialTarget {
        if let attentionDestination {
          CommanderChatDestination(store: store, target: directTarget, avatarBook: avatarBook,
            strings: strings, attentionDestination: attentionDestination) { onReturnToOrigin?() }
        } else {
          NavigationStack {
            ObjectiveDetailView(
              store: store,
              target: directTarget,
              avatarBook: avatarBook,
              strings: strings,
              showBackButton: true,
              onBack: { onReturnToOrigin?() },
              allowChat: true
            )
          }
        }
      } else {
        ObjectiveListDetailStack(
          store: store,
          avatarBook: avatarBook,
          strings: strings,
          onReturnToOrigin: onReturnToOrigin
        )
      }
    }
    .onAppear {
      wasPrivacyCovered = isPrivacyCovered
      store.bind(session: session, commodores: commodores)
    }
    .onChange(of: bindingKey) { _, _ in
      store.bind(session: session, commodores: commodores)
    }
    .onChange(of: scenePhase) { _, nextPhase in
      if nextPhase == .active && !isPrivacyCovered {
        store.handleResume()
      } else if nextPhase != .active {
        store.handlePrivacyCover()
      }
    }
    .onChange(of: isPrivacyCovered) { _, covered in
      if covered {
        store.handlePrivacyCover()
      } else if wasPrivacyCovered && scenePhase == .active {
        store.handleResume()
      }
      wasPrivacyCovered = covered
    }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
      if !isPrivacyCovered {
        store.handleResume()
      }
    }
    .onDisappear {
      store.teardown()
    }
  }
}

// MARK: - List <-> Detail Navigation Stack

private struct ObjectiveListDetailStack: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let onReturnToOrigin: (() -> Void)?

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  // A system NavigationStack push can still slide with Reduce Motion enabled.
  // Use the same selection for a fade-only layer, keeping the list and its offset alive.
  private var pushedTarget: Binding<ObjectiveTargetKey?> {
    Binding(
      get: { reduceMotion ? nil : store.selectedTarget },
      set: { target in
        if target == nil, !reduceMotion, store.selectedTarget != nil { store.returnToList() }
      }
    )
  }

  var body: some View {
    let covered = reduceMotion && store.selectedTarget != nil
    NavigationStack {
      ObjectiveListView(
        store: store,
        avatarBook: avatarBook,
        strings: strings,
        onSelectObjective: { objective in
          if reduceMotion {
            withAnimation(.linear(duration: MobileHomeMotionSpec.reducedFadeDuration)) {
              store.openObjective(objective.targetKey)
            }
          } else {
            store.openObjective(objective.targetKey)
          }
        },
        onReturnToOrigin: onReturnToOrigin
      )
      .navigationDestination(item: pushedTarget) { target in
        detail(target, explicitBack: false)
      }
    }
    .allowsHitTesting(!covered)
    .accessibilityHidden(covered)
    .overlay {
      if reduceMotion, let target = store.selectedTarget {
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
          withAnimation(.linear(duration: MobileHomeMotionSpec.reducedFadeDuration)) { store.returnToList() }
        } else {
          store.returnToList()
        }
      },
      allowChat: true
    )
  }
}

// MARK: - Mobile Flow Objective List View (mirrors MobileCommandBoard)

struct ObjectiveListView: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let onSelectObjective: (ObjectiveItem) -> Void
  let onReturnToOrigin: (() -> Void)?

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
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
        .onChange(of: store.selectedTarget) { previousTarget, nextTarget in
          guard previousTarget != nil, nextTarget == nil else { return }
          // NavigationStack retains the offset. Only reveal a row displaced by a live update;
          // specifying .center here would move a visible row on every return.
          if let anchor = store.scrollAnchorKey {
            proxy.scrollTo(anchor)
          }
          if let focusKey = store.consumeFocusReturnKey() {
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
        .font(.headline.weight(.semibold))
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
    let hasSpecificFilter = store.selectedCommodoreFilterId != nil

    return ScrollView(.horizontal, showsIndicators: false) {
      HStack(alignment: .top, spacing: 14) {
        allFilterCircle(count: totalCount, isSelected: !hasSpecificFilter)

        ForEach(store.rosterCommodores) { owner in
          let isSelected = store.selectedCommodoreFilterId == owner.commodoreId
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
      store.selectCommodoreFilter(nil)
    } label: {
      VStack(spacing: 6) {
        ZStack {
          Circle()
            .fill(isSelected ? Color.primary : MobileHomePalette.subtleFill)
            .frame(width: 48, height: 48)
          Text("\(count)")
            .font(.subheadline.weight(.semibold).monospacedDigit())
            .foregroundStyle(isSelected ? Color(uiColor: .systemBackground) : Color.primary)
        }
        Text(strings.filterAll)
          .font(.caption.weight(isSelected ? .semibold : .regular))
          .foregroundStyle(isSelected ? .primary : .secondary)
          .lineLimit(1)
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
      store.selectCommodoreFilter(commodore.commodoreId)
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
          .font(.caption.weight(isSelected ? .semibold : .regular))
          .foregroundStyle(isSelected ? .primary : .secondary)
          .lineLimit(1)
          .frame(maxWidth: 68)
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
          let isSelected = store.activeTab == column
          let count = store.count(in: column)

          Button {
            if reduceMotion {
              store.selectTab(column)
            } else {
              withAnimation(.easeOut(duration: 0.2)) {
                store.selectTab(column)
              }
            }
          } label: {
            VStack(spacing: 8) {
              HStack(spacing: 4) {
                Text(strings.flowColumnLabel(column))
                  .font(.subheadline.weight(isSelected ? .semibold : .regular))
                  .foregroundStyle(isSelected ? .primary : .secondary)
                Text("\(count)")
                  .font(.subheadline.weight(isSelected ? .semibold : .regular).monospacedDigit())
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
          .font(.footnote)
          .foregroundStyle(.primary)
        Button(strings.retry) {
          store.retry()
        }
        .font(.footnote.weight(.semibold))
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
          .font(.subheadline)
          .foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity)
      .padding(.vertical, 48)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("objectiveListLoading")

    case .reconnecting:
      ContentUnavailableView {
        Label(strings.reconnectingTitle, systemImage: "arrow.triangle.2.circlepath")
      } description: {
        Text(strings.reconnectingDescription)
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
      } description: {
        Text(message)
      } actions: {
        Button(strings.retry) {
          store.retry()
        }
        .buttonStyle(.borderedProminent)
      }
      .padding(.vertical, 24)
      .accessibilityIdentifier("objectiveListError")

    case .loaded:
      let rows = store.objectives(in: store.activeTab)
      if rows.isEmpty {
        ContentUnavailableView {
          Label(
            store.filteredObjectives.isEmpty ? strings.emptyTitle : strings.flowColumnLabel(store.activeTab),
            systemImage: "target"
          )
        } description: {
          Text(
            store.filteredObjectives.isEmpty
              ? strings.emptyDescription
              : strings.emptyColumnDescription(store.activeTab)
          )
        } actions: {
          Button(strings.refresh) {
            store.refresh(reason: .manual)
          }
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

          if index < rows.count - 1 {
            Rectangle()
              .fill(MobileHomePalette.hairline)
              .frame(height: 1)
              .padding(.horizontal, 18)
          }
        }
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

  var body: some View {
    Button(action: onTap) {
      VStack(alignment: .leading, spacing: 6) {
        Text(objective.title)
          .font(.body.weight(.semibold))
          .foregroundStyle(.primary)
          .lineLimit(2)
          .fixedSize(horizontal: false, vertical: true)

        if let time = strings.formatTimestamp(objective.effectiveUpdatedAt) {
          Text(time)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }

        HStack(spacing: 6) {
          if let commodore {
            MongleAvatarView(
              input: ObjectiveAvatarResolver.commodoreInput(for: commodore, book: avatarBook, size: 18)
            )
          }
          Text(commodoreName)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .lineLimit(1)

          if let progressText = objective.missionProgressText {
            Text("·")
              .font(.footnote)
              .foregroundStyle(.tertiary)
              .accessibilityHidden(true)
            Text(progressText)
              .font(.footnote.monospacedDigit())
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
    } description: {
      Text(description)
    } actions: {
      if let onReturn {
        Button(strings.backToOrigin, action: onReturn)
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

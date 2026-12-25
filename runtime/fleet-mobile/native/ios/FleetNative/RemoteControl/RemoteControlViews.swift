import SwiftUI
import UIKit

struct RemoteControlViewContext {
  let store: RemoteControlStore
  let names: RemoteControlNames
  let isFullAccess: Bool
}

extension EnvironmentValues {
  /// Names of whoever uses the computer; empty when this device cannot name them, nil when nobody does.
  @Entry var computerUsers: [String]? = nil
  /// Active session's store and name resolver for full-access remote actions (stop, extend).
  @Entry var remoteControlContext: RemoteControlViewContext? = nil
  /// True while settings or the console manager cover the whole home.
  @Entry var remoteControlCovered = false
}

extension MobileHomeActiveObjective {
  var remoteControlBoard: RemoteControlNames.Board {
    .init(id: id, commodoreId: commodoreId, title: title, roles: memberRoles)
  }
}

// MARK: - Computer in use & Individual Stop

/// One-tap stop button for a single active computer-use operator. Disabled while in flight.
struct ComputerUseStopButton: View {
  let store: RemoteControlStore
  let target: RemoteControlNames.NamedOperator
  var multiple = false

  var body: some View {
    let strings = RemoteControlStrings()
    let stopping = store.isStoppingOperator(target.id)
    Button {
      Task { await store.stopComputerOperator(target.id) }
    } label: {
      HStack(spacing: 4) {
        if stopping {
          ProgressView().controlSize(.mini)
        } else {
          Image(systemName: "stop.fill")
            .font(.system(size: 10, weight: .bold))
            .accessibilityHidden(true)
        }
        Text(strings.stopButtonTitle(target: target.name, multiple: multiple))
          .fleetText(.aux, weight: .medium)
          .lineLimit(1)
          .truncationMode(.tail)
      }
      .foregroundStyle(AttentionPalette.urgentForeground)
      .padding(.horizontal, FleetSpace.m)
      .padding(.vertical, FleetSpace.xs)
      .frame(minHeight: 32)
      .background(AttentionPalette.urgentBackground, in: Capsule())
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(AttentionPressScaleStyle())
    .disabled(stopping || !store.canControl)
    .accessibilityLabel(strings.stopAccessibilityLabel(target: target.name))
    .accessibilityIdentifier("computerUseStopButton_\(target.id)")
  }
}

/// One line that names who uses the computer, with an optional trailing action slot and failure notice.
struct ComputerUseStrip<Action: View>: View {
  let name: String?
  var errorMessage: String? = nil
  var fillsHeight = false
  @ViewBuilder let action: () -> Action

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        Image(systemName: "desktopcomputer")
          .font(.system(size: 15))
          .foregroundStyle(FleetPalette.text)
          .accessibilityHidden(true)
        Text(name.flatMap { $0.isEmpty ? nil : "\($0) · \(RemoteControlStrings().usingComputer)" } ?? RemoteControlStrings().usingComputer)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(2)
          .truncationMode(.middle)
          .frame(maxWidth: .infinity, alignment: .leading)
        action()
      }
      if let errorMessage, !errorMessage.isEmpty {
        Text(errorMessage)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(AttentionPalette.urgentForeground)
          .accessibilityIdentifier("computerUseStopError")
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .frame(minHeight: 36, maxHeight: fillsHeight ? .infinity : nil)
    .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("computerUseStrip")
  }
}

extension ComputerUseStrip where Action == EmptyView {
  init(name: String?, fillsHeight: Bool = false) {
    self.init(name: name, errorMessage: nil, fillsHeight: fillsHeight) { EmptyView() }
  }
}

/// Renders one or more active computer-use operators with individual 1-tap stop buttons on full connections.
private struct ComputerUseOperatorStrip: View {
  let displayName: String?
  let store: RemoteControlStore?
  let operators: [RemoteControlNames.NamedOperator]
  var fillsHeight = false

  var body: some View {
    let strings = RemoteControlStrings()
    if let store, store.canControl, operators.count == 1, let single = operators.first {
      ComputerUseStrip(
        name: single.name ?? displayName,
        errorMessage: store.hasStopFailure(for: single.id) ? strings.stopFailed : nil,
        fillsHeight: fillsHeight
      ) {
        ComputerUseStopButton(store: store, target: single, multiple: false)
      }
    } else if let store, store.canControl, operators.count > 1 {
      let hasFailure = operators.contains { store.hasStopFailure(for: $0.id) }
      VStack(alignment: .leading, spacing: 6) {
        HStack(spacing: 8) {
          Image(systemName: "desktopcomputer")
            .font(.system(size: 15))
            .foregroundStyle(FleetPalette.text)
            .accessibilityHidden(true)
          // The stop buttons below carry the names.
          Text(strings.usingComputer(count: operators.count))
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(1)
            .truncationMode(.middle)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        ScrollView(.horizontal) {
          HStack(spacing: 6) {
            ForEach(operators) { op in
              ComputerUseStopButton(store: store, target: op, multiple: true)
            }
          }
        }
        .scrollIndicators(.hidden)
        if hasFailure {
          Text(strings.stopFailed)
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(AttentionPalette.urgentForeground)
            .accessibilityIdentifier("computerUseStopError")
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .frame(maxHeight: fillsHeight ? .infinity : nil)
      .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("computerUseStrip")
    } else {
      ComputerUseStrip(name: displayName, fillsHeight: fillsHeight)
    }
  }
}

/// The same line on Home and above the attention list, for the whole Console.
struct ComputerUseStatus: View {
  @Environment(\.computerUsers) private var users
  @Environment(\.remoteControlContext) private var context

  var body: some View {
    if let users {
      let displayName = users.isEmpty ? nil : users.joined(separator: ", ")
      if let context, context.isFullAccess, context.store.canControl {
        let operators = context.names.operators(of: context.store.computerUse)
        ComputerUseOperatorStrip(
          displayName: displayName,
          store: context.store,
          operators: operators
        )
      } else {
        ComputerUseStrip(name: displayName)
      }
    }
  }
}

// MARK: - Browser handoff

/// Shows what the agent asked for and how long it waits. The step itself happens on the computer; on full
/// connections, `+2m` extension sits in `action` while complete/incomplete return buttons are never offered.
struct BrowserHandoffCard<Action: View>: View {
  let handoff: BrowserHandoff
  let source: String?
  let nowMs: Int64
  var errorMessage: String? = nil
  @ViewBuilder let action: () -> Action

  var body: some View {
    let strings = RemoteControlStrings()
    let remaining = handoff.expiresAt.map { AttentionStrings.secondsLeft(expiresAt: $0, nowMs: nowMs) }
    let isLow = remaining.map { $0 <= AttentionComputerCardView.lowThresholdSeconds } ?? false

    VStack(alignment: .leading, spacing: FleetSpace.m) {
      AttentionCardHead(title: strings.handoffTitle, detail: source ?? "") {
        if let remaining {
          Text(AttentionStrings.current.remainingCompact(remaining))
            .fleetText(.aux, weight: .medium)
            .monospacedDigit()
            .foregroundStyle(isLow ? FleetPalette.coral : FleetPalette.warn)
            .fixedSize()
        }
      }
      Text(handoff.reason).fleetText(.body).foregroundStyle(FleetPalette.text)
      if let errorMessage, !errorMessage.isEmpty {
        Text(errorMessage)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(AttentionPalette.urgentForeground)
          .accessibilityIdentifier("browserHandoffExtendError_\(handoff.spaceId)")
      }
      HStack(spacing: 8) {
        Text(strings.handoffOnComputer)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
          .frame(maxWidth: .infinity, alignment: .leading)
        action()
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .fleetCard()
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("browserHandoffCard_\(handoff.spaceId)")
  }
}

extension BrowserHandoffCard where Action == EmptyView {
  init(handoff: BrowserHandoff, source: String?, nowMs: Int64) {
    self.init(handoff: handoff, source: source, nowMs: nowMs, errorMessage: nil) { EmptyView() }
  }
}

/// Connects `BrowserHandoffCard` to the live `RemoteControlStore` for full-access `+2m` extension.
struct LiveBrowserHandoffCard: View {
  let handoff: BrowserHandoff
  let source: String?
  let nowMs: Int64
  var isReadOnly = false

  @Environment(\.remoteControlContext) private var context

  var body: some View {
    let store = context?.store
    let canExtend = !isReadOnly && context?.isFullAccess == true && store?.canControl == true && handoff.expiresAt != nil
    let extendState = store?.handoffExtendState(for: handoff.spaceId) ?? .idle
    let strings = RemoteControlStrings()
    BrowserHandoffCard(
      handoff: handoff,
      source: source,
      nowMs: nowMs,
      errorMessage: extendState == .failed ? strings.handoffExtendFailed : nil
    ) {
      if canExtend, let store {
        Button {
          store.extendBrowserHandoff(spaceId: handoff.spaceId)
        } label: {
          HStack(spacing: 5) {
            if extendState.isPending {
              ProgressView().controlSize(.mini)
            }
            Text(strings.handoffExtend)
              .fleetText(.aux, weight: .medium)
              .fixedSize()
          }
          .foregroundStyle(FleetPalette.text)
          .padding(.horizontal, FleetSpace.l)
          .frame(minHeight: 44)
          .background(FleetPalette.capsule, in: Capsule())
          .overlay(Capsule().strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
        }
        .buttonStyle(AttentionPressScaleStyle())
        .disabled(extendState.isPending)
        .accessibilityIdentifier("browserHandoffExtend_\(handoff.spaceId)")
      }
    }
  }
}

// MARK: - Unified Remote Control Dock in a Conversation

private enum RemoteControlDockCard: Hashable, Identifiable {
  case screenShare(ScreenShareTarget)
  case browserPreview(BrowserPreview)
  case computerUseSummary

  var id: String {
    switch self {
    case .screenShare(let target):
      return "screen:\(target.id)"
    case .browserPreview(let preview):
      return "browser:\(preview.spaceId):\(preview.participantId):\(preview.tabId)"
    case .computerUseSummary:
      return "computer:summary"
    }
  }
}

/// Floats over the top of one Commodore's conversation in a single compact row: host windows, browser tab
/// previews, or a computer-use strip. History scrolls underneath, so nothing pushes the conversation down.
struct RemoteControlDock: View {
  let store: RemoteControlStore
  let commodoreId: String
  let commodoreName: String?
  let names: RemoteControlNames?
  let isActive: Bool

  @Environment(\.mobileHomeAccessibilityOccluded) private var occluded
  @Environment(\.remoteControlContext) private var remoteControlContext
  @Environment(\.remoteControlCovered) private var covered
  @Environment(\.scenePhase) private var scenePhase
  @ScaledMetric(relativeTo: .footnote) private var scaledHeight: CGFloat = 92
  @State private var onScreen = false
  @State private var activeCardId: String?
  @State private var enlargedScreenShare: ScreenShareTarget?
  @State private var enlargedBrowserPreview: BrowserPreview?

  private var resolver: RemoteControlNames {
    (remoteControlContext?.store === store ? remoteControlContext?.names : nil)
      ?? names
      ?? RemoteControlNames(commodores: [], boards: [])
  }
  private var isDockVisible: Bool { isActive && onScreen && !occluded && !covered && scenePhase == .active }
  private var targets: [ScreenShareTarget] { isActive && store.canControl ? store.screenShare.targets(for: commodoreId) : [] }
  private var previews: [BrowserPreview] { isActive && store.canControl ? store.browserPreviews(for: commodoreId) : [] }
  private var users: [String]? { isActive ? resolver.users(of: store.computerUse, commodoreId: commodoreId) : nil }
  private var matchingOperators: [RemoteControlNames.NamedOperator] {
    isActive && store.canControl
      ? resolver.operators(of: store.computerUse, commodoreId: commodoreId, fallbackCommodoreName: commodoreName)
      : []
  }
  /// Active operators for this Commodore that did not strictly match any screen-share card.
  private var unmatchedOperators: [RemoteControlNames.NamedOperator] {
    isActive && store.canControl
      ? resolver.unmatchedOperators(
        for: targets, in: store.computerUse, commodoreId: commodoreId, fallbackCommodoreName: commodoreName
      )
      : []
  }

  private var dockCards: [RemoteControlDockCard] {
    var cards: [RemoteControlDockCard] = targets.map { .screenShare($0) }
    cards.append(contentsOf: previews.map { .browserPreview($0) })
    let hasOtherCards = !cards.isEmpty
    if hasOtherCards && (!unmatchedOperators.isEmpty || (targets.isEmpty && users != nil)) {
      cards.append(.computerUseSummary)
    }
    return cards
  }

  private func name(_ target: ScreenShareTarget) -> String? {
    resolver.user(actor: target.actor, objectiveId: target.objectiveId, commodoreId: target.commodoreId) ?? commodoreName
  }

  private func browserActorName(_ preview: BrowserPreview) -> String? {
    resolver.browserPreviewActor(for: preview, fallbackCommodoreName: commodoreName)
  }

  private func stopOperator(for target: ScreenShareTarget) -> RemoteControlNames.NamedOperator? {
    guard store.canControl else { return nil }
    return resolver.matchingOperator(for: target, in: store.computerUse, fallbackCommodoreName: commodoreName)
  }

  var body: some View {
    let cards = dockCards
    let cardIds = cards.map(\.id)
    let resolvedActiveId = activeCardId.flatMap { id in cardIds.contains(id) ? id : nil } ?? cardIds.first
    let activeIndex = resolvedActiveId.flatMap { cardIds.firstIndex(of: $0) } ?? 0
    let hasContent = !cards.isEmpty || users != nil || !matchingOperators.isEmpty
    let rowHeight = min(scaledHeight, 140)

    VStack(spacing: 0) {
      if cards.count == 1, let only = cards.first {
        dockCardView(only, isCardVisible: isDockVisible, minHeight: rowHeight)
          .fixedSize(horizontal: false, vertical: true)
      } else if cards.count > 1 {
        ScrollView(.horizontal) {
          // All cards stand as tall as the tallest, so a failure line or large text never cuts a stop button.
          HStack(spacing: 8) {
            ForEach(cards) { card in
              dockCardView(card, isCardVisible: isDockVisible && card.id == resolvedActiveId, minHeight: rowHeight)
                .containerRelativeFrame(.horizontal) { width, _ in width * 0.86 }
                .id(card.id)
            }
          }
          .scrollTargetLayout()
          .fixedSize(horizontal: false, vertical: true)
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .scrollTargetBehavior(.viewAligned)
        .scrollPosition(id: $activeCardId)
        .fixedSize(horizontal: false, vertical: true)
        Text("\(activeIndex + 1)/\(cards.count)")
          .fleetText(.aux)
          .monospacedDigit()
          .foregroundStyle(FleetPalette.secondary)
          .padding(.horizontal, FleetSpace.s)
          .background(FleetPalette.canvas, in: Capsule())
          .frame(maxWidth: .infinity, alignment: .trailing)
          .padding(.top, 2)
          .allowsHitTesting(false)
          .accessibilityLabel("\(activeIndex + 1) / \(cards.count)")
          .accessibilityIdentifier("remoteControlDockIndex")
      } else if users != nil || !matchingOperators.isEmpty {
        let stripName: String? = {
          if let users, !users.isEmpty { return users.joined(separator: ", ") }
          return commodoreName
        }()
        ComputerUseOperatorStrip(
          displayName: stripName,
          store: store,
          operators: matchingOperators
        )
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, hasContent ? 10 : 0)
    .background { AppearanceProbe(onScreen: $onScreen) }
    .onChange(of: cardIds, initial: true) { _, nextIds in
      if let current = activeCardId, nextIds.contains(current) { return }
      activeCardId = nextIds.first
    }
    .fullScreenCover(item: $enlargedScreenShare) { target in
      ScreenShareViewer(
        store: store, targetId: target.id, name: name(target), stopOperator: stopOperator(for: target)
      )
    }
    .fullScreenCover(item: $enlargedBrowserPreview) { preview in
      BrowserPreviewViewer(
        store: store, key: preview.key, actorName: browserActorName(preview)
      )
    }
  }

  @ViewBuilder
  private func dockCardView(_ card: RemoteControlDockCard, isCardVisible: Bool, minHeight: CGFloat) -> some View {
    switch card {
    case .screenShare(let target):
      ScreenShareCard(
        store: store,
        target: target,
        name: name(target),
        stopOperator: stopOperator(for: target),
        isVisible: isCardVisible,
        onEnlarge: { enlargedScreenShare = target }
      )
      .frame(minHeight: minHeight, maxHeight: .infinity)
    case .browserPreview(let preview):
      BrowserPreviewCard(
        store: store,
        preview: preview,
        actorName: browserActorName(preview),
        isVisible: isCardVisible,
        onEnlarge: { enlargedBrowserPreview = preview }
      )
      .frame(minHeight: minHeight, maxHeight: .infinity)
    case .computerUseSummary:
      let stripOperators = targets.isEmpty ? matchingOperators : unmatchedOperators
      let stripName: String? = {
        let names = stripOperators.compactMap(\.name)
        if !names.isEmpty { return names.joined(separator: ", ") }
        if let users, !users.isEmpty { return users.joined(separator: ", ") }
        return commodoreName
      }()
      ComputerUseOperatorStrip(
        displayName: stripName,
        store: store,
        operators: stripOperators,
        fillsHeight: true
      )
        .frame(minHeight: minHeight, maxHeight: .infinity)
    }
  }
}

// MARK: - Computer Screen Share Card & Viewer

/// Says that the picture opens larger, without taking width from the words beside it.
private struct EnlargeMark: View {
  var body: some View {
    Image(systemName: "arrow.up.left.and.arrow.down.right")
      .font(.system(size: 11, weight: .semibold))
      .foregroundStyle(FleetPalette.text)
      .frame(width: 22, height: 22)
      .background(FleetPalette.canvas.opacity(0.85), in: Circle())
      .padding(FleetSpace.xs)
      .accessibilityHidden(true)
  }
}

private struct ScreenShareCard: View {
  let store: RemoteControlStore
  let target: ScreenShareTarget
  let name: String?
  let stopOperator: RemoteControlNames.NamedOperator?
  let isVisible: Bool
  let onEnlarge: () -> Void

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var isLive: Bool { store.screenShare.sending && !target.minimized }

  var body: some View {
    let stacked = dynamicTypeSize.isAccessibilitySize
    let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: FleetSpace.xs)) : AnyLayout(HStackLayout(spacing: FleetSpace.s))
    VStack(alignment: .leading, spacing: FleetSpace.xs) {
      layout {
        if isLive {
          Button(action: onEnlarge) { mainArea }
            .buttonStyle(AttentionPressScaleStyle())
            .screenShareLiveValue(store: store, target: target)
            .accessibilityHint(RemoteControlStrings().enlarge)
        } else {
          mainArea
        }
        if let stopOperator, store.canControl {
          ComputerUseStopButton(store: store, target: stopOperator, multiple: false)
        }
      }
      // A line of its own: beside the picture and the button it would be cut.
      if let stopOperator, store.hasStopFailure(for: stopOperator.id) {
        Text(RemoteControlStrings().stopFailed)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(AttentionPalette.urgentForeground)
          .accessibilityIdentifier("computerUseStopError_\(stopOperator.id)")
      }
    }
    .padding(10)
    .frame(maxHeight: .infinity)
    .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("screenShareCard")
    .task(id: isVisible) {
      if isVisible { await store.watch(target.id) }
    }
  }

  private var mainArea: some View {
    HStack(spacing: 12) {
      // The picture is an overlay: its own size must not decide the row's height.
      FleetPalette.raised.overlay {
        if isLive, isVisible, let image = store.picture(for: target.id).image {
          Image(uiImage: image).resizable().scaledToFit()
        } else {
          Image(systemName: isLive ? "desktopcomputer" : "eye.slash").foregroundStyle(FleetPalette.secondary)
        }
      }
      .frame(width: 104, height: 66)
      .overlay(alignment: .bottomTrailing) { if isLive { EnlargeMark() } }
      .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
      .accessibilityLabel(RemoteControlStrings().previewLabel)

      VStack(alignment: .leading, spacing: 3) {
        Text(RemoteControlStrings().usingComputer(name))
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(2)
          .truncationMode(.middle)
        // A card out of view does not fetch, so its wait is not news and must not change the row height.
        if isVisible || !isLive { ScreenShareStatus(store: store, target: target).lineLimit(2) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)

    }
    .multilineTextAlignment(.leading)
    .frame(maxHeight: .infinity)
    .contentShape(Rectangle())
  }
}

/// Why the picture is missing or old, in the Console's words.
private struct ScreenShareStatus: View {
  let store: RemoteControlStore
  let target: ScreenShareTarget

  var body: some View {
    let strings = RemoteControlStrings()
    Group {
      if !store.screenShare.sending {
        Text(strings.previewOff)
      } else if target.minimized {
        Text(strings.previewMinimized)
      } else {
        let picture = store.picture(for: target.id)
        TimelineView(.periodic(from: .now, by: 1)) { context in
          if let seconds = picture.staleSeconds(at: context.date) {
            Text(strings.previewStale(seconds)).foregroundStyle(FleetPalette.warn)
          } else {
            // A moving picture says it is live; only a wait or a delay needs words here.
            // `screenShareLiveValue` tells VoiceOver.
            if picture.image == nil { Text(strings.previewWaiting) }
          }
        }
      }
    }
    .fleetText(.aux)
    .foregroundStyle(FleetPalette.secondary)
  }
}

private extension View {
  /// Says "live" to VoiceOver while pictures keep coming; the status line covers every other state.
  func screenShareLiveValue(store: RemoteControlStore, target: ScreenShareTarget?) -> some View {
    TimelineView(.periodic(from: .now, by: 1)) { context in
      let picture = target.map { store.picture(for: $0.id) }
      let isLive = store.screenShare.sending && target?.minimized == false
        && picture?.image != nil && picture?.staleSeconds(at: context.date) == nil
      accessibilityValue(isLive ? RemoteControlStrings().previewLive : "")
    }
  }
}

/// The same picture, large. It offers no copy, share or save, and closes with the window it shows.
private struct ScreenShareViewer: View {
  let store: RemoteControlStore
  let targetId: String
  let name: String?
  let stopOperator: RemoteControlNames.NamedOperator?

  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase

  private var target: ScreenShareTarget? { store.screenShare.targets.first { $0.id == targetId } }

  var body: some View {
    let strings = RemoteControlStrings()
    ZStack {
      Color.black.ignoresSafeArea()
      if scenePhase == .active, let image = store.picture(for: targetId).image {
        ZoomableFileImage(image: image)
          .accessibilityLabel(strings.previewLabel)
      }
    }
    .safeAreaInset(edge: .top) {
      HStack(alignment: .top, spacing: 12) {
        VStack(alignment: .leading, spacing: 3) {
          Text(strings.usingComputer(name)).fleetText(.aux, weight: .medium).lineLimit(2)
            .screenShareLiveValue(store: store, target: target)
          if let target { ScreenShareStatus(store: store, target: target) }
          if let stopOperator, store.hasStopFailure(for: stopOperator.id) {
            Text(strings.stopFailed)
              .fleetText(.aux, weight: .medium)
              .foregroundStyle(AttentionPalette.urgentForeground)
              .accessibilityIdentifier("computerUseStopError_\(stopOperator.id)")
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if let stopOperator, store.canControl {
          ComputerUseStopButton(store: store, target: stopOperator, multiple: false)
        }
        Button { dismiss() } label: {
          Image(systemName: "xmark").fleetText(.body, weight: .medium).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(strings.close)
        .accessibilityIdentifier("screenShareViewerClose")
      }
      .foregroundStyle(FleetPalette.text)
      .padding(.leading, 16)
      .padding(.trailing, 6)
      .padding(.vertical, 6)
      .background(.black)
    }
    .environment(\.colorScheme, .dark)
    .accessibilityAction(.escape) { dismiss() }
    .task(id: scenePhase == .active) {
      if scenePhase == .active { await store.watch(targetId) }
    }
    .onChange(of: target == nil, initial: true) { _, gone in
      if gone { dismiss() }
    }
  }
}

// MARK: - Browser Tab Preview Card & Viewer (View-Only, No URL)

private struct BrowserPreviewCard: View {
  let store: RemoteControlStore
  let preview: BrowserPreview
  let actorName: String?
  let isVisible: Bool
  let onEnlarge: () -> Void

  var body: some View {
    let strings = RemoteControlStrings()
    let tabTitle = preview.title ?? strings.untitledTab
    let headline = actorName.map { "\($0) · \(tabTitle)" } ?? tabTitle
    let picture = store.browserPicture(for: preview.key)

    Button(action: onEnlarge) {
      HStack(spacing: 12) {
        FleetPalette.raised.overlay {
          if isVisible, let image = picture.image {
            Image(uiImage: image).resizable().scaledToFit()
          } else {
            Image(systemName: "globe").foregroundStyle(FleetPalette.secondary)
          }
        }
        .frame(width: 104, height: 66)
        .overlay(alignment: .bottomTrailing) { EnlargeMark() }
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityLabel(strings.browserPreviewLabel)

        VStack(alignment: .leading, spacing: 3) {
          Text(headline)
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(2)
            .truncationMode(.tail)
          BrowserPreviewStatus(preview: preview, picture: picture).lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

      }
      .multilineTextAlignment(.leading)
      .padding(10)
      .frame(maxHeight: .infinity)
      .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
      .contentShape(Rectangle())
    }
    .buttonStyle(AttentionPressScaleStyle())
    .accessibilityHint(strings.enlarge)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("browserPreviewCard")
    .task(id: isVisible) {
      if isVisible { await store.watchBrowserPreview(preview.key) }
    }
  }
}

private struct BrowserPreviewStatus: View {
  let preview: BrowserPreview
  let picture: BrowserPreviewPicture

  var body: some View {
    let strings = RemoteControlStrings()
    Group {
      if preview.action == "handoff" {
        TimelineView(.periodic(from: .now, by: 1)) { context in
          let nowMs = Int64(context.date.timeIntervalSince1970 * 1000)
          Text(handoffStatusText(nowMs: nowMs, strings: strings))
            .foregroundStyle(AttentionPalette.urgentForeground)
        }
      } else if picture.hasError {
        Text(strings.browserPreviewUnavailable)
          .foregroundStyle(FleetPalette.warn)
      } else if picture.image == nil {
        Text(strings.browserPreviewLoading)
      } else {
        Text(strings.browserActionLabel(preview.action))
      }
    }
    .fleetText(.aux)
    .foregroundStyle(FleetPalette.secondary)
  }

  private func handoffStatusText(nowMs: Int64, strings: RemoteControlStrings) -> String {
    var parts = [strings.browserActionLabel("handoff")]
    if let expiresAt = preview.handoffExpiresAt {
      if expiresAt <= nowMs {
        parts.append(strings.handoffExpired)
      } else {
        let seconds = AttentionStrings.secondsLeft(expiresAt: expiresAt, nowMs: nowMs)
        parts.append(AttentionStrings.current.remainingCompact(seconds))
      }
    }
    if let reason = preview.handoffReason, !reason.isEmpty {
      parts.append(reason)
    }
    return parts.joined(separator: " · ")
  }
}

/// View-only enlarged browser tab preview. Offers no copy, share, save, or URL, and closes if 404 removes the tab.
private struct BrowserPreviewViewer: View {
  let store: RemoteControlStore
  let key: BrowserPreview.Key
  let actorName: String?

  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase

  private var preview: BrowserPreview? { store.browserPreviews.first { $0.key == key } }

  var body: some View {
    let strings = RemoteControlStrings()
    let picture = store.browserPicture(for: key)
    let tabTitle = preview?.title ?? strings.untitledTab
    let headline = actorName.map { "\($0) · \(tabTitle)" } ?? tabTitle

    ZStack {
      Color.black.ignoresSafeArea()
      if scenePhase == .active, let image = picture.image {
        ZoomableFileImage(image: image)
          .accessibilityLabel(strings.browserPreviewLabel)
      }
    }
    .safeAreaInset(edge: .top) {
      HStack(alignment: .top, spacing: 12) {
        VStack(alignment: .leading, spacing: 3) {
          Text(headline).fleetText(.aux, weight: .medium).lineLimit(2)
          if let preview { BrowserPreviewStatus(preview: preview, picture: picture) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        Button { dismiss() } label: {
          Image(systemName: "xmark").fleetText(.body, weight: .medium).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(strings.close)
        .accessibilityIdentifier("browserPreviewViewerClose")
      }
      .foregroundStyle(FleetPalette.text)
      .padding(.leading, 16)
      .padding(.trailing, 6)
      .padding(.vertical, 6)
      .background(.black)
    }
    .environment(\.colorScheme, .dark)
    .accessibilityAction(.escape) { dismiss() }
    .task(id: scenePhase == .active) {
      if scenePhase == .active { await store.watchBrowserPreview(key) }
    }
    .onChange(of: preview == nil, initial: true) { _, gone in
      if gone { dismiss() }
    }
  }
}

/// SwiftUI keeps a view "appeared" under a full-screen cover. UIKit does not, and a hidden card must not fetch.
private struct AppearanceProbe: UIViewControllerRepresentable {
  @Binding var onScreen: Bool

  func makeUIViewController(context: Context) -> Controller { Controller() }

  func updateUIViewController(_ controller: Controller, context: Context) {
    controller.report = { visible in if onScreen != visible { onScreen = visible } }
  }

  final class Controller: UIViewController {
    var report: ((Bool) -> Void)?

    override func viewDidLoad() {
      super.viewDidLoad()
      view.backgroundColor = .clear
      view.isUserInteractionEnabled = false
    }
    override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      report?(true)
    }
    override func viewDidDisappear(_ animated: Bool) {
      super.viewDidDisappear(animated)
      report?(false)
    }
  }
}

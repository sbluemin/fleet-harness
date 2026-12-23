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
    .init(id: id, commodoreId: commodoreId, title: title, roles: memberRoles, executionMode: executionMode)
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
          .font(.caption.weight(.semibold))
          .lineLimit(1)
          .truncationMode(.tail)
      }
      .foregroundStyle(AttentionPalette.urgentForeground)
      .padding(.horizontal, 10)
      .padding(.vertical, 6)
      .frame(minHeight: 30)
      .background(AttentionPalette.urgentBackground, in: Capsule())
      .overlay(Capsule().strokeBorder(AttentionPalette.urgentForeground.opacity(0.28), lineWidth: 1))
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
  var objectiveMode: String? = nil
  var objectiveReferenceId: String? = nil
  var errorMessage: String? = nil
  @ViewBuilder let action: () -> Action

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        Image(systemName: "desktopcomputer")
          .font(.caption.weight(.semibold))
          .foregroundStyle(FleetPalette.warn)
          .accessibilityHidden(true)
        if let name, !name.isEmpty {
          SwarmTitleView(
            name,
            mode: objectiveMode,
            referenceId: objectiveReferenceId,
            textStyle: .footnote,
            suffix: " · \(RemoteControlStrings().usingComputer)"
          )
            .font(.footnote.weight(.semibold))
            .foregroundStyle(FleetPalette.text)
            .lineLimit(2)
            .truncationMode(.middle)
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
          Text(RemoteControlStrings().usingComputer)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(FleetPalette.text)
            .lineLimit(2)
            .truncationMode(.middle)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        action()
      }
      if let errorMessage, !errorMessage.isEmpty {
        Text(errorMessage)
          .font(.caption.weight(.medium))
          .foregroundStyle(AttentionPalette.urgentForeground)
          .accessibilityIdentifier("computerUseStopError")
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .frame(minHeight: 36)
    .background(FleetPalette.capsule, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("computerUseStrip")
  }
}

extension ComputerUseStrip where Action == EmptyView {
  init(name: String?, objectiveMode: String? = nil, objectiveReferenceId: String? = nil) {
    self.init(
      name: name,
      objectiveMode: objectiveMode,
      objectiveReferenceId: objectiveReferenceId,
      errorMessage: nil
    ) { EmptyView() }
  }
}

/// Renders one or more active computer-use operators with individual 1-tap stop buttons on full connections.
private struct ComputerUseOperatorStrip: View {
  let displayName: String?
  let store: RemoteControlStore?
  let operators: [RemoteControlNames.NamedOperator]
  var names: RemoteControlNames? = nil
  var fallbackObjectiveId: String? = nil

  var body: some View {
    let strings = RemoteControlStrings()
    if let store, store.canControl, operators.count == 1, let single = operators.first {
      let objId = single.entry.objectiveId ?? fallbackObjectiveId
      ComputerUseStrip(
        name: single.name ?? displayName,
        objectiveMode: names?.executionMode(for: objId),
        objectiveReferenceId: objId,
        errorMessage: store.hasStopFailure(for: single.id) ? strings.stopFailed : nil
      ) {
        ComputerUseStopButton(store: store, target: single, multiple: false)
      }
    } else if let store, store.canControl, operators.count > 1 {
      let hasFailure = operators.contains { store.hasStopFailure(for: $0.id) }
      VStack(alignment: .leading, spacing: 6) {
        HStack(spacing: 8) {
          Image(systemName: "desktopcomputer")
            .font(.caption.weight(.semibold))
            .foregroundStyle(FleetPalette.warn)
            .accessibilityHidden(true)
          Text(strings.usingComputer(displayName))
            .font(.footnote.weight(.semibold))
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
            .font(.caption.weight(.medium))
            .foregroundStyle(AttentionPalette.urgentForeground)
            .accessibilityIdentifier("computerUseStopError")
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .background(FleetPalette.capsule, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("computerUseStrip")
    } else {
      ComputerUseStrip(
        name: displayName,
        objectiveMode: names?.executionMode(for: fallbackObjectiveId),
        objectiveReferenceId: fallbackObjectiveId
      )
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
      let objId = context.flatMap { $0.names.objectiveId(for: $0.store.computerUse) }
      if let context, context.isFullAccess, context.store.canControl {
        let operators = context.names.operators(of: context.store.computerUse)
        ComputerUseOperatorStrip(
          displayName: displayName,
          store: context.store,
          operators: operators,
          names: context.names,
          fallbackObjectiveId: objId
        )
      } else {
        ComputerUseStrip(
          name: displayName,
          objectiveMode: context?.names.executionMode(for: objId),
          objectiveReferenceId: objId
        )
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
    let tint = isLow ? AttentionPalette.urgentForeground : AttentionPalette.awaitingForeground
    let fill = isLow ? AttentionPalette.urgentBackground : AttentionPalette.awaitingBackground

    VStack(alignment: .leading, spacing: 12) {
      HStack(alignment: .top, spacing: 10) {
        Image(systemName: "globe")
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(tint)
          .frame(width: 34, height: 34)
          .background(fill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text(strings.handoffTitle).font(.subheadline.weight(.bold)).foregroundStyle(FleetPalette.text)
          if let source { Text(source).font(.caption).foregroundStyle(FleetPalette.secondary) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if let remaining {
          Text(AttentionStrings.current.remainingCompact(remaining))
            .font(.caption.monospacedDigit().weight(.semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(fill, in: Capsule())
            .fixedSize()
        }
      }
      Text(handoff.reason).font(.footnote).foregroundStyle(FleetPalette.text)
      if let errorMessage, !errorMessage.isEmpty {
        Text(errorMessage)
          .font(.caption.weight(.medium))
          .foregroundStyle(AttentionPalette.urgentForeground)
          .accessibilityIdentifier("browserHandoffExtendError_\(handoff.spaceId)")
      }
      HStack(spacing: 8) {
        Label(strings.handoffOnComputer, systemImage: "desktopcomputer")
          .font(.caption.weight(.semibold))
          .foregroundStyle(FleetPalette.secondary)
          .frame(maxWidth: .infinity, alignment: .leading)
        action()
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .padding(14)
    .background(AttentionPalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 18, style: .continuous)
        .strokeBorder(isLow ? AttentionPalette.urgentForeground.opacity(0.45) : AttentionPalette.hairline, lineWidth: 1)
    )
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
              .font(.caption.weight(.semibold))
              .fixedSize()
          }
          .foregroundStyle(AttentionPalette.awaitingForeground)
          .padding(.horizontal, 10)
          .padding(.vertical, 6)
          .frame(minHeight: 32)
          .background(AttentionPalette.awaitingBackground, in: Capsule())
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
        dockCardView(only, isCardVisible: isDockVisible, height: rowHeight)
      } else if cards.count > 1 {
        ScrollView(.horizontal) {
          LazyHStack(spacing: 8) {
            ForEach(cards) { card in
              dockCardView(card, isCardVisible: isDockVisible && card.id == resolvedActiveId, height: rowHeight)
                .containerRelativeFrame(.horizontal) { width, _ in width * 0.86 }
                .id(card.id)
            }
          }
          .scrollTargetLayout()
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .scrollTargetBehavior(.viewAligned)
        .scrollPosition(id: $activeCardId)
        .frame(height: rowHeight)
        .overlay(alignment: .bottomTrailing) {
          Text("\(activeIndex + 1)/\(cards.count)")
            .font(.caption2.monospacedDigit().weight(.semibold))
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(FleetPalette.panel.opacity(0.94), in: Capsule())
            .overlay(Capsule().strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
            .padding(.trailing, 6)
            .offset(y: 10)
            .allowsHitTesting(false)
            .accessibilityLabel("\(activeIndex + 1) / \(cards.count)")
            .accessibilityIdentifier("remoteControlDockIndex")
        }
      } else if users != nil || !matchingOperators.isEmpty {
        let stripName: String? = {
          if let users, !users.isEmpty { return users.joined(separator: ", ") }
          return commodoreName
        }()
        ComputerUseOperatorStrip(
          displayName: stripName,
          store: store,
          operators: matchingOperators,
          names: resolver,
          fallbackObjectiveId: resolver.objectiveId(for: store.computerUse, commodoreId: commodoreId)
        )
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, hasContent ? 10 : 0)
    .padding(.bottom, cards.count > 1 ? 8 : 0)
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
  private func dockCardView(_ card: RemoteControlDockCard, isCardVisible: Bool, height: CGFloat) -> some View {
    switch card {
    case .screenShare(let target):
      ScreenShareCard(
        store: store,
        target: target,
        name: name(target),
        objectiveMode: resolver.executionMode(for: target.objectiveId),
        stopOperator: stopOperator(for: target),
        isVisible: isCardVisible,
        onEnlarge: { enlargedScreenShare = target }
      )
      .frame(height: height)
    case .browserPreview(let preview):
      BrowserPreviewCard(
        store: store,
        preview: preview,
        actorName: browserActorName(preview),
        isVisible: isCardVisible,
        onEnlarge: { enlargedBrowserPreview = preview }
      )
      .frame(height: height)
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
        names: resolver,
        fallbackObjectiveId: resolver.objectiveId(for: store.computerUse, commodoreId: commodoreId)
      )
        .frame(height: height)
    }
  }
}

// MARK: - Computer Screen Share Card & Viewer

private struct ScreenShareCard: View {
  let store: RemoteControlStore
  let target: ScreenShareTarget
  let name: String?
  var objectiveMode: String? = nil
  let stopOperator: RemoteControlNames.NamedOperator?
  let isVisible: Bool
  let onEnlarge: () -> Void

  private var isLive: Bool { store.screenShare.sending && !target.minimized }

  var body: some View {
    HStack(spacing: 8) {
      if isLive {
        Button(action: onEnlarge) { mainArea }
          .buttonStyle(AttentionPressScaleStyle())
          .accessibilityHint(RemoteControlStrings().enlarge)
      } else {
        mainArea
      }
      if let stopOperator, store.canControl {
        ComputerUseStopButton(store: store, target: stopOperator, multiple: false)
      }
    }
    .padding(10)
    .frame(maxHeight: .infinity)
    .background(FleetPalette.capsule, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
    .shadow(color: AttentionPalette.floatingShadow, radius: 8, y: 2)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("screenShareCard")
    .task(id: isVisible) {
      if isVisible { await store.watch(target.id) }
    }
  }

  private var mainArea: some View {
    HStack(spacing: 12) {
      ZStack {
        FleetPalette.raised
        if isLive, isVisible, let image = store.picture(for: target.id).image {
          Image(uiImage: image).resizable().scaledToFit()
        } else {
          Image(systemName: isLive ? "desktopcomputer" : "eye.slash").foregroundStyle(FleetPalette.tertiary)
        }
      }
      .frame(width: 104)
      .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
      .accessibilityLabel(RemoteControlStrings().previewLabel)

      VStack(alignment: .leading, spacing: 3) {
        if let name, !name.isEmpty {
          SwarmTitleView(
            name,
            mode: objectiveMode,
            referenceId: target.objectiveId,
            textStyle: .footnote,
            suffix: " · \(RemoteControlStrings().usingComputer)"
          )
            .font(.footnote.weight(.semibold))
            .foregroundStyle(FleetPalette.text)
            .lineLimit(2)
            .truncationMode(.middle)
        } else {
          Text(RemoteControlStrings().usingComputer)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(FleetPalette.text)
            .lineLimit(2)
            .truncationMode(.middle)
        }
        if let stopOperator, store.hasStopFailure(for: stopOperator.id) {
          Text(RemoteControlStrings().stopFailed)
            .font(.caption.weight(.medium))
            .foregroundStyle(AttentionPalette.urgentForeground)
            .lineLimit(1)
            .accessibilityIdentifier("computerUseStopError_\(stopOperator.id)")
        } else {
          ScreenShareStatus(store: store, target: target).lineLimit(2)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      if isLive {
        Image(systemName: "arrow.up.left.and.arrow.down.right")
          .font(.caption.weight(.semibold))
          .foregroundStyle(FleetPalette.secondary)
          .accessibilityHidden(true)
      }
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
            Text(picture.image == nil ? strings.previewWaiting : strings.previewLive)
          }
        }
      }
    }
    .font(.caption)
    .foregroundStyle(FleetPalette.secondary)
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
          Text(strings.usingComputer(name)).font(.subheadline.weight(.semibold)).lineLimit(2)
          if let target { ScreenShareStatus(store: store, target: target) }
          if let stopOperator, store.hasStopFailure(for: stopOperator.id) {
            Text(strings.stopFailed)
              .font(.caption.weight(.medium))
              .foregroundStyle(AttentionPalette.urgentForeground)
              .accessibilityIdentifier("computerUseStopError_\(stopOperator.id)")
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if let stopOperator, store.canControl {
          ComputerUseStopButton(store: store, target: stopOperator, multiple: false)
        }
        Button { dismiss() } label: {
          Image(systemName: "xmark").font(.body.weight(.semibold)).frame(width: 44, height: 44).contentShape(Rectangle())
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
        ZStack {
          FleetPalette.raised
          if isVisible, let image = picture.image {
            Image(uiImage: image).resizable().scaledToFit()
          } else {
            Image(systemName: "globe").foregroundStyle(FleetPalette.tertiary)
          }
        }
        .frame(width: 104)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityLabel(strings.browserPreviewLabel)

        VStack(alignment: .leading, spacing: 3) {
          Text(headline)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(FleetPalette.text)
            .lineLimit(2)
            .truncationMode(.tail)
          BrowserPreviewStatus(preview: preview, picture: picture).lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        Image(systemName: "arrow.up.left.and.arrow.down.right")
          .font(.caption.weight(.semibold))
          .foregroundStyle(FleetPalette.secondary)
          .accessibilityHidden(true)
      }
      .multilineTextAlignment(.leading)
      .padding(10)
      .frame(maxHeight: .infinity)
      .background(FleetPalette.capsule, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
      .shadow(color: AttentionPalette.floatingShadow, radius: 8, y: 2)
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
    .font(.caption)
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
          Text(headline).font(.subheadline.weight(.semibold)).lineLimit(2)
          if let preview { BrowserPreviewStatus(preview: preview, picture: picture) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        Button { dismiss() } label: {
          Image(systemName: "xmark").font(.body.weight(.semibold)).frame(width: 44, height: 44).contentShape(Rectangle())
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

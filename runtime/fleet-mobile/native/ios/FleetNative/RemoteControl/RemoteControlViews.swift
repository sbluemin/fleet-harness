import SwiftUI
import UIKit

extension EnvironmentValues {
  /// Names of whoever uses the computer; empty when this device cannot name them, nil when nobody does.
  @Entry var computerUsers: [String]? = nil
  /// True while settings or the console manager cover the whole home.
  @Entry var remoteControlCovered = false
}

extension MobileHomeActiveObjective {
  var remoteControlBoard: RemoteControlNames.Board {
    .init(id: id, commodoreId: commodoreId, title: title, roles: memberRoles)
  }
}

// MARK: - Computer in use

/// One line that names who uses the computer. A stop for that session goes in `action` once a phone may send it.
struct ComputerUseStrip<Action: View>: View {
  let name: String?
  @ViewBuilder let action: () -> Action

  var body: some View {
    HStack(spacing: 8) {
      Image(systemName: "desktopcomputer")
        .font(.caption.weight(.semibold))
        .foregroundStyle(FleetPalette.warn)
        .accessibilityHidden(true)
      Text(RemoteControlStrings().usingComputer(name))
        .font(.footnote.weight(.semibold))
        .foregroundStyle(FleetPalette.text)
        .lineLimit(2)
        .truncationMode(.middle)
        .frame(maxWidth: .infinity, alignment: .leading)
      action()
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
  init(name: String?) { self.init(name: name) { EmptyView() } }
}

/// The same line on Home and above the attention list, for the whole Console.
struct ComputerUseStatus: View {
  @Environment(\.computerUsers) private var users

  var body: some View {
    if let users { ComputerUseStrip(name: users.isEmpty ? nil : users.joined(separator: ", ")) }
  }
}

// MARK: - Browser handoff

/// Shows what the agent asked for and how long it waits. The step itself happens on the computer; if the phone
/// may extend the time later, that one action goes in `action`.
struct BrowserHandoffCard<Action: View>: View {
  let handoff: BrowserHandoff
  let source: String?
  let nowMs: Int64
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
    self.init(handoff: handoff, source: source, nowMs: nowMs) { EmptyView() }
  }
}

// MARK: - Screen share in a conversation

/// Floats over the top of one Commodore's conversation: its host windows, or one line when it uses the computer
/// without a window to show. History scrolls underneath, so nothing moves when it comes or goes.
struct RemoteControlDock: View {
  let store: RemoteControlStore
  let commodoreId: String
  let commodoreName: String?
  let names: RemoteControlNames?
  let isActive: Bool

  @Environment(\.mobileHomeAccessibilityOccluded) private var occluded
  @Environment(\.remoteControlCovered) private var covered
  @ScaledMetric(relativeTo: .footnote) private var scaledHeight: CGFloat = 92
  @State private var onScreen = false
  @State private var enlarged: ScreenShareTarget?

  private var targets: [ScreenShareTarget] { isActive ? store.screenShare.targets(for: commodoreId) : [] }
  private var users: [String]? { isActive ? resolver.users(of: store.computerUse, commodoreId: commodoreId) : nil }
  private var resolver: RemoteControlNames { names ?? RemoteControlNames(commodores: [], boards: []) }

  private func name(_ target: ScreenShareTarget) -> String? {
    resolver.user(actor: target.actor, objectiveId: target.objectiveId, commodoreId: target.commodoreId) ?? commodoreName
  }

  var body: some View {
    let targets = targets
    VStack(spacing: 0) {
      if targets.count == 1, let target = targets.first {
        card(target)
      } else if targets.count > 1 {
        ScrollView(.horizontal) {
          LazyHStack(spacing: 8) {
            ForEach(targets) { target in
              card(target).containerRelativeFrame(.horizontal) { width, _ in width * 0.86 }
            }
          }
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .frame(height: min(scaledHeight, 140))
      } else if let users {
        ComputerUseStrip(name: users.isEmpty ? commodoreName : users.joined(separator: ", "))
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, targets.isEmpty && users == nil ? 0 : 10)
    .background { AppearanceProbe(onScreen: $onScreen) }
    .fullScreenCover(item: $enlarged) { target in
      ScreenShareViewer(store: store, targetId: target.id, name: name(target))
    }
  }

  private func card(_ target: ScreenShareTarget) -> some View {
    ScreenShareCard(
      store: store, target: target, name: name(target), isVisible: isActive && onScreen && !occluded && !covered,
      onEnlarge: { enlarged = target }
    )
    .frame(height: min(scaledHeight, 140))
    .id(target.id)
  }
}

private struct ScreenShareCard: View {
  let store: RemoteControlStore
  let target: ScreenShareTarget
  let name: String?
  let isVisible: Bool
  let onEnlarge: () -> Void

  private var isLive: Bool { store.screenShare.sending && !target.minimized }

  var body: some View {
    Group {
      if isLive {
        Button(action: onEnlarge) { content }
          .buttonStyle(AttentionPressScaleStyle())
          .accessibilityHint(RemoteControlStrings().enlarge)
      } else {
        content
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("screenShareCard")
    .task(id: isVisible) {
      if isVisible { await store.watch(target.id) }
    }
  }

  private var content: some View {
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
        Text(RemoteControlStrings().usingComputer(name))
          .font(.footnote.weight(.semibold))
          .foregroundStyle(FleetPalette.text)
          .lineLimit(2)
          .truncationMode(.middle) // A long name must not hide that the computer is in use.
        ScreenShareStatus(store: store, target: target).lineLimit(2)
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
    .padding(10)
    .frame(maxHeight: .infinity)
    .background(FleetPalette.capsule, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
    .shadow(color: AttentionPalette.floatingShadow, radius: 8, y: 2)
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
        }
        .frame(maxWidth: .infinity, alignment: .leading)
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

import SwiftUI
import UIKit

/// Watch only the window hosting this session, including focus changes between iPad windows.
struct ArchiveWindowFocus: UIViewRepresentable {
  @Binding var focused: Bool

  final class Probe: UIView {
    var report: ((Bool) -> Void)?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      let center = NotificationCenter.default
      center.removeObserver(self)
      if let window {
        for event in [UIWindow.didBecomeKeyNotification, UIWindow.didResignKeyNotification] {
          center.addObserver(self, selector: #selector(keyChanged), name: event, object: window)
        }
      }
      // didMoveToWindow can run while SwiftUI is committing the view hierarchy.
      DispatchQueue.main.async { [weak self] in self?.keyChanged() }
    }

    @objc private func keyChanged() {
      report?(window?.isKeyWindow == true)
    }
  }

  func makeUIView(context: Context) -> Probe {
    let probe = Probe()
    probe.isUserInteractionEnabled = false
    probe.report = { focused = $0 }
    return probe
  }

  func updateUIView(_ view: Probe, context: Context) {
    view.report = { focused = $0 }
  }
}

/// Keep the Home subtree mounted. Only the search provider is replaced when its login or board changes.
@MainActor
struct ArchiveSearchSessionHost<Content: View>: View {
  @ObservedObject var viewModel: ConsoleSessionViewModel
  let objectiveStore: ObjectiveBrowserStore?
  let isWindowFocused: Bool
  var onReturnToDeparture: (@MainActor (ArchiveSearchDeparture) -> Void)? = nil
  var onExitObjectiveDestination: (@MainActor () -> Void)? = nil
  @ViewBuilder var content: (ArchiveSearchHomeAssembler?) -> Content

  @Environment(\.scenePhase) private var phase
  @State private var binding: Binding?
  @State private var showingLocalPalette = false

  private var canSearchLocally: Bool {
    viewModel.session?.accessGrade == .monitoring && viewModel.session?.isValid == true &&
      viewModel.isConnected && !viewModel.isConsoleManagerPresented && phase == .active && isWindowFocused
  }

  private struct Identity: Equatable {
    let session: ObjectIdentifier
    let board: ObjectIdentifier
  }

  private struct Binding {
    let identity: Identity
    let provider: ArchiveSearchSessionProvider
  }

  private struct Inputs: Equatable {
    let identity: Identity?
    let verified: Bool
    let active: Bool
    let focused: Bool
    let manager: Bool
    let connected: Bool
    let roster: [CommodoreSummary]
    let avatars: [String: MongleLook]
  }

  private var identity: Identity? {
    guard let session = viewModel.session, session.isValid, session.accessGrade == .full,
          let objectiveStore else { return nil }
    return Identity(session: ObjectIdentifier(session), board: ObjectIdentifier(objectiveStore))
  }

  var body: some View {
    let inputs = Inputs(
      identity: identity, verified: viewModel.rosterValidation?.phase == .verified,
      active: phase == .active, focused: isWindowFocused, manager: viewModel.isConsoleManagerPresented,
      connected: viewModel.isConnected && viewModel.listError == nil,
      roster: viewModel.commodores, avatars: viewModel.avatarBook
    )
    let live = binding.flatMap { current -> ArchiveSearchHomeAssembler? in
      guard current.identity == inputs.identity, !current.provider.isDisposed else { return nil }
      return current.provider.assembler
    }
    content(live)
      .environment(\.archiveSettings, viewModel.settingsEnvironment)
      .environment(\.moreWindowFocused, isWindowFocused && !viewModel.isConsoleManagerPresented)
      .environment(\.openLocalPalette, canSearchLocally ? $showingLocalPalette : nil)
      .overlay {
        if showingLocalPalette && canSearchLocally {
          LocalSettingsPalette(settings: viewModel.settingsEnvironment) { showingLocalPalette = false }
            .transition(.opacity)
        }
      }
      .onChange(of: canSearchLocally) { _, allowed in
        if !allowed { showingLocalPalette = false }
      }
      .onChange(of: inputs, initial: true) { _, next in
        if binding?.identity != next.identity {
          binding?.provider.dispose()
          binding = nil
        }
        guard let id = next.identity, id == identity, let session = viewModel.session, let objectiveStore else { return }
        if binding == nil {
          binding = Binding(identity: id, provider: ArchiveSearchSessionProvider(
            session: session, objectiveStore: objectiveStore, avatarBook: next.avatars,
            onReturnToDeparture: onReturnToDeparture,
            onExitObjectiveDestination: onExitObjectiveDestination
          ))
        }
        binding?.provider.update(
          commodores: next.roster, isRosterVerified: next.verified,
          isForegroundActive: next.active, isWindowFocused: next.focused,
          isOccluded: next.manager, isConnected: next.connected, avatarBook: next.avatars
        )
      }
      .onDisappear {
        binding?.provider.dispose()
        binding = nil
      }
  }
}

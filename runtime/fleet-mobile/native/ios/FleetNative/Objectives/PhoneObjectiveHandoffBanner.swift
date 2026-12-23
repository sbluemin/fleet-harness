import SwiftUI

/// Attach only the card to the connected scene's window, above any sheet. The rest of the
/// window keeps its current navigation, first responder, and hit testing until Open succeeds.
struct PhoneObjectiveHandoffHost: UIViewRepresentable {
  let session: ConsoleSessionHandle
  @ObservedObject var viewModel: ConsoleSessionViewModel
  @ObservedObject var store: PhoneObjectiveHandoffStore
  @Environment(\.scenePhase) private var phase

  func makeUIView(context: Context) -> Anchor {
    let anchor = Anchor()
    anchor.isUserInteractionEnabled = false
    return anchor
  }

  func updateUIView(_ anchor: Anchor, context: Context) {
    guard phase == .active, viewModel.session === session, session.isValid, session.accessGrade == .full,
          viewModel.rosterValidation?.phase == .verified, let banner = store.banner else {
      anchor.removeBanner()
      return
    }
    let liveMode = viewModel.objectiveStore?.objective(for: banner.handoff.target)?.executionMode
    let card = PhoneObjectiveHandoffBanner(banner: banner, executionMode: liveMode, open: { [weak anchor] in
      Task { @MainActor in
        await store.open(banner.id, activeSession: { viewModel.session }) { item in
          guard let anchor, viewModel.rosterValidation?.phase == .verified,
                viewModel.commodores.contains(where: { $0.commodoreId == item.commodoreId }),
                let board = viewModel.objectiveStore, board.detailSession === session else { return false }
          return anchor.present(item, session: session, viewModel: viewModel, board: board)
        }
      }
    }, dismiss: {
      if store.banner?.id == banner.id { store.dismiss() }
    })
    anchor.show(AnyView(
      card
        .fleetDisplayEnvironment(viewModel.settingsEnvironment)
        .environment(\.objectiveReferenceModes, session.referenceModes)
    ))
  }

  static func dismantleUIView(_ anchor: Anchor, coordinator: ()) {
    anchor.removeBanner()
    anchor.firstDetail?.presentingViewController?.dismiss(animated: false)
  }

  final class Anchor: UIView {
    private var card: UIHostingController<AnyView>?
    weak var firstDetail: UIViewController?

    func show(_ content: AnyView) {
      if let card {
        card.rootView = content
      } else {
        card = UIHostingController(rootView: content)
        // The window already supplies the safe area when positioning the card.
        card?.safeAreaRegions = []
        card?.view.backgroundColor = .clear
      }
      setNeedsLayout()
    }

    func removeBanner() {
      card?.view.removeFromSuperview()
      card = nil
    }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      card?.view.removeFromSuperview()
      setNeedsLayout()
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      guard let window, let card, window.windowScene?.activationState == .foregroundActive else { return }
      if card.view.superview !== window { window.addSubview(card.view) }
      let safe = window.safeAreaLayoutGuide.layoutFrame.insetBy(dx: 12, dy: 0)
      let width = min(520, safe.width)
      let size = card.sizeThatFits(in: CGSize(width: width, height: safe.height))
      // Keep the floating controls intact. Home moves the console pill into its own
      // 44-point row with a 6-point gap at accessibility text sizes.
      let bar = MobileHomeConversationShellView<EmptyView, EmptyView>.listBarDepth
      let extraRow: CGFloat = traitCollection.preferredContentSizeCategory.isAccessibilityCategory ? 44 + 6 : 0
      let top = safe.minY + bar + extraRow + 4
      let y = top + size.height <= safe.maxY ? top : safe.minY
      card.view.frame = CGRect(x: safe.midX - width / 2, y: y, width: width, height: size.height)
    }

    func present(_ item: ObjectiveItem, session: ConsoleSessionHandle,
                 viewModel: ConsoleSessionViewModel, board: ObjectiveBrowserStore) -> Bool {
      guard let window, window.windowScene?.activationState == .foregroundActive,
            var presenter = window.rootViewController else { return false }
      while let next = presenter.presentedViewController { presenter = next }
      guard !presenter.isBeingDismissed, !presenter.isBeingPresented else { return false }

      let detail = PhoneObjectiveHandoffDetail(item: item, session: session, viewModel: viewModel, board: board)
        .fleetDisplayEnvironment(viewModel.settingsEnvironment)
        .environment(\.objectiveReferenceModes, session.referenceModes)
      let controller = UIHostingController(rootView: detail)
      controller.modalPresentationStyle = .overFullScreen
      window.endEditing(true)
      presenter.present(controller, animated: true)
      if firstDetail == nil { firstDetail = controller }
      return controller.presentingViewController != nil
    }
  }
}

private struct PhoneObjectiveHandoffBanner: View {
  let banner: PhoneObjectiveHandoffStore.Banner
  let executionMode: String?
  let open: () -> Void
  let dismiss: () -> Void
  @Environment(\.locale) private var locale

  var body: some View {
    let ko = locale.language.languageCode?.identifier == "ko"
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 6) {
        Image(systemName: "desktopcomputer")
        Text(ko ? "콘솔에서 이어 보기" : "Continue from Console")
          .fleetFont(.subheadline, weight: .semibold)
        Spacer(minLength: 0)
        Button(action: dismiss) {
          Text(ko ? "닫기" : "Dismiss")
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .layoutPriority(1)
        .accessibilityIdentifier("phoneHandoffDismiss")
      }
      HStack(spacing: 12) {
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: banner.handoff.commodoreName)
            .fleetFont(.caption1)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(1)
          SwarmTitleView(
            banner.handoff.objectiveTitle,
            mode: executionMode,
            referenceId: banner.handoff.target.objectiveId,
            textStyle: .body
          )
            .fleetFont(.body, weight: .medium)
            .lineLimit(2)
        }
        Spacer(minLength: 0)
        Button(action: open) {
          if banner.state == .checking {
            ProgressView().controlSize(.small)
          } else {
            Text(ko ? "열기" : "Open").fleetFont(.subheadline, weight: .semibold)
          }
        }
        .buttonStyle(.borderedProminent)
        .foregroundStyle(.white)
        .layoutPriority(1)
        .tint(FleetPalette.settingsAccent)
        .disabled(banner.state == .checking)
        .accessibilityLabel(ko ? "열기" : "Open")
        .accessibilityIdentifier("phoneHandoffOpen")
      }
      if banner.state == .failed {
        Text(ko ? "목표를 확인할 수 없어요. 다시 시도해 주세요." : "Couldn’t verify this objective. Please try again.")
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.coral)
          .padding(.top, 4)
      }
    }
    .foregroundStyle(FleetPalette.text)
    .padding(.horizontal, 16)
    .padding(.bottom, 12)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 18))
    .overlay(RoundedRectangle(cornerRadius: 18).stroke(FleetPalette.capsuleRim))
    .shadow(color: .black.opacity(0.14), radius: 12, y: 4)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("phoneObjectiveHandoff")
  }
}

private struct PhoneObjectiveHandoffDetail: View {
  let item: ObjectiveItem
  let session: ConsoleSessionHandle
  @ObservedObject var viewModel: ConsoleSessionViewModel
  @ObservedObject var board: ObjectiveBrowserStore
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    let valid = viewModel.session === session && session.isValid && session.accessGrade == .full
      && viewModel.commodores.contains(where: { $0.commodoreId == item.commodoreId })
    Group {
      if valid, board.detailSession === session, viewModel.rosterValidation?.phase == .verified {
        if item.isArchived {
          NavigationStack {
            ObjectiveDetailView(store: board, target: item.targetKey, avatarBook: viewModel.avatarBook,
                                strings: .current, showBackButton: true, onBack: { dismiss() },
                                readonlyObjective: item)
          }
        } else {
          ObjectiveBrowserView(store: board, avatarBook: viewModel.avatarBook,
                               initialTarget: item.targetKey, onReturnToOrigin: { dismiss() })
        }
      } else {
        // The session's recovery controls are beneath this presentation. Keep Back available
        // without exposing the previous board while the roster or connection is unavailable.
        VStack(spacing: 12) {
          Text(ObjectiveStrings.current.reconnectingTitle)
          Button(ObjectiveStrings.current.backToOrigin) { dismiss() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(FleetPalette.canvas.ignoresSafeArea())
      }
    }
    .onChange(of: valid) { _, current in if !current { dismiss() } }
  }
}

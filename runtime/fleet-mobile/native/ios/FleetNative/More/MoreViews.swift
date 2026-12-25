import SwiftUI

extension EnvironmentValues {
  @Entry var moreWindowFocused = true
}

private struct MoreInteractionGuard: ViewModifier {
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.moreWindowFocused) private var focused

  func body(content: Content) -> some View {
    content.disabled(scenePhase != .active || !focused)
  }
}

// MARK: - Row

/// At most one word or number at the end of a row.
private struct MoreTrailingText: View {
  let badge: MoreBadge

  var body: some View {
    Text(badge.text)
      .fleetText(.aux, weight: badge.tone == .neutral ? .regular : .medium)
      .monospacedDigit()
      .foregroundStyle(color)
      .lineLimit(1)
      .fixedSize()
      .padding(.trailing, FleetSpace.m)
  }

  private var color: Color {
    switch badge.tone {
    case .neutral: return FleetPalette.secondary
    case .awaiting: return FleetPalette.warn
    case .danger: return FleetPalette.coral
    }
  }
}

private struct MoreToolRow: View {
  let card: MoreToolCard
  var isSelected = false
  let identifier: String
  let strings: MoreStrings
  let action: () -> Void

  /// The archive shows its own count; here only what waits or a tool's own value is worth a glance.
  private var badge: MoreBadge? { card.kind == .archive ? nil : card.badge }

  var body: some View {
    Button(action: action) {
      HStack(spacing: 0) {
        // The second line appears only to say why a tool cannot be opened.
        FleetRow(title: card.title, detail: card.isDisabled ? card.subtitle : nil) {
          Image(systemName: card.kind == .attention ? "bell" : card.iconName)
            .font(.system(size: 18))
            .foregroundStyle(FleetPalette.text)
            .frame(width: 28)
        }
        if let badge { MoreTrailingText(badge: badge) }
      }
      .background(
        isSelected ? FleetPalette.raised : .clear,
        in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous)
      )
      .opacity(card.isDisabled ? 0.5 : 1)
    }
    .buttonStyle(FleetRowPressStyle())
    .disabled(card.isDisabled)
    .accessibilityElement(children: .combine)
    .accessibilityLabel([card.title, card.badge?.text, card.subtitle].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", "))
    .accessibilityHint(card.isDesktopOnly ? strings.desktopOnly : card.isDisabled ? strings.theaterRequiredHint : "")
    .accessibilityAddTraits(isSelected ? .isSelected : [])
    .accessibilityIdentifier(identifier)
  }
}

// MARK: - Phone More Hub View

/// Single-pane Phone More screen (`mobile-tools.tsx:578-698`).
struct MoreHubView<ToolContent: View>: View {
  @ObservedObject var coordinator: MoreCoordinator
  private let onOpenMenu: (() -> Void)?
  private let toolSheetContent: (MoreActiveTool) -> ToolContent

  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion

  /// `topBarCenter` and `attentionBadge` are no longer drawn; the home view still passes them.
  init<Badge: View>(
    coordinator: MoreCoordinator,
    onOpenMenu: (() -> Void)? = nil,
    topBarCenter: (() -> AnyView)? = nil,
    attentionBadge: (Int) -> Badge,
    @ViewBuilder toolSheetContent: @escaping (MoreActiveTool) -> ToolContent
  ) {
    self.coordinator = coordinator
    self.onOpenMenu = onOpenMenu
    self.toolSheetContent = toolSheetContent
  }

  var body: some View {
    let snapshot = coordinator.input
    let reduceMotion = snapshot.reducesMotion(system: systemReduceMotion)
    let projected = coordinator.phoneProjection
    let strings = MoreStrings(language: snapshot.language)

    ZStack(alignment: .bottom) {
      FleetPalette.canvas
        .ignoresSafeArea()

      VStack(spacing: 0) {
        FleetTopBar {
          if let onOpenMenu {
            Button(action: onOpenMenu) { FleetBarIcon(symbol: "line.3.horizontal") }
              .accessibilityLabel(strings.shortcutsTitle)
              .accessibilityIdentifier("more.menuButton")
          } else {
            Color.clear.frame(width: FleetSpace.touch, height: FleetSpace.touch).accessibilityHidden(true)
          }
        } center: {
          Text(strings.moreTitle)
            .fleetText(.body, weight: .medium)
            .foregroundStyle(FleetPalette.text)
            .accessibilityAddTraits(.isHeader)
        } trailing: {
          if projected.canOpenSettings {
            Button { coordinator.tapSettingsButton(capturedAt: snapshot) } label: { FleetBarIcon(symbol: "gearshape") }
              .accessibilityLabel(strings.settingsAria)
              .accessibilityIdentifier("more.settingsButton")
          } else {
            Color.clear.frame(width: FleetSpace.touch, height: FleetSpace.touch).accessibilityHidden(true)
          }
        }
        .buttonStyle(.plain)

        ScrollView {
          if projected.cards.isEmpty {
            Text(strings.emptyTools)
              .fleetFont(.subheadline)
              .foregroundStyle(FleetPalette.secondary)
              .multilineTextAlignment(.center)
              .frame(maxWidth: .infinity, minHeight: 220)
              .padding(.horizontal, 24)
              .accessibilityIdentifier("more.empty")
          } else {
            LazyVStack(spacing: 0) {
              ForEach(projected.cards) { card in
                MoreToolRow(card: card, identifier: "more.card.\(card.key)", strings: strings) {
                  coordinator.tapPhoneCard(card, capturedAt: snapshot)
                }
              }
            }
            .padding(.horizontal, FleetSpace.s)
            .padding(.top, FleetSpace.s)
            .padding(.bottom, projected.canOpenSearch ? 96 : FleetSpace.xl)
          }
        }
        .scrollIndicators(.hidden)
      }

      if projected.canOpenSearch {
        MoreFloatingSearchDock(strings: strings) {
          coordinator.tapPhoneBottomSearch(capturedAt: snapshot)
        }
      }
    }
    .toolbar(.hidden, for: .navigationBar)
    .modifier(MoreInteractionGuard())
    .sheet(
      isPresented: Binding(
        get: { coordinator.activePhoneTool != nil },
        set: { presented in
          if !presented { coordinator.handleToolSheetClose(capturedAt: snapshot) }
        }
      )
    ) {
      if let activeTool = coordinator.activePhoneTool {
        MoreToolSheetView(
          title: activeTool.title,
          strings: strings,
          onBack: { coordinator.handleToolSheetBack(capturedAt: snapshot) },
          onClose: { coordinator.handleToolSheetClose(capturedAt: snapshot) }
        ) {
          toolSheetContent(activeTool)
        }
      }
    }
    .animation(projected.cards.isEmpty ? nil : FleetMotion.appear(reduceMotion), value: projected.cards)
    .transaction(value: coordinator.activePhoneTool != nil) { transaction in
      if reduceMotion {
        transaction.animation = nil
        transaction.disablesAnimations = true
      }
    }
  }
}

// MARK: - Split More View

/// Two-pane Split More screen (`mobile-tools.tsx:249-452`).
struct MoreSplitView<SplitContent: View>: View {
  @ObservedObject var coordinator: MoreCoordinator
  private let railWidth: CGFloat
  private let railHeaderLeading: (() -> AnyView)?
  private let railFooter: (() -> AnyView)?
  private let splitContent: (MoreSplitContentRequest) -> SplitContent

  init<Badge: View>(
    coordinator: MoreCoordinator,
    railWidth: CGFloat = 300,
    railHeaderLeading: (() -> AnyView)? = nil,
    railFooter: (() -> AnyView)? = nil,
    attentionBadge: (Int) -> Badge,
    @ViewBuilder splitContent: @escaping (MoreSplitContentRequest) -> SplitContent
  ) {
    self.coordinator = coordinator
    self.railWidth = railWidth
    self.railHeaderLeading = railHeaderLeading
    self.railFooter = railFooter
    self.splitContent = splitContent
  }

  var body: some View {
    let snapshot = coordinator.input
    let projected = coordinator.splitProjection
    let strings = MoreStrings(language: snapshot.language)
    let highlightedKey = coordinator.highlightedSplitRailKey
    let contentRequest = coordinator.splitContentRequest

    HStack(spacing: 0) {
      VStack(spacing: 0) {
        HStack(spacing: 8) {
          if let railHeaderLeading {
            railHeaderLeading()
              .frame(maxWidth: .infinity, alignment: .leading)
          } else {
            Text(strings.moreTitle)
              .fleetFont(.headline)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
          }
          if projected.canOpenSettings {
            Button {
              coordinator.tapSettingsButton(capturedAt: snapshot)
            } label: {
              FleetBarIcon(symbol: "gearshape")
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.settingsAria)
            .accessibilityIdentifier("more.split.settingsButton")
          }
        }
        .padding(.horizontal, FleetSpace.s)
        .padding(.vertical, FleetSpace.xs)

        ScrollView {
          LazyVStack(spacing: 0) {
            ForEach(projected.cards) { card in
              MoreToolRow(
                card: card, isSelected: highlightedKey == card.key,
                identifier: "more.split.row.\(card.key)", strings: strings
              ) {
                coordinator.selectSplitCard(card, capturedAt: snapshot)
              }
            }
          }
          .padding(.horizontal, FleetSpace.s)
          .padding(.vertical, FleetSpace.s)
        }
        .scrollIndicators(.hidden)

        if let railFooter {
          railFooter()
        }
      }
      .frame(width: railWidth)
      .background(FleetPalette.canvas)
      .accessibilityElement(children: .contain)
      .accessibilityLabel(strings.moreTitle)

      Divider()

      Group {
        if let contentRequest {
          splitContent(contentRequest)
            .id(contentRequest.paneIdentity)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
          VStack {
            Text(strings.splitSelectTool)
              .fleetFont(.body)
              .foregroundStyle(FleetPalette.secondary)
              .multilineTextAlignment(.center)
              .padding(24)
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(FleetPalette.canvas)
          .accessibilityIdentifier("more.split.empty")
        }
      }
      .transaction { $0.animation = nil }
    }
    .modifier(MoreInteractionGuard())
    .onAppear { coordinator.activateSplit() }
    .onDisappear { coordinator.deactivateSplit() }
  }
}

// MARK: - Phone Tool Sheet Wrapper

struct MoreToolSheetView<Content: View>: View {
  let title: String
  let strings: MoreStrings
  let onBack: () -> Void
  let onClose: () -> Void
  private let content: () -> Content

  @Environment(\.dynamicTypeSize) private var typeSize

  init(
    title: String,
    strings: MoreStrings,
    onBack: @escaping () -> Void,
    onClose: @escaping () -> Void,
    @ViewBuilder content: @escaping () -> Content
  ) {
    self.title = title
    self.strings = strings
    self.onBack = onBack
    self.onClose = onClose
    self.content = content
  }

  var body: some View {
    VStack(spacing: 0) {
      FleetTopBar {
        Button(action: onBack) { FleetBarIcon(symbol: "chevron.backward") }
          .accessibilityLabel(strings.toolBack)
          .accessibilityIdentifier("more.toolSheet.back")
      } center: {
        Text(title)
          .fleetText(.body, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
          .multilineTextAlignment(.center)
          .accessibilityAddTraits(.isHeader)
      } trailing: {
        Button(action: onClose) { FleetBarIcon(symbol: "xmark") }
          .accessibilityLabel(strings.toolClose)
          .accessibilityIdentifier("more.toolSheet.close")
      }
      .buttonStyle(.plain)
      .background(FleetPalette.canvas)

      content()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(title)
    .modifier(MoreInteractionGuard())
  }
}

// MARK: - Existing Drawer Fragments

struct MoreDrawerShortcutsFragment: View {
  @ObservedObject var coordinator: MoreCoordinator

  var body: some View {
    let snapshot = coordinator.input
    let projected = coordinator.drawerProjection
    let strings = MoreStrings(language: snapshot.language)

    if !projected.shortcuts.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        Text(strings.shortcutsTitle)
          .fleetFont(.footnote, weight: .semibold)
          .foregroundStyle(FleetPalette.secondary)
          .padding(.horizontal, 16)
          .padding(.top, 8)
          .accessibilityAddTraits(.isHeader)

        ForEach(projected.shortcuts) { shortcut in
          Button {
            coordinator.tapDrawerShortcut(shortcut, capturedAt: snapshot)
          } label: {
            HStack(spacing: 0) {
              FleetRow(title: shortcut.label) {
                Image(systemName: shortcut.iconName)
                  .font(.system(size: 18))
                  .foregroundStyle(FleetPalette.text)
                  .frame(width: 28)
              }
              if let badge = shortcut.badge { MoreTrailingText(badge: badge) }
            }
          }
          .buttonStyle(.plain)
          .accessibilityElement(children: .combine)
          .accessibilityIdentifier("more.drawer.shortcut.\(shortcut.key)")
        }
      }
      .modifier(MoreInteractionGuard())
    }
  }
}

struct MoreDrawerFooterActionsFragment: View {
  @ObservedObject var coordinator: MoreCoordinator

  var body: some View {
    let snapshot = coordinator.input
    let projected = coordinator.drawerProjection
    let strings = MoreStrings(language: snapshot.language)

    HStack(spacing: 8) {
      if projected.canOpenSearch {
        Button {
          coordinator.tapDrawerFooterSearch(capturedAt: snapshot)
        } label: {
          Image(systemName: "magnifyingglass")
            .font(.body.weight(.medium))
            .frame(width: 44, height: 44)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.searchTitle)
        .accessibilityIdentifier("more.drawer.searchButton")
      }

      if projected.canOpenSettings {
        Button {
          coordinator.tapDrawerFooterSettings(capturedAt: snapshot)
        } label: {
          Image(systemName: "gearshape")
            .font(.body.weight(.medium))
            .frame(width: 44, height: 44)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.settingsTitle)
        .accessibilityIdentifier("more.drawer.settingsButton")
      }
    }
    .modifier(MoreInteractionGuard())
  }
}

private struct MoreFloatingSearchDock: View {
  let strings: MoreStrings
  let action: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      LinearGradient(
        colors: [
          FleetPalette.canvas.opacity(0),
          FleetPalette.canvas,
        ],
        startPoint: .top,
        endPoint: .bottom
      )
      .frame(height: 24)
      .allowsHitTesting(false)

      Button(action: action) {
        HStack(spacing: 10) {
          Image(systemName: "magnifyingglass")
            .font(.system(size: 18))
            .foregroundStyle(FleetPalette.secondary)
            .accessibilityHidden(true)

          Text(strings.searchTitle)
            .fleetText(.body)
            .foregroundStyle(FleetPalette.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, FleetSpace.l)
        .frame(maxWidth: .infinity, minHeight: 52)
        .background(FleetPalette.capsule, in: Capsule())
        .overlay(Capsule().strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
        .contentShape(Capsule())
      }
      .buttonStyle(.plain)
      .padding(.horizontal, FleetSpace.screen)
      .padding(.bottom, FleetSpace.s)
      .background(FleetPalette.canvas)
      .accessibilityLabel(strings.searchAria)
      .accessibilityIdentifier("more.searchPill")
    }
  }
}

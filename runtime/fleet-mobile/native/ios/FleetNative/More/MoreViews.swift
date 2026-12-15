import SwiftUI

// MARK: - Adaptive Visual Tokens

enum MoreTonePalette {
  static func iconForeground(for tone: MoreCardTone) -> Color {
    switch tone {
    case .amber: return Color.orange
    case .awaiting: return Color(red: 0.85, green: 0.47, blue: 0.06)
    case .cerulean: return Color(red: 0.14, green: 0.52, blue: 0.82)
    case .teal: return Color(red: 0.10, green: 0.58, blue: 0.52)
    case .plum: return Color(red: 0.56, green: 0.34, blue: 0.78)
    case .indigo: return Color.indigo
    case .neutral: return Color.primary
    }
  }

  static func iconBackground(for tone: MoreCardTone, colorScheme: ColorScheme) -> Color {
    let opacity = colorScheme == .dark ? 0.22 : 0.14
    switch tone {
    case .neutral:
      return Color.secondary.opacity(colorScheme == .dark ? 0.20 : 0.12)
    default:
      return iconForeground(for: tone).opacity(opacity)
    }
  }

  static func badgeForeground(for tone: MoreBadgeTone) -> Color {
    switch tone {
    case .neutral: return Color.secondary
    case .awaiting: return Color(red: 0.85, green: 0.47, blue: 0.06)
    case .danger: return Color.red
    }
  }

  static func badgeBackground(for tone: MoreBadgeTone, colorScheme: ColorScheme) -> Color {
    let opacity = colorScheme == .dark ? 0.24 : 0.14
    switch tone {
    case .neutral: return Color.secondary.opacity(colorScheme == .dark ? 0.22 : 0.12)
    case .awaiting: return Color(red: 0.85, green: 0.47, blue: 0.06).opacity(opacity)
    case .danger: return Color.red.opacity(opacity)
    }
  }

  static func cardSurface(colorScheme: ColorScheme) -> Color {
    #if os(iOS)
    return Color(uiColor: .secondarySystemGroupedBackground)
    #else
    return colorScheme == .dark ? Color.white.opacity(0.08) : Color.white
    #endif
  }

  static func canvasBackground(colorScheme: ColorScheme) -> Color {
    #if os(iOS)
    return Color(uiColor: .systemGroupedBackground)
    #else
    return colorScheme == .dark ? Color.black : Color(white: 0.96)
    #endif
  }

  static func hairlineBorder(colorScheme: ColorScheme) -> Color {
    colorScheme == .dark ? Color.white.opacity(0.10) : Color.black.opacity(0.10)
  }
}

// Apply the device preference after Dynamic Type, without overriding the user's accessibility category.
private struct MoreTextScale: ViewModifier {
  @Environment(\.fleetFontScale) private var scale
  @ScaledMetric private var size: CGFloat
  let weight: Font.Weight

  init(_ base: CGFloat, relativeTo style: Font.TextStyle, weight: Font.Weight = .regular) {
    _size = ScaledMetric(wrappedValue: base, relativeTo: style)
    self.weight = weight
  }

  func body(content: Content) -> some View {
    content.font(.system(size: scale.scaledSize(size), weight: weight))
  }
}

// MARK: - Default Badge Views

struct MoreBadgePillView: View {
  let badge: MoreBadge
  @Environment(\.colorScheme) private var colorScheme

  var body: some View {
    Text(badge.text)
      .modifier(MoreTextScale(11, relativeTo: .caption2, weight: .bold))
      .monospacedDigit()
      .lineLimit(1)
      .padding(.horizontal, 7)
      .padding(.vertical, 3)
      .frame(minWidth: 22, minHeight: 22)
      .foregroundStyle(MoreTonePalette.badgeForeground(for: badge.tone))
      .background(
        MoreTonePalette.badgeBackground(for: badge.tone, colorScheme: colorScheme),
        in: Capsule()
      )
  }
}

/// Default fallback for the attention badge injection slot (`AttentionCountBadge`, 0 hidden, 99+).
struct MoreDefaultAttentionBadgeView: View {
  let count: Int

  var body: some View {
    if count > 0 {
      MoreBadgePillView(
        badge: MoreBadge(
          text: MoreProjection.formatAttentionCount(count),
          tone: .awaiting,
          count: count
        )
      )
    }
  }
}

// MARK: - Phone More Hub View

/// Single-pane Phone More screen (`mobile-tools.tsx:578-698`).
struct MoreHubView<ToolContent: View, AttentionBadgeView: View>: View {
  @ObservedObject var coordinator: MoreCoordinator
  private let onOpenMenu: (() -> Void)?
  private let topBarCenter: (() -> AnyView)?
  private let attentionBadge: (Int) -> AttentionBadgeView
  private let toolSheetContent: (MoreActiveTool) -> ToolContent

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion

  init(
    coordinator: MoreCoordinator,
    onOpenMenu: (() -> Void)? = nil,
    topBarCenter: (() -> AnyView)? = nil,
    @ViewBuilder attentionBadge: @escaping (Int) -> AttentionBadgeView,
    @ViewBuilder toolSheetContent: @escaping (MoreActiveTool) -> ToolContent
  ) {
    self.coordinator = coordinator
    self.onOpenMenu = onOpenMenu
    self.topBarCenter = topBarCenter
    self.attentionBadge = attentionBadge
    self.toolSheetContent = toolSheetContent
  }

  var body: some View {
    let snapshot = coordinator.input
    let reduceMotion = snapshot.reducesMotion(system: systemReduceMotion)
    let projected = coordinator.phoneProjection
    let strings = MoreStrings(language: snapshot.language)
    let columns = Array(
      repeating: GridItem(.flexible(), spacing: 12, alignment: .top),
      count: dynamicTypeSize.isAccessibilitySize ? 1 : 2
    )

    ZStack(alignment: .bottom) {
      MoreTonePalette.canvasBackground(colorScheme: colorScheme)
        .ignoresSafeArea()

      VStack(spacing: 0) {
        if let topBarCenter {
          HStack(spacing: 8) {
            if let onOpenMenu {
              Button(action: onOpenMenu) {
                Image(systemName: "line.3.horizontal")
                  .font(.system(size: 17, weight: .medium))
                  .foregroundStyle(.primary)
                  .frame(width: 44, height: 44)
                  .contentShape(Circle())
              }
              .buttonStyle(.plain)
              .accessibilityLabel(strings.shortcutsTitle)
              .accessibilityIdentifier("more.menuButton")
            }

            Spacer(minLength: 4)
            topBarCenter()
            Spacer(minLength: 4)

            if projected.canOpenSettings {
              Button {
                coordinator.tapSettingsButton(capturedAt: snapshot)
              } label: {
                Image(systemName: "gearshape")
                  .font(.system(size: 17, weight: .medium))
                  .foregroundStyle(.primary)
                  .frame(width: 44, height: 44)
                  .contentShape(Circle())
              }
              .buttonStyle(.plain)
              .accessibilityLabel(strings.settingsAria)
              .accessibilityIdentifier("more.settingsButton")
            } else {
              Color.clear
                .frame(width: 44, height: 44)
                .accessibilityHidden(true)
            }
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 6)
        }

        ScrollView {
          if projected.cards.isEmpty {
            Text(strings.emptyTools)
              .fleetFont(.subheadline)
              .foregroundStyle(.secondary)
              .multilineTextAlignment(.center)
              .frame(maxWidth: .infinity, minHeight: 220)
              .padding(.horizontal, 24)
              .accessibilityIdentifier("more.empty")
          } else {
            LazyVGrid(columns: columns, spacing: 12) {
              ForEach(projected.cards) { card in
                MoreGridCardButton(
                  card: card,
                  strings: strings,
                  attentionBadge: attentionBadge
                ) {
                  coordinator.tapPhoneCard(card, capturedAt: snapshot)
                }
              }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, projected.canOpenSearch ? 96 : 24)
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
    .navigationTitle(strings.moreTitle)
    #if os(iOS)
    .navigationBarTitleDisplayMode(.inline)
    #endif
    .toolbar {
      if let onOpenMenu {
        #if os(iOS)
        ToolbarItem(placement: .topBarLeading) {
          Button(action: onOpenMenu) {
            Image(systemName: "line.3.horizontal")
              .frame(minWidth: 44, minHeight: 44)
          }
          .accessibilityLabel(strings.shortcutsTitle)
          .accessibilityIdentifier("more.menuButton")
        }
        #endif
      }
      if projected.canOpenSettings {
        #if os(iOS)
        ToolbarItem(placement: .topBarTrailing) {
          Button {
            coordinator.tapSettingsButton(capturedAt: snapshot)
          } label: {
            Image(systemName: "gearshape")
              .frame(minWidth: 44, minHeight: 44)
          }
          .accessibilityLabel(strings.settingsAria)
          .accessibilityIdentifier("more.settingsButton")
        }
        #endif
      }
    }
    .sheet(
      isPresented: Binding(
        get: { coordinator.activePhoneTool != nil },
        set: { presented in
          if !presented { coordinator.handleToolSheetClose() }
        }
      )
    ) {
      if let activeTool = coordinator.activePhoneTool {
        MoreToolSheetView(
          title: activeTool.title,
          strings: strings,
          onBack: { coordinator.handleToolSheetBack() },
          onClose: { coordinator.handleToolSheetClose() }
        ) {
          toolSheetContent(activeTool)
        }
      }
    }
    .animation(reduceMotion || projected.cards.isEmpty ? nil : .easeOut(duration: 0.18), value: projected.cards)
    .transaction(value: coordinator.activePhoneTool != nil) { transaction in
      if reduceMotion {
        transaction.animation = nil
        transaction.disablesAnimations = true
      }
    }
  }
}

extension MoreHubView where AttentionBadgeView == MoreDefaultAttentionBadgeView {
  init(
    coordinator: MoreCoordinator,
    onOpenMenu: (() -> Void)? = nil,
    topBarCenter: (() -> AnyView)? = nil,
    @ViewBuilder toolSheetContent: @escaping (MoreActiveTool) -> ToolContent
  ) {
    self.init(
      coordinator: coordinator,
      onOpenMenu: onOpenMenu,
      topBarCenter: topBarCenter,
      attentionBadge: { MoreDefaultAttentionBadgeView(count: $0) },
      toolSheetContent: toolSheetContent
    )
  }
}

// MARK: - Split More View

/// Two-pane Split More screen (`mobile-tools.tsx:249-452`).
struct MoreSplitView<SplitContent: View, AttentionBadgeView: View>: View {
  @ObservedObject var coordinator: MoreCoordinator
  private let railWidth: CGFloat
  private let railHeaderLeading: (() -> AnyView)?
  private let railFooter: (() -> AnyView)?
  private let attentionBadge: (Int) -> AttentionBadgeView
  private let splitContent: (MoreSplitContentRequest) -> SplitContent

  @Environment(\.colorScheme) private var colorScheme

  init(
    coordinator: MoreCoordinator,
    railWidth: CGFloat = 300,
    railHeaderLeading: (() -> AnyView)? = nil,
    railFooter: (() -> AnyView)? = nil,
    @ViewBuilder attentionBadge: @escaping (Int) -> AttentionBadgeView,
    @ViewBuilder splitContent: @escaping (MoreSplitContentRequest) -> SplitContent
  ) {
    self.coordinator = coordinator
    self.railWidth = railWidth
    self.railHeaderLeading = railHeaderLeading
    self.railFooter = railFooter
    self.attentionBadge = attentionBadge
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
              Image(systemName: "gearshape")
                .font(.body)
                .frame(width: 44, height: 44)
                .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.settingsAria)
            .accessibilityIdentifier("more.split.settingsButton")
          }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)

        Divider()

        ScrollView {
          LazyVStack(spacing: 6) {
            ForEach(projected.cards) { card in
              MoreSplitRailRowButton(
                card: card,
                isSelected: highlightedKey == card.key,
                strings: strings,
                attentionBadge: attentionBadge
              ) {
                coordinator.selectSplitCard(card, capturedAt: snapshot)
              }
            }
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 10)
        }
        .scrollIndicators(.hidden)

        if let railFooter {
          railFooter()
        }
      }
      .frame(width: railWidth)
      .background(MoreTonePalette.canvasBackground(colorScheme: colorScheme))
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
              .foregroundStyle(.secondary)
              .multilineTextAlignment(.center)
              .padding(24)
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(MoreTonePalette.canvasBackground(colorScheme: colorScheme))
          .accessibilityIdentifier("more.split.empty")
        }
      }
      .transaction { $0.animation = nil }
    }
    .onAppear { coordinator.activateSplit() }
    .onDisappear { coordinator.deactivateSplit() }
  }
}

extension MoreSplitView where AttentionBadgeView == MoreDefaultAttentionBadgeView {
  init(
    coordinator: MoreCoordinator,
    railWidth: CGFloat = 300,
    railHeaderLeading: (() -> AnyView)? = nil,
    railFooter: (() -> AnyView)? = nil,
    @ViewBuilder splitContent: @escaping (MoreSplitContentRequest) -> SplitContent
  ) {
    self.init(
      coordinator: coordinator,
      railWidth: railWidth,
      railHeaderLeading: railHeaderLeading,
      railFooter: railFooter,
      attentionBadge: { MoreDefaultAttentionBadgeView(count: $0) },
      splitContent: splitContent
    )
  }
}

// MARK: - Phone Tool Sheet Wrapper

struct MoreToolSheetView<Content: View>: View {
  let title: String
  let strings: MoreStrings
  let onBack: () -> Void
  let onClose: () -> Void
  private let content: () -> Content

  @Environment(\.colorScheme) private var colorScheme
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
      HStack(spacing: 8) {
        Button(action: onBack) {
          HStack(spacing: 4) {
            Image(systemName: "chevron.backward")
              .font(.body.weight(.semibold))
            if !typeSize.isAccessibilitySize {
              Text(strings.toolBack)
                .fleetFont(.body)
            }
          }
          .frame(minWidth: 44, minHeight: 44, alignment: .leading)
          .contentShape(Rectangle())
        }
        .accessibilityLabel(strings.toolBack)
        .accessibilityIdentifier("more.toolSheet.back")

        Spacer(minLength: 4)

        Text(title)
          .fleetFont(.headline)
          .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
          .multilineTextAlignment(.center)
          .accessibilityAddTraits(.isHeader)

        Spacer(minLength: 4)

        Button(action: onClose) {
          Image(systemName: "xmark")
            .font(.body.weight(.semibold))
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(strings.toolClose)
        .accessibilityIdentifier("more.toolSheet.close")
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .background(MoreTonePalette.canvasBackground(colorScheme: colorScheme))

      Divider()

      content()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(title)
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
          .foregroundStyle(.secondary)
          .padding(.horizontal, 16)
          .padding(.top, 8)
          .accessibilityAddTraits(.isHeader)

        ForEach(projected.shortcuts) { shortcut in
          Button {
            coordinator.tapDrawerShortcut(shortcut, capturedAt: snapshot)
          } label: {
            HStack(spacing: 12) {
              Image(systemName: shortcut.iconName)
                .font(.body)
                .frame(width: 24, height: 24)
                .foregroundStyle(.primary)
                .accessibilityHidden(true)

              Text(shortcut.label)
                .fleetFont(.body, weight: .medium)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)

              Spacer(minLength: 8)

              if let badge = shortcut.badge {
                MoreBadgePillView(badge: badge)
              }
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 46)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityElement(children: .combine)
          .accessibilityIdentifier("more.drawer.shortcut.\(shortcut.key)")
        }
      }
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
  }
}

// MARK: - Private Reusable Components

private struct MoreGridCardButton<AttentionBadgeView: View>: View {
  let card: MoreToolCard
  let strings: MoreStrings
  let attentionBadge: (Int) -> AttentionBadgeView
  let action: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    Button(action: action) {
      VStack(alignment: .leading, spacing: 12) {
        VStack(alignment: .leading, spacing: 4) {
          let titleLayout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 8))
          titleLayout {
            Text(card.title)
              .modifier(MoreTextScale(17, relativeTo: .body, weight: .semibold))
              .foregroundStyle(.primary)
              .multilineTextAlignment(.leading)
              .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
              .frame(maxWidth: .infinity, alignment: .leading)

            badgeView
          }

          if let subtitle = card.subtitle, !subtitle.isEmpty {
            Text(subtitle)
              .modifier(MoreTextScale(13, relativeTo: .footnote))
              .foregroundStyle(.secondary)
              .multilineTextAlignment(.leading)
              .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
          }
        }

        Spacer(minLength: 4)

        Image(systemName: card.iconName)
          .font(.system(size: 19, weight: .semibold))
          .foregroundStyle(MoreTonePalette.iconForeground(for: card.tone))
          .frame(width: 38, height: 38)
          .background(
            MoreTonePalette.iconBackground(for: card.tone, colorScheme: colorScheme),
            in: RoundedRectangle(cornerRadius: 12, style: .continuous)
          )
          .accessibilityHidden(true)
      }
      .padding(.top, 18)
      .padding(.horizontal, 16)
      .padding(.bottom, 16)
      .frame(maxWidth: .infinity, minHeight: 132, alignment: .topLeading)
      .background(
        MoreTonePalette.cardSurface(colorScheme: colorScheme),
        in: RoundedRectangle(cornerRadius: 24, style: .continuous)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 24, style: .continuous)
          .strokeBorder(MoreTonePalette.hairlineBorder(colorScheme: colorScheme), lineWidth: 1)
      )
      .opacity(card.isDisabled ? 0.50 : 1.0)
      .contentShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
    .buttonStyle(.plain)
    .disabled(card.isDisabled)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(accessibilityLabelText)
    .accessibilityHint(accessibilityHintText)
    .accessibilityIdentifier("more.card.\(card.key)")
  }

  @ViewBuilder
  private var badgeView: some View {
    if case .attention = card.kind, let count = card.badge?.count, count > 0 {
      attentionBadge(count)
    } else if let badge = card.badge {
      MoreBadgePillView(badge: badge)
    }
  }

  private var accessibilityLabelText: String {
    var parts: [String] = [card.title]
    if let badge = card.badge { parts.append(badge.text) }
    if let subtitle = card.subtitle, !subtitle.isEmpty { parts.append(subtitle) }
    return parts.joined(separator: ", ")
  }

  private var accessibilityHintText: String {
    if card.isDesktopOnly { return strings.desktopOnly }
    if card.isDisabled { return strings.theaterRequiredHint }
    return ""
  }
}

private struct MoreSplitRailRowButton<AttentionBadgeView: View>: View {
  let card: MoreToolCard
  let isSelected: Bool
  let strings: MoreStrings
  let attentionBadge: (Int) -> AttentionBadgeView
  let action: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    Button(action: action) {
      let rowLayout = typeSize.isAccessibilitySize
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
        : AnyLayout(HStackLayout(spacing: 12))
      rowLayout {
        Image(systemName: card.iconName)
          .font(.system(size: 16, weight: .semibold))
          .foregroundStyle(MoreTonePalette.iconForeground(for: card.tone))
          .frame(width: 32, height: 32)
          .background(
            MoreTonePalette.iconBackground(for: card.tone, colorScheme: colorScheme),
            in: RoundedRectangle(cornerRadius: 10, style: .continuous)
          )
          .accessibilityHidden(true)

        VStack(alignment: .leading, spacing: 2) {
          Text(card.title)
            .modifier(MoreTextScale(15, relativeTo: .subheadline, weight: isSelected ? .semibold : .medium))
            .foregroundStyle(.primary)
            .lineLimit(typeSize.isAccessibilitySize ? nil : 2)

          if let subtitle = card.subtitle, !subtitle.isEmpty {
            Text(subtitle)
              .modifier(MoreTextScale(12, relativeTo: .caption))
              .foregroundStyle(.secondary)
              .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if case .attention = card.kind, let count = card.badge?.count, count > 0 {
          attentionBadge(count)
        } else if let badge = card.badge {
          MoreBadgePillView(badge: badge)
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .frame(minHeight: 48)
      .background(
        isSelected
          ? Color.accentColor.opacity(colorScheme == .dark ? 0.22 : 0.14)
          : Color.clear,
        in: RoundedRectangle(cornerRadius: 14, style: .continuous)
      )
      .opacity(card.isDisabled ? 0.50 : 1.0)
      .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
    .buttonStyle(.plain)
    .disabled(card.isDisabled)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(isSelected ? .isSelected : [])
    .accessibilityIdentifier("more.split.row.\(card.key)")
  }
}

private struct MoreFloatingSearchDock: View {
  let strings: MoreStrings
  let action: () -> Void

  @Environment(\.colorScheme) private var colorScheme

  var body: some View {
    VStack(spacing: 0) {
      LinearGradient(
        colors: [
          MoreTonePalette.canvasBackground(colorScheme: colorScheme).opacity(0),
          MoreTonePalette.canvasBackground(colorScheme: colorScheme),
        ],
        startPoint: .top,
        endPoint: .bottom
      )
      .frame(height: 24)
      .allowsHitTesting(false)

      Button(action: action) {
        HStack(spacing: 10) {
          Image(systemName: "magnifyingglass")
            .font(.body.weight(.medium))
            .foregroundStyle(.secondary)
            .accessibilityHidden(true)

          Text(strings.searchTitle)
            .modifier(MoreTextScale(17, relativeTo: .body))
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.trailing, 20)
            .lineLimit(1)
        }
        .padding(.horizontal, 18)
        .frame(maxWidth: .infinity, minHeight: 50)
        .background(
          MoreTonePalette.cardSurface(colorScheme: colorScheme),
          in: Capsule()
        )
        .overlay(
          Capsule()
            .strokeBorder(MoreTonePalette.hairlineBorder(colorScheme: colorScheme), lineWidth: 1)
        )
        .contentShape(Capsule())
      }
      .buttonStyle(.plain)
      .padding(.horizontal, 16)
      .padding(.bottom, 10)
      .background(MoreTonePalette.canvasBackground(colorScheme: colorScheme))
      .accessibilityLabel(strings.searchAria)
      .accessibilityIdentifier("more.searchPill")
    }
  }
}

import SwiftUI

// Keep the drawer's semantics on the control, never on its parked artwork.
struct MobileHomeDrawerAction {
  let identifier: String
  let label: String
  var isSelected = false
  var headerFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding? = nil
  let onEscape: () -> Void
}

struct MobileHomeChromeFocus {
  let binding: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let target: MobileHomeAccessibilityTarget
}

// A parked label is artwork only. Attaching semantics outside this branch also
// gives the offscreen image or text the button's identifier and selected state.
struct MobileHomeChromeButton<Label: View>: View {
  @Environment(\.mobileHomeAccessibilityOccluded) private var occluded
  let action: () -> Void
  let identifier: String
  let name: String
  var selected = false
  var focus: MobileHomeChromeFocus? = nil
  var hint: LocalizedStringKey? = nil
  var onEscape: (() -> Void)? = nil
  @ViewBuilder let label: Label

  var body: some View {
    if occluded {
      label.allowsHitTesting(false).accessibilityHidden(true)
    } else if let focus {
      control.accessibilityFocused(focus.binding, equals: focus.target)
    } else {
      control
    }
  }

  @ViewBuilder private var control: some View {
    let button = Button(action: action) { label }
      .accessibilityLabel(name)
      .accessibilityIdentifier(identifier)
      .accessibilityAddTraits(selected ? .isSelected : [])
    if let onEscape {
      button.accessibilityAction(.escape, onEscape)
    } else if let hint {
      button.accessibilityHint(hint)
    } else {
      button
    }
  }
}

extension MobileHomeChromeButton {
  init(action: @escaping () -> Void, drawer: MobileHomeDrawerAction, @ViewBuilder label: () -> Label) {
    self.init(
      action: action, identifier: drawer.identifier, name: drawer.label,
      selected: drawer.isSelected,
      focus: drawer.headerFocus.map { .init(binding: $0, target: .drawerHeader) },
      onEscape: drawer.onEscape, label: label
    )
  }
}

// MARK: - Floating Top Chrome

struct MobileHomeMenuGlyph: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      Capsule()
        .frame(width: 16, height: 1.75)
      Capsule()
        .frame(width: 11, height: 1.75)
    }
    .foregroundStyle(FleetPalette.text)
    .accessibilityHidden(true)
  }
}

struct MobileHomeFloatingCircleButton<Icon: View>: View {
  let accessibilityLabel: String
  let accessibilityIdentifier: String
  var focus: MobileHomeChromeFocus? = nil
  let action: () -> Void
  @ViewBuilder let icon: () -> Icon

  var body: some View {
    MobileHomeChromeButton(
      action: action, identifier: accessibilityIdentifier, name: accessibilityLabel, focus: focus
    ) {
      icon()
        .frame(width: 44, height: 44)
        .background(MobileHomePalette.elevatedSurface, in: Circle())
        .overlay(
          Circle()
            .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
        )
        .shadow(color: MobileHomePalette.floatingShadow, radius: 6, x: 0, y: 2)
    }
    .buttonStyle(MobileHomePressScaleStyle())
  }
}

struct MobileHomeConsolePill: View {
  let console: MobileHomeConsoleInfo
  let compact: Bool
  let action: () -> Void

  init(console: MobileHomeConsoleInfo, compact: Bool = false, action: @escaping () -> Void) {
    self.console = console
    self.compact = compact
    self.action = action
  }

  var body: some View {
    MobileHomeChromeButton(
      action: action, identifier: "mobileHomeConsolePill",
      name: "\(console.displayLabel), \(console.status.koreanLabel)",
      hint: FleetAppLanguage.isKorean ? "콘솔 관리를 엽니다" : "Opens Console Manager"
    ) {
      HStack(spacing: compact ? 6 : 8) {
        Text(console.monogram)
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(FleetPalette.inverse)
          .frame(width: 26, height: 26)
          .background(MobileHomePalette.monogramBadge, in: Circle())

        Text(console.displayLabel)
          .fleetFont(.subheadline, weight: .semibold)
          .dynamicTypeSize(...DynamicTypeSize.accessibility2)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(1)
          .minimumScaleFactor(0.75)
          .truncationMode(.tail)
          .layoutPriority(1)

        Circle()
          .fill(console.status.dotColor)
          .frame(width: 7, height: 7)
          .accessibilityHidden(true)

        Image(systemName: "chevron.down")
          .font(.system(size: 11, weight: .semibold))
          .foregroundStyle(FleetPalette.secondary)
          .accessibilityHidden(true)
      }
      .padding(.leading, 7)
      .padding(.trailing, compact ? 10 : 12)
      .frame(minHeight: 44)
      .background(FleetPalette.capsule, in: Capsule())
      .overlay(
        Capsule()
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
      )
      .shadow(color: MobileHomePalette.floatingShadow, radius: 6, x: 0, y: 2)
    }
    .buttonStyle(MobileHomePressScaleStyle())
  }
}

// MARK: - Bottom 3-Icon Tab Bar

extension EnvironmentValues {
  @Entry var attentionCounts = AttentionCountsSnapshot()
}

extension String {
  func withAttentionCount(_ count: Int) -> String {
    count > 0 ? self + ", " + AttentionStrings.current.attentionCountAccessibility(count) : self
  }
}

struct MobileHomeBottomTabBar: View {
  @Environment(\.attentionCounts) private var counts
  let activeTab: MobileHomeTab
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let onSelect: (MobileHomeTab) -> Void
  var underConversation = false

  var body: some View {
    HStack(spacing: 0) {
      ForEach(MobileHomeTab.allCases) { tab in
        let isSelected = activeTab == tab
        let badge = tab == .more ? counts.moreTab(summaryVisible: activeTab == .home) : 0
        MobileHomeChromeButton(
          action: { onSelect(tab) }, identifier: "mobileHomeTab_\(tab.rawValue)",
          name: tab.koreanTitle.withAttentionCount(badge), selected: isSelected,
          focus: .init(binding: accessibilityFocus, target: .tab(tab))
        ) {
          ZStack {
            // Keep the button's layout and symbol identities stable on the first pop.
            Capsule()
              .fill(MobileHomePalette.elevatedSurface)
              .overlay(Capsule().strokeBorder(MobileHomePalette.hairline, lineWidth: 0.75))
              .shadow(color: MobileHomePalette.floatingShadow, radius: 5, x: 0, y: 2)
              .frame(width: 68, height: 40)
              .opacity(isSelected ? 1 : 0)

            Image(systemName: tab.symbolName)
              .font(.system(size: 19))
              .foregroundStyle(FleetPalette.secondary)
              .opacity(isSelected ? 0 : 1)
            Image(systemName: tab.activeSymbolName)
              .font(.system(size: 19, weight: .semibold))
              .foregroundStyle(FleetPalette.text)
              .opacity(isSelected ? 1 : 0)
            AttentionCountBadge(count: badge).offset(x: 18, y: -10)
          }
          .frame(maxWidth: .infinity)
          .frame(height: 44)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
    }
    .padding(.horizontal, 12)
    .padding(.top, underConversation ? 2 : 4)
    .padding(.bottom, 2)
    .background(
      (underConversation ? ConversationCanvas.color : MobileHomePalette.canvas)
        .overlay(alignment: .top) {
          if !underConversation {
            Rectangle()
              .fill(MobileHomePalette.hairline.opacity(0.6))
              .frame(height: 0.5)
          }
        }
        .ignoresSafeArea(edges: .bottom)
    )
  }
}

// MARK: - Commodore Row (44pt Shared Mongle Avatar)

struct MobileHomeCommodoreRow<Avatar: View>: View {
  @Environment(\.attentionCounts) private var counts
  let commodore: CommodoreSummary
  let isSelected: Bool
  let style: RowStyle
  let avatar: (CommodoreSummary) -> Avatar
  let onTap: () -> Void

  enum RowStyle {
    case fullBleed
    case splitPane
  }

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    let count = counts.byOwnerId[commodore.id, default: 0]
    let status = commodore.statusDisplay
    let preview = MobileHomeFormatting.previewText(for: commodore)
    let showStatusBadge = status.tone == .working || status.tone == .warning || status.tone == .error
    let expanded = dynamicTypeSize.isAccessibilitySize
    let header = expanded
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 6))
    let portrait = avatar(commodore)
      .frame(width: 44, height: 44)
      .accessibilityHidden(true)

    Button(action: onTap) {
      HStack(alignment: .center, spacing: 14) {
        if !expanded { portrait }

        VStack(alignment: .leading, spacing: 3) {
          header {
            HStack(spacing: 6) {
              if expanded { portrait }
              Text(commodore.displayName)
                .fleetFont(.body, weight: .semibold)
                .foregroundStyle(FleetPalette.text)
                .lineLimit(expanded ? 2 : 1)

              AttentionCountBadge(count: count)
              if isSelected && style == .splitPane {
                Circle()
                  .fill(Color.primary)
                  .frame(width: 5, height: 5)
                  .accessibilityHidden(true)
              }
            }

            if !expanded { Spacer(minLength: 6) }

            if showStatusBadge {
              Text(status.text)
                .fleetFont(.caption2, weight: .medium)
                .foregroundStyle(MobileHomeFormatting.toneColor(status.tone))
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(
                  MobileHomeFormatting.toneColor(status.tone).opacity(0.13),
                  in: Capsule()
                )
            } else if let lastAt = commodore.last?.at {
              Text(MobileHomeFormatting.relativeTimestamp(milliseconds: lastAt))
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.tertiary)
                .lineLimit(1)
            }
          }

          Text(preview)
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(expanded ? 3 : 1)
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(.horizontal, rowHorizontalPadding)
      .padding(.vertical, 11)
      .background(rowBackground)
      .overlay(rowBorder)
      .contentShape(Rectangle())
    }
    .buttonStyle(MobileHomeRowPressStyle())
    .padding(.horizontal, outerHorizontalPadding)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(rowAccessibilityLabel(status: status.text, preview: preview).withAttentionCount(count))
    .accessibilityHint(FleetAppLanguage.isKorean ? "대화를 엽니다" : "Opens conversation")
    .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    .accessibilityIdentifier("mobileHomeCommodoreRow_\(commodore.commodoreId)")
  }

  private var rowHorizontalPadding: CGFloat {
    switch style {
    case .fullBleed: return isSelected ? 14 : 20
    case .splitPane: return 12
    }
  }

  private var outerHorizontalPadding: CGFloat {
    switch style {
    case .fullBleed: return isSelected ? 12 : 0
    case .splitPane: return 8
    }
  }

  @ViewBuilder
  private var rowBackground: some View {
    if isSelected {
      switch style {
      case .fullBleed:
        RoundedRectangle(cornerRadius: 18, style: .continuous)
          .fill(MobileHomePalette.elevatedSurface)
      case .splitPane:
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .fill(MobileHomePalette.selectedRowFill)
      }
    } else {
      Color.clear
    }
  }

  @ViewBuilder
  private var rowBorder: some View {
    if isSelected {
      switch style {
      case .fullBleed:
        RoundedRectangle(cornerRadius: 18, style: .continuous)
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
      case .splitPane:
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 0.75)
      }
    }
  }

  private func rowAccessibilityLabel(status: String, preview: String) -> String {
    "\(commodore.displayName), \(status), \(preview)"
  }
}

// MARK: - Button Styles

struct MobileHomePressScaleStyle: ButtonStyle {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed && !reduceMotion ? 0.96 : 1.0)
      .opacity(configuration.isPressed ? 0.85 : 1.0)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }
}

struct MobileHomeRowPressStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(
        configuration.isPressed
          ? MobileHomePalette.subtleFill
          : Color.clear
      )
      .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
  }
}

// MARK: - Full-Bleed Conversation Chrome (6272638ac .mobile-frame-head / m-dock-behind)

/// Conversations fill the pane edge to edge. The header and the dock float over the
/// transcript as safe-area insets, so the scroll view runs behind both (up through the
/// status bar and down behind the dock) while its first and last rows still rest clear
/// of them. Only a short veil sits at each edge; there is no opaque band or hairline.
extension View {
  func mobileHomeFloatingHeader<Header: View>(
    veil: Color = MobileHomePalette.canvas,
    @ViewBuilder _ header: () -> Header
  ) -> some View {
    safeAreaInset(edge: .top, spacing: 0) {
      header().background { MobileHomeTopVeil(color: veil) }
    }
  }

  func mobileHomeFloatingDock<Dock: View>(
    veil: Color = MobileHomePalette.canvas,
    @ViewBuilder _ dock: () -> Dock
  ) -> some View {
    safeAreaInset(edge: .bottom, spacing: 0) {
      dock().background(alignment: .top) { MobileHomeBottomVeil(color: veil) }
    }
  }
}

/// Fade scrolling text through the floating controls without changing the content inset.
struct MobileHomeTopVeil: View {
  let color: Color

  var body: some View {
    LinearGradient(
      stops: [
        .init(color: color.opacity(0.98), location: 0),
        .init(color: color.opacity(0.99), location: 0.73),
        .init(color: color.opacity(0.95), location: 0.87),
        .init(color: color.opacity(0), location: 1),
      ],
      startPoint: .top,
      endPoint: .bottom
    )
    .ignoresSafeArea(.container, edges: .top)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

/// Short bottom veil inside the dock's top edge so transcript content flows
/// cleanly down to and behind the composer's top edge before blending into
/// the canvas under the tab bar and home indicator.
struct MobileHomeBottomVeil: View {
  let color: Color
  static let fadeHeight: CGFloat = 28

  var body: some View {
    VStack(spacing: 0) {
      LinearGradient(
        stops: [
          .init(color: color.opacity(0), location: 0),
          .init(color: color.opacity(0.24), location: 0.38),
          .init(color: color.opacity(0.72), location: 0.76),
          .init(color: color, location: 1),
        ],
        startPoint: .top,
        endPoint: .bottom
      )
      .frame(height: Self.fadeHeight)
      color
    }
    .ignoresSafeArea(.container, edges: .bottom)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

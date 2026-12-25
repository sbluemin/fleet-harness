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

/// The console's name, which opens the console manager. It speaks up only when the connection is not fine.
struct MobileHomeConsoleTitle: View {
  let console: MobileHomeConsoleInfo
  let action: () -> Void

  var body: some View {
    MobileHomeChromeButton(
      action: action, identifier: "mobileHomeConsolePill",
      name: "\(console.displayLabel), \(console.status.koreanLabel)",
      hint: FleetAppLanguage.isKorean ? "콘솔 관리를 엽니다" : "Opens Console Manager"
    ) {
      VStack(spacing: 0) {
        Text(console.displayLabel)
          .fleetText(.body, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(1)
        if console.status != .connected {
          Text(console.status.koreanLabel)
            .fleetText(.aux)
            .foregroundStyle(console.status == .disconnected || console.status == .error ? FleetPalette.coral : FleetPalette.secondary)
            .lineLimit(1)
        }
      }
      .frame(minHeight: FleetSpace.touch)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}

extension EnvironmentValues {
  @Entry var attentionCounts = AttentionCountsSnapshot()
  @Entry var unreadCommodores: Set<String> = []
}

extension String {
  func withAttentionCount(_ count: Int) -> String {
    count > 0 ? self + ", " + AttentionStrings.current.attentionCountAccessibility(count) : self
  }
}

// MARK: - Commodore Row

struct MobileHomeCommodoreRow<Avatar: View>: View {
  @Environment(\.attentionCounts) private var counts
  @Environment(\.unreadCommodores) private var unread
  let commodore: CommodoreSummary
  let isSelected: Bool
  var identifier = "mobileHomeCommodoreRow_"
  let avatar: (CommodoreSummary) -> Avatar
  let onTap: () -> Void

  private var mark: FleetRowMark? {
    if counts.byOwnerId[commodore.id, default: 0] > 0 { return .needsReply }
    if commodore.run.phase == "error" { return .failed }
    return unread.contains(commodore.id) ? .unread : nil
  }

  var body: some View {
    Button(action: onTap) {
      FleetRow(title: commodore.displayName, mark: mark, isSelected: isSelected) {
        avatar(commodore)
          .environment(\.fleetStillAvatars, commodore.run.phase != "turn")
          .frame(width: 44, height: 44)
          .scaleEffect(40.0 / 44.0)
          .frame(width: 40, height: 40)
      }
    }
    .buttonStyle(FleetRowPressStyle())
    .accessibilityElement(children: .combine)
    .accessibilityLabel([commodore.displayName, commodore.statusDisplay.text, mark?.label(isKorean: FleetAppLanguage.isKorean)]
      .compactMap { $0 }.joined(separator: ", "))
    .accessibilityHint(FleetAppLanguage.isKorean ? "대화를 엽니다" : "Opens conversation")
    .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    .accessibilityIdentifier(identifier + commodore.commodoreId)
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

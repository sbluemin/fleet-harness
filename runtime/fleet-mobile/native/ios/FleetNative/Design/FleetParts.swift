import SwiftUI

// MARK: - Top bar

/// One control left, up to two right, no surface and no line. Whatever else a screen offers goes into its menu.
struct FleetTopBar<Leading: View, Center: View, Trailing: View>: View {
  @ViewBuilder let leading: Leading
  @ViewBuilder let center: Center
  @ViewBuilder let trailing: Trailing

  var body: some View {
    HStack(spacing: FleetSpace.xs) {
      leading
      center.frame(maxWidth: .infinity)
      trailing
    }
    .frame(minHeight: FleetSpace.touch)
    .padding(.horizontal, FleetSpace.s)
    .padding(.vertical, FleetSpace.xs)
  }
}

struct FleetBarIcon: View {
  let symbol: String

  var body: some View {
    Image(systemName: symbol)
      .font(.system(size: 18, weight: .medium))
      .foregroundStyle(FleetPalette.text)
      .frame(width: FleetSpace.touch, height: FleetSpace.touch)
      .contentShape(Rectangle())
  }
}

// MARK: - Row

/// At most one of these stands at the end of a row, in this order.
enum FleetRowMark: Equatable {
  case needsReply
  case failed
  case unread

  func label(isKorean: Bool) -> String {
    switch self {
    case .needsReply: return isKorean ? "답 필요" : "Needs reply"
    case .failed: return isKorean ? "실패" : "Failed"
    case .unread: return isKorean ? "읽지 않음" : "Unread"
    }
  }
}

struct FleetRowMarkView: View {
  let mark: FleetRowMark
  var isKorean: Bool = FleetAppLanguage.isKorean

  var body: some View {
    Group {
      if mark == .unread {
        Circle().fill(FleetPalette.text).frame(width: 8, height: 8)
      } else {
        Text(mark.label(isKorean: isKorean))
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(mark == .failed ? FleetPalette.coral : FleetPalette.warn)
          .lineLimit(1)
          .fixedSize()
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(mark.label(isKorean: isKorean))
  }
}

/// A list line: what it is, one title, one mark. No line between rows.
struct FleetRow<Lead: View>: View {
  let title: String
  /// Only where people need it to choose: a search result's owner or a setting's value.
  var detail: String? = nil
  var mark: FleetRowMark? = nil
  var isSelected = false
  @ViewBuilder let lead: Lead
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    HStack(spacing: FleetSpace.m) {
      lead.accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(title)
          .fleetText(.body, weight: isSelected ? .medium : .regular)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)
        if let detail, !detail.isEmpty {
          Text(detail)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if let mark { FleetRowMarkView(mark: mark) }
    }
    .padding(.horizontal, FleetSpace.m)
    .padding(.vertical, FleetSpace.s)
    .frame(minHeight: 52)
    .background(isSelected ? FleetPalette.raised : .clear, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
    .contentShape(Rectangle())
  }
}

struct FleetRowPressStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(configuration.isPressed ? FleetPalette.raised : .clear,
                  in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
  }
}

// MARK: - Conversation

/// One quiet line while a turn runs. It never says which tool or step; stopping is the composer's button.
struct FleetWorkingLine: View {
  let text: String

  var body: some View {
    Text(verbatim: text)
      .fleetText(.aux)
      .foregroundStyle(FleetPalette.secondary)
      .lineLimit(2)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.vertical, FleetSpace.xs)
      .accessibilityIdentifier("conversationWorkingLine")
  }
}

extension View {
  /// The person's words are the only ones on a surface.
  func fleetPersonBubble() -> some View {
    padding(.horizontal, FleetSpace.l)
      .padding(.vertical, FleetSpace.m)
      .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: FleetRadius.large, style: .continuous))
  }

  func fleetComposerSurface() -> some View {
    background(FleetPalette.capsule, in: RoundedRectangle(cornerRadius: FleetRadius.large, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: FleetRadius.large, style: .continuous).strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
  }

  /// One layer only: never put another card or bordered box inside.
  func fleetCard() -> some View {
    frame(maxWidth: .infinity, alignment: .leading)
      .padding(FleetSpace.l)
      .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
  }
}

/// The composer's round button: send, or stop in the same place.
struct FleetRoundActionLabel: View {
  let symbol: String
  var isBusy = false

  var body: some View {
    ZStack {
      Circle().fill(FleetPalette.text).frame(width: 36, height: 36)
      if isBusy {
        ProgressView().controlSize(.small).tint(FleetPalette.inverse)
      } else {
        Image(systemName: symbol).font(.system(size: 15, weight: .semibold)).foregroundStyle(FleetPalette.inverse)
      }
    }
    .frame(minWidth: FleetSpace.touch, minHeight: FleetSpace.touch)
    .contentShape(Rectangle())
  }
}

/// An empty list says so in a line or two, and offers a way on only when there is one.
struct FleetEmptyNote: View {
  let title: String
  var detail: String? = nil
  var actionTitle: String? = nil
  var action: () -> Void = {}

  var body: some View {
    VStack(spacing: FleetSpace.xs) {
      Text(title).fleetText(.body).foregroundStyle(FleetPalette.text)
      if let detail, !detail.isEmpty { Text(detail).fleetText(.aux).foregroundStyle(FleetPalette.secondary) }
      if let actionTitle {
        Button(actionTitle, action: action)
          .buttonStyle(.plain)
          .fleetText(.body, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .frame(minHeight: FleetSpace.touch)
      }
    }
    .multilineTextAlignment(.center)
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity)
    .padding(.horizontal, FleetSpace.screen)
    .padding(.vertical, FleetSpace.touch)
  }
}

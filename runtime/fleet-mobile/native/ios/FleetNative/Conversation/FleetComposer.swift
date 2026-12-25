import SwiftUI

/// The one composer surface: a single line at rest, and room to write once it has the caret.
/// The editor keeps its place in the tree in both shapes, so gaining focus never rebuilds it.
struct FleetComposer<Field: View, Leading: View, Trailing: View>: View {
  @ObservedObject var editor: ReferenceEditorState
  let placeholder: String
  let isEmpty: Bool
  let fontSize: CGFloat
  /// A setting that changes where the words go. It stays in sight for as long as it is not the usual one.
  var mode: String? = nil
  @ViewBuilder let field: Field
  @ViewBuilder let leading: Leading
  @ViewBuilder let trailing: Trailing

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var isOpen: Bool { editor.isFocused || !isEmpty || mode != nil }

  var body: some View {
    ZStack(alignment: isOpen ? .bottom : .center) {
      field
        .overlay(alignment: .leading) {
          if isEmpty {
            Text(placeholder)
              .font(.system(size: fontSize))
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(1)
              .minimumScaleFactor(0.82)
              .allowsHitTesting(false)
              .accessibilityHidden(true)
          }
        }
        .frame(maxWidth: .infinity, minHeight: FleetSpace.touch)
        .padding(.leading, isOpen ? FleetSpace.l : FleetSpace.touch)
        .padding(.trailing, isOpen ? FleetSpace.l : FleetSpace.m)
        .padding(.bottom, isOpen ? FleetSpace.touch - FleetSpace.xs : 0)
      HStack(alignment: .bottom, spacing: 0) {
        leading
        if let mode {
          Text(mode)
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(1)
            .frame(minHeight: FleetSpace.touch)
            .accessibilityIdentifier("composerMode")
        }
        Spacer(minLength: 0)
        trailing
      }
    }
    .padding(2)
    .fleetComposerSurface()
    .animation(FleetMotion.popover(reduceMotion), value: isOpen)
  }
}

struct FleetComposerPlus: View {
  var body: some View {
    Image(systemName: "plus")
      .font(.system(size: 18, weight: .medium))
      .foregroundStyle(FleetPalette.text)
      .frame(width: FleetSpace.touch, height: FleetSpace.touch)
      .contentShape(Rectangle())
  }
}

/// Only the last answer carries these; the same actions open on any other with a long press.
struct FleetAnswerActions<More: View>: View {
  let copyLabel: String
  /// Nil where a chat has nothing more to offer.
  let moreLabel: String?
  let copy: () -> Void
  @ViewBuilder let more: More

  var body: some View {
    HStack(spacing: 0) {
      Button(action: copy) { icon("doc.on.doc") }
        .buttonStyle(.plain)
        .accessibilityLabel(copyLabel)
        .accessibilityIdentifier("answerCopyButton")
      if let moreLabel {
        Menu { more } label: { icon("ellipsis") }
          .accessibilityLabel(moreLabel)
          .accessibilityIdentifier("answerMoreButton")
      }
    }
    .padding(.leading, -15)
  }

  private func icon(_ symbol: String) -> some View {
    Image(systemName: symbol)
      .font(.system(size: 16))
      .foregroundStyle(FleetPalette.secondary)
      .frame(width: FleetSpace.touch, height: FleetSpace.touch)
      .contentShape(Rectangle())
  }
}

struct FleetJumpToEnd: View {
  let label: String
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: "arrow.down")
        .font(.system(size: 15, weight: .medium))
        .foregroundStyle(FleetPalette.text)
        .frame(width: 40, height: 40)
        .background(FleetPalette.capsule, in: Circle())
        .overlay(Circle().strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
        .frame(width: FleetSpace.touch, height: FleetSpace.touch)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(label)
  }
}

struct FleetConversationNote: View {
  let text: String
  var isWarning = false

  var body: some View {
    Text(verbatim: text)
      .fleetText(.aux)
      .foregroundStyle(isWarning ? FleetPalette.coral : FleetPalette.secondary)
      .multilineTextAlignment(.center)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity)
      .padding(.horizontal, FleetSpace.m)
  }
}

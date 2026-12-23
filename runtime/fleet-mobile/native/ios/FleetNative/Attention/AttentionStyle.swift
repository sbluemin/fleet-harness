import SwiftUI
import UIKit

// MARK: - Shared View State Contracts

struct AttentionCardState: Equatable, Sendable {
  var isSubmitting: Bool
  var isReadOnly: Bool
  var errorMessage: String?
  var statusMessage: String?
  /// Verified host-provided display names. Raw IDs are never rendered to the user.
  var objectiveTitle: String?
  var objectiveId: String?
  var objectiveExecutionMode: String?
  var requesterNames: [String: String]
  var proposerName: String?
  var targetName: String?
  var isLoadingDisplay: Bool

  init(
    isSubmitting: Bool = false,
    isReadOnly: Bool = false,
    errorMessage: String? = nil,
    statusMessage: String? = nil,
    objectiveTitle: String? = nil,
    objectiveId: String? = nil,
    objectiveExecutionMode: String? = nil,
    requesterNames: [String: String] = [:],
    proposerName: String? = nil,
    targetName: String? = nil,
    isLoadingDisplay: Bool = false
  ) {
    self.isSubmitting = isSubmitting
    self.isReadOnly = isReadOnly
    self.errorMessage = errorMessage
    self.statusMessage = statusMessage
    self.objectiveTitle = objectiveTitle
    self.objectiveId = objectiveId
    self.objectiveExecutionMode = objectiveExecutionMode
    self.requesterNames = requesterNames
    self.proposerName = proposerName
    self.targetName = targetName
    self.isLoadingDisplay = isLoadingDisplay
  }
}

struct AttentionToastMessage: Identifiable, Equatable, Sendable {
  let id: String
  let text: String
  let isWarning: Bool

  init(id: String, text: String, isWarning: Bool = false) {
    self.id = id
    self.text = text
    self.isWarning = isWarning
  }
}

// MARK: - Adaptive Palette & Motion

enum AttentionPalette {
  static let canvas = FleetPalette.canvas
  static let elevatedSurface = FleetPalette.panel
  static let subtleFill = FleetPalette.raised
  static let hairline = FleetPalette.hairline
  static let strongHairline = FleetPalette.strongHairline
  static let floatingShadow = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 0.0, alpha: 0.40)
      : UIColor(white: 0.0, alpha: 0.08)
  })

  static let scrim = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 0.0, alpha: 0.52)
      : UIColor(white: 0.0, alpha: 0.24)
  })

  static let awaitingBackground = FleetPalette.warn.opacity(0.13)
  static let awaitingForeground = FleetPalette.warn
  static let urgentBackground = FleetPalette.coral.opacity(0.13)
  static let urgentForeground = FleetPalette.coral
  static let positiveBackground = FleetPalette.positive.opacity(0.13)
  static let positiveForeground = FleetPalette.positive
  static let primaryActionFill = FleetPalette.text
  static let primaryActionText = FleetPalette.inverse
}

enum AttentionMotion {
  static let bannerEnterDuration: TimeInterval = 0.24
  static let bannerLeaveDuration: TimeInterval = 0.20
  static let panelTransitionDuration: TimeInterval = 0.24
  static let reducedFadeDuration: TimeInterval = 0.06

  static func standardAnimation(reducedMotion: Bool, duration: TimeInterval = panelTransitionDuration) -> Animation {
    reducedMotion
      ? .easeOut(duration: reducedFadeDuration)
      : .timingCurve(0.22, 1, 0.36, 1, duration: duration)
  }
}

struct AttentionPressScaleStyle: ButtonStyle {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1.0)
      .opacity(configuration.isPressed ? 0.88 : 1.0)
      .animation(
        reduceMotion ? .easeOut(duration: 0.05) : .easeOut(duration: 0.12),
        value: configuration.isPressed
      )
  }
}

// MARK: - Destination Iconography

extension AttentionDestination {
  var symbolName: String {
    switch self {
    case .commander:
      return "bubble.left.and.text.bubble.right"
    case .information:
      return "checklist"
    case .question:
      return "questionmark.bubble"
    case .approvals:
      return "checkmark.shield"
    case .entry:
      return "puzzlepiece.extension"
    }
  }
}

// MARK: - Shared Count Badge

/// Console-wide identical attention row count badge. Hidden when count <= 0.
struct AttentionCountBadge: View {
  let count: Int
  var strings: AttentionStrings = .current
  var emphasized: Bool = true

  var body: some View {
    if count > 0 {
      Text(count > 99 ? "99+" : "\(count)")
        .font(.caption2.weight(.bold).monospacedDigit())
        .foregroundStyle(emphasized ? AttentionPalette.awaitingForeground : .secondary)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .frame(minWidth: 22, minHeight: 20)
        .background(
          emphasized ? AttentionPalette.awaitingBackground : AttentionPalette.subtleFill,
          in: Capsule()
        )
        .accessibilityLabel(strings.attentionCountAccessibility(count))
        .accessibilityIdentifier("attentionCountBadge")
    }
  }
}

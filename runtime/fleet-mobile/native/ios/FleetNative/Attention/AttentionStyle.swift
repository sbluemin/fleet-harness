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
  static let canvas = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.06, green: 0.065, blue: 0.075, alpha: 1)
      : UIColor.white
  })

  static let elevatedSurface = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.11, green: 0.115, blue: 0.13, alpha: 1)
      : UIColor.white
  })

  static let subtleFill = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 1.0, alpha: 0.07)
      : UIColor(white: 0.0, alpha: 0.04)
  })

  static let hairline = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 1.0, alpha: 0.12)
      : UIColor(white: 0.0, alpha: 0.09)
  })

  static let strongHairline = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 1.0, alpha: 0.18)
      : UIColor(white: 0.0, alpha: 0.14)
  })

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

  static let awaitingBackground = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.30, green: 0.22, blue: 0.08, alpha: 1)
      : UIColor(red: 0.99, green: 0.95, blue: 0.86, alpha: 1)
  })

  static let awaitingForeground = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.98, green: 0.78, blue: 0.34, alpha: 1)
      : UIColor(red: 0.66, green: 0.42, blue: 0.04, alpha: 1)
  })

  static let urgentBackground = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.34, green: 0.12, blue: 0.13, alpha: 1)
      : UIColor(red: 0.99, green: 0.90, blue: 0.90, alpha: 1)
  })

  static let urgentForeground = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.99, green: 0.54, blue: 0.54, alpha: 1)
      : UIColor(red: 0.76, green: 0.16, blue: 0.16, alpha: 1)
  })

  static let positiveBackground = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.13, green: 0.28, blue: 0.21, alpha: 1)
      : UIColor(red: 0.89, green: 0.96, blue: 0.91, alpha: 1)
  })

  static let positiveForeground = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.55, green: 0.88, blue: 0.68, alpha: 1)
      : UIColor(red: 0.13, green: 0.45, blue: 0.27, alpha: 1)
  })

  static let primaryActionFill = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.94, green: 0.95, blue: 0.97, alpha: 1)
      : UIColor(red: 0.11, green: 0.12, blue: 0.15, alpha: 1)
  })

  static let primaryActionText = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.08, green: 0.09, blue: 0.11, alpha: 1)
      : UIColor.white
  })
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
    case .ledger:
      return "list.bullet.rectangle"
    case .information:
      return "target"
    case .question:
      return "questionmark.bubble"
    case .approvals:
      return "checkmark.shield"
    case .entry:
      return "puzzlepiece.extension"
    }
  }

  var isUrgentCategory: Bool {
    switch self {
    case .approvals:
      return true
    case .commander, .ledger, .information, .question, .entry:
      return false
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

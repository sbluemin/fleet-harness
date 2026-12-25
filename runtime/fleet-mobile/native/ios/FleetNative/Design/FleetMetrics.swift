import SwiftUI
import UIKit

/// Spacing of the calm redesign. Screens pick from these instead of writing numbers.
enum FleetSpace {
  static let xs: CGFloat = 4
  static let s: CGFloat = 8
  static let m: CGFloat = 12
  static let l: CGFloat = 16
  /// Left and right edge of a screen.
  static let screen: CGFloat = 20
  /// Between a person's words and the answer.
  static let xl: CGFloat = 24
  /// Smallest touch target.
  static let touch: CGFloat = 48
  /// Height of `FleetTopBar` below the safe area.
  static let barDepth: CGFloat = touch + xs * 2
}

enum FleetRadius {
  /// Code, tables, pictures and cards.
  static let card: CGFloat = 16
  /// Composer, bubbles, popovers and the top of a sheet.
  static let large: CGFloat = 26
}

enum FleetMotion {
  static func popover(_ reduceMotion: Bool) -> Animation { curve(0.13, reduceMotion) }
  static func appear(_ reduceMotion: Bool) -> Animation { curve(0.22, reduceMotion) }
  static func panel(_ reduceMotion: Bool) -> Animation { curve(0.28, reduceMotion) }

  private static func curve(_ duration: TimeInterval, _ reduceMotion: Bool) -> Animation {
    reduceMotion ? .easeOut(duration: 0.06) : .timingCurve(0.2, 0, 0, 1, duration: duration)
  }
}

/// The three steps a screen may use. Sizes are those of the default setting and grow with Dynamic Type and the app's own scale.
enum FleetTextRole {
  case title, body, aux

  fileprivate var base: (style: UIFont.TextStyle, ratio: CGFloat) {
    switch self {
    case .title: return (.title3, 1)
    case .body: return (.callout, 1)
    case .aux: return (.subheadline, 14.0 / 15.0)
    }
  }
}

private struct FleetTextRoleStyle: ViewModifier {
  @Environment(\.fleetFontScale) private var scale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  let role: FleetTextRole
  let weight: Font.Weight

  func body(content: Content) -> some View {
    let font = scale.preferredFont(for: role.base.style, dynamicTypeSize: dynamicTypeSize)
    content.font(Font(font.withSize(font.pointSize * role.base.ratio)).weight(weight))
  }
}

extension View {
  func fleetText(_ role: FleetTextRole, weight: Font.Weight = .regular) -> some View {
    modifier(FleetTextRoleStyle(role: role, weight: weight))
  }
}

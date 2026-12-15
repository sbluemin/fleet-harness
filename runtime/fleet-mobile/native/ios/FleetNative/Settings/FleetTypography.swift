import SwiftUI
import UIKit

extension SettingsFontScale {
  /// The input already follows Dynamic Type. Never pass a previously adjusted size.
  func scaledSize(_ systemSize: CGFloat) -> CGFloat {
    systemSize * multiplier
  }

  /// Resolve against the current environment, not the device default or a reused editor's font.
  func preferredFont(for style: UIFont.TextStyle, dynamicTypeSize: DynamicTypeSize) -> UIFont {
    let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(dynamicTypeSize))
    let systemFont = UIFont.preferredFont(forTextStyle: style, compatibleWith: traits)
    return self == .default ? systemFont : systemFont.withSize(scaledSize(systemFont.pointSize))
  }
}

private struct FleetTextStyle: ViewModifier {
  @Environment(\.fleetFontScale) private var scale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  let style: UIFont.TextStyle
  let weight: Font.Weight?

  func body(content: Content) -> some View {
    let font = Font(scale.preferredFont(for: style, dynamicTypeSize: dynamicTypeSize))
    content.font(weight.map { font.weight($0) } ?? font)
  }
}

extension View {
  /// Replaces a semantic `.font` at the text boundary; does not change the accessibility category.
  func fleetFont(_ style: UIFont.TextStyle, weight: Font.Weight? = nil) -> some View {
    modifier(FleetTextStyle(style: style, weight: weight))
  }
}

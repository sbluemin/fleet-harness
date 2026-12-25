import SwiftUI
import UIKit

/// Console sRGB colors. Resolve against the current view's traits, including local appearance overrides.
enum FleetPalette {
  private static func pair(_ dark: Int, _ light: Int, darkAlpha: CGFloat = 1, lightAlpha: CGFloat = 1) -> Color {
    Color(uiColor: UIColor { traits in
      let isDark = traits.userInterfaceStyle == .dark
      let rgb = isDark ? dark : light
      return UIColor(
        red: CGFloat(rgb >> 16) / 255,
        green: CGFloat((rgb >> 8) & 255) / 255,
        blue: CGFloat(rgb & 255) / 255,
        alpha: isDark ? darkAlpha : lightAlpha
      )
    })
  }

  static let canvas = pair(0x121212, 0xFCFCFC)
  static let side = pair(0x0E0E0E, 0xF0F0F0)
  static let panel = pair(0x1A1A1A, 0xFFFFFF)
  /// A grouped card on the canvas. Light `panel` is white, so without a border only this one stands out; sheets stay `panel`.
  static let card = pair(0x1A1A1A, 0xF0F0F0)
  static let agentBubble = pair(0x1A1A1A, 0xF0F0F0)
  static let capsule = pair(0x1F1F1F, 0xFFFFFF)
  static let capsuleRim = pair(0x2A2A2A, 0xE4E4E4)
  static let raised = pair(0x262626, 0xF0F0F0)
  static let hairline = pair(0x2A2A2A, 0xD1D1D1)
  static let strongHairline = pair(0x404040, 0xB1B1B1)
  static let text = pair(0xF5F5F5, 0x1C1C1C)
  static let secondary = pair(0xA7A7A7, 0x656565)
  static let tertiary = pair(0x7A7A7A, 0x6C6C6C)
  static let inverse = pair(0x0B0B0B, 0xFDFDFD)
  static let aurora = pair(0x79CAD3, 0x007283)
  static let apex = pair(0xAFA3E6, 0x7154AF)
  static let positive = pair(0x7EC79D, 0x00774B)
  static let warn = pair(0xD1AF75, 0x916A0B)
  static let coral = pair(0xDC7C75, 0xB33736)
  static let settingsAccent = pair(0x316BCB, 0x316BCB)
}

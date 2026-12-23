import SwiftUI
import UIKit

// MARK: - Execution Mode Predicate

enum ObjectiveExecutionMode {
  static let swarm = "swarm"
  static let solo = "solo"
  static let members = "members"

  /// Visibility rule matching `swarm-glyph.tsx`: visible ONLY when `executionMode == "swarm"`.
  static func isSwarm(_ mode: String?) -> Bool {
    mode == swarm
  }
}

enum SwarmGlyphStrings {
  static func accessibilityLabel(isKorean: Bool = FleetAppLanguage.isKorean) -> String {
    isKorean ? "Swarm 목표" : "Swarm objective"
  }
}

// MARK: - Shared 20×20 Vector Geometry & Rendering (SwiftUI + UIKit Canvas)

enum SwarmGlyphDrawing {
  static let viewBoxSize: CGFloat = 20.0
  static let baseStrokeWidth: CGFloat = 1.6
  static let emSizeRatio: CGFloat = 1.12
  static let emTrailingGapRatio: CGFloat = 0.24
  static let emBaselineOffsetRatio: CGFloat = -0.16

  private final class ImageBox: NSObject {
    let image: UIImage
    init(_ image: UIImage) { self.image = image }
  }

  nonisolated(unsafe) private static let imageCache: NSCache<NSString, ImageBox> = {
    let cache = NSCache<NSString, ImageBox>()
    cache.countLimit = 64
    return cache
  }()

  /// Exact 3-dart closed subpaths from `runtime/fleet-screen/features/objectives/client/swarm-glyph.tsx`:
  /// - Top dart: `(10, 1.5) -> (14, 8) -> (10, 6.5) -> (6, 8) -> Z`
  /// - Bottom-left dart: `(5, 10) -> (8.6, 16.5) -> (5, 15) -> (1.4, 16.5) -> Z`
  /// - Bottom-right dart: `(15, 10) -> (18.6, 16.5) -> (15, 15) -> (11.4, 16.5) -> Z`
  static func makePath(in rect: CGRect) -> CGPath {
    let sx = rect.width / viewBoxSize
    let sy = rect.height / viewBoxSize
    let ox = rect.minX
    let oy = rect.minY
    @inline(__always) func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
      CGPoint(x: ox + x * sx, y: oy + y * sy)
    }

    let path = CGMutablePath()
    // Top dart
    path.move(to: pt(10, 1.5))
    path.addLine(to: pt(14, 8))
    path.addLine(to: pt(10, 6.5))
    path.addLine(to: pt(6, 8))
    path.closeSubpath()

    // Bottom-left dart
    path.move(to: pt(5, 10))
    path.addLine(to: pt(8.6, 16.5))
    path.addLine(to: pt(5, 15))
    path.addLine(to: pt(1.4, 16.5))
    path.closeSubpath()

    // Bottom-right dart
    path.move(to: pt(15, 10))
    path.addLine(to: pt(18.6, 16.5))
    path.addLine(to: pt(15, 15))
    path.addLine(to: pt(11.4, 16.5))
    path.closeSubpath()

    return path
  }

  static func strokeWidth(for size: CGFloat) -> CGFloat {
    size * (baseStrokeWidth / viewBoxSize)
  }

  /// Draws the Swarm glyph into any UIKit / CoreGraphics context (e.g. `CommodoreMapStage`).
  static func draw(
    in ctx: CGContext,
    rect: CGRect,
    strokeColor: CGColor,
    lineWidthMultiplier: CGFloat = 1.0
  ) {
    let size = min(rect.width, rect.height)
    guard size > 0.1 else { return }
    ctx.saveGState()
    ctx.addPath(makePath(in: rect))
    ctx.setStrokeColor(strokeColor)
    ctx.setLineWidth(strokeWidth(for: size) * lineWidthMultiplier)
    ctx.setLineJoin(.round)
    ctx.setLineCap(.round)
    ctx.strokePath()
    ctx.restoreGState()
  }

  /// Cached template `UIImage` for crisp inline `Text(Image(uiImage:))` composition that inherits
  /// parent foreground tint in Light & Dark modes and wraps/truncates naturally with long titles.
  static func templateImage(
    glyphSize: CGFloat,
    trailingGap: CGFloat,
    displayScale: CGFloat
  ) -> UIImage {
    let clampedSize = max(8, (glyphSize * 2).rounded() / 2)
    let clampedGap = max(0, (trailingGap * 2).rounded() / 2)
    let clampedScale = max(1, min(3, displayScale.rounded()))
    let key = "\(clampedSize)|\(clampedGap)|\(clampedScale)" as NSString
    if let cached = imageCache.object(forKey: key) {
      return cached.image
    }
    let canvasSize = CGSize(width: clampedSize + clampedGap, height: clampedSize)
    let format = UIGraphicsImageRendererFormat()
    format.scale = clampedScale
    format.opaque = false
    let renderer = UIGraphicsImageRenderer(size: canvasSize, format: format)
    let rendered = renderer.image { context in
      let glyphRect = CGRect(x: 0, y: 0, width: clampedSize, height: clampedSize)
      draw(in: context.cgContext, rect: glyphRect, strokeColor: UIColor.black.cgColor)
    }
    let template = rendered
      .withRenderingMode(.alwaysTemplate)
      .imageFlippedForRightToLeftLayoutDirection()
    imageCache.setObject(ImageBox(template), forKey: key)
    return template
  }

  /// Inline `Text` segment representing the Swarm glyph sized proportionally to `fontSize`.
  static func inlineText(fontSize: CGFloat, displayScale: CGFloat) -> Text {
    let glyphSize = fontSize * emSizeRatio
    let gap = fontSize * emTrailingGapRatio
    let image = templateImage(glyphSize: glyphSize, trailingGap: gap, displayScale: displayScale)
    return Text(Image(uiImage: image).renderingMode(.template))
      .baselineOffset(fontSize * emBaselineOffsetRatio)
  }
}

// MARK: - SwiftUI Shape & Standalone Glyph

struct SwarmGlyphShape: Shape {
  func path(in rect: CGRect) -> Path {
    Path(SwarmGlyphDrawing.makePath(in: rect))
  }
}

/// Standalone vector Swarm glyph. Shows ONLY when `mode == "swarm"` (or when `mode == nil` and
/// `referenceId` resolves to `"swarm"` in the session's `ObjectiveReferenceModesStore`).
struct SwarmGlyphView: View {
  let mode: String?
  let referenceId: String?
  let explicitFontSize: CGFloat?
  let textStyle: UIFont.TextStyle
  let trailingSpacing: Bool

  @Environment(\.objectiveReferenceModes) private var referenceModes
  @Environment(\.fleetFontScale) private var fontScale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @State private var subscribedMode: String?
  @State private var subscriptionHolder = SwarmSubscriptionHolder()

  init(
    mode: String? = nil,
    referenceId: String? = nil,
    fontSize: CGFloat? = nil,
    textStyle: UIFont.TextStyle = .body,
    trailingSpacing: Bool = false
  ) {
    self.mode = mode
    self.referenceId = referenceId
    self.explicitFontSize = fontSize
    self.textStyle = textStyle
    self.trailingSpacing = trailingSpacing
  }

  private var needsReferenceLookup: Bool {
    mode == nil && !(referenceId?.isEmpty ?? true)
  }

  private var effectiveMode: String? {
    if let mode { return mode }
    guard let referenceId, !referenceId.isEmpty else { return nil }
    return subscribedMode ?? referenceModes?.knownMode(for: referenceId)
  }

  private var resolvedFontSize: CGFloat {
    if let explicitFontSize {
      return fontScale.scaledSize(explicitFontSize)
    }
    return fontScale.preferredFont(for: textStyle, dynamicTypeSize: dynamicTypeSize).pointSize
  }

  private var subscriptionKey: SwarmSubscriptionKey? {
    guard needsReferenceLookup, let referenceId, let referenceModes else { return nil }
    return SwarmSubscriptionKey(storeId: ObjectIdentifier(referenceModes), objectiveId: referenceId)
  }

  var body: some View {
    let fontSize = resolvedFontSize
    let glyphSize = fontSize * SwarmGlyphDrawing.emSizeRatio
    let show = ObjectiveExecutionMode.isSwarm(effectiveMode)

    Group {
      if show {
        SwarmGlyphShape()
          .stroke(
            style: StrokeStyle(
              lineWidth: SwarmGlyphDrawing.strokeWidth(for: glyphSize),
              lineCap: .round,
              lineJoin: .round
            )
          )
          .frame(width: glyphSize, height: glyphSize)
          .padding(.trailing, trailingSpacing ? fontSize * SwarmGlyphDrawing.emTrailingGapRatio : 0)
          .accessibilityLabel(SwarmGlyphStrings.accessibilityLabel())
          .accessibilityAddTraits(.isImage)
          .accessibilityIdentifier("swarmGlyph")
      }
    }
    .onAppear { syncSubscription() }
    .onChange(of: subscriptionKey) { _, _ in syncSubscription() }
    .onDisappear { subscriptionHolder.cancel() }
  }

  private func syncSubscription() {
    subscriptionHolder.cancel()
    guard needsReferenceLookup, let referenceId, !referenceId.isEmpty, let store = referenceModes else {
      subscribedMode = nil
      return
    }
    subscribedMode = store.knownMode(for: referenceId)
    subscriptionHolder.replace(
      store.subscribe(referenceId) { nextMode in
        subscribedMode = nextMode
      }
    )
  }
}

// MARK: - Inline Title Views (Wrap & Truncate Cleanly)

/// Renders an objective title with an inline `SwarmGlyph` immediately before the title whenever
/// `mode == "swarm"` (or `referenceId` resolves to `"swarm"`).
/// Uses inline `Text(Image(...))` composition so long titles wrap and truncate gracefully across
/// single-line and multi-line layouts while matching Dynamic Type and Light/Dark foreground tint.
struct SwarmTitleView: View {
  let title: String
  let mode: String?
  let referenceId: String?
  let textStyle: UIFont.TextStyle
  let explicitFontSize: CGFloat?
  let prefix: String?
  let suffix: String?

  @Environment(\.objectiveReferenceModes) private var referenceModes
  @Environment(\.fleetFontScale) private var fontScale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.displayScale) private var displayScale
  @State private var subscribedMode: String?
  @State private var subscriptionHolder = SwarmSubscriptionHolder()

  init(
    _ title: String,
    mode: String? = nil,
    referenceId: String? = nil,
    textStyle: UIFont.TextStyle = .body,
    fontSize: CGFloat? = nil,
    prefix: String? = nil,
    suffix: String? = nil
  ) {
    self.title = title
    self.mode = mode
    self.referenceId = referenceId
    self.textStyle = textStyle
    self.explicitFontSize = fontSize
    self.prefix = prefix
    self.suffix = suffix
  }

  private var needsReferenceLookup: Bool {
    mode == nil && !(referenceId?.isEmpty ?? true)
  }

  private var effectiveMode: String? {
    if let mode { return mode }
    guard let referenceId, !referenceId.isEmpty else { return nil }
    return subscribedMode ?? referenceModes?.knownMode(for: referenceId)
  }

  private var resolvedFontSize: CGFloat {
    if let explicitFontSize {
      return explicitFontSize
    }
    return fontScale.preferredFont(for: textStyle, dynamicTypeSize: dynamicTypeSize).pointSize
  }

  private var subscriptionKey: SwarmSubscriptionKey? {
    guard needsReferenceLookup, let referenceId, let referenceModes else { return nil }
    return SwarmSubscriptionKey(storeId: ObjectIdentifier(referenceModes), objectiveId: referenceId)
  }

  var body: some View {
    let isSwarm = ObjectiveExecutionMode.isSwarm(effectiveMode)
    let composed: Text = {
      var result = prefix.map { Text(verbatim: $0) } ?? Text(verbatim: "")
      if isSwarm {
        result = result + SwarmGlyphDrawing.inlineText(fontSize: resolvedFontSize, displayScale: displayScale)
      }
      result = result + Text(verbatim: title)
      if let suffix, !suffix.isEmpty {
        result = result + Text(verbatim: suffix)
      }
      return result
    }()
    let fullText = (prefix ?? "") + title + (suffix ?? "")

    composed
      .accessibilityLabel(isSwarm ? "\(SwarmGlyphStrings.accessibilityLabel()), \(fullText)" : fullText)
      .onAppear { syncSubscription() }
      .onChange(of: subscriptionKey) { _, _ in syncSubscription() }
      .onDisappear { subscriptionHolder.cancel() }
  }

  private func syncSubscription() {
    subscriptionHolder.cancel()
    guard needsReferenceLookup, let referenceId, !referenceId.isEmpty, let store = referenceModes else {
      subscribedMode = nil
      return
    }
    subscribedMode = store.knownMode(for: referenceId)
    subscriptionHolder.replace(
      store.subscribe(referenceId) { nextMode in
        subscribedMode = nextMode
      }
    )
  }
}

/// Variant of `SwarmTitleView` for search-highlighted `AttributedString` titles.
struct SwarmAttributedTitleView: View {
  let attributed: AttributedString
  let plainTitle: String
  let mode: String?
  let referenceId: String?
  let textStyle: UIFont.TextStyle
  let explicitFontSize: CGFloat?

  @Environment(\.objectiveReferenceModes) private var referenceModes
  @Environment(\.fleetFontScale) private var fontScale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.displayScale) private var displayScale
  @State private var subscribedMode: String?
  @State private var subscriptionHolder = SwarmSubscriptionHolder()

  init(
    _ attributed: AttributedString,
    plainTitle: String,
    mode: String? = nil,
    referenceId: String? = nil,
    textStyle: UIFont.TextStyle = .body,
    fontSize: CGFloat? = nil
  ) {
    self.attributed = attributed
    self.plainTitle = plainTitle
    self.mode = mode
    self.referenceId = referenceId
    self.textStyle = textStyle
    self.explicitFontSize = fontSize
  }

  private var needsReferenceLookup: Bool {
    mode == nil && !(referenceId?.isEmpty ?? true)
  }

  private var effectiveMode: String? {
    if let mode { return mode }
    guard let referenceId, !referenceId.isEmpty else { return nil }
    return subscribedMode ?? referenceModes?.knownMode(for: referenceId)
  }

  private var resolvedFontSize: CGFloat {
    if let explicitFontSize {
      return explicitFontSize
    }
    return fontScale.preferredFont(for: textStyle, dynamicTypeSize: dynamicTypeSize).pointSize
  }

  private var subscriptionKey: SwarmSubscriptionKey? {
    guard needsReferenceLookup, let referenceId, let referenceModes else { return nil }
    return SwarmSubscriptionKey(storeId: ObjectIdentifier(referenceModes), objectiveId: referenceId)
  }

  var body: some View {
    let isSwarm = ObjectiveExecutionMode.isSwarm(effectiveMode)
    let composed: Text = isSwarm
      ? (SwarmGlyphDrawing.inlineText(fontSize: resolvedFontSize, displayScale: displayScale) + Text(attributed))
      : Text(attributed)

    composed
      .accessibilityLabel(isSwarm ? "\(SwarmGlyphStrings.accessibilityLabel()), \(plainTitle)" : plainTitle)
      .onAppear { syncSubscription() }
      .onChange(of: subscriptionKey) { _, _ in syncSubscription() }
      .onDisappear { subscriptionHolder.cancel() }
  }

  private func syncSubscription() {
    subscriptionHolder.cancel()
    guard needsReferenceLookup, let referenceId, !referenceId.isEmpty, let store = referenceModes else {
      subscribedMode = nil
      return
    }
    subscribedMode = store.knownMode(for: referenceId)
    subscriptionHolder.replace(
      store.subscribe(referenceId) { nextMode in
        subscribedMode = nextMode
      }
    )
  }
}

// MARK: - Subscription Cleanup Helpers

private struct SwarmSubscriptionKey: Equatable {
  let storeId: ObjectIdentifier
  let objectiveId: String
}

@MainActor
final class SwarmSubscriptionHolder {
  private var cancelClosure: (() -> Void)?

  func replace(_ next: @escaping () -> Void) {
    cancelClosure?()
    cancelClosure = next
  }

  func cancel() {
    cancelClosure?()
    cancelClosure = nil
  }

  deinit {
    let cleanup = cancelClosure
    cancelClosure = nil
    if let cleanup {
      Task { @MainActor in cleanup() }
    }
  }
}

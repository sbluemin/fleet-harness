import SwiftUI
import UIKit

// MARK: - Execution Mode

enum ObjectiveExecutionMode {
  static let swarm = "swarm"
  static let voyage = "voyage"
  static let solo = "solo"
  static let members = "members"

  static func isSwarm(_ mode: String?) -> Bool { mode == swarm }
  static func isVoyage(_ mode: String?) -> Bool { mode == voyage }

  /// Mirrors `runsWithoutMissions` in `execution-mode.ts`: no planning, hand-off or extension.
  static func runsWithoutMissions(_ mode: String?) -> Bool { isSwarm(mode) || isVoyage(mode) }
}

/// The mark before an objective title. Older and unknown modes have none.
enum ObjectiveGlyph: Equatable, Sendable {
  case swarm
  case voyage

  init?(mode: String?) {
    switch mode {
    case ObjectiveExecutionMode.swarm: self = .swarm
    case ObjectiveExecutionMode.voyage: self = .voyage
    default: return nil
    }
  }

  func accessibilityLabel(isKorean: Bool = FleetAppLanguage.isKorean) -> String {
    switch self {
    case .swarm: return isKorean ? "Swarm 목표" : "Swarm objective"
    case .voyage: return isKorean ? "항해 목표" : "Voyage objective"
    }
  }

  var viewBoxSize: CGFloat { self == .swarm ? 20 : 16 }
  var baseStrokeWidth: CGFloat { self == .swarm ? 1.6 : 1.35 }
}

// MARK: - Shared Vector Geometry & Rendering (SwiftUI + UIKit Canvas)

enum ObjectiveGlyphDrawing {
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

  static func makePath(_ glyph: ObjectiveGlyph, in rect: CGRect) -> CGPath {
    let path = glyph == .swarm ? swarmPath : targetPath
    var transform = CGAffineTransform(translationX: rect.minX, y: rect.minY)
      .scaledBy(x: rect.width / glyph.viewBoxSize, y: rect.height / glyph.viewBoxSize)
    return path.copy(using: &transform) ?? path
  }

  /// Three darts in a 20-unit box, from `runtime/fleet-screen/features/objectives/client/swarm-glyph.tsx`.
  nonisolated(unsafe) private static let swarmPath: CGPath = {
    let path = CGMutablePath()
    for dart in [
      [(10, 1.5), (14, 8), (10, 6.5), (6, 8)],
      [(5, 10), (8.6, 16.5), (5, 15), (1.4, 16.5)],
      [(15, 10), (18.6, 16.5), (15, 15), (11.4, 16.5)],
    ] as [[(CGFloat, CGFloat)]] {
      path.addLines(between: dart.map { CGPoint(x: $0.0, y: $0.1) })
      path.closeSubpath()
    }
    return path
  }()

  /// `TARGET_GLYPH_PATH` in a 16-unit box, from `runtime/fleet-screen/foundation/markdown/target-glyph.ts`:
  /// `M12.9 6.6A5.2 5.2 0 1 1 9.4 3.1M10.2 8a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0M8 8 13.4 2.6M10.9 2.6h2.5v2.5`
  nonisolated(unsafe) private static let targetPath: CGPath = {
    let path = CGMutablePath()
    // The open ring runs clockwise from (12.9, 6.6) to (9.4, 3.1); its centre follows from those ends and the radius.
    let centre = CGPoint(x: 7.9162, y: 8.0838)
    let start = atan2(6.6 - centre.y, 12.9 - centre.x)
    let end = atan2(3.1 - centre.y, 9.4 - centre.x)
    path.addRelativeArc(center: centre, radius: 5.2, startAngle: start, delta: 2 * .pi + end - start)
    path.addEllipse(in: CGRect(x: 5.8, y: 5.8, width: 4.4, height: 4.4))
    path.move(to: CGPoint(x: 8, y: 8))
    path.addLine(to: CGPoint(x: 13.4, y: 2.6))
    path.addLines(between: [CGPoint(x: 10.9, y: 2.6), CGPoint(x: 13.4, y: 2.6), CGPoint(x: 13.4, y: 5.1)])
    return path
  }()

  static func strokeWidth(_ glyph: ObjectiveGlyph, for size: CGFloat) -> CGFloat {
    size * (glyph.baseStrokeWidth / glyph.viewBoxSize)
  }

  /// Draws the glyph into any UIKit / CoreGraphics context (e.g. `CommodoreMapStage`).
  static func draw(
    _ glyph: ObjectiveGlyph,
    in ctx: CGContext,
    rect: CGRect,
    strokeColor: CGColor,
    lineWidthMultiplier: CGFloat = 1.0
  ) {
    let size = min(rect.width, rect.height)
    guard size > 0.1 else { return }
    ctx.saveGState()
    ctx.addPath(makePath(glyph, in: rect))
    ctx.setStrokeColor(strokeColor)
    ctx.setLineWidth(strokeWidth(glyph, for: size) * lineWidthMultiplier)
    ctx.setLineJoin(.round)
    ctx.setLineCap(.round)
    ctx.strokePath()
    ctx.restoreGState()
  }

  /// Cached template `UIImage` for crisp inline `Text(Image(uiImage:))` composition that inherits
  /// parent foreground tint in Light & Dark modes and wraps/truncates naturally with long titles.
  static func templateImage(
    _ glyph: ObjectiveGlyph,
    glyphSize: CGFloat,
    trailingGap: CGFloat,
    displayScale: CGFloat
  ) -> UIImage {
    let clampedSize = max(8, (glyphSize * 2).rounded() / 2)
    let clampedGap = max(0, (trailingGap * 2).rounded() / 2)
    let clampedScale = max(1, min(3, displayScale.rounded()))
    let key = "\(glyph)|\(clampedSize)|\(clampedGap)|\(clampedScale)" as NSString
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
      draw(glyph, in: context.cgContext, rect: glyphRect, strokeColor: UIColor.black.cgColor)
    }
    let template = rendered
      .withRenderingMode(.alwaysTemplate)
      .imageFlippedForRightToLeftLayoutDirection()
    imageCache.setObject(ImageBox(template), forKey: key)
    return template
  }

  /// Inline `Text` segment representing the glyph sized proportionally to `fontSize`.
  static func inlineText(_ glyph: ObjectiveGlyph, fontSize: CGFloat, displayScale: CGFloat) -> Text {
    let glyphSize = fontSize * emSizeRatio
    let gap = fontSize * emTrailingGapRatio
    let image = templateImage(glyph, glyphSize: glyphSize, trailingGap: gap, displayScale: displayScale)
    return Text(Image(uiImage: image).renderingMode(.template))
      .baselineOffset(fontSize * emBaselineOffsetRatio)
  }
}

// MARK: - SwiftUI Shape

struct ObjectiveGlyphShape: Shape {
  let glyph: ObjectiveGlyph

  func path(in rect: CGRect) -> Path {
    Path(ObjectiveGlyphDrawing.makePath(glyph, in: rect))
  }
}

// MARK: - Inline Title Views (Wrap & Truncate Cleanly)

/// Renders an objective title with its `ObjectiveGlyph`, if its mode has one, immediately before the title.
/// The mode comes from `mode`, or from `referenceId` in the session's `ObjectiveReferenceModesStore`.
/// Uses inline `Text(Image(...))` composition so long titles wrap and truncate gracefully across
/// single-line and multi-line layouts while matching Dynamic Type and Light/Dark foreground tint.
struct ObjectiveTitleView: View {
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
  @State private var subscriptionHolder = ObjectiveModeSubscriptionHolder()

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

  private var subscriptionKey: ObjectiveModeSubscriptionKey? {
    guard needsReferenceLookup, let referenceId, let referenceModes else { return nil }
    return ObjectiveModeSubscriptionKey(storeId: ObjectIdentifier(referenceModes), objectiveId: referenceId)
  }

  var body: some View {
    let glyph = ObjectiveGlyph(mode: effectiveMode)
    let composed: Text = {
      var result = prefix.map { Text(verbatim: $0) } ?? Text(verbatim: "")
      if let glyph {
        result = result + ObjectiveGlyphDrawing.inlineText(glyph, fontSize: resolvedFontSize, displayScale: displayScale)
      }
      result = result + Text(verbatim: title)
      if let suffix, !suffix.isEmpty {
        result = result + Text(verbatim: suffix)
      }
      return result
    }()
    let fullText = (prefix ?? "") + title + (suffix ?? "")

    composed
      .accessibilityLabel(glyph.map { "\($0.accessibilityLabel()), \(fullText)" } ?? fullText)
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

/// Variant of `ObjectiveTitleView` for search-highlighted `AttributedString` titles.
struct ObjectiveAttributedTitleView: View {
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
  @State private var subscriptionHolder = ObjectiveModeSubscriptionHolder()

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

  private var subscriptionKey: ObjectiveModeSubscriptionKey? {
    guard needsReferenceLookup, let referenceId, let referenceModes else { return nil }
    return ObjectiveModeSubscriptionKey(storeId: ObjectIdentifier(referenceModes), objectiveId: referenceId)
  }

  var body: some View {
    let glyph = ObjectiveGlyph(mode: effectiveMode)
    let composed: Text = glyph
      .map { ObjectiveGlyphDrawing.inlineText($0, fontSize: resolvedFontSize, displayScale: displayScale) + Text(attributed) }
      ?? Text(attributed)

    composed
      .accessibilityLabel(glyph.map { "\($0.accessibilityLabel()), \(plainTitle)" } ?? plainTitle)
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

private struct ObjectiveModeSubscriptionKey: Equatable {
  let storeId: ObjectIdentifier
  let objectiveId: String
}

@MainActor
final class ObjectiveModeSubscriptionHolder {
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

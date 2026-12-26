import SwiftUI
import UIKit

// Phone map renderer — a native port of 6272638ac `orbit/map-orbit-renderer.ts` with the shared
// drawing rules of `fallback/map-fallback-common.ts` (sizes, edge roles, label placement).
// It draws only when a finger moves, the data/filter/selection changes or a 320 ms focus tween runs.
// There is no idle frame loop and no auto-rotation, as on the web phone renderer.

/// Graph + fixed orbit coordinates + palette. A new instance means new data or theme and refits the view.
final class CommodoreMapLayout {
  let graph: CommodoreMapGraph
  let points: [String: CGPoint]
  let sectors: [CommodoreMapBranch: CommodoreMapSector]
  let palette: CommodoreMapPalette

  init(graph: CommodoreMapGraph, palette: CommodoreMapPalette) {
    self.graph = graph
    self.points = CommodoreMapOrbit.place(graph)
    self.sectors = CommodoreMapOrbit.sectors(graph)
    self.palette = palette
  }
}

/// Fit/focus requests travel as monotonic tokens so repeated taps on the same target still act.
struct CommodoreMapStageCommand: Equatable {
  var fitToken = 0
  var zoomSteps = 0
  var focusToken = 0
  var focusId: String? = nil
}

struct CommodoreMapStage: UIViewRepresentable {
  let layout: CommodoreMapLayout
  let visible: Set<String>
  let selection: String?
  let objectiveGlyphs: [String: ObjectiveGlyph]
  let command: CommodoreMapStageCommand
  let topInset: CGFloat
  let strings: CommodoreMapStrings
  let onTap: (String?) -> Void

  func makeUIView(context: Context) -> CommodoreMapStageView {
    let view = CommodoreMapStageView()
    view.onTap = onTap
    view.strings = strings
    view.apply(layout: layout, visible: visible, selection: selection, objectiveGlyphs: objectiveGlyphs, topInset: topInset)
    view.lastCommand = command
    return view
  }

  func updateUIView(_ view: CommodoreMapStageView, context: Context) {
    view.onTap = onTap
    view.strings = strings
    view.apply(layout: layout, visible: visible, selection: selection, objectiveGlyphs: objectiveGlyphs, topInset: topInset)
    view.run(command)
  }
}

final class CommodoreMapStageView: UIView, UIGestureRecognizerDelegate {
  private struct OrbitView: Equatable {
    var k: CGFloat = 1
    var tx: CGFloat = 0
    var ty: CGFloat = 0
    var fitK: CGFloat = 1
  }

  private struct Tween {
    let start: CFTimeInterval
    let k0: CGFloat
    let k1: CGFloat
    let tx0: CGFloat
    let ty0: CGFloat
    let focusId: String
  }

  // Constants from the orbit renderer.
  private static let radiusScale: CGFloat = 0.7
  private static let diamondTip: CGFloat = 1.25
  private static let labelMax: CGFloat = 132
  private static let focusTweenSeconds: CFTimeInterval = 0.32
  private static let densityFull: CGFloat = 96
  private static let densityMin: CGFloat = 0.5
  private static let leafSpacingRatio: CGFloat = 0.3
  private static let minLeafPx: CGFloat = 2
  private static let minNodePx: CGFloat = 3
  private static let maxNodePx: CGFloat = 22
  private static let minHitPx: CGFloat = 5
  private static let labelFocusLimit = 60
  private static let minK: CGFloat = 8
  private static let srgb = CGColorSpace(name: CGColorSpace.sRGB)
  private static let maxK: CGFloat = 400

  var onTap: ((String?) -> Void)?
  var strings = CommodoreMapStrings(isKorean: false)
  var lastCommand = CommodoreMapStageCommand()

  private var layout: CommodoreMapLayout?
  private var visible: Set<String> = []
  private var selection: String?
  private var objectiveGlyphs: [String: ObjectiveGlyph] = [:]
  private var insets = UIEdgeInsets(top: 58, left: 24, bottom: 52, right: 24)
  private var orbit = OrbitView()
  private var needsFit = true
  private var lastSize: CGSize = .zero
  private var tween: Tween?
  private var displayLink: CADisplayLink?
  private var pinchAnchor: (world: CGPoint, k: CGFloat)?

  // Per-filter derived values — computed once per data/filter change, never per frame.
  private var shownCount = 1
  private var visibleLeafCount = 0
  private var searchActive = false
  private var topicsByDegree: [String] = []
  private var labelCache: [String: (text: String, width: CGFloat)] = [:]

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
    isAccessibilityElement = false
    clipsToBounds = true

    let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
    pan.maximumNumberOfTouches = 2
    pan.delegate = self
    let pinch = UIPinchGestureRecognizer(target: self, action: #selector(handlePinch(_:)))
    pinch.delegate = self
    let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
    tap.delegate = self
    let doubleTap = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap(_:)))
    doubleTap.numberOfTapsRequired = 2
    doubleTap.delegate = self
    [pan, pinch, tap, doubleTap].forEach(addGestureRecognizer)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  deinit { displayLink?.invalidate() }

  override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil { cancelTween() }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    // `attachMapCanvas` caps the backing store at 2× — the full-stage gradients cost a third less on 3× phones.
    if let scale = window?.screen.scale { contentScaleFactor = min(2, scale) }
  }

  // MARK: Inputs

  func apply(
    layout next: CommodoreMapLayout,
    visible nextVisible: Set<String>,
    selection nextSelection: String?,
    objectiveGlyphs nextGlyphs: [String: ObjectiveGlyph] = [:],
    topInset: CGFloat
  ) {
    var dirty = false
    let nextInsets = UIEdgeInsets(top: topInset, left: 24, bottom: 52, right: 24)
    if nextInsets != insets {
      insets = nextInsets
      if abs(zoom - 1) < 0.02 && tween == nil { needsFit = true }
      dirty = true
    }
    let layoutChanged = next !== layout
    if layoutChanged {
      layout = next
      labelCache.removeAll(keepingCapacity: true)
      cancelTween()
      dirty = true
    }
    if layoutChanged || nextVisible != visible {
      visible = nextVisible
      recomputeFilterDerived()
      dirty = true
    }
    // The web renderer refits on model/palette update, not on filter changes.
    if layoutChanged { needsFit = true }
    if nextSelection != selection {
      selection = nextSelection
      dirty = true
    }
    if nextGlyphs != objectiveGlyphs {
      objectiveGlyphs = nextGlyphs
      dirty = true
    }
    if dirty { setNeedsDisplay() }
  }

  func run(_ command: CommodoreMapStageCommand) {
    defer { lastCommand = command }
    if command.fitToken != lastCommand.fitToken {
      cancelTween()
      fit()
      setNeedsDisplay()
    }
    if command.zoomSteps != lastCommand.zoomSteps {
      cancelTween()
      let center = availableRect().center
      let factor = pow(CGFloat(1.25), CGFloat(command.zoomSteps - lastCommand.zoomSteps))
      let k = min(Self.maxK, max(Self.minK, orbit.k * factor))
      let ratio = k / orbit.k
      orbit.tx = center.x + (orbit.tx - center.x) * ratio
      orbit.ty = center.y + (orbit.ty - center.y) * ratio
      orbit.k = k
      setNeedsDisplay()
    }
    if command.focusToken != lastCommand.focusToken, let id = command.focusId {
      focus(id)
    }
  }

  private func recomputeFilterDerived() {
    guard let graph = layout?.graph else { return }
    shownCount = max(1, graph.nodes.reduce(0) { $0 + (visible.contains($1.id) ? 1 : 0) })
    visibleLeafCount = graph.nodes.reduce(0) { $0 + ($1.kind == .memory && visible.contains($1.id) ? 1 : 0) }
    // Chips hide whole branches; search or the status filter hide part of one — lines ×2 only then.
    var seen: [CommodoreMapBranch: (seen: Bool, hidden: Bool)] = [:]
    for node in graph.nodes {
      guard let branch = node.branch else { continue }
      var entry = seen[branch] ?? (false, false)
      if visible.contains(node.id) { entry.seen = true } else { entry.hidden = true }
      seen[branch] = entry
    }
    searchActive = seen.values.contains { $0.seen && $0.hidden }
    topicsByDegree = graph.nodes
      .filter { $0.kind == .topic && visible.contains($0.id) }
      .map { ($0.id, graph.degree($0.id)) }
      .sorted { $0.1 != $1.1 ? $0.1 > $1.1 : $0.0 < $1.0 }
      .map(\.0)
  }

  // MARK: Geometry

  private var zoom: CGFloat { orbit.fitK > 0 ? orbit.k / orbit.fitK : 1 }

  private func availableRect() -> (center: CGPoint, width: CGFloat, height: CGFloat) {
    let w = bounds.width
    let h = bounds.height
    // `clampMapInsets` — keep at least 160 pt (or the stage) available on each axis.
    func clamp(_ a: CGFloat, _ b: CGFloat, _ size: CGFloat) -> (CGFloat, CGFloat) {
      let maxSum = max(0, size - min(size, 160))
      let sum = a + b
      let scale = sum > maxSum && sum > 0 ? maxSum / sum : 1
      return (a * scale, b * scale)
    }
    let (left, right) = clamp(insets.left, insets.right, w)
    let (top, bottom) = clamp(insets.top, insets.bottom, h)
    let availW = max(1, w - left - right)
    let availH = max(1, h - top - bottom)
    return (CGPoint(x: left + availW / 2, y: top + availH / 2), availW, availH)
  }

  private func density() -> CGFloat {
    min(1, max(Self.densityMin, sqrt(Self.densityFull / CGFloat(shownCount))))
  }

  private func leafSpacing() -> CGFloat {
    guard visibleLeafCount > 0 else { return .infinity }
    let circumference = CGFloat.pi * 2 * orbit.k * CGFloat(CommodoreMapOrbit.leafRadii.reduce(0, +))
    return circumference / CGFloat(visibleLeafCount)
  }

  /// `mapNodeRadiusPx` — core 22, hubs 10, topic 4.5, objective/memory grow with neighbours.
  private static func baseRadius(_ node: CommodoreMapNode, degree: Int) -> CGFloat {
    switch node.kind {
    case .core: 22
    case .description, .branch: 10
    case .topic: 4.5
    case .objective: 5 + min(5, CGFloat(max(0, degree)) * 0.6)
    case .memory: 3.6 + min(5, CGFloat(max(0, degree - 1)) * 0.9)
    }
  }

  private func nodeRadius(_ node: CommodoreMapNode, density: CGFloat, spacing: CGFloat, atZoom: CGFloat? = nil) -> CGFloat {
    let degree = layout?.graph.degree(node.id) ?? 0
    let enlarged: CGFloat = node.id == selection ? 1.4 : 1
    let base = Self.baseRadius(node, degree: degree) * Self.radiusScale * density * (atZoom ?? zoom) * enlarged
    let leaf = node.kind == .memory
    let capped = leaf ? min(base, spacing * Self.leafSpacingRatio) : base
    let floor = leaf ? Self.minLeafPx : node.kind == .core ? Self.minNodePx + 2 : Self.minNodePx
    return max(0.01, min(Self.maxNodePx, max(floor, capped)))
  }

  private func screen(_ world: CGPoint) -> CGPoint {
    CGPoint(x: orbit.tx + world.x * orbit.k, y: orbit.ty + world.y * orbit.k)
  }

  private func fit() {
    guard let layout, bounds.width > 0, bounds.height > 0 else { return }
    let w = bounds.width
    let h = bounds.height
    let avail = availableRect()
    let d = density()
    var maxRadius: CGFloat = 1
    var minX = CGFloat.infinity, maxX = -CGFloat.infinity, minY = CGFloat.infinity, maxY = -CGFloat.infinity
    for node in layout.graph.nodes where visible.contains(node.id) {
      guard let point = layout.points[node.id] else { continue }
      maxRadius = max(maxRadius, nodeRadius(node, density: d, spacing: .infinity, atZoom: 1))
      minX = min(minX, point.x); maxX = max(maxX, point.x)
      minY = min(minY, point.y); maxY = max(maxY, point.y)
    }
    guard minX.isFinite else {
      orbit = OrbitView(k: 1, tx: avail.center.x, ty: avail.center.y, fitK: 1)
      return
    }
    let margin = maxRadius * 1.15
    let worldW = max(1.5, maxX - minX)
    let worldH = max(1.5, maxY - minY)
    let fitW = max(avail.width, min(w, max(180, w * 0.45)))
    let fitH = max(avail.height, min(h, max(180, h * 0.45)))
    let innerW = max(1, fitW - margin * 2)
    let innerH = max(1, fitH - margin * 2)
    let k = min(Self.maxK, max(Self.minK, min(innerW / worldW, innerH / worldH)))
    orbit = OrbitView(
      k: k,
      tx: avail.center.x - (minX + maxX) / 2 * k,
      ty: avail.center.y - (minY + maxY) / 2 * k,
      fitK: k
    )
    needsFit = false
  }

  /// `focusNode` — move a node to the centre of the available stage (320 ms ease, immediate with Reduce Motion).
  private func focus(_ id: String) {
    guard let point = layout?.points[id], visible.contains(id), bounds.width > 0 else { return }
    cancelTween()
    let targetK = max(orbit.k, orbit.fitK)
    if UIAccessibility.isReduceMotionEnabled {
      let center = availableRect().center
      orbit = OrbitView(k: targetK, tx: center.x - point.x * targetK, ty: center.y - point.y * targetK, fitK: orbit.fitK)
      setNeedsDisplay()
      return
    }
    tween = Tween(start: CACurrentMediaTime(), k0: orbit.k, k1: targetK, tx0: orbit.tx, ty0: orbit.ty, focusId: id)
    let link = CADisplayLink(target: self, selector: #selector(stepTween(_:)))
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  @objc private func stepTween(_ link: CADisplayLink) {
    guard let tween, let point = layout?.points[tween.focusId] else { cancelTween(); return }
    let center = availableRect().center
    let tx1 = center.x - point.x * tween.k1
    let ty1 = center.y - point.y * tween.k1
    let t = min(1, max(0, (CACurrentMediaTime() - tween.start) / Self.focusTweenSeconds))
    let e = CGFloat(t < 0.5 ? 2 * t * t : 1 - pow(-2 * t + 2, 2) / 2)
    orbit = OrbitView(
      k: tween.k0 + (tween.k1 - tween.k0) * e,
      tx: tween.tx0 + (tx1 - tween.tx0) * e,
      ty: tween.ty0 + (ty1 - tween.ty0) * e,
      fitK: orbit.fitK
    )
    setNeedsDisplay()
    if t >= 1 { cancelTween() }
  }

  private func cancelTween() {
    displayLink?.invalidate()
    displayLink = nil
    tween = nil
  }

  // MARK: Gestures

  @objc private func handlePan(_ gesture: UIPanGestureRecognizer) {
    if gesture.state == .began { cancelTween() }
    guard gesture.state == .began || gesture.state == .changed else { return }
    let delta = gesture.translation(in: self)
    gesture.setTranslation(.zero, in: self)
    // Two fingers belong to the pinch, which already follows the moving midpoint.
    guard pinchAnchor == nil else { return }
    orbit.tx += delta.x
    orbit.ty += delta.y
    setNeedsDisplay()
  }

  @objc private func handlePinch(_ gesture: UIPinchGestureRecognizer) {
    switch gesture.state {
    case .began:
      cancelTween()
      let mid = gesture.location(in: self)
      pinchAnchor = (CGPoint(x: (mid.x - orbit.tx) / orbit.k, y: (mid.y - orbit.ty) / orbit.k), orbit.k)
    case .changed:
      guard let anchor = pinchAnchor, gesture.numberOfTouches >= 2 else { return }
      let mid = gesture.location(in: self)
      let k = min(Self.maxK, max(Self.minK, anchor.k * gesture.scale))
      orbit = OrbitView(k: k, tx: mid.x - anchor.world.x * k, ty: mid.y - anchor.world.y * k, fitK: orbit.fitK)
      setNeedsDisplay()
    default:
      pinchAnchor = nil
    }
  }

  @objc private func handleTap(_ gesture: UITapGestureRecognizer) {
    guard gesture.state == .ended else { return }
    onTap?(pick(gesture.location(in: self)))
  }

  @objc private func handleDoubleTap(_ gesture: UITapGestureRecognizer) {
    guard gesture.state == .ended else { return }
    cancelTween()
    fit()
    setNeedsDisplay()
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    other.view === self
  }

  /// If a host ever wraps the stage in a scroll view, finger moves on the stage pan the map, not the page.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
    gestureRecognizer is UIPanGestureRecognizer && other.view is UIScrollView && other is UIPanGestureRecognizer
  }

  private func pick(_ location: CGPoint) -> String? {
    guard let layout else { return nil }
    let d = density()
    let spacing = leafSpacing()
    var best: String?
    var bestDistance = CGFloat.infinity
    for node in layout.graph.nodes where visible.contains(node.id) {
      guard let world = layout.points[node.id] else { continue }
      let point = screen(world)
      let body = nodeRadius(node, density: d, spacing: spacing)
      let r = max(node.kind == .description ? body * Self.diamondTip : body, Self.minHitPx)
      let distance = hypot(point.x - location.x, point.y - location.y)
      if distance <= r && distance < bestDistance {
        best = node.id
        bestDistance = distance
      }
    }
    return best
  }

  // MARK: Drawing

  override func layoutSubviews() {
    super.layoutSubviews()
    if bounds.size != lastSize {
      lastSize = bounds.size
      needsFit = true
      setNeedsDisplay()
    }
  }

  override func draw(_ rect: CGRect) {
    guard let layout, let ctx = UIGraphicsGetCurrentContext(), bounds.width > 0, bounds.height > 0 else { return }
    if needsFit { fit() }
    let graph = layout.graph
    let rgb = layout.palette
    let light = rgb.light
    let w = bounds.width
    let h = bounds.height
    let d = density()
    let spacing = leafSpacing()

    var points: [String: CGPoint] = [:]
    points.reserveCapacity(graph.nodes.count)
    for node in graph.nodes { if let world = layout.points[node.id] { points[node.id] = screen(world) } }
    let core = points["core"]
    let focusId = selection.flatMap { visible.contains($0) && graph.contains($0) ? $0 : nil }
    let focus: Set<String>? = focusId.map { Set([$0] + (graph.adjacent[$0] ?? [])) }

    // 1) Guide layer — tone aura, branch wedge tints, polar rings, compass ticks, crosshair.
    if let core {
      let outerR = max(24, CGFloat(CommodoreMapOrbit.objectiveRadius) * orbit.k)
      let fade: CGFloat = focus != nil ? 0.4 : 1
      let auraR = outerR * 0.86
      radial(ctx, center: core, r0: 0, r1: auraR, stops: [
        (0, rgb.core, (light ? 0.08 : 0.14) * fade),
        (0.55, rgb.core, (light ? 0.025 : 0.04) * fade),
        (1, rgb.core, 0),
      ], clip: nil)
      for branch in graph.branchOrder {
        guard let sector = layout.sectors[branch] else { continue }
        let color = rgb.branch(branch)
        let pad = min(0.03, (sector.end - sector.start) * 0.15)
        let path = CGMutablePath()
        path.move(to: core)
        path.addArc(center: core, radius: outerR * 1.06, startAngle: sector.start + pad, endAngle: sector.end - pad, clockwise: false)
        path.closeSubpath()
        radial(ctx, center: core, r0: outerR * 0.08, r1: outerR * 1.06, stops: [
          (0, color, 0),
          (0.55, color, (light ? 0.068 : 0.075) * fade),
          (1, color, 0),
        ], clip: path)
      }
      let rings: [(r: Double, dash: [CGFloat]?, a: CGFloat)] = [
        (CommodoreMapOrbit.hubRadius, nil, 0.16),
        (CommodoreMapOrbit.topicRadius, [3, 5], 0.14),
        (CommodoreMapOrbit.leafRadii[1], nil, 0.15),
        (CommodoreMapOrbit.objectiveRadius, nil, 0.22),
      ]
      for ring in rings {
        strokeCircle(ctx, core, CGFloat(ring.r) * orbit.k, rgb.hair.cg(ring.a * fade), width: 1, dash: ring.dash)
      }
      ctx.saveGState()
      ctx.setStrokeColor(rgb.inkDim.cg(0.18 * fade))
      ctx.setLineWidth(0.85)
      for i in 0..<36 {
        let a = CGFloat(i) / 36 * .pi * 2
        let r0 = outerR * (i % 3 == 0 ? 0.945 : 0.968)
        let r1 = outerR * 1.01
        ctx.move(to: CGPoint(x: core.x + cos(a) * r0, y: core.y + sin(a) * r0))
        ctx.addLine(to: CGPoint(x: core.x + cos(a) * r1, y: core.y + sin(a) * r1))
      }
      ctx.strokePath()
      ctx.setStrokeColor(rgb.inkDim.cg(0.07 * fade))
      ctx.move(to: CGPoint(x: core.x - outerR * 1.04, y: core.y))
      ctx.addLine(to: CGPoint(x: core.x + outerR * 1.04, y: core.y))
      ctx.move(to: CGPoint(x: core.x, y: core.y - outerR * 1.04))
      ctx.addLine(to: CGPoint(x: core.x, y: core.y + outerR * 1.04))
      ctx.strokePath()
      ctx.restoreGState()
    }

    // 2) Curved synapses — trunk → branch → twig weight hierarchy, trunk colour transition, dark glow sheath.
    let viewport = bounds.insetBy(dx: -40, dy: -40)
    for edge in graph.edges where visible.contains(edge.from) && visible.contains(edge.to) {
      guard let a = points[edge.from], let b = points[edge.to] else { continue }
      // Off-screen culling only — the curve stays inside the a·b·control hull, covered by the 40 pt margin.
      if !viewport.intersects(CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(a.x - b.x) + 1, height: abs(a.y - b.y) + 1)) { continue }
      let role = edgeRole(graph, edge)
      let base = edgeAlpha(role)
      let touches = focus.map { $0.contains(edge.from) || $0.contains(edge.to) } ?? false
      let alpha: CGFloat = searchActive
        ? min(1, base * 2)
        : focus != nil ? (touches ? min(0.95, base * 2.4 + 0.28) : base * 0.11) : base
      let color = edgeRGB(rgb, graph, edge)
      let mid = CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)
      let control = core.map { CGPoint(x: mid.x + ($0.x - mid.x) * 0.14, y: mid.y + ($0.y - mid.y) * 0.14) } ?? mid
      let lw: CGFloat = touches ? 2.0 : role == .trunk ? 1.9 : role == .link ? 1.3 : role == .branch ? 1.2 : 0.85
      let path = CGMutablePath()
      path.move(to: a)
      path.addQuadCurve(to: b, control: control)
      ctx.saveGState()
      if edge.kind == .objective { ctx.setLineDash(phase: 0, lengths: [2.5, 3.5]) }
      ctx.setLineCap(.butt)
      if !light && (role == .trunk || touches || role == .link) {
        ctx.addPath(path)
        ctx.setStrokeColor(color.cg(alpha * 0.28))
        ctx.setLineWidth(lw + 2.8)
        ctx.strokePath()
      }
      ctx.setLineWidth(lw)
      if role == .trunk {
        ctx.addPath(path)
        ctx.replacePathWithStrokedPath()
        ctx.clip()
        let colors = [rgb.core.cg(min(1, alpha * 1.1)), color.cg(min(1, alpha))] as CFArray
        if let gradient = CGGradient(colorsSpace: Self.srgb, colors: colors, locations: [0, 1]) {
          ctx.drawLinearGradient(gradient, start: a, end: b, options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        }
      } else {
        ctx.addPath(path)
        ctx.setStrokeColor(color.cg(light ? alpha * 0.88 : alpha))
        ctx.strokePath()
      }
      ctx.restoreGState()
    }

    // 3) Optical nodes — dark bioluminescent beads / light enamel beads; shapes match the legend.
    for node in graph.nodes where visible.contains(node.id) {
      guard let point = points[node.id] else { continue }
      let r = nodeRadius(node, density: d, spacing: spacing)
      if point.x < -r * 4 || point.x > w + r * 4 || point.y < -r * 4 || point.y > h + r * 4 { continue }
      let dim = focus.map { !$0.contains(node.id) } ?? false
      let color = rgb.node(node)
      let alpha: CGFloat = 0.96 * (dim ? 0.14 : 1) * (node.stale ? 0.6 : 1) * (node.kind == .topic ? 0.78 : 1)
      let major = node.isHub

      if !light {
        if major || r >= 3.5 {
          let haloR = max(2, r * (node.kind == .core ? 3.4 : major ? 2.8 : 2.1))
          radial(ctx, center: point, r0: r * 0.2, r1: haloR, stops: [
            (0, color, (node.kind == .core ? 0.48 : major ? 0.34 : 0.22) * alpha),
            (0.45, color, 0.12 * alpha),
            (1, color, 0),
          ], clip: nil)
        }
      } else {
        ctx.saveGState()
        ctx.setFillColor(CGColor(srgbRed: 22 / 255, green: 30 / 255, blue: 44 / 255, alpha: 0.12 * alpha))
        let sy = point.y + max(0.8, r * 0.2)
        if node.kind == .description {
          ctx.addPath(diamond(CGPoint(x: point.x, y: sy), r * Self.diamondTip * 1.06))
        } else {
          ctx.addEllipse(in: CGRect(x: point.x - r * 1.06, y: sy - r * 1.06, width: r * 2.12, height: r * 2.12))
        }
        ctx.fillPath()
        ctx.restoreGState()
      }

      switch node.kind {
      case .core:
        strokeCircle(ctx, point, r * 1.38, color.cg((light ? 0.42 : 0.48) * alpha), width: 1.3, dash: nil)
        strokeCircle(ctx, point, r * 1.82, color.cg((light ? 0.22 : 0.24) * alpha), width: 1, dash: [3, 4])
        ctx.saveGState()
        ctx.setStrokeColor(color.cg(0.5 * alpha))
        ctx.setLineWidth(1)
        for k in 0..<4 {
          let ka = CGFloat(k) * .pi / 2
          ctx.move(to: CGPoint(x: point.x + cos(ka) * r * 1.25, y: point.y + sin(ka) * r * 1.25))
          ctx.addLine(to: CGPoint(x: point.x + cos(ka) * r * 1.98, y: point.y + sin(ka) * r * 1.98))
        }
        ctx.strokePath()
        ctx.restoreGState()
        bead(ctx, point, r, color, alpha, major: true, light: light)
      case .description:
        drawDiamond(ctx, point, r, color, alpha, light: light)
      case .objective:
        ctx.saveGState()
        ctx.setAlpha(alpha)
        let rect = CGRect(x: point.x - r, y: point.y - r, width: r * 2, height: r * 2)
        ctx.setFillColor(rgb.stageCore.cg(0.94))
        ctx.fillEllipse(in: rect)
        ctx.setStrokeColor(color.cg(0.92))
        ctx.setLineWidth(1.5)
        ctx.strokeEllipse(in: rect)
        let inner = max(1.4, r * 0.34)
        ctx.setFillColor(color.cg(0.92))
        ctx.fillEllipse(in: CGRect(x: point.x - inner, y: point.y - inner, width: inner * 2, height: inner * 2))
        ctx.restoreGState()
      default:
        if major { strokeCircle(ctx, point, r * 1.38, color.cg(0.46 * alpha), width: 1.15, dash: nil) }
        bead(ctx, point, r, color, alpha, major: major, light: light)
      }

      if node.fresh && !dim && node.kind != .core {
        ctx.saveGState()
        ctx.setStrokeColor(rgb.fresh.cg(light ? 0.86 : 0.92))
        ctx.setLineWidth(1.4)
        let freshR = node.kind == .description ? r * Self.diamondTip * 1.32 + 1.5 : r + 2.8
        ctx.addArc(center: point, radius: freshR, startAngle: -.pi * 0.65, endAngle: .pi * 0.6, clockwise: false)
        ctx.strokePath()
        ctx.restoreGState()
      }
      if node.stale && !dim {
        strokeCircle(ctx, point, r + 3.4, rgb.stale.cg(0.9 * 0.9), width: 1.3, dash: [2.5, 2.2])
      }
      if node.id == selection {
        let rr = node.kind == .description ? r * Self.diamondTip * 1.32 + 4.5 : r + 5.2
        ctx.saveGState()
        ctx.setStrokeColor(rgb.ink.cg(0.94))
        ctx.setLineWidth(1.8)
        for k in 0..<4 {
          let sa = CGFloat(k) * .pi / 2 + 0.24
          ctx.addArc(center: point, radius: rr, startAngle: sa, endAngle: sa + .pi / 2 - 0.48, clockwise: false)
          ctx.strokePath()
        }
        ctx.restoreGState()
      }
    }

    drawLabels(ctx, layout: layout, points: points, core: core, focus: focus, focusId: focusId, density: d, spacing: spacing)
  }

  private enum EdgeRole { case trunk, branch, twig, link, objective }

  private func edgeRole(_ graph: CommodoreMapGraph, _ edge: CommodoreMapEdge) -> EdgeRole {
    switch edge.kind {
    case .link: return .link
    case .objective: return .objective
    case .tree:
      if edge.from == "core" { return .trunk }
      return graph.node(edge.from)?.kind == .topic ? .twig : .branch
    }
  }

  private func edgeAlpha(_ role: EdgeRole) -> CGFloat {
    switch role {
    case .trunk: 0.55
    case .branch: 0.4
    case .twig: 0.26
    case .link: 0.6
    case .objective: 0.11
    }
  }

  private func edgeRGB(_ palette: CommodoreMapPalette, _ graph: CommodoreMapGraph, _ edge: CommodoreMapEdge) -> CommodoreMapRGB {
    switch edge.kind {
    case .link: return palette.link
    case .objective: return palette.inkDim
    case .tree: return graph.node(edge.to).map(palette.node) ?? palette.inkDim
    }
  }

  // MARK: Primitives

  private func radial(_ ctx: CGContext, center: CGPoint, r0: CGFloat, r1: CGFloat, stops: [(CGFloat, CommodoreMapRGB, CGFloat)], clip: CGPath?) {
    guard r1 > 0.1 else { return }
    let colors = stops.map { $0.1.cg($0.2) } as CFArray
    let locations = stops.map(\.0)
    guard let gradient = CGGradient(colorsSpace: Self.srgb, colors: colors, locations: locations) else { return }
    ctx.saveGState()
    if let clip {
      ctx.addPath(clip)
    } else {
      ctx.addEllipse(in: CGRect(x: center.x - r1, y: center.y - r1, width: r1 * 2, height: r1 * 2))
    }
    ctx.clip()
    ctx.drawRadialGradient(gradient, startCenter: center, startRadius: r0, endCenter: center, endRadius: r1, options: [])
    ctx.restoreGState()
  }

  private func strokeCircle(_ ctx: CGContext, _ center: CGPoint, _ r: CGFloat, _ color: CGColor, width: CGFloat, dash: [CGFloat]?) {
    let radius = max(r, 0.1)
    ctx.saveGState()
    ctx.setStrokeColor(color)
    ctx.setLineWidth(width)
    if let dash { ctx.setLineDash(phase: 0, lengths: dash) }
    ctx.strokeEllipse(in: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
    ctx.restoreGState()
  }

  private func diamond(_ c: CGPoint, _ tip: CGFloat) -> CGPath {
    let path = CGMutablePath()
    path.move(to: CGPoint(x: c.x, y: c.y - tip))
    path.addLine(to: CGPoint(x: c.x + tip, y: c.y))
    path.addLine(to: CGPoint(x: c.x, y: c.y + tip))
    path.addLine(to: CGPoint(x: c.x - tip, y: c.y))
    path.closeSubpath()
    return path
  }

  private func bead(_ ctx: CGContext, _ c: CGPoint, _ r: CGFloat, _ color: CommodoreMapRGB, _ a: CGFloat, major: Bool, light: Bool) {
    guard r > 0.1, a > 0.005 else { return }
    let rect = CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2)
    ctx.saveGState()
    ctx.setAlpha(min(1, a))
    if major || r >= 3.8 {
      let colors = [
        color.mix(.white, major ? 0.56 : 0.44).cg(),
        color.cg(),
        color.mix(.deep, light ? 0.28 : 0.34).cg(),
      ] as CFArray
      if let gradient = CGGradient(colorsSpace: Self.srgb, colors: colors, locations: [0, 0.48, 1]) {
        ctx.saveGState()
        ctx.addEllipse(in: rect)
        ctx.clip()
        ctx.drawRadialGradient(
          gradient,
          startCenter: CGPoint(x: c.x - r * 0.32, y: c.y - r * 0.34), startRadius: r * 0.06,
          endCenter: c, endRadius: r, options: [.drawsAfterEndLocation]
        )
        ctx.restoreGState()
      }
    } else {
      ctx.setFillColor(color.cg())
      ctx.fillEllipse(in: rect)
    }
    if light {
      ctx.setStrokeColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.72 * a))
    } else {
      ctx.setStrokeColor(color.mix(.white, 0.36).cg(major ? 0.54 : 0.32))
    }
    ctx.setLineWidth(major ? 1.15 : 0.75)
    ctx.strokeEllipse(in: rect)
    ctx.restoreGState()
  }

  private func drawDiamond(_ ctx: CGContext, _ c: CGPoint, _ r: CGFloat, _ color: CommodoreMapRGB, _ a: CGFloat, light: Bool) {
    guard r > 0.1, a > 0.005 else { return }
    let tip = r * Self.diamondTip
    ctx.saveGState()
    ctx.setAlpha(min(1, a))
    ctx.addPath(diamond(c, tip * 1.24))
    ctx.setStrokeColor(color.cg(0.5))
    ctx.setLineWidth(1.15)
    ctx.strokePath()

    let body = diamond(c, tip)
    let colors = [
      color.mix(.white, light ? 0.38 : 0.5).cg(),
      color.cg(),
      color.mix(.deep, light ? 0.24 : 0.32).cg(),
    ] as CFArray
    if let gradient = CGGradient(colorsSpace: Self.srgb, colors: colors, locations: [0, 0.5, 1]) {
      ctx.saveGState()
      ctx.addPath(body)
      ctx.clip()
      ctx.drawLinearGradient(
        gradient,
        start: CGPoint(x: c.x - tip * 0.72, y: c.y - tip * 0.72),
        end: CGPoint(x: c.x + tip * 0.72, y: c.y + tip * 0.72),
        options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
      )
      ctx.restoreGState()
    }
    let facet = CGMutablePath()
    facet.move(to: CGPoint(x: c.x, y: c.y - tip))
    facet.addLine(to: c)
    facet.addLine(to: CGPoint(x: c.x - tip, y: c.y))
    facet.closeSubpath()
    ctx.addPath(facet)
    ctx.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: light ? 0.14 : 0.18))
    ctx.fillPath()

    ctx.addPath(body)
    ctx.setStrokeColor(light ? CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.82 * a) : color.mix(.white, 0.52).cg(0.72))
    ctx.setLineWidth(1.25)
    ctx.strokePath()
    ctx.restoreGState()
  }

  // MARK: Labels (`drawMapLabels` — no pill, backdrop halo, placed outside the node's outer radius)

  private enum LabelPriority {
    static let forced: CGFloat = -1
    static let focusHub: CGFloat = 0
    static let focusNeighbor: CGFloat = 1
    static let searchHit: CGFloat = 2
    static let core: CGFloat = 3
    static let hub: CGFloat = 4
    static let dimCore: CGFloat = 5
    static let dimHub: CGFloat = 6
    static let zoomTopic: CGFloat = 7
  }

  private enum Side { case right, left, top, bottom, topRight, bottomRight, topLeft, bottomLeft }

  private struct LabelCandidate {
    let id: String
    let text: String
    let point: CGPoint
    let radius: CGFloat
    let priority: CGFloat
    let alpha: CGFloat
    let strong: Bool
    let glyph: ObjectiveGlyph?
    let prefer: Side
  }

  private func visualOuterRadius(_ node: CommodoreMapNode, _ r: CGFloat, dimmed: Bool) -> CGFloat {
    var outer = r
    switch node.kind {
    case .core: outer = max(outer, r * 1.94)
    case .description: outer = max(outer, r * Self.diamondTip * 1.26)
    case .branch: outer = max(outer, r * 1.4)
    default: break
    }
    if node.fresh && !dimmed && node.kind != .core {
      outer = max(outer, node.kind == .description ? r * Self.diamondTip * 1.32 + 2 : r + 3.6)
    }
    if node.stale && !dimmed { outer = max(outer, r + 4.4) }
    if node.id == selection {
      outer = max(outer, node.kind == .description ? r * Self.diamondTip * 1.32 + 5.6 : r + 6.4)
    }
    return outer
  }

  private func topicQuota(_ count: Int) -> Int {
    guard count > 6 else { return count }
    let z = zoom
    let n = CGFloat(count)
    if z < 1.2 { return min(4, Int((n * 0.18).rounded(.up))) }
    if z < 1.55 { return Int((n * 0.45).rounded(.up)) }
    if z < 2.0 { return Int((n * 0.75).rounded(.up)) }
    return count
  }

  private func drawLabels(
    _ ctx: CGContext,
    layout: CommodoreMapLayout,
    points: [String: CGPoint],
    core: CGPoint?,
    focus: Set<String>?,
    focusId: String?,
    density d: CGFloat,
    spacing: CGFloat
  ) {
    let graph = layout.graph
    let rgb = layout.palette
    let w = bounds.width
    let h = bounds.height

    var focusNeighbors: Set<String>? = nil
    if let focus, let focusId, focus.count <= Self.labelFocusLimit {
      var set = Set<String>()
      let activeIsLeaf = graph.node(focusId)?.isLeaf ?? false
      var extra = 0
      for id in (graph.adjacent[focusId] ?? []) where visible.contains(id) {
        guard let node = graph.node(id) else { continue }
        if node.isLeaf && !activeIsLeaf { continue }
        if extra >= 16 { break }
        set.insert(id)
        extra += 1
      }
      focusNeighbors = set
    }
    let searchLabels = focus == nil && searchActive && shownCount <= Self.labelFocusLimit
    var topicRanks: [String: Int] = [:]
    for (index, id) in topicsByDegree.prefix(topicQuota(topicsByDegree.count)).enumerated() { topicRanks[id] = index }

    var obstacles: [(id: String, point: CGPoint, radius: CGFloat)] = []
    var candidates: [LabelCandidate] = []
    for node in graph.nodes where visible.contains(node.id) {
      guard let point = points[node.id] else { continue }
      if point.x < -40 || point.x > w + 40 || point.y < -20 || point.y > h + 20 { continue }
      let r = nodeRadius(node, density: d, spacing: spacing)
      let outside = focus.map { !$0.contains(node.id) } ?? false
      let outer = visualOuterRadius(node, r, dimmed: outside)
      if node.isHub || node.id == selection || (!outside && focus != nil) {
        obstacles.append((node.id, point, outer))
      }
      guard !node.label.isEmpty else { continue }

      let inFocus = focus?.contains(node.id) ?? false
      let priority: CGFloat?
      if node.id == selection {
        priority = LabelPriority.forced
      } else if node.kind == .core {
        priority = inFocus ? LabelPriority.focusHub : outside ? LabelPriority.dimCore : LabelPriority.core
      } else if node.kind == .description || node.kind == .branch {
        priority = inFocus ? LabelPriority.focusHub : outside ? LabelPriority.dimHub : LabelPriority.hub
      } else if focusNeighbors?.contains(node.id) == true {
        priority = LabelPriority.focusNeighbor
      } else if searchLabels {
        priority = LabelPriority.searchHit
      } else if node.kind == .topic, focus == nil, let rank = topicRanks[node.id] {
        priority = LabelPriority.zoomTopic + CGFloat(rank) * 0.001
      } else {
        priority = nil
      }
      guard let priority else { continue }
      let strong = node.isHub || node.id == selection || (focusNeighbors?.contains(node.id) ?? false)
      let glyph = node.kind == .objective ? node.objectiveId.flatMap { objectiveGlyphs[$0] } : nil
      candidates.append(LabelCandidate(
        id: node.id, text: node.label, point: point, radius: outer, priority: priority,
        alpha: outside ? 0.35 : 1, strong: strong, glyph: glyph, prefer: preferSide(node, point, core)
      ))
    }

    let maxWidth = min(Self.labelMax, max(56, w * 0.42))
    let halo = rgb.stageEdge
    var placed: [CGRect] = []
    for candidate in candidates.sorted(by: { $0.priority < $1.priority }) {
      let size: CGFloat = candidate.strong ? 12.5 : 11.5
      let font = UIFont.systemFont(ofSize: size, weight: .semibold)
      let glyphSize: CGFloat = candidate.glyph != nil ? size * ObjectiveGlyphDrawing.emSizeRatio : 0
      let glyphGap: CGFloat = candidate.glyph != nil ? size * ObjectiveGlyphDrawing.emTrailingGapRatio : 0
      let prefixWidth = glyphSize + glyphGap
      let measured = truncated(candidate.text, font: font, maxWidth: max(24, maxWidth - prefixWidth))
      guard !measured.text.isEmpty, measured.width > 0, w > 8, h > 8 else { continue }
      let totalWidth = prefixWidth + measured.width
      let textHeight = size * 1.25
      let allowDiagonal = candidate.strong || candidate.priority <= LabelPriority.hub
      var chosen: CGRect?
      var fallback: (rect: CGRect, score: Int)?
      for side in sideOrder(candidate.prefer, diagonals: allowDiagonal) {
        let rect = labelRect(candidate, side: side, textWidth: totalWidth, textHeight: textHeight, width: w, height: h)
        let hitBox = rect.insetBy(dx: -1.5, dy: -1)
        let hitsSelf = circleIntersects(candidate.point, max(1, candidate.radius - 1), hitBox)
        let labelHits = placed.reduce(0) { $0 + ($1.intersects(hitBox) ? 1 : 0) }
        var obstacleHits = 0
        for obstacle in obstacles where obstacle.id != candidate.id && circleIntersects(obstacle.point, obstacle.radius + 1.5, hitBox) {
          obstacleHits += 1
        }
        if !hitsSelf && labelHits == 0 && obstacleHits == 0 {
          chosen = rect
          break
        }
        if candidate.priority < 0 {
          let score = (hitsSelf ? 1000 : 0) + obstacleHits * 10 + labelHits
          if fallback == nil || score < fallback!.score { fallback = (rect, score) }
        }
      }
      guard let rect = chosen ?? fallback?.rect else { continue }
      placed.append(rect.insetBy(dx: -1.5, dy: -1))
      let color = candidate.alpha < 1 ? rgb.inkDim : candidate.strong ? rgb.ink : rgb.inkDim
      let haloStroke = 3.2 / size * 100
      let text = measured.text as NSString
      ctx.saveGState()
      ctx.setAlpha(max(0, min(1, candidate.alpha)))
      if let glyph = candidate.glyph {
        let glyphRect = CGRect(
          x: rect.origin.x,
          y: rect.origin.y + (textHeight - glyphSize) / 2,
          width: glyphSize,
          height: glyphSize
        )
        ObjectiveGlyphDrawing.draw(glyph, in: ctx, rect: glyphRect, strokeColor: halo.cg(0.9), lineWidthMultiplier: 2.2)
        ObjectiveGlyphDrawing.draw(glyph, in: ctx, rect: glyphRect, strokeColor: color.cg())
      }
      let textOrigin = CGPoint(x: rect.origin.x + prefixWidth, y: rect.origin.y)
      UIGraphicsPushContext(ctx)
      text.draw(at: textOrigin, withAttributes: [
        .font: font,
        .strokeColor: UIColor(cgColor: halo.cg(0.9)),
        .strokeWidth: haloStroke,
      ])
      text.draw(at: textOrigin, withAttributes: [
        .font: font,
        .foregroundColor: UIColor(cgColor: color.cg()),
      ])
      UIGraphicsPopContext()
      ctx.restoreGState()
    }
  }

  private func truncated(_ text: String, font: UIFont, maxWidth: CGFloat) -> (text: String, width: CGFloat) {
    let key = "\(font.pointSize)|\(Int(maxWidth))|\(text)"
    if let cached = labelCache[key] { return cached }
    let attributes: [NSAttributedString.Key: Any] = [.font: font]
    func width(_ s: String) -> CGFloat { ceil((s as NSString).size(withAttributes: attributes).width) }
    var result = (text: text, width: width(text))
    if result.width > maxWidth {
      var chars = Array(text)
      while chars.count > 1 {
        chars.removeLast()
        let candidate = String(chars) + "…"
        let candidateWidth = width(candidate)
        if candidateWidth <= maxWidth {
          result = (candidate, candidateWidth)
          break
        }
        result = (candidate, candidateWidth)
      }
    }
    if labelCache.count > 2_000 { labelCache.removeAll(keepingCapacity: true) }
    labelCache[key] = result
    return result
  }

  private func preferSide(_ node: CommodoreMapNode, _ point: CGPoint, _ core: CGPoint?) -> Side {
    guard let core, node.kind != .core else { return .right }
    let dx = point.x - core.x
    let dy = point.y - core.y
    if abs(dx) < 12 && abs(dy) < 12 { return .right }
    if abs(dx) >= abs(dy) * 0.72 { return dx < 0 ? .left : .right }
    return dy < 0 ? .top : .bottom
  }

  private func sideOrder(_ prefer: Side, diagonals: Bool) -> [Side] {
    let cardinal: [Side]
    let diagonal: [Side]
    switch prefer {
    case .left:
      cardinal = [.left, .top, .bottom, .right]
      diagonal = [.topLeft, .bottomLeft, .topRight, .bottomRight]
    case .top:
      cardinal = [.top, .right, .left, .bottom]
      diagonal = [.topRight, .topLeft, .bottomRight, .bottomLeft]
    case .bottom:
      cardinal = [.bottom, .right, .left, .top]
      diagonal = [.bottomRight, .bottomLeft, .topRight, .topLeft]
    default:
      cardinal = [.right, .left, .top, .bottom]
      diagonal = [.bottomRight, .topRight, .bottomLeft, .topLeft]
    }
    return diagonals ? cardinal + diagonal : cardinal
  }

  private func labelRect(_ c: LabelCandidate, side: Side, textWidth: CGFloat, textHeight: CGFloat, width: CGFloat, height: CGFloat) -> CGRect {
    let offset: CGFloat = 5
    let diag = (c.radius + offset) * CGFloat(0.5).squareRoot()
    var x: CGFloat
    var y: CGFloat
    switch side {
    case .right: x = c.point.x + c.radius + offset; y = c.point.y - textHeight / 2
    case .left: x = c.point.x - c.radius - offset - textWidth; y = c.point.y - textHeight / 2
    case .top: x = c.point.x - textWidth / 2; y = c.point.y - c.radius - offset - textHeight
    case .bottom: x = c.point.x - textWidth / 2; y = c.point.y + c.radius + offset
    case .bottomRight: x = c.point.x + diag; y = c.point.y + diag
    case .topRight: x = c.point.x + diag; y = c.point.y - diag - textHeight
    case .bottomLeft: x = c.point.x - diag - textWidth; y = c.point.y + diag
    case .topLeft: x = c.point.x - diag - textWidth; y = c.point.y - diag - textHeight
    }
    x = max(4, min(width - textWidth - 4, x))
    y = max(4, min(height - textHeight - 4, y))
    return CGRect(x: x, y: y, width: textWidth, height: textHeight)
  }

  private func circleIntersects(_ c: CGPoint, _ r: CGFloat, _ rect: CGRect) -> Bool {
    let nx = max(rect.minX, min(c.x, rect.maxX))
    let ny = max(rect.minY, min(c.y, rect.maxY))
    let dx = c.x - nx
    let dy = c.y - ny
    return dx * dx + dy * dy < r * r
  }
}

/// Static stage backdrop (`.commodore-map-stage` background): radial stage gradient plus the 28 pt dot grid.
/// It does not move with pan/zoom, so it lives outside the redrawn stage view.
struct CommodoreMapStageBackdrop: View {
  let palette: CommodoreMapPalette

  var body: some View {
    Canvas { context, size in
      let rect = CGRect(origin: .zero, size: size)
      let center = CGPoint(x: size.width * 0.5, y: size.height * 0.48)
      let radius = max(size.width, size.height) * 0.74 * 0.72
      context.fill(Path(rect), with: .color(Color(cgColor: palette.stageEdge.cg())))
      context.fill(Path(rect), with: .radialGradient(
        Gradient(colors: [Color(cgColor: palette.stageCore.cg()), Color(cgColor: palette.stageEdge.cg())]),
        center: center, startRadius: 0, endRadius: radius
      ))
      let step: CGFloat = 28
      let dot = Color(cgColor: palette.stageGrid.cg(palette.stageGridAlpha))
      var x = (size.width / 2).truncatingRemainder(dividingBy: step) - step / 2
      while x < size.width + step {
        var y = (size.height / 2).truncatingRemainder(dividingBy: step) - step / 2
        while y < size.height + step {
          context.fill(Path(ellipseIn: CGRect(x: x - 1, y: y - 1, width: 2, height: 2)), with: .color(dot))
          y += step
        }
        x += step
      }
    }
    .accessibilityHidden(true)
  }
}

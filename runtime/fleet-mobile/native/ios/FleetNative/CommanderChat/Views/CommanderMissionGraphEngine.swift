import CoreGraphics
import Foundation

// MARK: - Mission Graph Layout Geometry

/// Visual tone of a dependency edge between two placed mission nodes.
enum CommanderMissionEdgeState: String, Equatable, Hashable, Sendable {
  case done
  case running
  case awaiting
  case ready
  case blocked
  case error
}

extension CommanderChatMissionNodeState {
  var restingOpacity: Double {
    switch self {
    case .blocked: return 0.84
    case .unplaced: return 0.78
    default: return 1.0
    }
  }
}

struct CommanderMissionNodeBox: Equatable, Sendable {
  let x: CGFloat
  let y: CGFloat
  let width: CGFloat
  let height: CGFloat
  let scale: CGFloat

  var scaledWidth: CGFloat { width * scale }
  var scaledHeight: CGFloat { height * scale }
  var maxX: CGFloat { x + scaledWidth }
  var maxY: CGFloat { y + scaledHeight }
}

struct CommanderMissionEdge: Equatable, Identifiable, Sendable {
  let id: String
  let from: String
  let to: String
  let state: CommanderMissionEdgeState
}

struct CommanderMissionBezierCurve: Equatable, Sendable {
  let p0: CGPoint
  let p1: CGPoint
  let p2: CGPoint
  let p3: CGPoint
}

struct CommanderMissionGraphLayout: Equatable, Sendable {
  let nodes: [String: CommanderMissionNodeBox]
  let edges: [CommanderMissionEdge]
  let scale: CGFloat
  let contentWidth: CGFloat
  let contentHeight: CGFloat
  let offsetX: CGFloat
  let offsetY: CGFloat
  let isPannable: Bool
  let panX: CGFloat
  let panY: CGFloat
  let panMinX: CGFloat
  let panMaxX: CGFloat
  let panMinY: CGFloat
  let panMaxY: CGFloat
  let overflowX: CGFloat
  let overflowY: CGFloat

  var fadeStart: Bool { overflowX > 2 && panX < panMaxX - 1 }
  var fadeEnd: Bool { overflowX > 2 && panX > panMinX + 1 }

  static let empty = CommanderMissionGraphLayout(
    nodes: [:],
    edges: [],
    scale: 1,
    contentWidth: 0,
    contentHeight: 0,
    offsetX: 0,
    offsetY: 0,
    isPannable: false,
    panX: 0,
    panY: 0,
    panMinX: 0,
    panMaxX: 0,
    panMinY: 0,
    panMaxY: 0,
    overflowX: 0,
    overflowY: 0
  )
}

// MARK: - Horizontal Dock Layout Engine

/// Pure topological layout, Bezier curve, and edge-reveal geometry for `CommanderChatMissionNode`s
/// produced by `CommanderChatModel.missionNodes` (state resolution lives solely in the data layer).
enum CommanderMissionGraphEngine {
  static let minReadableScale: CGFloat = 0.68
  static let defaultRevealMargin: CGFloat = 16

  static func isLoose(_ node: CommanderChatMissionNode) -> Bool {
    node.unplaced && !node.done
  }

  /// Topological depth per placed node with cycle protection.
  static func missionDepths(_ nodes: [CommanderChatMissionNode]) -> [String: Int] {
    let byId = Dictionary(nodes.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var depth: [String: Int] = [:]

    func depthOf(_ id: String, seen: inout Set<String>) -> Int {
      if let cached = depth[id] { return cached }
      if seen.contains(id) { return 0 }
      seen.insert(id)
      defer { seen.remove(id) }

      guard let node = byId[id], !node.prerequisites.isEmpty else {
        depth[id] = 0
        return 0
      }
      var maxParentDepth = 0
      for parentId in node.prerequisites where byId[parentId] != nil {
        maxParentDepth = max(maxParentDepth, depthOf(parentId, seen: &seen) + 1)
      }
      depth[id] = maxParentDepth
      return maxParentDepth
    }

    for node in nodes where !isLoose(node) {
      var seen: Set<String> = []
      _ = depthOf(node.id, seen: &seen)
    }
    return depth
  }

  /// Mirrors horizontal `computeMissionDockLayout` in `graph-dock-layout.ts` for the mobile bottom dock.
  static func computeHorizontalLayout(
    nodes missionNodes: [CommanderChatMissionNode],
    viewWidth: CGFloat,
    viewHeight: CGFloat,
    minimumNodeHeight: CGFloat = 0,
    panX: CGFloat = 0,
    panY: CGFloat = 0
  ) -> CommanderMissionGraphLayout {
    guard !missionNodes.isEmpty else { return .empty }

    let safeW = max(160, viewWidth)
    let safeH = max(96, viewHeight)

    var orderIndex: [String: Int] = [:]
    for (idx, node) in missionNodes.enumerated() {
      orderIndex[node.id] = idx + 1
    }

    var placed: [CommanderChatMissionNode] = []
    var loose: [CommanderChatMissionNode] = []
    for node in missionNodes {
      if isLoose(node) {
        loose.append(node)
      } else {
        placed.append(node)
      }
    }

    let placedIds = Set(placed.map(\.id))
    var prereqsById: [String: [String]] = [:]
    for node in placed {
      var seen: Set<String> = []
      let valid = node.prerequisites.filter { prereqId in
        guard prereqId != node.id, placedIds.contains(prereqId) else { return false }
        return seen.insert(prereqId).inserted
      }
      prereqsById[node.id] = valid
    }

    var depth = missionDepths(placed)
    let maxPlacedRank = placed.isEmpty ? -1 : (depth.values.max() ?? 0)
    let looseStartRank = placed.isEmpty ? 0 : maxPlacedRank + 1
    for (idx, node) in loose.enumerated() {
      depth[node.id] = looseStartRank + idx
      prereqsById[node.id] = []
    }

    let maxRank = max(0, depth.values.max() ?? 0)
    var ranks: [[CommanderChatMissionNode]] = Array(repeating: [], count: maxRank + 1)
    for node in missionNodes {
      let rank = max(0, min(maxRank, depth[node.id] ?? 0))
      ranks[rank].append(node)
    }

    var laneOrder: [String: Int] = [:]
    let indexOf: (CommanderChatMissionNode) -> Int = { orderIndex[$0.id] ?? 0 }

    ranks[0].sort { indexOf($0) < indexOf($1) }
    for (idx, node) in ranks[0].enumerated() {
      laneOrder[node.id] = idx
    }

    if maxRank >= 1 {
      for rank in 1...maxRank {
        ranks[rank].sort { a, b in
          func avgLane(_ node: CommanderChatMissionNode) -> Double {
            let parents = (prereqsById[node.id] ?? []).compactMap { laneOrder[$0] }
            guard !parents.isEmpty else { return Double.greatestFiniteMagnitude }
            let sum = parents.reduce(0, +)
            return Double(sum) / Double(parents.count)
          }
          let diff = avgLane(a) - avgLane(b)
          if abs(diff) > 0.01 { return diff < 0 }
          return indexOf(a) < indexOf(b)
        }
        for (idx, node) in ranks[rank].enumerated() {
          laneOrder[node.id] = idx
        }
      }
    }

    let maxLanes = max(1, ranks.map(\.count).max() ?? 1)
    let padX: CGFloat = 18
    let padY: CGFloat = safeH < 150 ? 10 : 18
    let innerW = max(120, safeW - padX * 2)
    let innerH = max(64, safeH - padY * 2)

    let rawNodeW = ((innerW - CGFloat(maxRank) * 44) / CGFloat(maxRank + 1)).rounded()
    let nodeW = min(186, max(152, rawNodeW))
    let nodeH = max(maxLanes == 1 ? 56 : 50, minimumNodeHeight)
    let idealRankGap: CGFloat = maxRank > 0
      ? ((innerW - CGFloat(maxRank + 1) * nodeW) / (CGFloat(maxRank) + 1.4)).rounded()
      : 44
    let rankGap = clamp(idealRankGap, min: 40, max: 76)
    let laneGap: CGFloat
    if maxLanes > 1 {
      let idealLaneGap = ((innerH - CGFloat(maxLanes) * nodeH) / CGFloat(maxLanes + 1)).rounded()
      laneGap = clamp(idealLaneGap, min: 10, max: 26)
    } else {
      laneGap = 0
    }

    let rankHeights = ranks.map { group -> CGFloat in
      CGFloat(group.count) * nodeH + CGFloat(max(0, group.count - 1)) * laneGap
    }
    let contentW = CGFloat(maxRank + 1) * nodeW + CGFloat(maxRank) * rankGap
    let contentH = max(1, rankHeights.max() ?? 1)

    var rawNodes: [String: CGRect] = [:]
    for (rank, group) in ranks.enumerated() {
      let colH = rankHeights[rank]
      let startY = (contentH - colH) / 2
      let x = CGFloat(rank) * (nodeW + rankGap)
      for (idx, node) in group.enumerated() {
        let y = startY + CGFloat(idx) * (nodeH + laneGap)
        rawNodes[node.id] = CGRect(x: x, y: y, width: nodeW, height: nodeH)
      }
    }

    let fitScale = min(1, innerW / max(1, contentW), innerH / max(1, contentH))
    let scale = max(minReadableScale, fitScale)
    let scaledW = contentW * scale
    let scaledH = contentH * scale
    let excessW = max(0, scaledW - innerW)
    let excessH = max(0, scaledH - innerH)
    let overflowX = excessW / 2
    let overflowY = excessH / 2
    let isPannable = overflowX > 2 || overflowY > 2

    let startAlignX = overflowX > 2
    let panMinX: CGFloat = overflowX > 2 ? (startAlignX ? -excessW : -overflowX) : 0
    let panMaxX: CGFloat = overflowX > 2 ? (startAlignX ? 0 : overflowX) : 0
    let panMinY: CGFloat = overflowY > 2 ? -overflowY : 0
    let panMaxY: CGFloat = overflowY > 2 ? overflowY : 0

    let clampedPanX = isPannable ? clamp(panX, min: panMinX, max: panMaxX) : 0
    let clampedPanY = isPannable ? clamp(panY, min: panMinY, max: panMaxY) : 0

    let baseOffsetX = startAlignX ? padX : (safeW - scaledW) / 2
    let baseOffsetY = (safeH - scaledH) / 2
    let offsetX = baseOffsetX + clampedPanX
    let offsetY = baseOffsetY + clampedPanY

    var boxes: [String: CommanderMissionNodeBox] = [:]
    for (id, rect) in rawNodes {
      boxes[id] = CommanderMissionNodeBox(
        x: offsetX + rect.origin.x * scale,
        y: offsetY + rect.origin.y * scale,
        width: rect.size.width,
        height: rect.size.height,
        scale: scale
      )
    }

    let stateById = Dictionary(missionNodes.map { ($0.id, $0.state) }, uniquingKeysWith: { first, _ in first })
    var edges: [CommanderMissionEdge] = []
    for node in placed {
      let toState = node.state
      for parentId in prereqsById[node.id] ?? [] {
        guard boxes[parentId] != nil else { continue }
        let fromState = stateById[parentId] ?? .blocked
        let edgeState: CommanderMissionEdgeState
        if toState == .error {
          edgeState = .error
        } else if toState == .running {
          edgeState = .running
        } else if toState == .awaiting {
          edgeState = .awaiting
        } else if fromState == .done && toState == .done {
          edgeState = .done
        } else if toState == .blocked || toState == .unplaced {
          edgeState = .blocked
        } else {
          edgeState = .ready
        }
        edges.append(CommanderMissionEdge(
          id: "\(parentId)->\(node.id)",
          from: parentId,
          to: node.id,
          state: edgeState
        ))
      }
    }

    return CommanderMissionGraphLayout(
      nodes: boxes,
      edges: edges,
      scale: scale,
      contentWidth: contentW,
      contentHeight: contentH,
      offsetX: offsetX,
      offsetY: offsetY,
      isPannable: isPannable,
      panX: clampedPanX,
      panY: clampedPanY,
      panMinX: panMinX,
      panMaxX: panMaxX,
      panMinY: panMinY,
      panMaxY: panMaxY,
      overflowX: overflowX,
      overflowY: overflowY
    )
  }

  /// Horizontal cubic Bezier curve connecting right port of `from` to left port of `to`.
  static func bezierCurve(
    from: CommanderMissionNodeBox,
    to: CommanderMissionNodeBox
  ) -> CommanderMissionBezierCurve {
    let x1 = from.maxX
    let y1 = from.y + from.scaledHeight / 2
    let x2 = to.x
    let y2 = to.y + to.scaledHeight / 2
    let dx = max(24, abs(x2 - x1) * 0.52)
    return CommanderMissionBezierCurve(
      p0: CGPoint(x: x1, y: y1),
      p1: CGPoint(x: x1 + dx, y: y1),
      p2: CGPoint(x: x2 - dx, y: y2),
      p3: CGPoint(x: x2, y: y2)
    )
  }

  /// Computes the clamped target pan `(x, y)` needed to pull a partially clipped edge node
  /// cleanly inside the dock viewport with `margin`, or `nil` if already fully visible.
  static func targetPanToReveal(
    nodeId: String,
    in layout: CommanderMissionGraphLayout,
    viewportSize: CGSize,
    margin: CGFloat = defaultRevealMargin
  ) -> CGPoint? {
    guard layout.isPannable, let box = layout.nodes[nodeId] else { return nil }
    var deltaX: CGFloat = 0
    var deltaY: CGFloat = 0

    if layout.overflowX > 2 {
      if box.x < margin {
        deltaX = margin - box.x
      } else if box.maxX > viewportSize.width - margin {
        deltaX = (viewportSize.width - margin) - box.maxX
      }
    }
    if layout.overflowY > 2 {
      if box.y < margin {
        deltaY = margin - box.y
      } else if box.maxY > viewportSize.height - margin {
        deltaY = (viewportSize.height - margin) - box.maxY
      }
    }
    guard deltaX != 0 || deltaY != 0 else { return nil }
    let nextX = layout.overflowX > 2 ? clamp(layout.panX + deltaX, min: layout.panMinX, max: layout.panMaxX) : 0
    let nextY = layout.overflowY > 2 ? clamp(layout.panY + deltaY, min: layout.panMinY, max: layout.panMaxY) : 0
    if abs(nextX - layout.panX) < 0.5 && abs(nextY - layout.panY) < 0.5 { return nil }
    return CGPoint(x: nextX, y: nextY)
  }

  private static func clamp(_ value: CGFloat, min minValue: CGFloat, max maxValue: CGFloat) -> CGFloat {
    Swift.max(minValue, Swift.min(maxValue, value))
  }
}

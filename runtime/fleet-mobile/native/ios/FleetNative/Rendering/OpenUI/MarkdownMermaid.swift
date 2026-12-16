import Foundation
import SwiftUI
import UIKit

// 순수 SwiftUI Canvas 기반 네이티브 Mermaid 파서·배치기·렌더러 — WKWebView·외부 서비스 없음.
// flowchart/graph(TD/TB/LR/RL/BT), sequenceDiagram, stateDiagram/stateDiagram-v2, pie,
// 단순 classDiagram/erDiagram을 지원하며, click href·원시 HTML 제거 및 상한을 강제한다.

enum MermaidLimits {
  static let maxNodes = 80
  static let maxEdges = 160
  static let maxLines = 400
  static let maxSourceChars = 32_768
}

enum MermaidError: Error, Equatable, Sendable {
  case empty
  case unsupported(String)
  case syntaxError
  case tooLarge
}

enum MermaidDirection: String, Equatable, Sendable {
  case td, tb, lr, rl, bt

  var isHorizontal: Bool { self == .lr || self == .rl }
  var isReversed: Bool { self == .rl || self == .bt }
}

enum MermaidNodeShape: Equatable, Sendable {
  case rect
  case rounded
  case stadium
  case diamond
  case circle
  case subroutine
  case database
  case startEnd
}

struct MermaidNode: Equatable, Sendable {
  let id: String
  var label: String
  var shape: MermaidNodeShape
  var subgraphId: String?
}

enum MermaidEdgeStyle: Equatable, Sendable {
  case solid
  case dashed
  case thick
  case open
}

struct MermaidEdge: Equatable, Sendable {
  let from: String
  let to: String
  let label: String?
  let style: MermaidEdgeStyle
}

struct MermaidSubgraph: Equatable, Sendable {
  let id: String
  let title: String
  var nodeIds: [String]
}

struct MermaidFlowchart: Equatable, Sendable {
  let kindBadge: String
  let direction: MermaidDirection
  let nodes: [MermaidNode]
  let edges: [MermaidEdge]
  let subgraphs: [MermaidSubgraph]
}

struct MermaidSequenceParticipant: Equatable, Sendable {
  let id: String
  let label: String
  let isActor: Bool
}

enum MermaidSequenceArrow: Equatable, Sendable {
  case solidArrow
  case dashedArrow
  case solidLine
  case dashedLine
  case solidCross
  case dashedCross

  var isDashed: Bool {
    switch self {
    case .dashedArrow, .dashedLine, .dashedCross: return true
    case .solidArrow, .solidLine, .solidCross: return false
    }
  }
  var isCross: Bool { self == .solidCross || self == .dashedCross }
  var hasArrow: Bool { self == .solidArrow || self == .dashedArrow }
}

enum MermaidSequenceItem: Equatable, Sendable {
  case message(from: String, to: String, text: String, arrow: MermaidSequenceArrow)
  case note(participants: [String], text: String)
  case frameStart(kind: String, label: String)
  case frameElse(label: String)
  case frameEnd
}

struct MermaidSequence: Equatable, Sendable {
  let participants: [MermaidSequenceParticipant]
  let items: [MermaidSequenceItem]
}

struct MermaidPieSlice: Equatable, Sendable {
  let label: String
  let value: Double
}

struct MermaidPie: Equatable, Sendable {
  let title: String?
  let showData: Bool
  let slices: [MermaidPieSlice]
}

enum MermaidDiagram: Equatable, Sendable {
  case flowchart(MermaidFlowchart)
  case sequence(MermaidSequence)
  case pie(MermaidPie)

  var kindBadge: String {
    switch self {
    case .flowchart(let f): return f.kindBadge
    case .sequence: return "sequence"
    case .pie: return "pie"
    }
  }

  /// 라이트박스 맞춤 배율 계산에 쓰는 다이어그램 본래 크기(pt).
  var intrinsicSize: CGSize {
    switch self {
    case .flowchart(let chart):
      return MermaidLayoutEngine.layoutFlowchart(chart).canvasSize
    case .sequence(let seq):
      return MermaidLayoutEngine.sequenceCanvasSize(seq)
    case .pie(let pie):
      return MermaidLayoutEngine.pieEstimatedSize(pie)
    }
  }
}

enum MermaidParseResult: Equatable, Sendable {
  case diagram(MermaidDiagram)
  case failure(MermaidError)
}

// MARK: - 파서

enum MermaidParser {
  private final class CacheBox: NSObject {
    let result: MermaidParseResult
    init(_ result: MermaidParseResult) { self.result = result }
  }

  nonisolated(unsafe) private static let cache: NSCache<NSString, CacheBox> = {
    let c = NSCache<NSString, CacheBox>()
    c.countLimit = 64
    return c
  }()

  static func parseCached(_ source: String) -> MermaidParseResult {
    let key = source as NSString
    if let hit = cache.object(forKey: key) { return hit.result }
    let result = parse(source)
    cache.setObject(CacheBox(result), forKey: key)
    return result
  }

  /// 라벨에서 원시 HTML 태그를 제거하고 `<br>`/`<br/>`만 줄바꿈으로 바꾼다.
  static func sanitizeLabel(_ raw: String) -> String {
    var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if (text.hasPrefix("\"") && text.hasSuffix("\"") && text.count >= 2)
        || (text.hasPrefix("'") && text.hasSuffix("'") && text.count >= 2) {
      text = String(text.dropFirst().dropLast())
    }
    text = text.replacingOccurrences(of: "<br\\s*/?>", with: "\n", options: [.regularExpression, .caseInsensitive])
    text = text.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
    return text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  static func parse(_ source: String) -> MermaidParseResult {
    guard source.utf16.count <= MermaidLimits.maxSourceChars else { return .failure(.tooLarge) }
    let normalized = source.replacingOccurrences(of: "\r\n", with: "\n")
    let rawLines = normalized.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    guard rawLines.count <= MermaidLimits.maxLines else { return .failure(.tooLarge) }

    // %% 주석과 click ... href 줄을 제거한 유효 줄 목록
    var lines: [String] = []
    for raw in rawLines {
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmed.isEmpty || trimmed.hasPrefix("%%") { continue }
      // click ... href 보안 차단
      if trimmed.lowercased().hasPrefix("click ") { continue }
      lines.append(trimmed)
    }

    guard let header = lines.first else { return .failure(.empty) }
    let lowerHeader = header.lowercased()

    if lowerHeader.hasPrefix("flowchart") || lowerHeader.hasPrefix("graph") {
      return parseFlowchart(header: header, body: Array(lines.dropFirst()), kindBadge: "flowchart")
    }
    if lowerHeader.hasPrefix("sequencediagram") {
      return parseSequence(body: Array(lines.dropFirst()))
    }
    if lowerHeader.hasPrefix("statediagram") {
      return parseStateDiagram(body: Array(lines.dropFirst()))
    }
    if lowerHeader.hasPrefix("pie") {
      return parsePie(header: header, body: Array(lines.dropFirst()))
    }
    if lowerHeader.hasPrefix("classdiagram") {
      return parseClassOrERDiagram(body: Array(lines.dropFirst()), kindBadge: "class")
    }
    if lowerHeader.hasPrefix("erdiagram") {
      return parseClassOrERDiagram(body: Array(lines.dropFirst()), kindBadge: "er")
    }

    let firstWord = header.split(whereSeparator: { $0.isWhitespace }).first.map(String.init) ?? header
    return .failure(.unsupported(firstWord))
  }

  // MARK: Flowchart / Graph

  private static func parseFlowchart(header: String, body: [String], kindBadge: String) -> MermaidParseResult {
    let parts = header.split(whereSeparator: { $0.isWhitespace }).map { String($0).lowercased() }
    let direction: MermaidDirection = {
      if parts.count >= 2, let dir = MermaidDirection(rawValue: parts[1]) { return dir }
      return .td
    }()

    var nodesById: [String: MermaidNode] = [:]
    var nodeOrder: [String] = []
    var edges: [MermaidEdge] = []
    var subgraphs: [MermaidSubgraph] = []
    var subgraphStack: [Int] = []

    func registerNode(_ spec: (id: String, label: String?, shape: MermaidNodeShape?)) -> Bool {
      let currentSub = subgraphStack.last.map { subgraphs[$0].id }
      if var existing = nodesById[spec.id] {
        if let label = spec.label, !label.isEmpty { existing.label = label }
        if let shape = spec.shape { existing.shape = shape }
        if existing.subgraphId == nil, let currentSub { existing.subgraphId = currentSub }
        nodesById[spec.id] = existing
      } else {
        guard nodeOrder.count < MermaidLimits.maxNodes else { return false }
        let node = MermaidNode(
          id: spec.id,
          label: spec.label ?? spec.id,
          shape: spec.shape ?? .rect,
          subgraphId: currentSub
        )
        nodesById[spec.id] = node
        nodeOrder.append(spec.id)
      }
      if let subIdx = subgraphStack.last, !subgraphs[subIdx].nodeIds.contains(spec.id) {
        subgraphs[subIdx].nodeIds.append(spec.id)
      }
      return true
    }

    for rawLine in body {
      // 세미콜론으로 나뉜 여러 문장 지원
      let statements = rawLine.split(separator: ";").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
      for stmt in statements {
        let lower = stmt.lowercased()
        if lower.hasPrefix("style ") || lower.hasPrefix("classdef ") || lower.hasPrefix("class ") || lower.hasPrefix("linkstyle ") || lower.hasPrefix("direction ") {
          continue
        }
        if lower.hasPrefix("subgraph") {
          let rest = stmt.dropFirst("subgraph".count).trimmingCharacters(in: .whitespaces)
          let id = "sg_\(subgraphs.count)"
          let title = sanitizeLabel(rest.isEmpty ? "Group \(subgraphs.count + 1)" : rest)
          subgraphs.append(MermaidSubgraph(id: id, title: title, nodeIds: []))
          subgraphStack.append(subgraphs.count - 1)
          continue
        }
        if lower == "end" {
          if !subgraphStack.isEmpty { subgraphStack.removeLast() }
          continue
        }

        // 체인 간선(A --> B --> C) 분해
        let chain = splitFlowEdges(stmt)
        if chain.count >= 2 {
          var prevId: String? = nil
          for item in chain {
            guard let parsed = parseNodeToken(item.nodeText) else { continue }
            guard registerNode(parsed) else { return .failure(.tooLarge) }
            if let from = prevId, let style = item.incomingStyle {
              guard edges.count < MermaidLimits.maxEdges else { return .failure(.tooLarge) }
              edges.append(MermaidEdge(from: from, to: parsed.id, label: item.incomingLabel.map(sanitizeLabel), style: style))
            }
            prevId = parsed.id
          }
        } else if let parsed = parseNodeToken(stmt) {
          guard registerNode(parsed) else { return .failure(.tooLarge) }
        }
      }
    }

    let orderedNodes = nodeOrder.compactMap { nodesById[$0] }
    guard !orderedNodes.isEmpty else { return .failure(.syntaxError) }
    return .diagram(.flowchart(MermaidFlowchart(
      kindBadge: kindBadge,
      direction: direction,
      nodes: orderedNodes,
      edges: edges,
      subgraphs: subgraphs.filter { !$0.nodeIds.isEmpty }
    )))
  }

  private struct FlowChainPart {
    let nodeText: String
    let incomingStyle: MermaidEdgeStyle?
    let incomingLabel: String?
  }

  /// `A -->|yes| B -.-> C` 또는 `A -- label --> B`를 선형 분해한다.
  private static func splitFlowEdges(_ stmt: String) -> [FlowChainPart] {
    let pattern = "(?:--\\s+([^\\n-]+?)\\s+-->|==>\\|([^|]+)\\||-->\\|([^|]+)\\||-\\.->\\|([^|]+)\\||---\\|([^|]+)\\||==>|-.->|-->|---)"
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
    let ns = stmt as NSString
    let matches = regex.matches(in: stmt, range: NSRange(location: 0, length: ns.length))
    guard !matches.isEmpty else { return [] }

    var parts: [FlowChainPart] = []
    var cursor = 0
    var pendingStyle: MermaidEdgeStyle? = nil
    var pendingLabel: String? = nil

    for m in matches {
      let nodeSlice = ns.substring(with: NSRange(location: cursor, length: m.range.location - cursor)).trimmingCharacters(in: .whitespaces)
      if !nodeSlice.isEmpty {
        parts.append(FlowChainPart(nodeText: nodeSlice, incomingStyle: pendingStyle, incomingLabel: pendingLabel))
      }
      let token = ns.substring(with: m.range)
      let style: MermaidEdgeStyle
      if token.contains("==>") { style = .thick }
      else if token.contains("-.->") { style = .dashed }
      else if token.contains("-->") { style = .solid }
      else { style = .open }

      var label: String? = nil
      for g in 1...5 {
        let r = m.range(at: g)
        if r.location != NSNotFound {
          let s = ns.substring(with: r).trimmingCharacters(in: .whitespaces)
          if !s.isEmpty { label = s }
          break
        }
      }
      pendingStyle = style
      pendingLabel = label
      cursor = m.range.location + m.range.length
    }

    let tail = ns.substring(from: cursor).trimmingCharacters(in: .whitespaces)
    if !tail.isEmpty {
      parts.append(FlowChainPart(nodeText: tail, incomingStyle: pendingStyle, incomingLabel: pendingLabel))
    }
    return parts
  }

  private static func parseNodeToken(_ raw: String) -> (id: String, label: String?, shape: MermaidNodeShape?)? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    // 노드 ID 읽기
    var idEnd = trimmed.startIndex
    while idEnd < trimmed.endIndex {
      let c = trimmed[idEnd]
      if c.isLetter || c.isNumber || c == "_" || c == "-" {
        idEnd = trimmed.index(after: idEnd)
      } else {
        break
      }
    }
    guard idEnd > trimmed.startIndex else { return nil }
    let id = String(trimmed[..<idEnd])
    let rest = String(trimmed[idEnd...]).trimmingCharacters(in: .whitespaces)
    if rest.isEmpty {
      return (id, nil, nil)
    }

    let shapePairs: [(String, String, MermaidNodeShape)] = [
      ("([", "])", .stadium),
      ("[[", "]]", .subroutine),
      ("[(", ")]", .database),
      ("((", "))", .circle),
      ("[", "]", .rect),
      ("(", ")", .rounded),
      ("{", "}", .diamond),
    ]
    for (open, close, shape) in shapePairs {
      if rest.hasPrefix(open) && rest.hasSuffix(close) && rest.count >= open.count + close.count {
        let inner = String(rest.dropFirst(open.count).dropLast(close.count))
        return (id, sanitizeLabel(inner), shape)
      }
    }
    return (id, sanitizeLabel(rest), .rect)
  }

  // MARK: Sequence Diagram

  private static func parseSequence(body: [String]) -> MermaidParseResult {
    var participants: [MermaidSequenceParticipant] = []
    var participantIds: Set<String> = []
    var items: [MermaidSequenceItem] = []

    func ensureParticipant(_ id: String, label: String? = nil, isActor: Bool = false) -> Bool {
      let cleanId = id.trimmingCharacters(in: .whitespaces)
      guard !cleanId.isEmpty else { return true }
      if !participantIds.contains(cleanId) {
        guard participants.count < MermaidLimits.maxNodes else { return false }
        participantIds.insert(cleanId)
        participants.append(MermaidSequenceParticipant(id: cleanId, label: sanitizeLabel(label ?? cleanId), isActor: isActor))
      }
      return true
    }

    let arrowPattern = "^(.+?)\\s*(-->>|->>|--x|-x|-->|->)\\s*([^:]+?)(?:\\s*:\\s*(.*))?$"
    let arrowRegex = try? NSRegularExpression(pattern: arrowPattern)

    for line in body {
      let lower = line.lowercased()
      if lower.hasPrefix("participant ") || lower.hasPrefix("actor ") {
        let isActor = lower.hasPrefix("actor ")
        let rest = String(line.dropFirst(isActor ? 6 : 12)).trimmingCharacters(in: .whitespaces)
        if let asRange = rest.range(of: " as ", options: .caseInsensitive) {
          let id = String(rest[..<asRange.lowerBound]).trimmingCharacters(in: .whitespaces)
          let label = String(rest[asRange.upperBound...]).trimmingCharacters(in: .whitespaces)
          guard ensureParticipant(id, label: label, isActor: isActor) else { return .failure(.tooLarge) }
        } else {
          guard ensureParticipant(rest, label: rest, isActor: isActor) else { return .failure(.tooLarge) }
        }
        continue
      }
      if lower.hasPrefix("note ") {
        if let colon = line.firstIndex(of: ":") {
          let targetSpec = String(line[..<colon]).dropFirst(5).trimmingCharacters(in: .whitespaces)
          let text = sanitizeLabel(String(line[line.index(after: colon)...]))
          let cleanedTargets = targetSpec
            .replacingOccurrences(of: "^(left of|right of|over)\\s+", with: "", options: [.regularExpression, .caseInsensitive])
            .split(separator: ",")
            .map { String($0).trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
          for p in cleanedTargets {
            guard ensureParticipant(p) else { return .failure(.tooLarge) }
          }
          items.append(.note(participants: cleanedTargets, text: text))
        }
        continue
      }
      if lower.hasPrefix("loop ") || lower.hasPrefix("alt ") || lower.hasPrefix("opt ") || lower.hasPrefix("par ") {
        let firstSpace = line.firstIndex(of: " ") ?? line.endIndex
        let kind = String(line[..<firstSpace]).uppercased()
        let label = sanitizeLabel(String(line[firstSpace...]))
        items.append(.frameStart(kind: kind, label: label))
        continue
      }
      if lower.hasPrefix("else") {
        let label = sanitizeLabel(String(line.dropFirst(4)))
        items.append(.frameElse(label: label))
        continue
      }
      if lower == "end" {
        items.append(.frameEnd)
        continue
      }
      if lower.hasPrefix("activate ") || lower.hasPrefix("deactivate ") || lower.hasPrefix("autonumber") || lower.hasPrefix("title ") {
        continue
      }
      if let regex = arrowRegex,
         let m = regex.firstMatch(in: line, range: NSRange(location: 0, length: (line as NSString).length)) {
        let ns = line as NSString
        let from = ns.substring(with: m.range(at: 1)).trimmingCharacters(in: .whitespaces)
        let arrowStr = ns.substring(with: m.range(at: 2))
        let to = ns.substring(with: m.range(at: 3)).trimmingCharacters(in: .whitespaces)
        let msg = m.range(at: 4).location != NSNotFound ? sanitizeLabel(ns.substring(with: m.range(at: 4))) : ""
        guard ensureParticipant(from), ensureParticipant(to) else { return .failure(.tooLarge) }
        guard items.count < MermaidLimits.maxEdges else { return .failure(.tooLarge) }
        let arrow: MermaidSequenceArrow = {
          switch arrowStr {
          case "->>": return .solidArrow
          case "-->>": return .dashedArrow
          case "-x": return .solidCross
          case "--x": return .dashedCross
          case "-->": return .dashedLine
          default: return .solidLine
          }
        }()
        items.append(.message(from: from, to: to, text: msg, arrow: arrow))
      }
    }

    guard !participants.isEmpty, !items.isEmpty else { return .failure(.syntaxError) }
    return .diagram(.sequence(MermaidSequence(participants: participants, items: items)))
  }

  // MARK: State Diagram

  private static func parseStateDiagram(body: [String]) -> MermaidParseResult {
    var nodesById: [String: MermaidNode] = [:]
    var nodeOrder: [String] = []
    var edges: [MermaidEdge] = []

    func register(_ id: String, label: String? = nil, shape: MermaidNodeShape = .rounded) -> Bool {
      if var existing = nodesById[id] {
        if let label, !label.isEmpty { existing.label = label }
        nodesById[id] = existing
        return true
      }
      guard nodeOrder.count < MermaidLimits.maxNodes else { return false }
      nodesById[id] = MermaidNode(id: id, label: label ?? id, shape: shape, subgraphId: nil)
      nodeOrder.append(id)
      return true
    }

    let stateAliasRegex = try? NSRegularExpression(pattern: "^state\\s+\"([^\"]+)\"\\s+as\\s+([A-Za-z0-9_-]+)$", options: [.caseInsensitive])
    let transitionRegex = try? NSRegularExpression(pattern: "^(\\[\\*\\]|[A-Za-z0-9_-]+)\\s*-->\\s*(\\[\\*\\]|[A-Za-z0-9_-]+)(?:\\s*:\\s*(.*))?$")

    for line in body {
      let ns = line as NSString
      let full = NSRange(location: 0, length: ns.length)
      if let regex = stateAliasRegex, let m = regex.firstMatch(in: line, range: full) {
        let label = sanitizeLabel(ns.substring(with: m.range(at: 1)))
        let id = ns.substring(with: m.range(at: 2))
        guard register(id, label: label, shape: .rounded) else { return .failure(.tooLarge) }
        continue
      }
      if let regex = transitionRegex, let m = regex.firstMatch(in: line, range: full) {
        let rawFrom = ns.substring(with: m.range(at: 1))
        let rawTo = ns.substring(with: m.range(at: 2))
        let label = m.range(at: 3).location != NSNotFound ? sanitizeLabel(ns.substring(with: m.range(at: 3))) : nil
        let fromId = rawFrom == "[*]" ? "__start__" : rawFrom
        let toId = rawTo == "[*]" ? "__end__" : rawTo
        guard register(fromId, label: fromId == "__start__" ? "" : nil, shape: fromId == "__start__" ? .startEnd : .rounded),
              register(toId, label: toId == "__end__" ? "" : nil, shape: toId == "__end__" ? .startEnd : .rounded) else {
          return .failure(.tooLarge)
        }
        guard edges.count < MermaidLimits.maxEdges else { return .failure(.tooLarge) }
        edges.append(MermaidEdge(from: fromId, to: toId, label: label?.isEmpty == false ? label : nil, style: .solid))
      }
    }

    let ordered = nodeOrder.compactMap { nodesById[$0] }
    guard !ordered.isEmpty else { return .failure(.syntaxError) }
    return .diagram(.flowchart(MermaidFlowchart(
      kindBadge: "state",
      direction: .td,
      nodes: ordered,
      edges: edges,
      subgraphs: []
    )))
  }

  // MARK: Pie Chart

  private static func parsePie(header: String, body: [String]) -> MermaidParseResult {
    let showData = header.lowercased().contains("showdata")
    var title: String? = nil
    var slices: [MermaidPieSlice] = []
    let sliceRegex = try? NSRegularExpression(pattern: "^\"([^\"]+)\"\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)$")

    for line in body {
      if line.lowercased().hasPrefix("title ") {
        title = sanitizeLabel(String(line.dropFirst(6)))
        continue
      }
      let ns = line as NSString
      if let regex = sliceRegex,
         let m = regex.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)) {
        let label = sanitizeLabel(ns.substring(with: m.range(at: 1)))
        if let value = Double(ns.substring(with: m.range(at: 2))), value.isFinite, value > 0 {
          guard slices.count < MermaidLimits.maxNodes else { return .failure(.tooLarge) }
          slices.append(MermaidPieSlice(label: label, value: value))
        }
      }
    }

    guard !slices.isEmpty else { return .failure(.syntaxError) }
    return .diagram(.pie(MermaidPie(title: title, showData: showData, slices: slices)))
  }

  // MARK: Class / ER Diagram (경량 관계 그래프)

  private static func parseClassOrERDiagram(body: [String], kindBadge: String) -> MermaidParseResult {
    var nodesById: [String: MermaidNode] = [:]
    var nodeOrder: [String] = []
    var edges: [MermaidEdge] = []

    func register(_ id: String) -> Bool {
      let clean = sanitizeLabel(id)
      guard !clean.isEmpty else { return true }
      if nodesById[clean] != nil { return true }
      guard nodeOrder.count < MermaidLimits.maxNodes else { return false }
      nodesById[clean] = MermaidNode(id: clean, label: clean, shape: .rect, subgraphId: nil)
      nodeOrder.append(clean)
      return true
    }

    let relPattern = "^([A-Za-z0-9_-]+)\\s*(<\\|--|--\\|>|\\*--|o--|-->|<--|\\.{2}>|<\\.{2}|\\|\\|--o\\{|\\}o--\\|\\||\\|\\|--\\|\\||\\}o--o\\{|--|\\.\\.)\\s*([A-Za-z0-9_-]+)(?:\\s*:\\s*(.*))?$"
    let relRegex = try? NSRegularExpression(pattern: relPattern)

    for line in body {
      let ns = line as NSString
      if let regex = relRegex,
         let m = regex.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)) {
        let left = ns.substring(with: m.range(at: 1))
        let op = ns.substring(with: m.range(at: 2))
        let right = ns.substring(with: m.range(at: 3))
        let label = m.range(at: 4).location != NSNotFound ? sanitizeLabel(ns.substring(with: m.range(at: 4))) : nil
        guard register(left), register(right) else { return .failure(.tooLarge) }
        guard edges.count < MermaidLimits.maxEdges else { return .failure(.tooLarge) }
        let style: MermaidEdgeStyle = op.contains("..") ? .dashed : .solid
        edges.append(MermaidEdge(from: left, to: right, label: label?.isEmpty == false ? label : nil, style: style))
      } else if line.lowercased().hasPrefix("class ") {
        let name = String(line.dropFirst(6)).split(whereSeparator: { $0.isWhitespace || $0 == "{" }).first.map(String.init) ?? ""
        if !name.isEmpty {
          guard register(name) else { return .failure(.tooLarge) }
        }
      }
    }

    let ordered = nodeOrder.compactMap { nodesById[$0] }
    guard !ordered.isEmpty else { return .failure(.syntaxError) }
    return .diagram(.flowchart(MermaidFlowchart(
      kindBadge: kindBadge,
      direction: .td,
      nodes: ordered,
      edges: edges,
      subgraphs: []
    )))
  }
}

// MARK: - 레이아웃 계산 (순환 안전 계층 배치)

struct MermaidFlowLayoutResult: Sendable {
  let frames: [String: CGRect]
  let subgraphFrames: [(title: String, rect: CGRect)]
  let canvasSize: CGSize
}

enum MermaidLayoutEngine {
  static func layoutFlowchart(_ chart: MermaidFlowchart) -> MermaidFlowLayoutResult {
    // 1) 순환 안전 계층(layer) 배정: 진입 차수 기반 BFS + 순환 잔여 노드 처리
    var adj: [String: [String]] = [:]
    var inDegree: [String: Int] = [:]
    for node in chart.nodes {
      adj[node.id] = []
      inDegree[node.id] = 0
    }
    for edge in chart.edges where edge.from != edge.to {
      adj[edge.from, default: []].append(edge.to)
      inDegree[edge.to, default: 0] += 1
    }

    var layerOf: [String: Int] = [:]
    var queue: [String] = chart.nodes.filter { (inDegree[$0.id] ?? 0) == 0 }.map(\.id)
    if queue.isEmpty, let first = chart.nodes.first {
      queue = [first.id]
    }
    var visited: Set<String> = []
    for id in queue {
      layerOf[id] = 0
      visited.insert(id)
    }

    var head = 0
    while head < queue.count {
      let current = queue[head]
      head += 1
      let currentLayer = layerOf[current] ?? 0
      for next in adj[current] ?? [] {
        if !visited.contains(next) {
          visited.insert(next)
          layerOf[next] = currentLayer + 1
          queue.append(next)
        } else {
          // 역방향(순환) 간선이 아닐 때만 계층을 뒤로 밀되, 상한으로 순환 무한 증가 차단
          let candidate = currentLayer + 1
          if candidate <= chart.nodes.count, let existing = layerOf[next], candidate > existing {
            // 순환 여부는 간단히 next -> current 도달 대신 단조 상한(node count)으로 안전하게 제한
            if !(adj[next]?.contains(current) == true) {
              layerOf[next] = min(candidate, chart.nodes.count)
            }
          }
        }
      }
    }
    // 연결되지 않은 컴포넌트 처리
    for node in chart.nodes where layerOf[node.id] == nil {
      layerOf[node.id] = 0
    }

    var maxLayer = layerOf.values.max() ?? 0
    if chart.direction.isReversed {
      for (id, layer) in layerOf {
        layerOf[id] = maxLayer - layer
      }
    }
    maxLayer = layerOf.values.max() ?? 0

    var buckets: [[MermaidNode]] = Array(repeating: [], count: maxLayer + 1)
    for node in chart.nodes {
      let l = min(max(0, layerOf[node.id] ?? 0), maxLayer)
      buckets[l].append(node)
    }

    // 2) 노드 크기 추정
    var sizes: [String: CGSize] = [:]
    for node in chart.nodes {
      if node.shape == .startEnd {
        sizes[node.id] = CGSize(width: 22, height: 22)
        continue
      }
      let lines = node.label.split(separator: "\n", omittingEmptySubsequences: false)
      let maxChars = lines.map(\.count).max() ?? 1
      let w = max(84, min(200, CGFloat(maxChars) * 8.4 + 28))
      let h = max(38, CGFloat(lines.count) * 18 + 18)
      if node.shape == .diamond {
        sizes[node.id] = CGSize(width: max(w + 26, 112), height: max(h + 22, 62))
      } else if node.shape == .circle {
        let d = max(64, min(132, max(w * 0.85, h + 22)))
        sizes[node.id] = CGSize(width: d, height: d)
      } else {
        sizes[node.id] = CGSize(width: w, height: h)
      }
    }

    let pad: CGFloat = 24
    let layerGap: CGFloat = 56
    let siblingGap: CGFloat = 24
    var frames: [String: CGRect] = [:]

    if chart.direction.isHorizontal {
      var x = pad
      var maxY: CGFloat = pad
      for bucket in buckets where !bucket.isEmpty {
        let colWidth = bucket.compactMap { sizes[$0.id]?.width }.max() ?? 90
        var y = pad
        for node in bucket {
          let sz = sizes[node.id] ?? CGSize(width: 90, height: 40)
          let rect = CGRect(x: x + (colWidth - sz.width) / 2, y: y, width: sz.width, height: sz.height)
          frames[node.id] = rect
          y += sz.height + siblingGap
          maxY = max(maxY, rect.maxY)
        }
        x += colWidth + layerGap
      }
      let subFrames = computeSubgraphFrames(chart.subgraphs, nodeFrames: frames)
      let totalW = max(240, x - layerGap + pad)
      let totalH = max(120, maxY + pad)
      return MermaidFlowLayoutResult(frames: frames, subgraphFrames: subFrames, canvasSize: CGSize(width: totalW, height: totalH))
    } else {
      var y = pad
      var maxX: CGFloat = pad
      for bucket in buckets where !bucket.isEmpty {
        let rowHeight = bucket.compactMap { sizes[$0.id]?.height }.max() ?? 40
        var x = pad
        for node in bucket {
          let sz = sizes[node.id] ?? CGSize(width: 90, height: 40)
          let rect = CGRect(x: x, y: y + (rowHeight - sz.height) / 2, width: sz.width, height: sz.height)
          frames[node.id] = rect
          x += sz.width + siblingGap
          maxX = max(maxX, rect.maxX)
        }
        y += rowHeight + layerGap
      }
      let subFrames = computeSubgraphFrames(chart.subgraphs, nodeFrames: frames)
      let totalW = max(240, maxX + pad)
      let totalH = max(120, y - layerGap + pad)
      return MermaidFlowLayoutResult(frames: frames, subgraphFrames: subFrames, canvasSize: CGSize(width: totalW, height: totalH))
    }
  }

  private static func computeSubgraphFrames(_ subgraphs: [MermaidSubgraph], nodeFrames: [String: CGRect]) -> [(title: String, rect: CGRect)] {
    var out: [(String, CGRect)] = []
    for sg in subgraphs {
      let rects = sg.nodeIds.compactMap { nodeFrames[$0] }
      guard var union = rects.first else { continue }
      for r in rects.dropFirst() { union = union.union(r) }
      let expanded = CGRect(x: union.minX - 12, y: union.minY - 26, width: union.width + 24, height: union.height + 38)
      out.append((sg.title, expanded))
    }
    return out
  }

  static func sequenceCanvasSize(_ seq: MermaidSequence) -> CGSize {
    let colWidth: CGFloat = 128
    let pad: CGFloat = 20
    let headerH: CGFloat = 38
    let rowH: CGFloat = 44
    let width = max(260, CGFloat(seq.participants.count) * colWidth + pad * 2)
    let height = max(140, headerH + CGFloat(seq.items.count) * rowH + pad * 2 + 24)
    return CGSize(width: width, height: height)
  }

  static func pieEstimatedSize(_ pie: MermaidPie) -> CGSize {
    let pieSize: CGFloat = 156
    let maxLabelChars = pie.slices.map(\.label.count).max() ?? 6
    let valueWidth: CGFloat = pie.showData ? 76 : 40
    let legendWidth = max(140, CGFloat(maxLabelChars) * 9.5 + valueWidth + 28)
    let totalW = pieSize + 18 + legendWidth + 24
    let legendH = CGFloat(pie.slices.count) * 22
    let titleH: CGFloat = (pie.title?.isEmpty == false) ? 26 : 0
    let totalH = max(pieSize, legendH) + titleH + 24
    return CGSize(width: totalW, height: totalH)
  }

  /// 뷰포트 안에 다이어그램 전체가 여유 있게 들어오는 맞춤 배율(0.2...2.5 클램핑).
  static func fitScale(
    intrinsic: CGSize,
    viewport: CGSize,
    padding: CGFloat = 32,
    minScale: CGFloat = 0.2,
    maxScale: CGFloat = 2.5
  ) -> CGFloat {
    guard viewport.width > 1, viewport.height > 1 else { return 1.0 }
    let availW = max(1, viewport.width - padding)
    let availH = max(1, viewport.height - padding)
    let raw = min(availW / max(1, intrinsic.width), availH / max(1, intrinsic.height))
    return min(maxScale, max(minScale, raw))
  }
}

// MARK: - SwiftUI Canvas 렌더러 및 카드 뷰

struct MermaidBlockView: View {
  let source: String
  let labels: OpenUILabels
  let fontSize: CGFloat
  let foreground: Color

  @State private var showSource = false
  @State private var showLightbox = false
  @State private var copied = false
  @Environment(\.colorScheme) private var colorScheme

  var body: some View {
    let result = MermaidParser.parseCached(source)
    VStack(alignment: .leading, spacing: 8) {
      switch result {
      case .diagram(let diagram):
        diagramCard(diagram)
      case .failure(let error):
        failureCard(error)
      }
    }
    .fullScreenCover(isPresented: $showLightbox) {
      if case .diagram(let diagram) = MermaidParser.parseCached(source) {
        MermaidLightboxView(diagram: diagram, labels: labels) {
          showLightbox = false
        }
      }
    }
  }

  private func diagramCard(_ diagram: MermaidDiagram) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        Text("Mermaid")
          .font(.system(size: max(11, fontSize * 0.74), weight: .semibold, design: .monospaced))
          .foregroundStyle(.secondary)
        Text(diagram.kindBadge)
          .font(.system(size: max(10, fontSize * 0.68), weight: .medium))
          .foregroundStyle(.secondary)
          .padding(.horizontal, 6)
          .padding(.vertical, 1.5)
          .background(OpenUIStyle.surface, in: Capsule())
        Spacer(minLength: 4)
        Button {
          showSource.toggle()
        } label: {
          Text(showSource ? labels.mermaidHideSource : labels.mermaidSource)
            .font(.system(size: max(11, fontSize * 0.72), weight: .medium))
            .foregroundStyle(.secondary)
        }
        .buttonStyle(.plain)

        Button {
          UIPasteboard.general.string = source
          copied = true
        } label: {
          Text(copied ? labels.copied : labels.copy)
            .font(.system(size: max(11, fontSize * 0.72), weight: .medium))
            .foregroundStyle(.secondary)
        }
        .buttonStyle(.plain)

        Button {
          showLightbox = true
        } label: {
          HStack(spacing: 3) {
            Image(systemName: "arrow.up.left.and.arrow.down.right")
              .font(.system(size: max(10, fontSize * 0.68), weight: .medium))
            Text(labels.mermaidExpand)
              .font(.system(size: max(11, fontSize * 0.72), weight: .medium))
          }
          .foregroundStyle(OpenUIStyle.control)
        }
        .buttonStyle(.plain)
      }

      ScrollView(.horizontal, showsIndicators: true) {
        MermaidCanvasView(diagram: diagram, isDark: colorScheme == .dark)
          .contentShape(Rectangle())
          .onTapGesture { showLightbox = true }
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      if showSource {
        OpenUICodeBlockView(language: "mermaid", content: source, labels: labels, fontSize: fontSize, foreground: foreground)
      }
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(OpenUIStyle.stroke, lineWidth: 0.5))
  }

  private func failureCard(_ error: MermaidError) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .top, spacing: 8) {
        Image(systemName: "exclamationmark.triangle")
          .foregroundStyle(.orange)
        VStack(alignment: .leading, spacing: 2) {
          Text(labels.mermaidUnavailableTitle)
            .font(.system(size: fontSize * 0.88, weight: .semibold))
          Text(labels.mermaidErrorDetail(error))
            .font(.system(size: fontSize * 0.8))
            .foregroundStyle(.secondary)
        }
        Spacer(minLength: 4)
        Button {
          UIPasteboard.general.string = source
          copied = true
        } label: {
          Text(copied ? labels.copied : labels.copy)
            .font(.system(size: max(11, fontSize * 0.72), weight: .medium))
            .foregroundStyle(.secondary)
        }
        .buttonStyle(.plain)
      }
      DisclosureGroup(isExpanded: $showSource) {
        OpenUICodeBlockView(language: "mermaid", content: source, labels: labels, fontSize: fontSize, foreground: foreground)
      } label: {
        Text(labels.showSource)
          .font(.system(size: fontSize * 0.78, weight: .medium))
          .foregroundStyle(.secondary)
      }
      .tint(.secondary)
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(OpenUIStyle.stroke, lineWidth: 0.5))
  }
}

struct MermaidCanvasView: View {
  let diagram: MermaidDiagram
  let isDark: Bool

  var body: some View {
    switch diagram {
    case .flowchart(let chart):
      flowchartCanvas(chart)
    case .sequence(let seq):
      sequenceCanvas(seq)
    case .pie(let pie):
      pieCanvas(pie)
    }
  }

  private var nodeFill: Color { isDark ? Color(white: 0.16) : Color(white: 0.97) }
  private var nodeStroke: Color { isDark ? Color(white: 0.48) : Color(white: 0.35) }
  private var edgeColor: Color { isDark ? Color(white: 0.68) : Color(white: 0.38) }
  private var inkColor: Color { isDark ? Color(white: 0.94) : Color(white: 0.12) }
  private var pillFill: Color { isDark ? Color(white: 0.12) : Color.white }
  private var subgraphFill: Color { isDark ? Color.white.opacity(0.04) : Color.black.opacity(0.03) }

  private func flowchartCanvas(_ chart: MermaidFlowchart) -> some View {
    let layout = MermaidLayoutEngine.layoutFlowchart(chart)
    return Canvas { context, _ in
      // 1) Subgraph 배경
      for sg in layout.subgraphFrames {
        let path = Path(roundedRect: sg.rect, cornerRadius: 10)
        context.fill(path, with: .color(subgraphFill))
        context.stroke(path, with: .color(nodeStroke.opacity(0.45)), style: StrokeStyle(lineWidth: 1, dash: [5, 4]))
        let titleText = Text(verbatim: sg.title).font(.system(size: 11, weight: .semibold)).foregroundColor(inkColor.opacity(0.75))
        context.draw(titleText, at: CGPoint(x: sg.rect.minX + 10, y: sg.rect.minY + 12), anchor: .leading)
      }

      // 2) 간선
      for edge in chart.edges {
        guard let fromRect = layout.frames[edge.from], let toRect = layout.frames[edge.to] else { continue }
        let (start, end) = edgeAnchors(from: fromRect, to: toRect, horizontal: chart.direction.isHorizontal)
        var path = Path()
        path.move(to: start)
        if edge.from == edge.to {
          path.addCurve(
            to: CGPoint(x: fromRect.maxX, y: fromRect.midY + 8),
            control1: CGPoint(x: fromRect.maxX + 32, y: fromRect.minY - 12),
            control2: CGPoint(x: fromRect.maxX + 32, y: fromRect.maxY + 12)
          )
        } else {
          let mid = CGPoint(x: (start.x + end.x) / 2, y: (start.y + end.y) / 2)
          if chart.direction.isHorizontal {
            path.addCurve(to: end, control1: CGPoint(x: mid.x, y: start.y), control2: CGPoint(x: mid.x, y: end.y))
          } else {
            path.addCurve(to: end, control1: CGPoint(x: start.x, y: mid.y), control2: CGPoint(x: end.x, y: mid.y))
          }
        }
        let lineWidth: CGFloat = edge.style == .thick ? 2.4 : 1.35
        let dash: [CGFloat] = edge.style == .dashed ? [5, 4] : []
        context.stroke(path, with: .color(edgeColor), style: StrokeStyle(lineWidth: lineWidth, lineCap: .round, dash: dash))

        if edge.style != .open {
          drawArrowHead(context: &context, from: start, to: end, color: edgeColor)
        }

        if let label = edge.label, !label.isEmpty {
          let mid = CGPoint(x: (start.x + end.x) / 2, y: (start.y + end.y) / 2)
          let pillW = max(28, CGFloat(label.count) * 7.2 + 12)
          let pillRect = CGRect(x: mid.x - pillW / 2, y: mid.y - 9, width: pillW, height: 18)
          let pillPath = Path(roundedRect: pillRect, cornerRadius: 6)
          context.fill(pillPath, with: .color(pillFill))
          context.stroke(pillPath, with: .color(edgeColor.opacity(0.35)), lineWidth: 0.75)
          context.draw(Text(verbatim: label).font(.system(size: 10.5, weight: .medium)).foregroundColor(inkColor), at: mid, anchor: .center)
        }
      }

      // 3) 노드
      for node in chart.nodes {
        guard let rect = layout.frames[node.id] else { continue }
        drawNodeShape(context: &context, node: node, rect: rect)
        if node.shape != .startEnd {
          let text = Text(verbatim: node.label)
            .font(.system(size: 12, weight: .medium))
            .foregroundColor(inkColor)
          let resolved = context.resolve(text)
          context.draw(resolved, at: CGPoint(x: rect.midX, y: rect.midY), anchor: .center)
        }
      }
    }
    .frame(width: layout.canvasSize.width, height: layout.canvasSize.height)
  }

  private func drawNodeShape(context: inout GraphicsContext, node: MermaidNode, rect: CGRect) {
    switch node.shape {
    case .startEnd:
      let circle = Path(ellipseIn: rect)
      context.fill(circle, with: .color(inkColor))
    case .rect:
      let p = Path(roundedRect: rect, cornerRadius: 4)
      context.fill(p, with: .color(nodeFill))
      context.stroke(p, with: .color(nodeStroke), lineWidth: 1.2)
    case .rounded:
      let p = Path(roundedRect: rect, cornerRadius: 10)
      context.fill(p, with: .color(nodeFill))
      context.stroke(p, with: .color(nodeStroke), lineWidth: 1.2)
    case .stadium:
      let p = Path(roundedRect: rect, cornerRadius: rect.height / 2)
      context.fill(p, with: .color(nodeFill))
      context.stroke(p, with: .color(nodeStroke), lineWidth: 1.2)
    case .circle:
      let p = Path(ellipseIn: rect)
      context.fill(p, with: .color(nodeFill))
      context.stroke(p, with: .color(nodeStroke), lineWidth: 1.2)
    case .diamond:
      var p = Path()
      p.move(to: CGPoint(x: rect.midX, y: rect.minY))
      p.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
      p.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
      p.addLine(to: CGPoint(x: rect.minX, y: rect.midY))
      p.closeSubpath()
      context.fill(p, with: .color(nodeFill))
      context.stroke(p, with: .color(nodeStroke), lineWidth: 1.2)
    case .subroutine:
      let p = Path(roundedRect: rect, cornerRadius: 4)
      context.fill(p, with: .color(nodeFill))
      context.stroke(p, with: .color(nodeStroke), lineWidth: 1.2)
      var bars = Path()
      bars.move(to: CGPoint(x: rect.minX + 7, y: rect.minY))
      bars.addLine(to: CGPoint(x: rect.minX + 7, y: rect.maxY))
      bars.move(to: CGPoint(x: rect.maxX - 7, y: rect.minY))
      bars.addLine(to: CGPoint(x: rect.maxX - 7, y: rect.maxY))
      context.stroke(bars, with: .color(nodeStroke), lineWidth: 1)
    case .database:
      let p = Path(roundedRect: rect, cornerRadius: 10)
      context.fill(p, with: .color(nodeFill))
      context.stroke(p, with: .color(nodeStroke), lineWidth: 1.2)
      let cap = Path(ellipseIn: CGRect(x: rect.minX, y: rect.minY, width: rect.width, height: 10))
      context.stroke(cap, with: .color(nodeStroke.opacity(0.6)), lineWidth: 1)
    }
  }

  private func edgeAnchors(from: CGRect, to: CGRect, horizontal: Bool) -> (CGPoint, CGPoint) {
    if horizontal {
      if from.midX <= to.midX {
        return (CGPoint(x: from.maxX, y: from.midY), CGPoint(x: to.minX, y: to.midY))
      } else {
        return (CGPoint(x: from.minX, y: from.midY), CGPoint(x: to.maxX, y: to.midY))
      }
    } else {
      if from.midY <= to.midY {
        return (CGPoint(x: from.midX, y: from.maxY), CGPoint(x: to.midX, y: to.minY))
      } else {
        return (CGPoint(x: from.midX, y: from.minY), CGPoint(x: to.midX, y: to.maxY))
      }
    }
  }

  private func drawArrowHead(context: inout GraphicsContext, from: CGPoint, to: CGPoint, color: Color) {
    let dx = to.x - from.x
    let dy = to.y - from.y
    let len = hypot(dx, dy)
    guard len > 1 else { return }
    let angle = atan2(dy, dx)
    let arrowLen: CGFloat = 8
    let spread: CGFloat = 0.45
    var p = Path()
    p.move(to: to)
    p.addLine(to: CGPoint(x: to.x - arrowLen * cos(angle - spread), y: to.y - arrowLen * sin(angle - spread)))
    p.addLine(to: CGPoint(x: to.x - arrowLen * cos(angle + spread), y: to.y - arrowLen * sin(angle + spread)))
    p.closeSubpath()
    context.fill(p, with: .color(color))
  }

  // MARK: Sequence Canvas

  private func sequenceCanvas(_ seq: MermaidSequence) -> some View {
    let colWidth: CGFloat = 128
    let pad: CGFloat = 20
    let headerH: CGFloat = 38
    let rowH: CGFloat = 44
    let size = MermaidLayoutEngine.sequenceCanvasSize(seq)
    let width = size.width
    let height = size.height

    return Canvas { context, _ in
      var centerX: [String: CGFloat] = [:]
      for (idx, p) in seq.participants.enumerated() {
        let cx = pad + colWidth * (CGFloat(idx) + 0.5)
        centerX[p.id] = cx
        // 생명선
        var life = Path()
        life.move(to: CGPoint(x: cx, y: pad + headerH))
        life.addLine(to: CGPoint(x: cx, y: height - pad))
        context.stroke(life, with: .color(edgeColor.opacity(0.35)), style: StrokeStyle(lineWidth: 1, dash: [4, 4]))

        // 참여자 상자
        let box = CGRect(x: cx - 52, y: pad, width: 104, height: headerH)
        let path = Path(roundedRect: box, cornerRadius: p.isActor ? 16 : 6)
        context.fill(path, with: .color(nodeFill))
        context.stroke(path, with: .color(nodeStroke), lineWidth: 1.2)
        let resolvedLabel = context.resolve(
          Text(verbatim: p.label)
            .font(.system(size: 11.5, weight: .semibold))
            .foregroundColor(inkColor)
        )
        context.draw(resolvedLabel, at: CGPoint(x: box.midX, y: box.midY), anchor: .center)
      }

      var y = pad + headerH + 24
      for item in seq.items {
        switch item {
        case .message(let from, let to, let text, let arrow):
          guard let x1 = centerX[from], let x2 = centerX[to] else { y += rowH; continue }
          var p = Path()
          if abs(x1 - x2) < 1 {
            p.move(to: CGPoint(x: x1, y: y))
            p.addLine(to: CGPoint(x: x1 + 36, y: y))
            p.addLine(to: CGPoint(x: x1 + 36, y: y + 18))
            p.addLine(to: CGPoint(x: x1, y: y + 18))
          } else {
            p.move(to: CGPoint(x: x1, y: y))
            p.addLine(to: CGPoint(x: x2, y: y))
          }
          context.stroke(p, with: .color(edgeColor), style: StrokeStyle(lineWidth: 1.3, dash: arrow.isDashed ? [5, 4] : []))
          if arrow.hasArrow && abs(x1 - x2) >= 1 {
            drawArrowHead(context: &context, from: CGPoint(x: x1, y: y), to: CGPoint(x: x2, y: y), color: edgeColor)
          } else if arrow.isCross {
            var cross = Path()
            cross.move(to: CGPoint(x: x2 - 4, y: y - 4)); cross.addLine(to: CGPoint(x: x2 + 4, y: y + 4))
            cross.move(to: CGPoint(x: x2 + 4, y: y - 4)); cross.addLine(to: CGPoint(x: x2 - 4, y: y + 4))
            context.stroke(cross, with: .color(.red), lineWidth: 1.5)
          }
          if !text.isEmpty {
            let midX = abs(x1 - x2) < 1 ? x1 + 42 : (x1 + x2) / 2
            context.draw(Text(verbatim: text).font(.system(size: 11)).foregroundColor(inkColor), at: CGPoint(x: midX, y: y - 10), anchor: .center)
          }
          y += rowH

        case .note(let parts, let text):
          let xs = parts.compactMap { centerX[$0] }
          let cx = xs.isEmpty ? width / 2 : (xs.min()! + xs.max()!) / 2
          let box = CGRect(x: max(pad, cx - 72), y: y - 14, width: 144, height: 28)
          let path = Path(roundedRect: box, cornerRadius: 6)
          context.fill(path, with: .color(Color.yellow.opacity(isDark ? 0.16 : 0.22)))
          context.stroke(path, with: .color(Color.orange.opacity(0.45)), lineWidth: 1)
          let resolvedNote = context.resolve(
            Text(verbatim: text)
              .font(.system(size: 10.5))
              .foregroundColor(inkColor)
          )
          context.draw(resolvedNote, at: CGPoint(x: box.midX, y: box.midY), anchor: .center)
          y += rowH

        case .frameStart(let kind, let label):
          let box = CGRect(x: pad * 0.6, y: y - 14, width: width - pad * 1.2, height: 24)
          let path = Path(roundedRect: box, cornerRadius: 5)
          context.fill(path, with: .color(subgraphFill))
          context.stroke(path, with: .color(nodeStroke.opacity(0.4)), lineWidth: 1)
          context.draw(Text(verbatim: "\(kind) \(label)").font(.system(size: 10.5, weight: .semibold)).foregroundColor(inkColor), at: CGPoint(x: box.minX + 8, y: box.midY), anchor: .leading)
          y += rowH * 0.78

        case .frameElse(let label):
          var sep = Path()
          sep.move(to: CGPoint(x: pad, y: y - 4))
          sep.addLine(to: CGPoint(x: width - pad, y: y - 4))
          context.stroke(sep, with: .color(nodeStroke.opacity(0.4)), style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
          if !label.isEmpty {
            context.draw(Text(verbatim: "ELSE \(label)").font(.system(size: 10, weight: .medium)).foregroundColor(inkColor.opacity(0.75)), at: CGPoint(x: pad + 6, y: y + 6), anchor: .leading)
          }
          y += rowH * 0.72

        case .frameEnd:
          y += rowH * 0.35
        }
      }
    }
    .frame(width: width, height: height)
  }

  // MARK: Pie Canvas

  private static let piePalette: [Color] = [
    Color(red: 0.22, green: 0.52, blue: 0.85),
    Color(red: 0.20, green: 0.68, blue: 0.48),
    Color(red: 0.90, green: 0.55, blue: 0.18),
    Color(red: 0.65, green: 0.36, blue: 0.82),
    Color(red: 0.85, green: 0.30, blue: 0.36),
    Color(red: 0.18, green: 0.66, blue: 0.72),
    Color(red: 0.55, green: 0.60, blue: 0.25),
    Color(red: 0.75, green: 0.42, blue: 0.58),
  ]

  private func pieCanvas(_ pie: MermaidPie) -> some View {
    let total = max(pie.slices.reduce(0) { $0 + $1.value }, 0.0001)
    let pieSize: CGFloat = 156
    return VStack(alignment: .leading, spacing: 10) {
      if let title = pie.title, !title.isEmpty {
        Text(verbatim: title)
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(inkColor)
      }
      HStack(alignment: .center, spacing: 18) {
        Canvas { context, size in
          let center = CGPoint(x: size.width / 2, y: size.height / 2)
          let radius = min(size.width, size.height) / 2 - 4
          var startAngle = -Double.pi / 2
          for (idx, slice) in pie.slices.enumerated() {
            let sweep = (slice.value / total) * Double.pi * 2
            let endAngle = startAngle + sweep
            var path = Path()
            path.move(to: center)
            path.addArc(center: center, radius: radius, startAngle: .radians(startAngle), endAngle: .radians(endAngle), clockwise: false)
            path.closeSubpath()
            let color = Self.piePalette[idx % Self.piePalette.count]
            context.fill(path, with: .color(color))
            context.stroke(path, with: .color(isDark ? Color.black.opacity(0.35) : Color.white), lineWidth: 1)
            startAngle = endAngle
          }
        }
        .frame(width: pieSize, height: pieSize)

        VStack(alignment: .leading, spacing: 6) {
          ForEach(Array(pie.slices.enumerated()), id: \.offset) { idx, slice in
            let pct = Int((slice.value / total * 100).rounded())
            HStack(spacing: 8) {
              Circle()
                .fill(Self.piePalette[idx % Self.piePalette.count])
                .frame(width: 9, height: 9)
              Text(verbatim: slice.label)
                .font(.system(size: 12))
                .foregroundStyle(inkColor)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
              Spacer(minLength: 10)
              Text(verbatim: pie.showData ? "\(OpenUIText.number(slice.value)) (\(pct)%)" : "\(pct)%")
                .font(.system(size: 11.5, weight: .medium))
                .monospacedDigit()
                .foregroundStyle(inkColor.opacity(0.7))
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
            }
          }
        }
        .fixedSize(horizontal: true, vertical: false)
      }
      .fixedSize(horizontal: true, vertical: false)
    }
    .padding(12)
  }
}

// MARK: - 전체 화면 확대 라이트박스

struct MermaidLightboxView: View {
  let diagram: MermaidDiagram
  let labels: OpenUILabels
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var scale: CGFloat = 1.0
  @State private var steadyScale: CGFloat = 1.0
  @State private var offset: CGSize = .zero
  @State private var steadyOffset: CGSize = .zero
  @State private var viewportSize: CGSize = .zero
  @State private var didApplyInitialFit = false

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 10) {
        Text("Mermaid · \(diagram.kindBadge)")
          .font(.subheadline.weight(.semibold))
          .lineLimit(1)
        Spacer()
        Button(action: onDismiss) {
          Image(systemName: "xmark.circle.fill")
            .font(.system(size: 26))
            .foregroundStyle(.secondary)
            .frame(minWidth: 40, minHeight: 40)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(labels.close)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 10)
      .background(.ultraThinMaterial)

      GeometryReader { proxy in
        ZStack {
          Color(uiColor: .systemBackground)
          MermaidCanvasView(diagram: diagram, isDark: colorScheme == .dark)
            .scaleEffect(scale)
            .offset(offset)
        }
        .frame(width: proxy.size.width, height: proxy.size.height)
        .clipped()
        .contentShape(Rectangle())
        .onAppear {
          viewportSize = proxy.size
          applyInitialFitIfNeeded(for: proxy.size)
        }
        .onChange(of: proxy.size) { _, newSize in
          viewportSize = newSize
          applyInitialFitIfNeeded(for: newSize)
        }
        .gesture(
          MagnificationGesture()
            .onChanged { value in
              scale = max(0.2, min(4.0, steadyScale * value))
            }
            .onEnded { _ in
              steadyScale = scale
            }
        )
        .simultaneousGesture(
          DragGesture()
            .onChanged { value in
              offset = CGSize(
                width: steadyOffset.width + value.translation.width,
                height: steadyOffset.height + value.translation.height
              )
            }
            .onEnded { _ in
              steadyOffset = offset
            }
        )
      }

      HStack(spacing: 12) {
        Button {
          setZoom(max(0.2, scale - 0.2))
        } label: {
          Image(systemName: "minus.magnifyingglass")
            .frame(minWidth: 36, minHeight: 36)
        }
        .buttonStyle(.bordered)
        .tint(.primary)

        Text("\(Int((scale * 100).rounded()))%")
          .font(.footnote.monospacedDigit().weight(.medium))
          .frame(minWidth: 46)

        Button {
          setZoom(min(4.0, scale + 0.2))
        } label: {
          Image(systemName: "plus.magnifyingglass")
            .frame(minWidth: 36, minHeight: 36)
        }
        .buttonStyle(.bordered)
        .tint(.primary)

        Spacer()

        Button(labels.mermaidFit) {
          let fit = MermaidLayoutEngine.fitScale(intrinsic: diagram.intrinsicSize, viewport: viewportSize)
          withAnimation(.easeOut(duration: 0.18)) {
            scale = fit
            steadyScale = fit
            offset = .zero
            steadyOffset = .zero
          }
        }
        .buttonStyle(.bordered)
        .tint(.primary)
        .controlSize(.small)

        Button("100%") {
          withAnimation(.easeOut(duration: 0.18)) {
            scale = 1.0
            steadyScale = 1.0
            offset = .zero
            steadyOffset = .zero
          }
        }
        .buttonStyle(.bordered)
        .tint(.primary)
        .controlSize(.small)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 10)
      .background(.ultraThinMaterial)
    }
  }

  private func applyInitialFitIfNeeded(for size: CGSize) {
    guard !didApplyInitialFit, size.width > 1, size.height > 1 else { return }
    let fit = MermaidLayoutEngine.fitScale(intrinsic: diagram.intrinsicSize, viewport: size)
    let initial = min(1.0, fit)
    scale = initial
    steadyScale = initial
    offset = .zero
    steadyOffset = .zero
    didApplyInitialFit = true
  }

  private func setZoom(_ next: CGFloat) {
    withAnimation(.easeOut(duration: 0.15)) {
      scale = next
      steadyScale = next
    }
  }
}

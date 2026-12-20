import CoreGraphics
import Foundation

// Commodore "Network" (신경망) map model — a native port of 6272638ac
// `commodore-map/map-graph.ts` (nodes·edges·search·visibility) and the phone renderer's
// radial placement in `orbit/map-orbit-renderer.ts` (`placeGraph`). Pure value code: the
// screen builds it once per data or filter change, never per frame.

/// Branch chips and orbit sectors share this order — description, the four built-in memory branches,
/// then any custom branches sorted lexicographically.
enum CommodoreMapBranch: Hashable, Sendable {
  case description
  case memory(MemoryBranch)

  var rawValue: String {
    switch self {
    case .description: "description"
    case .memory(let branch): branch.rawValue
    }
  }

  init(_ memory: MemoryBranch) {
    self = .memory(memory)
  }

  var memoryBranch: MemoryBranch? {
    switch self {
    case .description: nil
    case .memory(let branch): branch
    }
  }
}

struct CommodoreMapNode: Hashable, Sendable {
  enum Kind: Hashable, Sendable { case core, description, branch, topic, memory, objective }

  let id: String
  let kind: Kind
  /// Chip unit; only the core has none (always shown).
  let branch: CommodoreMapBranch?
  let label: String
  /// Search body (title · description · topic · why · how · ref).
  let text: String
  /// Updated within 7 days.
  let fresh: Bool
  /// Unverified for 30 days (memories only).
  let stale: Bool
  var ref: String? = nil
  var topic: String? = nil
  var objectiveId: String? = nil

  var isHub: Bool { kind == .core || kind == .description || kind == .branch }
  var isLeaf: Bool { kind == .memory || kind == .objective }
}

struct CommodoreMapEdge: Hashable, Sendable {
  enum Kind: Hashable, Sendable { case tree, link, objective }
  let from: String
  let to: String
  let kind: Kind
}

/// Chip keys — five branches, shared-objective nodes and explicit links.
enum CommodoreMapChip: Hashable, Sendable {
  case branch(CommodoreMapBranch)
  case objective
  case link
}

final class CommodoreMapGraph {
  let nodes: [CommodoreMapNode]
  let edges: [CommodoreMapEdge]
  let adjacent: [String: [String]]
  let memoryBranches: [MemoryBranch]
  let branchOrder: [CommodoreMapBranch]
  /// Nodes per branch (core excluded).
  let branchCounts: [CommodoreMapBranch: Int]
  private let index: [String: Int]

  init(nodes: [CommodoreMapNode], edges: [CommodoreMapEdge], memoryBranches: [MemoryBranch] = MemoryBranch.builtIn) {
    self.nodes = nodes
    self.edges = edges
    self.memoryBranches = memoryBranches
    self.branchOrder = [.description] + memoryBranches.map(CommodoreMapBranch.init)
    var index: [String: Int] = [:]
    for (offset, node) in nodes.enumerated() { index[node.id] = offset }
    self.index = index
    var adjacent: [String: [String]] = [:]
    for node in nodes { adjacent[node.id] = [] }
    for edge in edges {
      adjacent[edge.from]?.append(edge.to)
      adjacent[edge.to]?.append(edge.from)
    }
    self.adjacent = adjacent.mapValues { Array(Set($0)).sorted() }
    var counts: [CommodoreMapBranch: Int] = [:]
    for branch in self.branchOrder { counts[branch] = 0 }
    for node in nodes { if let branch = node.branch { counts[branch, default: 0] += 1 } }
    self.branchCounts = counts
  }

  func node(_ id: String) -> CommodoreMapNode? { index[id].map { nodes[$0] } }
  func contains(_ id: String) -> Bool { index[id] != nil }
  func degree(_ id: String) -> Int { adjacent[id]?.count ?? 0 }
  var objectiveCount: Int { nodes.reduce(0) { $0 + ($1.kind == .objective ? 1 : 0) } }
  var linkCount: Int { edges.reduce(0) { $0 + ($1.kind == .link ? 1 : 0) } }
}

enum CommodoreMapGraphBuilder {
  struct Input {
    let alias: String
    let descriptionText: String
    let descriptionUpdatedAt: Double?
    let entries: [MemoryEntry]
    let nowMs: Double
    /// Explicit link edges — off when chips are picked without the link chip.
    var links: Bool = true
    let descriptionLabel: String
    let branchLabel: (MemoryBranch) -> String
  }

  /// `buildMapGraph` — core, description, four hubs, topics, memories, explicit links, shared objectives.
  static func build(_ input: Input) -> CommodoreMapGraph {
    var nodes: [CommodoreMapNode] = []
    var edges: [CommodoreMapEdge] = []
    var seen = Set<String>()
    func link(_ from: String, _ to: String, _ kind: CommodoreMapEdge.Kind) {
      let key = "\(from) \(to) \(kind)"
      guard seen.insert(key).inserted else { return }
      edges.append(CommodoreMapEdge(from: from, to: to, kind: kind))
    }

    let alias = input.alias.trimmingCharacters(in: .whitespacesAndNewlines)
    nodes.append(CommodoreMapNode(
      id: "core", kind: .core, branch: nil, label: alias.isEmpty ? "commodore" : alias,
      text: input.descriptionText, fresh: false, stale: false
    ))
    let descriptionFresh = input.descriptionUpdatedAt.map { input.nowMs - $0 <= MemoryTiming.freshMs } ?? false
    nodes.append(CommodoreMapNode(
      id: "desc", kind: .description, branch: .description, label: input.descriptionLabel,
      text: input.descriptionText, fresh: descriptionFresh, stale: false
    ))
    link("core", "desc", .tree)

    let memoryBranches = MemoryBranch.ordered(from: input.entries, includeEmptyBuiltIns: true)
    for branch in memoryBranches {
      nodes.append(CommodoreMapNode(
        id: "mem:\(branch.rawValue)", kind: .branch, branch: CommodoreMapBranch(branch),
        label: input.branchLabel(branch), text: "", fresh: false, stale: false
      ))
      link("core", "mem:\(branch.rawValue)", .tree)
    }

    var topicKeys = Set<String>()
    var topics: [(branch: MemoryBranch, topic: String)] = []
    for entry in input.entries where topicKeys.insert("\(entry.branch.rawValue) \(entry.topic)").inserted {
      topics.append((entry.branch, entry.topic))
    }
    topics.sort { a, b in
      if a.branch != b.branch { return a.branch.rawValue.localizedCompare(b.branch.rawValue) == .orderedAscending }
      return a.topic.localizedCompare(b.topic) == .orderedAscending
    }
    for item in topics {
      let id = "topic:\(item.branch.rawValue):\(item.topic)"
      var node = CommodoreMapNode(
        id: id, kind: .topic, branch: CommodoreMapBranch(item.branch), label: item.topic,
        text: item.topic, fresh: false, stale: false
      )
      node.topic = item.topic
      nodes.append(node)
      link("mem:\(item.branch.rawValue)", id, .tree)
    }

    let refIds = Set(input.entries.map(\.ref))
    for entry in input.entries {
      let id = "mem:\(entry.ref)"
      var node = CommodoreMapNode(
        id: id, kind: .memory, branch: CommodoreMapBranch(entry.branch), label: entry.title,
        text: [entry.title, entry.topic, entry.description, entry.why, entry.how, entry.ref]
          .filter { !$0.isEmpty }.joined(separator: "\n"),
        fresh: MemoryProjection.isFresh(entry, nowMs: input.nowMs),
        stale: MemoryProjection.isStale(entry, nowMs: input.nowMs)
      )
      node.ref = entry.ref
      node.topic = entry.topic
      nodes.append(node)
      link("topic:\(entry.branch.rawValue):\(entry.topic)", id, .tree)
      if input.links {
        for target in entry.links where refIds.contains(target) {
          let a = "mem:\(entry.ref)"
          let b = "mem:\(target)"
          link(a < b ? a : b, a < b ? b : a, .link)
        }
      }
    }

    // Shared objectives — a node only when two or more memories cite the same objective.
    var byObjective: [String: [MemoryEntry]] = [:]
    for entry in input.entries {
      for source in entry.sources { byObjective[source.objectiveId, default: []].append(entry) }
    }
    for objectiveId in byObjective.keys.sorted() {
      var uniqueRefs = Set<String>()
      let unique = (byObjective[objectiveId] ?? []).filter { uniqueRefs.insert($0.ref).inserted }
      guard unique.count >= 2, let first = unique.first else { continue }
      let id = "obj:\(objectiveId)"
      var node = CommodoreMapNode(
        id: id, kind: .objective, branch: CommodoreMapBranch(first.branch),
        label: first.sources.first { $0.objectiveId == objectiveId }?.title ?? objectiveId,
        text: "", fresh: false, stale: false
      )
      node.objectiveId = objectiveId
      nodes.append(node)
      for entry in unique.sorted(by: { $0.ref < $1.ref }) { link(id, "mem:\(entry.ref)", .objective) }
    }

    return CommodoreMapGraph(nodes: nodes, edges: edges, memoryBranches: memoryBranches)
  }

  /// `resolveMapDetailNode` — also resolves an objective cited by a single memory (no dot on the map).
  static func resolveDetailNode(_ graph: CommodoreMapGraph, id: String, entries: [MemoryEntry]) -> CommodoreMapNode? {
    if let node = graph.node(id) { return node }
    guard id.hasPrefix("obj:") else { return nil }
    let objectiveId = String(id.dropFirst("obj:".count))
    guard
      let entry = entries.first(where: { $0.sources.contains { $0.objectiveId == objectiveId } }),
      let source = entry.sources.first(where: { $0.objectiveId == objectiveId })
    else { return nil }
    var node = CommodoreMapNode(
      id: id, kind: .objective, branch: CommodoreMapBranch(entry.branch),
      label: source.title, text: "", fresh: false, stale: false
    )
    node.objectiveId = objectiveId
    return node
  }

  /// `matchMapQuery` — case-insensitive over label and search body. Empty query → nil (no limit).
  static func match(_ graph: CommodoreMapGraph, query: String) -> Set<String>? {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).localizedLowercase
    guard !needle.isEmpty else { return nil }
    var hits = Set<String>()
    for node in graph.nodes where "\(node.label)\n\(node.text)".localizedLowercase.contains(needle) {
      hits.insert(node.id)
    }
    return hits
  }

  /// `visibleMapIds` — chips pick (none = everything), the status filter keeps matching memories and
  /// their hubs, and search keeps hits plus their neighbours. The core always stays.
  static func visibleIds(
    _ graph: CommodoreMapGraph,
    picks: Set<CommodoreMapChip>,
    hits: Set<String>?,
    statusFilter: MemoryStatusFilter?
  ) -> Set<String> {
    var parent: [String: String] = [:]
    for edge in graph.edges where edge.kind == .tree { parent[edge.to] = edge.from }
    func addAncestors(_ set: inout Set<String>) {
      for id in Array(set) {
        var up = parent[id]
        while let current = up, !set.contains(current) {
          set.insert(current)
          up = parent[current]
        }
      }
    }

    var picked: Set<String>? = nil
    if !picks.isEmpty {
      var set = Set<String>()
      for node in graph.nodes {
        guard let branch = node.branch else { set.insert(node.id); continue }
        if node.kind == .objective ? picks.contains(.objective) : picks.contains(.branch(branch)) { set.insert(node.id) }
      }
      for edge in graph.edges
      where (edge.kind == .objective && picks.contains(.objective)) || (edge.kind == .link && picks.contains(.link)) {
        set.insert(edge.from)
        set.insert(edge.to)
      }
      addAncestors(&set)
      picked = set
    }

    var statusPicked: Set<String>? = nil
    if let statusFilter {
      var set = Set<String>()
      for node in graph.nodes {
        if node.branch == nil { set.insert(node.id); continue }
        guard node.kind == .memory else { continue }
        if let picked, !picked.contains(node.id) { continue }
        if statusFilter == .stale ? node.stale : node.fresh { set.insert(node.id) }
      }
      addAncestors(&set)
      statusPicked = set
    }

    var base = Set<String>()
    for node in graph.nodes {
      if let picked, !picked.contains(node.id) { continue }
      if let statusPicked, !statusPicked.contains(node.id) { continue }
      base.insert(node.id)
    }
    guard let hits else { return base }

    let activeHits = hits.intersection(base)
    var visible = Set<String>()
    for node in graph.nodes where base.contains(node.id) {
      if node.branch != nil && !activeHits.contains(node.id) {
        let near = graph.adjacent[node.id] ?? []
        if !near.contains(where: { activeHits.contains($0) }) { continue }
      }
      visible.insert(node.id)
    }
    return visible
  }

  /// Search matches in panel order: memories first, then topics, objectives, description, hubs, core.
  static func orderedMatches(_ graph: CommodoreMapGraph, hits: Set<String>?, visible: Set<String>) -> [String] {
    guard let hits else { return [] }
    func rank(_ kind: CommodoreMapNode.Kind) -> Int {
      switch kind {
      case .memory: 0
      case .topic: 1
      case .objective: 2
      case .description: 3
      case .branch: 4
      case .core: 5
      }
    }
    let matched = graph.nodes.enumerated().filter { hits.contains($0.element.id) && visible.contains($0.element.id) }
    return matched.sorted { a, b in
      let ra = rank(a.element.kind)
      let rb = rank(b.element.kind)
      return ra != rb ? ra < rb : a.offset < b.offset
    }.map(\.element.id)
  }
}

// MARK: - Orbit placement (phone renderer `placeGraph`)

struct CommodoreMapSector: Equatable {
  let start: Double
  let end: Double
  var mid: Double { (start + end) / 2 }
}

enum CommodoreMapOrbit {
  /// Smallest sector a branch receives (20°).
  static let minSector = Double.pi / 9
  static let hubRadius = 1.8
  static let topicRadius = 2.2
  static let leafRadii: [Double] = [2.7, 2.95, 3.2]
  static let objectiveRadius = 4.1

  static func sectors(_ graph: CommodoreMapGraph) -> [CommodoreMapBranch: CommodoreMapSector] {
    let order = graph.branchOrder
    let counts = order.map { Double(max(1, graph.branchCounts[$0] ?? 0)) }
    let total = counts.reduce(0, +)
    let minAngle = min(minSector, (Double.pi * 2) / Double(max(1, order.count)))
    let free = max(0, Double.pi * 2 - minAngle * Double(order.count))
    var out: [CommodoreMapBranch: CommodoreMapSector] = [:]
    var cursor = -Double.pi / 2
    for (index, branch) in order.enumerated() {
      let span = minAngle + free * counts[index] / total
      out[branch] = CommodoreMapSector(start: cursor, end: cursor + span)
      cursor += span
    }
    return out
  }

  private static func polar(_ angle: Double, _ radius: Double) -> CGPoint {
    CGPoint(x: cos(angle) * radius, y: sin(angle) * radius)
  }

  /// Fixed-angle radial placement per branch — the same graph always lands on the same coordinates.
  static func place(_ graph: CommodoreMapGraph) -> [String: CGPoint] {
    var out: [String: CGPoint] = ["core": .zero]
    let sectors = sectors(graph)
    func sectorOf(_ branch: CommodoreMapBranch) -> CommodoreMapSector {
      sectors[branch] ?? CommodoreMapSector(start: 0, end: minSector)
    }

    for node in graph.nodes where node.kind == .description || node.kind == .branch {
      out[node.id] = polar(sectorOf(node.branch ?? .description).mid, hubRadius)
    }

    var topicsByBranch: [CommodoreMapBranch: [CommodoreMapNode]] = [:]
    var memoriesByTopic: [String: [CommodoreMapNode]] = [:]
    for node in graph.nodes {
      guard let branch = node.branch else { continue }
      if node.kind == .topic { topicsByBranch[branch, default: []].append(node) }
      if node.kind == .memory { memoriesByTopic["\(branch.rawValue) \(node.topic ?? "")", default: []].append(node) }
    }

    var leafIndex = 0
    for branch in graph.branchOrder where branch != .description {
      let sector = sectorOf(branch)
      let topics = topicsByBranch[branch] ?? []
      let span = sector.end - sector.start
      let innerStart = sector.start + span * 0.06
      let innerEnd = sector.end - span * 0.06
      let topicSpan = (innerEnd - innerStart) / Double(max(1, topics.count))
      for (topicIndex, topic) in topics.enumerated() {
        let start = innerStart + topicSpan * Double(topicIndex)
        let sub = CommodoreMapSector(start: start, end: start + topicSpan)
        out[topic.id] = polar(sub.mid, topicRadius)
        let memories = memoriesByTopic["\(branch.rawValue) \(topic.topic ?? "")"] ?? []
        for (memoryIndex, memory) in memories.enumerated() {
          let radius = leafRadii[leafIndex % leafRadii.count]
          let angle = sub.start + (sub.end - sub.start) * ((Double(memoryIndex) + 0.5) / Double(max(1, memories.count)))
          out[memory.id] = polar(angle, radius)
          leafIndex += 1
        }
      }
    }

    // Objectives sit on the outer ring at the mean angle of the memories they join.
    var objectives: [(node: CommodoreMapNode, angle: Double)] = []
    for node in graph.nodes where node.kind == .objective {
      var sx = 0.0
      var sy = 0.0
      var count = 0
      for edge in graph.edges where edge.kind == .objective && edge.from == node.id {
        guard let point = out[edge.to] else { continue }
        let length = hypot(point.x, point.y)
        let safe = length == 0 ? 1 : length
        sx += point.x / safe
        sy += point.y / safe
        count += 1
      }
      let angle = count > 0 ? atan2(sy, sx) : sectorOf(node.branch ?? .memory(.person)).mid
      objectives.append((node, angle))
    }
    objectives.sort { $0.angle != $1.angle ? $0.angle < $1.angle : $0.node.id < $1.node.id }
    for (index, item) in objectives.enumerated() {
      out[item.node.id] = polar(item.angle, objectiveRadius + Double(index % 2) * 0.16)
    }
    return out
  }
}

// MARK: - Palette (`map-palette.ts` with the phone `--m-map-*` tokens)

struct CommodoreMapRGB: Equatable {
  let r: CGFloat
  let g: CGFloat
  let b: CGFloat

  init(hex: UInt32) {
    r = CGFloat((hex >> 16) & 0xFF) / 255
    g = CGFloat((hex >> 8) & 0xFF) / 255
    b = CGFloat(hex & 0xFF) / 255
  }

  init(r: CGFloat, g: CGFloat, b: CGFloat) {
    self.r = r
    self.g = g
    self.b = b
  }

  func mix(_ other: CommodoreMapRGB, _ t: CGFloat) -> CommodoreMapRGB {
    CommodoreMapRGB(r: r + (other.r - r) * t, g: g + (other.g - g) * t, b: b + (other.b - b) * t)
  }

  func cg(_ alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: r, green: g, blue: b, alpha: max(0, min(1, alpha)))
  }

  static let white = CommodoreMapRGB(hex: 0xFFFFFF)
  static let deep = CommodoreMapRGB(r: 14 / 255, g: 18 / 255, b: 26 / 255)
}

struct CommodoreMapPalette: Equatable {
  let light: Bool
  let core: CommodoreMapRGB
  let description: CommodoreMapRGB
  let objective: CommodoreMapRGB
  let link: CommodoreMapRGB
  let person: CommodoreMapRGB
  let theater: CommodoreMapRGB
  let lessons: CommodoreMapRGB
  let crew: CommodoreMapRGB
  let customBranch: CommodoreMapRGB
  let ink: CommodoreMapRGB
  let inkDim: CommodoreMapRGB
  let hair: CommodoreMapRGB
  let stageCore: CommodoreMapRGB
  let stageEdge: CommodoreMapRGB
  let stageGrid: CommodoreMapRGB
  let stageGridAlpha: CGFloat
  let fresh: CommodoreMapRGB
  let stale: CommodoreMapRGB

  /// Dark core follows `--mongle-<tone>`, light follows the phone `--id-<tone>` (avatar identity tone).
  static func resolve(dark: Bool, tone: String?) -> CommodoreMapPalette {
    let toneHex: UInt32?
    if let tone {
      toneHex = dark ? darkTone[tone] : lightTone[tone]
    } else {
      toneHex = nil
    }
    let core = CommodoreMapRGB(hex: toneHex ?? (dark ? 0x8ED3CE : 0x007D78))
    if dark {
      return CommodoreMapPalette(
        light: false, core: core, description: core,
        objective: .init(hex: 0x8F9AA3), link: .init(hex: 0xACB9C3),
        person: .init(hex: 0xF1B45E), theater: .init(hex: 0x69B4F9),
        lessons: .init(hex: 0xD295EB), crew: .init(hex: 0xBDCE76),
        customBranch: .init(hex: 0x9BA6B0),
        // Phone text tokens carry alpha that the web colour probe drops, so ink and inkDim match.
        ink: .init(hex: 0xF5F5F5), inkDim: .init(hex: 0xF5F5F5), hair: .init(hex: 0x3D3D3D),
        stageCore: .init(hex: 0x10161A), stageEdge: .init(hex: 0x050709),
        stageGrid: .init(hex: 0xAFB9C1), stageGridAlpha: 0.065,
        fresh: .init(hex: 0x6FC6D6), stale: .init(hex: 0xD9B46A)
      )
    }
    return CommodoreMapPalette(
      light: true, core: core, description: core,
      objective: .init(hex: 0x616A73), link: .init(hex: 0x545F68),
      person: .init(hex: 0xAF6700), theater: .init(hex: 0x0065B1),
      lessons: .init(hex: 0x84419D), crew: .init(hex: 0x587C18),
      customBranch: .init(hex: 0x68727B),
      ink: .init(hex: 0x1C1C1C), inkDim: .init(hex: 0x1C1C1C), hair: .init(hex: 0xD3D3D3),
      stageCore: .init(hex: 0xFDFCFA), stageEdge: .init(hex: 0xE8ECF0),
      stageGrid: .init(hex: 0x2A343D), stageGridAlpha: 0.07,
      fresh: .init(hex: 0x0F7487), stale: .init(hex: 0x8F6512)
    )
  }

  private static let darkTone: [String: UInt32] = [
    "crimson": 0xE9A29C, "amber": 0xEDC291, "moss": 0xABD1A3, "teal": 0x8ED3CE,
    "cerulean": 0x8EC6E7, "indigo": 0xACB3E8, "plum": 0xD2AFDD, "rose": 0xE7AEC8,
  ]
  private static let lightTone: [String: UInt32] = [
    "crimson": 0x924C47, "amber": 0x85581B, "moss": 0x44703B, "teal": 0x00746F,
    "cerulean": 0x1C6B91, "indigo": 0x575D99, "plum": 0x7A5186, "rose": 0x8B4B6B,
  ]

  func branch(_ branch: CommodoreMapBranch) -> CommodoreMapRGB {
    switch branch {
    case .description: description
    case .memory(.person): person
    case .memory(.theater): theater
    case .memory(.lessons): lessons
    case .memory(.crew): crew
    case .memory(_): customBranch
    }
  }

  /// `mapNodeRgb`.
  func node(_ node: CommodoreMapNode) -> CommodoreMapRGB {
    switch node.kind {
    case .core: core
    case .description: description
    case .objective: objective
    case .branch, .topic, .memory: node.branch.map(branch) ?? inkDim
    }
  }
}

// MARK: - Copy (6272638ac `commodore/client/i18n` keys)

struct CommodoreMapStrings: Sendable {
  let isKorean: Bool

  /// `commodore.edge.network` — the detail row and the map screen title.
  var title: String { isKorean ? "신경망" : "Network" }
  var loading: String { isKorean ? "지도를 불러오는 중…" : "Loading the map…" }
  var memoryFailed: String { isKorean ? "기억을 읽지 못했어요." : "Could not read the memory." }
  var retry: String { isKorean ? "다시 시도" : "Try again" }
  var search: String { isKorean ? "기억 찾기" : "Search memory" }
  var clearSearch: String { isKorean ? "검색 지우기" : "Clear search" }
  func matches(_ n: Int) -> String { isKorean ? "\(n)개 일치" : "\(n) matches" }
  var noMatch: String { isKorean ? "맞는 점이 없어요." : "No nodes match." }
  var fit: String { isKorean ? "맞춤 보기" : "Fit view" }
  var empty: String { isKorean ? "그릴 것이 아직 없어요." : "Nothing to draw yet." }
  var chips: String { isKorean ? "보이는 것 고르기" : "Choose what to show" }
  var chipLink: String { isKorean ? "명시 링크" : "Explicit links" }
  var goals: String { isKorean ? "목표" : "Goals" }
  var closePanel: String { isKorean ? "상세 닫기" : "Close details" }
  var descriptionLabel: String { isKorean ? "설명" : "Description" }
  var descriptionPlaceholder: String {
    isKorean ? "이 사령관이 맡은 일과 먼저 할 일을 적어 주세요" : "What this Commodore is responsible for, and what comes first"
  }
  func descriptionRev(_ rev: Int, _ time: String) -> String { isKorean ? "개정 \(rev) · \(time)" : "revision \(rev) · \(time)" }

  var legendTitle: String { isKorean ? "읽는 법" : "How to read" }
  var legendCore: String { isKorean ? "핵: 사령관 자신" : "Core: the Commodore itself" }
  var legendDescription: String { isKorean ? "설명: 사령관이 맡은 역할과 기준" : "Description: what this Commodore is responsible for" }
  var legendEntry: String { isKorean ? "기억 항목. 연결이 많을수록 큼" : "Memory entries — more links, bigger dot" }
  var legendObjective: String { isKorean ? "목표: 기억의 출처" : "Objectives: where memories come from" }
  var legendLink: String { isKorean ? "명시 링크(연결된 기억)" : "Explicit links (connected memories)" }
  var legendShared: String { isKorean ? "같은 목표에서 나옴" : "From the same objective" }
  var legendFresh: String { isKorean ? "최근 7일 안에 갱신" : "Updated in the last 7 days" }
  var legendStale: String { isKorean ? "다시 확인할 때(30일 넘게 검증 안 함)" : "Due for a check (unverified for 30+ days)" }

  var statMemory: String { isKorean ? "기억" : "Memories" }
  var statObjectives: String { isKorean ? "출처 목표" : "Source objectives" }
  var statLinks: String { isKorean ? "명시 링크" : "Explicit links" }
  var statStale: String { isKorean ? "확인할 때" : "To verify" }
  var statFresh: String { isKorean ? "최근 7일" : "Last 7 days" }
  var statRev: String { isKorean ? "설명 개정" : "Description revs" }
  var statTopics: String { isKorean ? "주제" : "Topics" }
  func status(_ filter: MemoryStatusFilter) -> String { filter == .stale ? statStale : statFresh }
  var filterClear: String { isKorean ? "필터 해제" : "Clear filter" }
  var filterEmpty: String { isKorean ? "이 상태에 맞는 기억이 없어요." : "No memories match this status filter." }
  var searchResults: String { isKorean ? "검색 결과" : "Search results" }
  func searchBack(_ n: Int) -> String { isKorean ? "검색 (\(n))" : "Search (\(n))" }
  var byBranch: String { isKorean ? "갈래별 기억" : "Memories by branch" }
  var tour: String { isKorean ? "둘러보기" : "Take the tour" }
  var tourHover: String { isKorean ? "점에 올리면 이어진 것만 밝아집니다." : "Hover a dot to light up only its connections." }
  var tourSelect: String { isKorean ? "누르면 여기에 기억 내용이 열립니다." : "Select a dot to read its memory here." }
  var tourChips: String {
    isKorean
      ? "칩을 고르면 그 갈래·목표·링크만 보입니다. 아무것도 고르지 않으면 전부 보입니다."
      : "Pick chips to show only those branches, objectives or links. Pick none to see everything."
  }
  var detailFresh: String { isKorean ? "최근 갱신" : "Recently updated" }
  var requestReview: String { isKorean ? "채팅에서 재검증·수정 요청" : "Ask to verify or update in chat" }
  var openObjective: String { isKorean ? "목표 상세 열기" : "Open objective details" }
  func objectiveLead(_ n: Int) -> String {
    if n == 1 { return isKorean ? "이 목표에서 나온 기억 1개." : "1 memory from this objective." }
    return isKorean
      ? "이 목표에서 나온 기억 \(n)개. 같은 목표를 가리키는 기억끼리 시냅스로 이어집니다."
      : "\(n) memories from this objective, linked where they share it."
  }
  var descNote: String {
    isKorean ? "설명이 바뀔 때마다 개정이 오르고 이 가지에 빛이 흐릅니다." : "Each edit bumps the revision and lights up this branch."
  }
  var objectiveMemories: String { isKorean ? "이 목표를 함께 가리키는 기억" : "Memories sharing this objective" }
  var topicEntries: String { isKorean ? "이 주제의 항목" : "Entries in this topic" }
  func sharedMore(_ n: Int) -> String { isKorean ? "나머지 \(n)개 모두 보기" : "Show \(n) more" }
  var sharedLess: String { isKorean ? "간략히 보기" : "Show fewer" }
  func session(_ n: Int) -> String { isKorean ? "세션 \(n)" : "session \(n)" }
  func handled(_ n: Int) -> String { isKorean ? "처리 \(n)" : "handled \(n)" }
  func nodeAccessibility(_ node: CommodoreMapNode) -> String {
    switch node.kind {
    case .core: isKorean ? "사령관 \(node.label)" : "Commodore \(node.label)"
    case .description: descriptionLabel
    case .branch: node.label
    case .topic: isKorean ? "주제: \(node.topic ?? node.label)" : "Topic: \(node.topic ?? node.label)"
    case .memory: isKorean ? "기억: \(node.label)" : "Memory: \(node.label)"
    case .objective: isKorean ? "목표: \(node.label)" : "Objective: \(node.label)"
    }
  }
}

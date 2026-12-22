import Foundation

/// `CommodoreSidebarLayout` (fleet-protocol `sidebar-layout.ts`). Row ids are Commodore and TaskForce ids alike.
struct CommodoreSidebarSection: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  var name: String
  var collapsed: Bool
}

struct CommodoreSidebarLayout: Decodable, Equatable, Sendable {
  static let maxSections = 100
  static let maxSectionNameLength = 80

  var sections: [CommodoreSidebarSection] = []
  var membership: [String: String] = [:]
  var unsectionedCollapsed = false
}

/// The write commands of `commodore/sidebar`, plus the flat `commodore/order` write used while no section exists.
enum CommodoreSidebarCommand: Equatable, Sendable {
  case create(name: String, afterId: String? = nil, rowId: String? = nil)
  case rename(sectionId: String, name: String)
  case reorder(sectionId: String, up: Bool)
  case collapse(sectionId: String?, collapsed: Bool)
  case delete(sectionId: String)
  case move(rowId: String, sectionId: String?, targetId: String? = nil, after: Bool = false)
  case order([String])

  var route: ConsoleRoute {
    if case .order = self { return .commodoreOrder }
    return .commodoreSidebar
  }

  func body() throws -> Data {
    var payload: [String: Any]
    switch self {
    case let .create(name, afterId, rowId):
      payload = ["op": "create", "name": name]
      if let afterId { payload["afterId"] = afterId }
      if let rowId { payload["rowId"] = rowId }
    case let .rename(sectionId, name):
      payload = ["op": "rename", "sectionId": sectionId, "name": name]
    case let .reorder(sectionId, up):
      payload = ["op": "reorder", "sectionId": sectionId, "direction": up ? "up" : "down"]
    case let .collapse(sectionId, collapsed):
      payload = ["op": "collapse", "sectionId": sectionId ?? NSNull(), "collapsed": collapsed]
    case let .delete(sectionId):
      payload = ["op": "delete", "sectionId": sectionId, "confirm": true]
    case let .move(rowId, sectionId, targetId, after):
      payload = ["op": "move", "rowId": rowId, "sectionId": sectionId ?? NSNull()]
      if let targetId {
        payload["targetId"] = targetId
        payload["after"] = after
      }
    case .order(let ids):
      payload = ["commodoreIds": ids]
    }
    return try JSONSerialization.data(withJSONObject: payload)
  }
}

struct CommodoreSidebarState: Equatable, Sendable {
  /// Every row the server knows, including TaskForces this client may not have loaded yet.
  var order: [String] = []
  /// Nil when the server does not offer sections.
  var layout: CommodoreSidebarLayout? = nil

  var sections: [CommodoreSidebarSection] { layout?.sections ?? [] }
  var supportsSections: Bool { layout != nil }

  /// An unknown membership reads as "No section", so a row can never disappear.
  func sectionId(of rowId: String) -> String? {
    guard let id = layout?.membership[rowId], sections.contains(where: { $0.id == id }) else { return nil }
    return id
  }

  struct Bucket<Row> {
    let section: CommodoreSidebarSection?
    let collapsed: Bool
    let rows: [Row]
    var key: String { section?.id ?? "none" }
  }

  /// Nil without sections: the list stays flat and has no headers.
  func buckets<Row>(_ rows: [Row], id: (Row) -> String) -> [Bucket<Row>]? {
    guard !sections.isEmpty else { return nil }
    let grouped = Dictionary(grouping: rows) { sectionId(of: id($0)) ?? "" }
    return sections.map { Bucket(section: $0, collapsed: $0.collapsed, rows: grouped[$0.id] ?? []) }
      + [Bucket(section: nil, collapsed: layout?.unsectionedCollapsed ?? false, rows: grouped[""] ?? [])]
  }

  /// The write for dropping `rowId` beside `targetId`. With sections only that one move is sent, so another
  /// window's order survives; a flat list sends the whole order and keeps ids that are not on screen.
  func moveCommand(rowId: String, sectionId: String?, targetId: String?, after: Bool, visible: [String]) -> CommodoreSidebarCommand {
    if !sections.isEmpty { return .move(rowId: rowId, sectionId: sectionId, targetId: targetId, after: after) }
    var ids = order + visible.filter { !order.contains($0) }
    ids.removeAll { $0 == rowId }
    let anchor = targetId.flatMap { ids.firstIndex(of: $0) }
    ids.insert(rowId, at: anchor.map { $0 + (after ? 1 : 0) } ?? ids.count)
    return .order(ids)
  }

  /// What the server will answer, shown while the write is on its way (mirrors `createCommodoreSidebar`).
  /// A created section has no id yet, so it only appears with the response.
  func applying(_ command: CommodoreSidebarCommand) -> CommodoreSidebarState {
    var next = self
    if case .order(let ids) = command {
      next.order = ids
      return next
    }
    guard var layout else { return self }
    let index = { (id: String) in layout.sections.firstIndex { $0.id == id } }
    switch command {
    case .create, .order:
      return self
    case let .rename(sectionId, name):
      if let i = index(sectionId) { layout.sections[i].name = name }
    case let .reorder(sectionId, up):
      guard let i = index(sectionId), layout.sections.indices.contains(i + (up ? -1 : 1)) else { return self }
      layout.sections.swapAt(i, i + (up ? -1 : 1))
    case let .collapse(sectionId, collapsed):
      if let sectionId {
        if let i = index(sectionId) { layout.sections[i].collapsed = collapsed }
      } else {
        layout.unsectionedCollapsed = collapsed
      }
    case let .delete(sectionId):
      layout.sections.removeAll { $0.id == sectionId }
      layout.membership = layout.membership.filter { $0.value != sectionId }
    case let .move(rowId, sectionId, targetId, after):
      layout.membership[rowId] = sectionId
      if targetId != rowId {
        next.order.removeAll { $0 == rowId }
        let last = next.order.last { (layout.membership[$0]) == sectionId }
        let anchor = (targetId ?? last).flatMap { next.order.firstIndex(of: $0) }
        next.order.insert(rowId, at: anchor.map { $0 + (targetId == nil || after ? 1 : 0) } ?? next.order.count)
      }
    }
    next.layout = layout
    return next
  }
}

struct CommodoreSidebarResult: Decodable, Equatable, Sendable {
  var createdSectionId: String? = nil
}

enum CommodoreSidebarFailure: Equatable, Sendable {
  case order, section
}

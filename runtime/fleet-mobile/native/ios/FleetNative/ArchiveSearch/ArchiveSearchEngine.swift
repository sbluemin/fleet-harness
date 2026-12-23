import Foundation

/// Pure, deterministic search and filtering engine for Global Search, Archive, Archive-in-Search,
/// and per-commodore Archived Finished lists.
/// Performs no network calls, no restore/session side effects, and no name-to-ID reverse mapping.
enum ArchiveSearchEngine {
  static let recentLimit = 8

  static func normalizeQuery(_ raw: String) -> String {
    raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  }

  /// Sorts archive entries by `archivedAtMs` descending, tie-breaking by `targetId` ascending.
  static func sortedArchiveEntries(_ entries: [ArchiveEntryInput]) -> [ArchiveEntryInput] {
    entries.sorted { lhs, rhs in
      let leftTs = lhs.archivedAtMs ?? -Double.greatestFiniteMagnitude
      let rightTs = rhs.archivedAtMs ?? -Double.greatestFiniteMagnitude
      if leftTs != rightTs {
        return leftTs > rightTs
      }
      return lhs.targetId < rhs.targetId
    }
  }

  /// Global search across commodores, task forces, active objective conversations,
  /// not-started fresh clusters, and archived records.
  /// Returns empty immediately when `context.canReadAndAct` is false (fail-closed).
  static func globalSearch(
    query: String,
    filter: GlobalSearchFilter,
    data: ArchiveSearchDataInput,
    restoredTargetIds: Set<String>,
    context: ArchiveSearchAccessContext,
    strings: ArchiveSearchStrings
  ) -> GlobalSearchResults {
    guard context.canReadAndAct else { return .empty }

    let needle = normalizeQuery(query)
    let verifiedCommodores = data.commodores.filter { context.ownsCommodore($0.commodoreId) }
    var commodoreNameById: [String: String] = [:]
    commodoreNameById.reserveCapacity(verifiedCommodores.count)
    for commodore in verifiedCommodores {
      commodoreNameById[commodore.commodoreId] = commodore.displayName
    }

    if needle.hasPrefix(">") { return .empty }
    let people = filter == .all || filter == .commodore
    let objectives = filter == .all || filter == .conversation
    let verifiedConversations = data.conversations.filter { context.ownsCommodore($0.commodoreId) }
    let foundCommodores = people ? PaletteMatch.ranked(verifiedCommodores, query: needle) {
      [$0.displayName] + $0.theaters.map(\.label)
    } : []
    let foundTaskForces = people ? PaletteMatch.ranked(data.taskForces, query: needle) {
      [$0.name, $0.topic]
    } : []
    let recentFirst = verifiedConversations.sorted {
      $0.updatedAtMs == $1.updatedAtMs ? $0.id < $1.id : $0.updatedAtMs > $1.updatedAtMs
    }
    let foundConversations = objectives ? PaletteMatch.ranked(recentFirst, query: needle) {
      [$0.title, commodoreNameById[$0.commodoreId] ?? $0.ownerDisplayName, $0.theaterLabel, strings.faceLabel($0.face)]
    } : []
    let fresh = data.freshClusters.filter { $0.isEligibleFreshCluster && context.ownsCommodore($0.commodoreId) }
    let foundFreshClusters = objectives ? PaletteMatch.ranked(fresh, query: needle) {
      [$0.title, commodoreNameById[$0.commodoreId] ?? $0.ownerDisplayName]
    } : []
    let archived = filter == .all || filter == .archived
    let foundArchived = archived ? PaletteMatch.ranked(archiveSearch(
      query: "", snapshot: data.archiveSnapshot, restoredTargetIds: restoredTargetIds, context: context
    ), query: needle) {
      [$0.title, $0.commodoreId.flatMap { commodoreNameById[$0] }]
    } : []

    let recentCards: [SearchRecentCard]
    if needle.isEmpty && filter == .all {
      var cards: [SearchRecentCard] = []
      cards.reserveCapacity(verifiedConversations.count + verifiedCommodores.count)

      for conversation in verifiedConversations {
        cards.append(
          SearchRecentCard(
            id: "conv:\(conversation.commodoreId):\(conversation.objectiveId)",
            title: conversation.title,
            meta: strings.faceLabel(conversation.face),
            timestampMs: conversation.updatedAtMs,
            destination: .objectiveConversation(
              commodoreId: conversation.commodoreId,
              objectiveId: conversation.objectiveId
            ),
            avatarRole: "commander",
            avatarState: conversation.face.rawValue,
            avatarBaseId: conversation.avatarBaseId,
            avatarTone: conversation.avatarTone,
            executionMode: conversation.executionMode
          )
        )
      }

      for commodore in verifiedCommodores {
        cards.append(
          SearchRecentCard(
            id: "cmd:\(commodore.commodoreId)",
            title: commodore.displayName,
            meta: strings.commodoreBadge,
            timestampMs: commodore.lastMessageAtMs ?? 0,
            destination: .commodore(
              commodoreId: commodore.commodoreId,
              preferredTheaterId: commodore.firstAvailableTheaterId
            ),
            avatarRole: "commodore",
            avatarState: "idle",
            avatarBaseId: commodore.avatarBaseId,
            avatarTone: commodore.avatarTone
          )
        )
      }

      recentCards = Array(
        cards.sorted { lhs, rhs in
          if lhs.timestampMs != rhs.timestampMs {
            return lhs.timestampMs > rhs.timestampMs
          }
          return lhs.id < rhs.id
        }.prefix(recentLimit)
      )
    } else {
      recentCards = []
    }

    return GlobalSearchResults(
      recentCards: recentCards,
      commodores: foundCommodores,
      taskForces: foundTaskForces,
      conversations: foundConversations,
      freshClusters: foundFreshClusters,
      archivedEntries: foundArchived
    )
  }

  /// Archive-in-search (`scope = .archive`): matches archived entry `title` ONLY.
  /// Excludes already-restored entries and returns empty when context is blocked.
  static func archiveSearch(
    query: String,
    snapshot: ArchiveSnapshotInput?,
    restoredTargetIds: Set<String>,
    context: ArchiveSearchAccessContext
  ) -> [ArchiveEntryInput] {
    guard context.canReadAndAct, let snapshot else { return [] }
    let matches = snapshot.entries.filter { !restoredTargetIds.contains($0.targetId) }
    return PaletteMatch.ranked(sortedArchiveEntries(matches), query: query) { [$0.title] }
  }

  /// Verified read-only list of directly archived completed objectives for one commodore.
  static func archivedFinishedItems(
    for commodoreId: String,
    data: ArchiveSearchDataInput,
    context: ArchiveSearchAccessContext
  ) -> [ArchivedFinishedItemInput] {
    guard context.canReadAndAct, context.ownsCommodore(commodoreId) else { return [] }
    let raw = data.archivedFinishedByCommodore[commodoreId] ?? []
    return raw
      .filter { $0.commodoreId == commodoreId }
      .sorted { lhs, rhs in
        if lhs.completedAtMs != rhs.completedAtMs {
          return lhs.completedAtMs > rhs.completedAtMs
        }
        return lhs.objectiveId < rhs.objectiveId
      }
  }
}

/// Console palette-match scoring, using grapheme positions for SwiftUI's AttributedString.
struct PaletteMatch {
  var exact = 0
  var score = 0
  var indices = Set<Int>()

  static func ranked<Row>(_ rows: [Row], query: String, aliases: Bool = false, fields: (Row) -> [String?]) -> [Row] {
    let tokens = tokens(query)
    guard !tokens.isEmpty else { return rows }
    return rows.compactMap { row -> (Row, PaletteMatch)? in
      let labels = fields(row).compactMap { $0 }
      let candidates = aliases ? labels : [labels.joined(separator: " ")]
      guard let best = candidates.compactMap({ match($0, tokens: tokens) }).max(by: {
        ($0.exact, $0.score) < ($1.exact, $1.score)
      }) else { return nil }
      return (row, best)
    }.sorted {
      ($0.1.exact, $0.1.score) > ($1.1.exact, $1.1.score)
    }.map(\.0)
  }

  static func tokens(_ query: String) -> [[Character]] {
    query.lowercased().split(whereSeparator: \.isWhitespace).map { Array($0) }
  }

  static func match(_ label: String, tokens: [[Character]], partial: Bool = false) -> PaletteMatch? {
    let chars = Array(label.lowercased())
    var result = PaletteMatch(score: -chars.count)
    func boundary(_ i: Int) -> Bool { i == 0 || chars[i - 1] == " " }
    for token in tokens {
      var start: Int?
      for i in chars.indices where chars[i] == token.first && chars[i...].starts(with: token) {
        if start == nil { start = i }
        if boundary(i) { start = i; break }
      }
      var positions: [Int] = []
      if let start {
        positions = Array(start..<(start + token.count))
        result.exact += 1
        result.score += 10_000
      } else {
        var next = 0
        for c in token {
          guard let index = chars[next...].firstIndex(of: c) else { break }
          positions.append(index)
          next = index + 1
        }
        if positions.count != token.count {
          if partial { continue }
          return nil
        }
      }
      var previous: Int?
      for i in positions {
        result.score += previous == i - 1 ? 300 : 100
        if boundary(i) { result.score += 200 }
        result.indices.insert(i)
        previous = i
      }
    }
    return result
  }
}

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

    let foundCommodores: [ArchiveSearchCommodoreInput]
    let foundTaskForces: [ArchiveSearchTaskForceInput]
    if filter == .all || filter == .commodore {
      foundCommodores = verifiedCommodores.filter { commodore in
        guard !needle.isEmpty else { return true }
        if commodore.displayName.lowercased().contains(needle) { return true }
        return commodore.theaters.contains { $0.label.lowercased().contains(needle) }
      }
      foundTaskForces = data.taskForces.filter { taskForce in
        guard !needle.isEmpty else { return true }
        if taskForce.name.lowercased().contains(needle) { return true }
        if let topic = taskForce.topic, topic.lowercased().contains(needle) { return true }
        return false
      }
    } else {
      foundCommodores = []
      foundTaskForces = []
    }

    let verifiedConversations = data.conversations.filter { context.ownsCommodore($0.commodoreId) }

    let foundConversations: [ArchiveSearchConversationInput]
    let foundFreshClusters: [ArchiveSearchFreshClusterInput]
    if filter == .all || filter == .conversation {
      foundConversations = verifiedConversations
        .filter { conversation in
          guard !needle.isEmpty else { return true }
          if conversation.title.lowercased().contains(needle) { return true }
          let ownerName = commodoreNameById[conversation.commodoreId] ?? conversation.ownerDisplayName
          return ownerName?.lowercased().contains(needle) ?? false
        }
        .sorted { lhs, rhs in
          if lhs.updatedAtMs != rhs.updatedAtMs {
            return lhs.updatedAtMs > rhs.updatedAtMs
          }
          return lhs.objectiveId < rhs.objectiveId
        }

      foundFreshClusters = data.freshClusters.filter { cluster in
        guard cluster.isEligibleFreshCluster, context.ownsCommodore(cluster.commodoreId) else {
          return false
        }
        guard !needle.isEmpty else { return true }
        if cluster.title.lowercased().contains(needle) { return true }
        let ownerName = commodoreNameById[cluster.commodoreId] ?? cluster.ownerDisplayName
        return ownerName?.lowercased().contains(needle) ?? false
      }
    } else {
      foundConversations = []
      foundFreshClusters = []
    }

    let foundArchived: [ArchiveEntryInput]
    if filter == .all || filter == .archived {
      foundArchived = archiveSearch(
        query: query,
        snapshot: data.archiveSnapshot,
        restoredTargetIds: restoredTargetIds,
        context: context
      )
    } else {
      foundArchived = []
    }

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
            avatarTone: conversation.avatarTone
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
    let needle = normalizeQuery(query)
    let matches = snapshot.entries.filter { entry in
      guard !restoredTargetIds.contains(entry.targetId) else { return false }
      guard !needle.isEmpty else { return true }
      return entry.title.lowercased().contains(needle)
    }
    return sortedArchiveEntries(matches)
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

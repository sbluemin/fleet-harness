package com.dotobokuri.fleet.nativeapp.archivesearch

import java.util.Locale

/**
 * Pure, deterministic search, filtering, sorting, recent-rail mixing, and archive badge engine.
 *
 * Strictly separate from Home's commodore-roster search.
 * Rules aligned with `mobile-search-screen.tsx` and `archive-search-boundary.ko.md`:
 * - Matching: `query.trim().lowercase(Locale.ROOT)` substring match.
 * - Preview strings (`lastMessagePreview`, `previewText`) are display-only and never matched.
 * - Commodores filter includes both Commodores (displayName, theater labels) and TaskForces (name, topic).
 * - Objectives filter includes active objective conversations (title, owner name; sorted by `updatedAt` desc)
 *   and eligible fresh clusters (`!hasRootConversation && hasRow && !isCommodoreRow && !isDone`; title, owner name).
 * - Archived filter & archive-scoped search match archived `title` ONLY and omit locally restored IDs.
 * - Recent rail appears ONLY on empty unified query + [UnifiedSearchFilter.ALL], mixes active objective
 *   conversations and commodores by descending timestamp up to [RECENT_LIMIT] (8), while keeping
 *   the full results below.
 */
object ArchiveSearchEngine {
  const val RECENT_LIMIT: Int = 8

  fun normalizeQuery(query: String): String =
    query.trim().lowercase(Locale.ROOT)

  fun searchUnified(
    input: ArchiveSearchInput,
    query: String,
    filter: UnifiedSearchFilter,
    locallyRestoredIds: Set<String> = emptySet(),
    canReadSensitiveData: Boolean = true,
  ): UnifiedSearchResults {
    val needle = normalizeQuery(query)
    if (!canReadSensitiveData) {
      return UnifiedSearchResults(
        query = query,
        normalizedNeedle = needle,
        filter = filter,
        recentItems = emptyList(),
        showRecentRail = false,
        commodores = emptyList(),
        taskForces = emptyList(),
        activeObjectives = emptyList(),
        freshClusters = emptyList(),
        archivedRecords = emptyList(),
      )
    }

    val commodoreNameById = input.commodores.associate { it.commodoreId to it.displayName }

    val includeCommodores = filter == UnifiedSearchFilter.ALL || filter == UnifiedSearchFilter.COMMODORE
    val includeObjectives = filter == UnifiedSearchFilter.ALL || filter == UnifiedSearchFilter.OBJECTIVE
    val includeArchived = filter == UnifiedSearchFilter.ALL || filter == UnifiedSearchFilter.ARCHIVED

    val foundCommodores = if (!includeCommodores) {
      emptyList()
    } else {
      input.commodores.filter { commodore ->
        if (needle.isEmpty()) true
        else {
          commodore.displayName.lowercase(Locale.ROOT).contains(needle) ||
            commodore.theaters.any { it.label.lowercase(Locale.ROOT).contains(needle) }
        }
      }
    }

    val foundTaskForces = if (!includeCommodores) {
      emptyList()
    } else {
      input.taskForces.filter { tf ->
        if (needle.isEmpty()) true
        else {
          tf.name.lowercase(Locale.ROOT).contains(needle) ||
            (tf.topic?.lowercase(Locale.ROOT)?.contains(needle) == true)
        }
      }
    }

    val foundObjectives = if (!includeObjectives) {
      emptyList()
    } else {
      input.activeObjectives
        .filter { conv ->
          if (needle.isEmpty()) true
          else {
            val ownerName = commodoreNameById[conv.commodoreId] ?: conv.ownerDisplayName
            conv.title.lowercase(Locale.ROOT).contains(needle) ||
              (ownerName?.lowercase(Locale.ROOT)?.contains(needle) == true)
          }
        }
        .sortedWith(
          compareByDescending<SearchableObjectiveConversation> { it.updatedAt }
            .thenBy { it.objectiveId },
        )
    }

    val foundFresh = if (!includeObjectives) {
      emptyList()
    } else {
      input.freshClusters.filter { cluster ->
        if (!cluster.isEligibleForSearch) return@filter false
        if (needle.isEmpty()) true
        else {
          val ownerName = commodoreNameById[cluster.commodoreId] ?: cluster.ownerDisplayName
          cluster.title.lowercase(Locale.ROOT).contains(needle) ||
            (ownerName?.lowercase(Locale.ROOT)?.contains(needle) == true)
        }
      }
    }

    val foundArchived = if (!includeArchived) {
      emptyList()
    } else {
      filterArchivedEntries(
        archiveState = input.archiveState,
        needle = needle,
        locallyRestoredIds = locallyRestoredIds,
      )
    }

    val recentItems = buildRecentItems(
      commodores = input.commodores,
      activeObjectives = input.activeObjectives,
    )
    val showRecentRail = needle.isEmpty() &&
      filter == UnifiedSearchFilter.ALL &&
      recentItems.isNotEmpty()

    return UnifiedSearchResults(
      query = query,
      normalizedNeedle = needle,
      filter = filter,
      recentItems = recentItems,
      showRecentRail = showRecentRail,
      commodores = foundCommodores,
      taskForces = foundTaskForces,
      activeObjectives = foundObjectives,
      freshClusters = foundFresh,
      archivedRecords = foundArchived,
    )
  }

  fun searchArchive(
    archiveState: ArchiveSnapshotState,
    query: String,
    locallyRestoredIds: Set<String> = emptySet(),
    canShowArchived: Boolean = true,
  ): ArchiveScopedSearchResults {
    val needle = normalizeQuery(query)
    val entries = if (!canShowArchived) {
      emptyList()
    } else {
      filterArchivedEntries(
        archiveState = archiveState,
        needle = needle,
        locallyRestoredIds = locallyRestoredIds,
      )
    }
    return ArchiveScopedSearchResults(
      query = query,
      normalizedNeedle = needle,
      archivedRecords = entries,
    )
  }

  fun visibleArchiveEntries(
    archiveState: ArchiveSnapshotState,
    locallyRestoredIds: Set<String> = emptySet(),
    canShowArchived: Boolean = true,
  ): List<ArchivedRecordItem> {
    if (!canShowArchived) return emptyList()
    return filterArchivedEntries(
      archiveState = archiveState,
      needle = "",
      locallyRestoredIds = locallyRestoredIds,
    )
  }

  fun computeArchiveBadgeCount(
    archiveState: ArchiveSnapshotState,
    locallyRestoredIds: Set<String>,
    canShowArchived: Boolean,
  ): Int {
    if (!canShowArchived) return 0
    val ready = archiveState as? ArchiveSnapshotState.Ready ?: return 0
    val hiddenInSnapshot = ready.entries.count { entry ->
      entry.targetId in locallyRestoredIds || entry.rootObjectiveId in locallyRestoredIds
    }
    val baseTotal = maxOf(ready.total, ready.entries.size)
    return (baseTotal - hiddenInSnapshot).coerceAtLeast(0)
  }

  fun sortArchiveEntries(entries: List<ArchivedRecordItem>): List<ArchivedRecordItem> =
    entries.sortedWith(
      compareByDescending<ArchivedRecordItem> { it.archivedAt }
        .thenBy { it.targetId },
    )

  private fun filterArchivedEntries(
    archiveState: ArchiveSnapshotState,
    needle: String,
    locallyRestoredIds: Set<String>,
  ): List<ArchivedRecordItem> {
    val ready = archiveState as? ArchiveSnapshotState.Ready ?: return emptyList()
    return sortArchiveEntries(ready.entries).filter { entry ->
      val isHidden = entry.targetId in locallyRestoredIds ||
        entry.rootObjectiveId in locallyRestoredIds
      if (isHidden) return@filter false
      needle.isEmpty() || entry.title.lowercase(Locale.ROOT).contains(needle)
    }
  }

  private fun buildRecentItems(
    commodores: List<SearchableCommodore>,
    activeObjectives: List<SearchableObjectiveConversation>,
  ): List<RecentSearchItem> {
    val combined = ArrayList<RecentSearchItem>(commodores.size + activeObjectives.size)
    for (conv in activeObjectives) {
      combined.add(
        RecentSearchItem.Objective(
          key = "conv:${conv.commodoreId}:${conv.objectiveId}",
          title = conv.title,
          face = conv.face,
          timestamp = conv.updatedAt,
          commodoreId = conv.commodoreId,
          objectiveId = conv.objectiveId,
          avatarObjectiveId = conv.avatarObjectiveId,
        ),
      )
    }
    for (commodore in commodores) {
      combined.add(
        RecentSearchItem.Commodore(
          key = "cmd:${commodore.commodoreId}",
          title = commodore.displayName,
          timestamp = commodore.lastMessageAt,
          commodoreId = commodore.commodoreId,
          initialTheaterId = commodore.firstAvailableTheaterId,
        ),
      )
    }
    return combined
      .sortedWith(
        compareByDescending<RecentSearchItem> { it.timestamp }
          .thenBy { it.key },
      )
      .take(RECENT_LIMIT)
  }
}

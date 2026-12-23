package com.dotobokuri.fleet.nativeapp.archivesearch

/**
 * Scope of the search surface.
 * - [UNIFIED]: Global search opened from More or Shortcuts (recent rail + 4 filters).
 * - [ARCHIVE]: Archive-scoped search opened from the Archive screen (archived titles only).
 */
enum class ArchiveSearchScope {
  UNIFIED,
  ARCHIVE,
}

/**
 * Filter chips for [ArchiveSearchScope.UNIFIED].
 * TaskForces are grouped under [COMMODORE] (and [ALL]), matching mobile-search-screen.tsx.
 */
enum class UnifiedSearchFilter {
  ALL,
  COMMODORE,
  OBJECTIVE,
  ARCHIVED,
}

/**
 * Visual/activity state of an active objective conversation in search results and recent cards.
 */
enum class ObjectiveSearchFace {
  AWAITING,
  RUNNING,
  IDLE,
  UNSEEN,
  ENDED,
  FRESH,
  REVIEW,
  DONE,
}

/**
 * Navigation return target preserved when opening search or archive.
 */
enum class SearchReturnTarget {
  HOME,
  MORE,
  SHORTCUTS,
  ARCHIVE,
}

enum class ArchiveSearchVisitSurface {
  UNIFIED_SEARCH,
  ARCHIVE,
  ARCHIVE_SEARCH,
}

class ArchiveSearchVisitToken internal constructor(
  val id: Long,
  val surface: ArchiveSearchVisitSurface,
  val generation: Long,
  val returnTarget: SearchReturnTarget,
)

data class ArchiveAuthorityContext(
  val consoleId: String,
  val accountKey: String,
  val loginGeneration: Long,
  val hasFullAccess: Boolean,
  val isConnected: Boolean,
  val isForeground: Boolean = true,
  val hasWindowFocus: Boolean = true,
  val knownCommodoreIds: Set<String> = emptySet(),
) {
  data class Identity(
    val consoleId: String,
    val accountKey: String,
    val loginGeneration: Long,
  )

  val identity: Identity
    get() = Identity(
      consoleId = consoleId,
      accountKey = accountKey,
      loginGeneration = loginGeneration,
    )

  val canReadSensitiveData: Boolean
    get() = consoleId.isNotBlank() &&
      accountKey.isNotBlank() &&
      hasFullAccess &&
      isConnected &&
      isForeground &&
      hasWindowFocus

  val canMutate: Boolean
    get() = canReadSensitiveData

  /** Empty [knownCommodoreIds] means zero known owners (never wildcard). */
  fun ownsCommodore(commodoreId: String?): Boolean =
    !commodoreId.isNullOrBlank() && commodoreId in knownCommodoreIds
}

enum class ArchiveBlockReason {
  MONITORING_OR_NO_FULL_ACCESS,
  DISCONNECTED,
  INACTIVE_WINDOW,
  SESSION_INVALIDATED,
  OWNER_REMOVED,
}

// ── Search & Archive Input Models (injected by host; JSON DTOs live outside this package) ──

data class SearchableTheater(
  val theaterId: String,
  val label: String,
  val isAvailable: Boolean,
)

data class SearchableCommodore(
  val commodoreId: String,
  val displayName: String,
  val theaters: List<SearchableTheater> = emptyList(),
  /** Display-only preview text. Never matched by search queries. */
  val lastMessagePreview: String? = null,
  val lastMessageAt: Long = 0L,
) {
  val firstAvailableTheaterId: String?
    get() = theaters.firstOrNull { it.isAvailable }?.theaterId
}

data class SearchableTaskForce(
  val id: String,
  val name: String,
  val topic: String? = null,
  /** Display-only preview text. Never matched by search queries. */
  val previewText: String? = null,
  val memberIds: List<String> = emptyList(),
)

data class SearchableObjectiveConversation(
  val commodoreId: String,
  val objectiveId: String,
  val title: String,
  val ownerDisplayName: String? = null,
  val theaterLabel: String? = null,
  val updatedAt: Long = 0L,
  val face: ObjectiveSearchFace = ObjectiveSearchFace.IDLE,
  val isCluster: Boolean = true,
  val avatarObjectiveId: String? = null,
  val executionMode: String? = null,
)

data class SearchableFreshCluster(
  val commodoreId: String,
  val objectiveId: String,
  val title: String,
  val ownerDisplayName: String? = null,
  val hasRootConversation: Boolean = false,
  val hasRow: Boolean = true,
  val isCommodoreRow: Boolean = false,
  val isDone: Boolean = false,
  val avatarObjectiveId: String? = null,
  val executionMode: String? = null,
) {
  /** Eligible as a fresh (unstarted) objective result only when no root conversation exists, row is present, not a commodore row, and not done. */
  val isEligibleForSearch: Boolean
    get() = !hasRootConversation && hasRow && !isCommodoreRow && !isDone
}

data class ArchivedRecordItem(
  val targetId: String,
  val rootObjectiveId: String,
  val commodoreId: String,
  val title: String,
  val ownerDisplayName: String? = null,
  val theaterId: String? = null,
  val theaterLabel: String? = null,
  val archivedAt: Long = 0L,
  val location: String? = null,
  val isIncomplete: Boolean = false,
  val avatarObjectiveId: String? = null,
  val executionMode: String? = null,
)

data class ArchivedFinishedItem(
  val commodoreId: String,
  val objectiveId: String,
  val title: String,
  val detail: String? = null,
  val completedAt: Long = 0L,
  val avatarObjectiveId: String? = null,
  val hasSession: Boolean = false,
  val executionMode: String? = null,
)

sealed interface ArchiveSnapshotState {
  data object Loading : ArchiveSnapshotState
  data class Ready(
    val revision: Long,
    val total: Int,
    val entries: List<ArchivedRecordItem>,
    val isRefreshing: Boolean = false,
  ) : ArchiveSnapshotState
  data class Error(
    val message: String? = null,
    val isAuthFailure: Boolean = false,
  ) : ArchiveSnapshotState
  data class Blocked(
    val reason: ArchiveBlockReason,
  ) : ArchiveSnapshotState
}

sealed interface ArchivedFinishedState {
  data object Loading : ArchivedFinishedState
  data class Ready(
    val items: List<ArchivedFinishedItem>,
  ) : ArchivedFinishedState
  data class Error(
    val message: String? = null,
  ) : ArchivedFinishedState
  data class Blocked(
    val reason: ArchiveBlockReason,
  ) : ArchivedFinishedState
}

/**
 * Aggregated read-only input supplied to the search screen and engine.
 */
data class ArchiveSearchInput(
  val commodores: List<SearchableCommodore> = emptyList(),
  val taskForces: List<SearchableTaskForce> = emptyList(),
  val activeObjectives: List<SearchableObjectiveConversation> = emptyList(),
  val freshClusters: List<SearchableFreshCluster> = emptyList(),
  val archiveState: ArchiveSnapshotState = ArchiveSnapshotState.Loading,
)

// ── Computed Search Output Models ──

sealed interface RecentSearchItem {
  val key: String
  val title: String
  val timestamp: Long
  val destination: ArchiveSearchDestination

  data class Objective(
    override val key: String,
    override val title: String,
    val face: ObjectiveSearchFace,
    override val timestamp: Long,
    val commodoreId: String,
    val objectiveId: String,
    val avatarObjectiveId: String?,
    val executionMode: String? = null,
  ) : RecentSearchItem {
    override val destination: ArchiveSearchDestination
      get() = ArchiveSearchDestination.ObjectiveConversation(
        commodoreId = commodoreId,
        objectiveId = objectiveId,
      )
  }

  data class Commodore(
    override val key: String,
    override val title: String,
    override val timestamp: Long,
    val commodoreId: String,
    val initialTheaterId: String?,
  ) : RecentSearchItem {
    override val destination: ArchiveSearchDestination
      get() = ArchiveSearchDestination.Commodore(
        commodoreId = commodoreId,
        initialTheaterId = initialTheaterId,
      )
  }
}

data class UnifiedSearchResults(
  val query: String,
  val normalizedNeedle: String,
  val filter: UnifiedSearchFilter,
  val recentItems: List<RecentSearchItem>,
  val showRecentRail: Boolean,
  val commodores: List<SearchableCommodore>,
  val taskForces: List<SearchableTaskForce>,
  val activeObjectives: List<SearchableObjectiveConversation>,
  val freshClusters: List<SearchableFreshCluster>,
  val archivedRecords: List<ArchivedRecordItem>,
) {
  val hasAnyResult: Boolean
    get() = commodores.isNotEmpty() ||
      taskForces.isNotEmpty() ||
      activeObjectives.isNotEmpty() ||
      freshClusters.isNotEmpty() ||
      archivedRecords.isNotEmpty()
}

data class ArchiveScopedSearchResults(
  val query: String,
  val normalizedNeedle: String,
  val archivedRecords: List<ArchivedRecordItem>,
)

// ── Navigation Destination Keys & Callbacks ──

/**
 * Strongly-typed destination emitted when a user selects a search result or archived-finished item.
 * Always distinguishes kind and carries actual IDs (plus owner ID for objectives) so same-title
 * items are never conflated.
 */
sealed interface ArchiveSearchDestination {
  data class Commodore(
    val commodoreId: String,
    val initialTheaterId: String?,
  ) : ArchiveSearchDestination

  data class TaskForce(
    val taskForceId: String,
  ) : ArchiveSearchDestination

  data class ObjectiveConversation(
    val commodoreId: String,
    val objectiveId: String,
  ) : ArchiveSearchDestination

  data class FreshObjective(
    val commodoreId: String,
    val objectiveId: String,
  ) : ArchiveSearchDestination

  /** Read-only archived-completed objective detail. Never triggers restore or session start. */
  data class ArchivedFinishedDetail(
    val commodoreId: String,
    val objectiveId: String,
  ) : ArchiveSearchDestination
}

/**
 * Explicit navigation callback contract wired by the host shell in integration.
 */
interface ArchiveSearchNavigationCallbacks {
  fun onOpenCommodore(commodoreId: String, initialTheaterId: String?)
  fun onOpenTaskForce(taskForceId: String)
  fun onOpenObjectiveConversation(commodoreId: String, objectiveId: String)
  fun onOpenFreshObjective(commodoreId: String, objectiveId: String)
  fun onOpenArchivedFinishedReadOnly(commodoreId: String, objectiveId: String)
  fun onOpenArchiveScreen()
  fun onOpenArchiveSearch()
  fun onClose(returnTarget: SearchReturnTarget)
  fun onClearReturnTarget()
}

// ── Archive / Undo / Restore Operation Contracts ──

data class ArchiveUndoReceipt(
  val authorityIdentity: ArchiveAuthorityContext.Identity,
  val commodoreId: String,
  val targetId: String,
  val archiveId: String,
  val title: String,
  val issuedAtMs: Long,
) {
  val expiresAtMs: Long
    get() = issuedAtMs + UNDO_WINDOW_MS

  /** Valid strictly within `[issuedAtMs, issuedAtMs + 8_000L)`. Rejects clock reversal and `>= 8s`. */
  fun isValidAt(nowMs: Long): Boolean =
    commodoreId.isNotBlank() && nowMs >= issuedAtMs && nowMs < expiresAtMs

  fun isExpiredAt(nowMs: Long): Boolean = !isValidAt(nowMs)

  companion object {
    const val UNDO_WINDOW_MS: Long = 8_000L
  }
}

/**
 * Result of a single `access` (`intent = ensure-active`) restore call.
 * [restoredIds] may be empty when the target cluster was already active.
 */
data class RestoreOperationResult(
  val targetId: String,
  val rootObjectiveId: String,
  val restoredIds: List<String>,
  val alreadyActive: Boolean = restoredIds.isEmpty(),
)

/**
 * Result of a root-record archive call (`POST /records/:id/archive`).
 */
data class RootArchiveOperationResult(
  val targetId: String,
  val archiveId: String,
)

/**
 * Result of a standalone objective archive call (`POST /objective/archive` with `restorable = true`).
 * Does NOT return an undo receipt.
 */
data class StandaloneArchiveOperationResult(
  val commodoreId: String,
  val objectiveId: String,
  val restorable: Boolean = true,
)

enum class ArchiveToastKind {
  RESTORED,
  RESTORE_FAILED,
  ARCHIVED_WITH_UNDO,
  ARCHIVED_STANDALONE,
  ARCHIVE_FAILED,
  UNDO_SUCCEEDED,
  UNDO_FAILED,
}

data class ArchiveToastEvent(
  val id: Long,
  val kind: ArchiveToastKind,
  val title: String? = null,
  val receipt: ArchiveUndoReceipt? = null,
)

interface ArchiveOperationGateway {
  suspend fun restoreBatch(entries: List<ArchivedRecordItem>, revision: Long): Result<Unit>

  suspend fun restoreEnsureActive(
    commodoreId: String,
    targetId: String,
    rootObjectiveId: String,
  ): Result<RestoreOperationResult>

  suspend fun archiveRootRecord(
    commodoreId: String,
    targetId: String,
  ): Result<RootArchiveOperationResult>

  suspend fun archiveStandaloneObjective(
    commodoreId: String,
    objectiveId: String,
  ): Result<StandaloneArchiveOperationResult>

  suspend fun undoRootArchive(
    commodoreId: String,
    targetId: String,
    archiveId: String,
  ): Result<Unit>

  suspend fun refreshGeneralObjectives()

  suspend fun refreshArchiveSnapshot()
}

/**
 * Shared UI state exposed by [ArchiveSearchStateController] to Archive, Unified Search,
 * Archive Search, Archived Finished, and the More-tab badge.
 */
data class ArchiveSearchSharedState(
  val authority: ArchiveAuthorityContext?,
  val archiveState: ArchiveSnapshotState = ArchiveSnapshotState.Loading,
  val archivedFinishedByCommodore: Map<String, ArchivedFinishedState> = emptyMap(),
  /** Non-null while a restore is in flight across ANY of the 3 surfaces (shared single lock). */
  val restoringTargetId: String? = null,
  /** Optimistically hidden target/root IDs after restore succeeds, cleared on fresh snapshot sync. */
  val locallyRestoredIds: Set<String> = emptySet(),
  /** Successful single restores are retained only for the originating visit. */
  val restoredRows: List<ArchivedRecordItem> = emptyList(),
  /** In-flight `(consoleId, targetId)` pairs for root-record archive deduplication. */
  val archivingKeys: Set<Pair<String, String>> = emptySet(),
  /** Active 8-second undo receipt for the most recent root-record archive only. */
  val activeUndoReceipt: ArchiveUndoReceipt? = null,
  /** Latest toast event for the current authority generation. */
  val latestToast: ArchiveToastEvent? = null,
  /** Monotonic badge count for the More tab's Archive card. */
  val archiveBadgeCount: Int = 0,
) {
  /** Presentation only. Restore validation always consults the unmodified server snapshot. */
  internal fun displaySnapshot(): ArchiveSnapshotState {
    val ready = archiveState as? ArchiveSnapshotState.Ready ?: return archiveState
    if (restoredRows.isEmpty() || authority?.canReadSensitiveData != true) return ready
    return ready.copy(entries = (ready.entries + restoredRows).distinctBy { it.targetId })
  }

  internal val hiddenIds: Set<String>
    get() = if (restoredRows.isEmpty()) locallyRestoredIds else
      locallyRestoredIds - restoredRows.flatMap { listOf(it.rootObjectiveId, it.targetId) }

  val isRestoreBusy: Boolean
    get() = restoringTargetId != null
}

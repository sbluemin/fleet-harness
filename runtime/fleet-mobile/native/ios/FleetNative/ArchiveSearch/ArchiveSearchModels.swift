import Foundation

// MARK: - Scope & Access Context

struct ArchiveSearchScopeKey: Hashable, Sendable {
  let consoleId: String
  let accountKey: String
  let sessionGeneration: String

  init(consoleId: String, accountKey: String = "default", sessionGeneration: String) {
    self.consoleId = consoleId
    self.accountKey = accountKey
    self.sessionGeneration = sessionGeneration
  }
}

enum ArchiveSearchBlockReason: Equatable, Sendable {
  case unauthorized
  case forbidden
  case monitoringBlocked
  case sessionReplaced
  case connectionGap
  case ownerRemoved
  case inactiveContext
}

struct ArchiveSearchAccessContext: Equatable, Sendable {
  let scope: ArchiveSearchScopeKey
  let isSessionValid: Bool
  let hasFullAccess: Bool
  let isMonitoring: Bool
  let isForegroundActive: Bool
  let isWindowFocused: Bool
  let isConnected: Bool
  /// Verified owner (`commodoreId`) set from the latest roster (`theaterId` is not an owner ID).
  let validCommodoreIds: Set<String>

  var blockReason: ArchiveSearchBlockReason? {
    if !isSessionValid { return .unauthorized }
    if isMonitoring { return .monitoringBlocked }
    if !hasFullAccess { return .forbidden }
    if !isConnected { return .connectionGap }
    if !isForegroundActive || !isWindowFocused { return .inactiveContext }
    if validCommodoreIds.isEmpty { return .ownerRemoved }
    return nil
  }

  var canReadAndAct: Bool { blockReason == nil }

  func ownsCommodore(_ commodoreId: String) -> Bool {
    validCommodoreIds.contains(commodoreId)
  }
}

// MARK: - Injected Screen Input Models

struct ArchiveSearchTheaterInput: Identifiable, Equatable, Sendable {
  let theaterId: String
  let label: String
  let isAvailable: Bool

  var id: String { theaterId }
}

struct ArchiveSearchCommodoreInput: Identifiable, Equatable, Sendable {
  let commodoreId: String
  let displayName: String
  let theaters: [ArchiveSearchTheaterInput]
  /// Display-only; never matched in search.
  let previewText: String?
  let lastMessageAtMs: Double?
  let avatarBaseId: Int
  let avatarTone: String?

  var id: String { commodoreId }

  var firstAvailableTheaterId: String? {
    theaters.first(where: { $0.isAvailable })?.theaterId
  }
}

struct ArchiveSearchTaskForceInput: Identifiable, Equatable, Sendable {
  let id: String
  let name: String
  let topic: String?
  /// Display-only; never matched in search.
  let previewText: String?
  let memberAvatarBaseIds: [Int]

  var taskForceId: String { id }
}

enum ArchiveSearchObjectiveFace: String, Equatable, Sendable {
  case awaiting
  case running
  case idle
  case unseen
  case ended
  case fresh
  case review
  case done
}

struct ArchiveSearchConversationInput: Identifiable, Equatable, Sendable {
  let objectiveId: String
  let commodoreId: String
  let ownerDisplayName: String?
  let theaterLabel: String?
  let title: String
  let updatedAtMs: Double
  let face: ArchiveSearchObjectiveFace
  let isCluster: Bool
  let avatarBaseId: Int
  let avatarTone: String?
  var executionMode: String? = nil

  var id: String { objectiveId }
}

struct ArchiveSearchFreshClusterInput: Identifiable, Equatable, Sendable {
  let objectiveId: String
  let commodoreId: String
  let ownerDisplayName: String?
  let title: String
  let hasRootConversation: Bool
  let hasRow: Bool
  let isCommodoreRow: Bool
  let isDone: Bool
  let avatarBaseId: Int
  let avatarTone: String?
  var executionMode: String? = nil

  var id: String { objectiveId }

  var isEligibleFreshCluster: Bool {
    !hasRootConversation && hasRow && !isCommodoreRow && !isDone
  }
}

struct ArchiveEntryInput: Identifiable, Equatable, Sendable {
  let targetId: String
  let rootObjectiveId: String
  let commodoreId: String?
  /// Place context only, never a commodore owner filter.
  let theaterId: String?
  let theaterLabel: String?
  let title: String
  let archivedAtMs: Double?
  let location: String?
  let isCompleted: Bool
  let avatarBaseId: Int
  let avatarTone: String?
  var executionMode: String? = nil

  var id: String { targetId }
}

struct ArchiveSnapshotInput: Equatable, Sendable {
  let revision: Int
  let total: Int
  let entries: [ArchiveEntryInput]
}

struct ArchivedFinishedItemInput: Identifiable, Equatable, Sendable {
  let objectiveId: String
  let commodoreId: String
  let title: String
  let detail: String?
  let completedAtMs: Double
  let avatarBaseId: Int
  let avatarTone: String?
  var executionMode: String? = nil

  var id: String { objectiveId }
}

enum ArchiveLoadState: Equatable, Sendable {
  case idle
  case loading
  case loaded
  case failed(ArchiveActionError)
}

struct ArchiveSearchDataInput: Equatable, Sendable {
  var commodores: [ArchiveSearchCommodoreInput] = []
  var taskForces: [ArchiveSearchTaskForceInput] = []
  var conversations: [ArchiveSearchConversationInput] = []
  var freshClusters: [ArchiveSearchFreshClusterInput] = []
  var archiveSnapshot: ArchiveSnapshotInput? = nil
  var archiveLoadState: ArchiveLoadState = .idle
  var archivedFinishedByCommodore: [String: [ArchivedFinishedItemInput]] = [:]
}

// MARK: - Search Filters, Destinations & Return Navigation

enum GlobalSearchFilter: String, CaseIterable, Equatable, Sendable, Identifiable {
  case all
  case commodore
  case conversation
  case archived

  var id: String { rawValue }
}

enum ArchiveSearchDeparture: Equatable, Sendable {
  case home
  case more
  case archive
  case custom(String)
}

enum SearchDestination: Equatable, Sendable {
  case commodore(commodoreId: String, preferredTheaterId: String?)
  case taskForce(taskForceId: String)
  case objectiveConversation(commodoreId: String, objectiveId: String)
  case freshObjectiveInfo(commodoreId: String, objectiveId: String)
  case archivedFinishedReadOnly(commodoreId: String, objectiveId: String)
}

struct SearchRecentCard: Identifiable, Equatable, Sendable {
  let id: String
  let title: String
  let meta: String
  let timestampMs: Double
  let destination: SearchDestination
  let avatarRole: String
  let avatarState: String
  let avatarBaseId: Int
  let avatarTone: String?
  var executionMode: String? = nil

  var objectiveId: String? {
    switch destination {
    case .objectiveConversation(_, let id), .freshObjectiveInfo(_, let id), .archivedFinishedReadOnly(_, let id):
      return id
    case .commodore, .taskForce:
      return nil
    }
  }
}

struct GlobalSearchResults: Equatable, Sendable {
  let recentCards: [SearchRecentCard]
  let commodores: [ArchiveSearchCommodoreInput]
  let taskForces: [ArchiveSearchTaskForceInput]
  let conversations: [ArchiveSearchConversationInput]
  let freshClusters: [ArchiveSearchFreshClusterInput]
  let archivedEntries: [ArchiveEntryInput]

  var hasAnyResults: Bool {
    !commodores.isEmpty
      || !taskForces.isEmpty
      || !conversations.isEmpty
      || !freshClusters.isEmpty
      || !archivedEntries.isEmpty
  }

  static let empty = GlobalSearchResults(
    recentCards: [],
    commodores: [],
    taskForces: [],
    conversations: [],
    freshClusters: [],
    archivedEntries: []
  )
}

// MARK: - Archive / Restore / Undo Receipts & Signals

/// 8-second undo receipt bound to a root record archive (`commodoreId`, `targetId`, `archiveId`, `scope`).
struct ArchiveReceipt: Equatable, Sendable {
  static let undoWindowSeconds: TimeInterval = 8.0

  let commodoreId: String
  let targetId: String
  let archiveId: String
  let title: String
  let scope: ArchiveSearchScopeKey
  let issuedAt: Date
  let expiresAt: Date

  init(
    commodoreId: String,
    targetId: String,
    archiveId: String,
    title: String,
    scope: ArchiveSearchScopeKey,
    issuedAt: Date = Date(),
    ttl: TimeInterval = ArchiveReceipt.undoWindowSeconds
  ) {
    self.commodoreId = commodoreId
    self.targetId = targetId
    self.archiveId = archiveId
    self.title = title
    self.scope = scope
    self.issuedAt = issuedAt
    self.expiresAt = issuedAt.addingTimeInterval(ttl)
  }

  /// Valid strictly on `[issuedAt, expiresAt)` so exact 8s expiry and clock rollbacks are rejected.
  func isValid(at now: Date, scope currentScope: ArchiveSearchScopeKey) -> Bool {
    scope == currentScope && now >= issuedAt && now < expiresAt
  }
}

struct ArchiveRestoreRequest: Equatable, Sendable {
  static let ensureActiveIntent = "ensure-active"

  let targetId: String
  let rootObjectiveId: String
  let commodoreId: String?
  let intent: String

  init(targetId: String, rootObjectiveId: String, commodoreId: String?) {
    self.targetId = targetId
    self.rootObjectiveId = rootObjectiveId
    self.commodoreId = commodoreId
    self.intent = Self.ensureActiveIntent
  }
}

struct ArchiveRestoreOutcome: Equatable, Sendable {
  let targetId: String
  let rootObjectiveId: String
  let restoredIds: [String]
}

enum ArchiveActionError: Error, Equatable, Sendable {
  case unauthorized
  case forbidden
  case monitoringBlocked
  case sessionReplaced
  case connectionGap
  case ownerRemoved
  case inactiveContext
  case receiptExpired
  case receiptMismatch
  case busy
  case failed(String)
}

struct ArchiveToastMessage: Identifiable, Equatable, Sendable {
  enum Kind: Equatable, Sendable {
    case restored
    case noLongerArchived
    case restoreFailed
    case archivedWithUndo(ArchiveReceipt)
    case standaloneArchived(title: String)
    case archiveFailed
    case undone
    case undoFailed
  }

  let id: UUID
  let kind: Kind

  init(id: UUID = UUID(), kind: Kind) {
    self.id = id
    self.kind = kind
  }
}

enum ArchiveSocketSignal: Equatable, Sendable {
  case archiveChanged(revision: Int, total: Int)
  case clusterChanged(objectiveId: String?)
  case objectiveChanged(commodoreId: String)
  case connectionGap
  case reconnected
}

// MARK: - Required Host Callback Interfaces

@MainActor
struct ArchiveSearchCallbacks {
  let onOpenCommodore: @MainActor (_ commodoreId: String, _ preferredTheaterId: String?) -> Void
  let onOpenTaskForce: @MainActor (_ taskForceId: String) -> Void
  let onOpenObjectiveConversation: @MainActor (_ commodoreId: String, _ objectiveId: String) -> Void
  let onOpenFreshObjectiveInfo: @MainActor (_ commodoreId: String, _ objectiveId: String) -> Void
  let onOpenArchivedFinishedReadOnly: @MainActor (_ commodoreId: String, _ objectiveId: String) -> Void
  let onOpenArchiveFromReceipt: @MainActor () -> Void
  let onReturnToDeparture: @MainActor (_ departure: ArchiveSearchDeparture) -> Void

  let onRefreshArchive: @Sendable (_ scope: ArchiveSearchScopeKey) async throws -> ArchiveSnapshotInput
  let onRefreshGeneralObjectives: @Sendable (_ scope: ArchiveSearchScopeKey) async -> Void
  let onRestoreCluster: @Sendable (_ request: ArchiveRestoreRequest, _ scope: ArchiveSearchScopeKey) async throws -> ArchiveRestoreOutcome
  let onArchiveStandaloneObjective: @Sendable (_ commodoreId: String, _ objectiveId: String, _ scope: ArchiveSearchScopeKey) async throws -> Void
  let onArchiveRootRecord: @Sendable (_ commodoreId: String, _ targetId: String, _ title: String, _ scope: ArchiveSearchScopeKey) async throws -> ArchiveReceipt
  var onRestoreBatch: (@MainActor ([ArchiveEntryInput], Int, ArchiveSearchScopeKey) async throws -> Void)? = nil
  var onRetention: (@MainActor (ArchiveSearchScopeKey) async throws -> ArchiveRetention)? = nil
  var onSearch: (@MainActor (String, String, String, ArchiveSearchScopeKey) async throws -> [PaletteObjective])? = nil
  let onUndoRootArchive: @Sendable (_ commodoreId: String, _ targetId: String, _ archiveId: String, _ scope: ArchiveSearchScopeKey) async throws -> Void
}

struct PaletteObjective: Identifiable, Equatable, Sendable {
  let id: ObjectiveTargetKey
  let title: String
  let done: Bool
  let archived: Bool
  var executionMode: String? = nil
}

enum ArchiveRetention: Equatable, Sendable {
  case loading, unknown, off, days(Int)
}

enum ArchiveAge {
  case all, old, expiring

  func includes(_ entry: ArchiveEntryInput, retention: ArchiveRetention, now: Date) -> Bool {
    if self == .all { return true }
    guard let at = entry.archivedAtMs else { return false }
    let age = now.timeIntervalSince1970 - at / 1000
    if self == .old { return age >= 30 * 86400 }
    guard case .days(let days) = retention else { return false }
    return age >= Double(days - 1) * 86400
  }
}

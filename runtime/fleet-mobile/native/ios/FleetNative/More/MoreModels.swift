import Foundation

enum MoreLanguage: String, Equatable, Hashable, Sendable {
  case ko
  case en

  init(localeIdentifier: String) {
    self = localeIdentifier.lowercased().hasPrefix("ko") ? .ko : .en
  }
}

enum MoreAccessGrade: String, Equatable, Hashable, Sendable {
  case full
  case monitoring
}

enum MoreToolScope: String, Equatable, Hashable, Sendable {
  case fleet
  case theater
}

enum MoreCardTone: String, Equatable, Hashable, Sendable {
  case amber
  case awaiting
  case cerulean
  case teal
  case plum
  case indigo
  case neutral
}

enum MoreBadgeTone: String, Equatable, Hashable, Sendable {
  case neutral
  case awaiting
  case danger
}

struct MoreLocalizedText: Equatable, Hashable, Sendable {
  let ko: String
  let en: String

  init(ko: String, en: String) {
    self.ko = ko
    self.en = en
  }

  init(_ uniform: String) {
    self.ko = uniform
    self.en = uniform
  }

  func resolve(for language: MoreLanguage) -> String {
    switch language {
    case .ko: return ko.isEmpty ? en : ko
    case .en: return en.isEmpty ? ko : en
    }
  }
}

struct MoreBadge: Equatable, Hashable, Sendable {
  let text: String
  let tone: MoreBadgeTone
  let count: Int?

  init(text: String, tone: MoreBadgeTone = .neutral, count: Int? = nil) {
    self.text = text
    self.tone = tone
    self.count = count
  }
}

struct MoreTrailingValue: Equatable, Hashable, Sendable {
  let text: String
  var tone: MoreBadgeTone? = nil
}

/// Active console, account, session generation, commodore/theater context, and access level.
/// Empty consoleId/accountKey, zero generation, nil accessGrade, or disconnected state blocks all access.
struct MoreSessionScope: Equatable, Hashable, Sendable {
  let consoleId: String
  let accountKey: String
  let sessionGeneration: UInt64
  var commodoreId: String? = nil
  var theaterId: String? = nil
  var accessGrade: MoreAccessGrade? = nil
  var isConnected: Bool = true
  var isForeground: Bool = true
  var hasWindowFocus: Bool = true

  var isValidSession: Bool {
    isConnected && isForeground && hasWindowFocus
      && !consoleId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && !accountKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && sessionGeneration > 0
      && accessGrade != nil
  }

  func permits(requiresFullAccess: Bool) -> Bool {
    guard isValidSession else { return false }
    return requiresFullAccess ? accessGrade == .full : true
  }

  var hasTheater: Bool {
    guard let theaterId else { return false }
    return !theaterId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }
}

struct MoreAttentionRegistration: Equatable, Sendable {
  let totalRowCount: Int
  let requiresFullAccess: Bool

  init(totalRowCount: Int, requiresFullAccess: Bool = true) {
    self.totalRowCount = max(0, totalRowCount)
    self.requiresFullAccess = requiresFullAccess
  }
}

struct MoreArchiveRegistration: Equatable, Sendable {
  let snapshotTotal: Int
  let supportsArchiveSearch: Bool
  let requiresFullAccess: Bool

  init(snapshotTotal: Int, supportsArchiveSearch: Bool = true, requiresFullAccess: Bool = true) {
    self.snapshotTotal = max(0, snapshotTotal)
    self.supportsArchiveSearch = supportsArchiveSearch
    self.requiresFullAccess = requiresFullAccess
  }
}

struct MoreCommandBoardRegistration: Equatable, Sendable {
  let reviewCount: Int
  let requiresFullAccess: Bool

  init(reviewCount: Int, requiresFullAccess: Bool = true) {
    self.reviewCount = max(0, reviewCount)
    self.requiresFullAccess = requiresFullAccess
  }
}

struct MoreSearchRegistration: Equatable, Sendable {
  var requiresFullAccess: Bool = true
}

struct MoreSettingsRegistration: Equatable, Sendable {
  /// Device appearance and help stay available to monitoring sessions; full-only sections gate themselves.
  var requiresFullAccess: Bool = false
}

/// Real core screen registrations. Nil entries are omitted and non-executable everywhere.
struct MoreCoreRegistrations: Equatable, Sendable {
  var attention: MoreAttentionRegistration? = nil
  var archive: MoreArchiveRegistration? = nil
  var commandBoard: MoreCommandBoardRegistration? = nil
  var search: MoreSearchRegistration? = nil
  var settings: MoreSettingsRegistration? = nil
}

struct MoreSettingsSectionRegistration: Equatable, Sendable {
  let id: String
  let title: MoreLocalizedText
  var subtitle: MoreLocalizedText? = nil
  var iconName: String? = nil
  var hasMobilePluginRow: Bool = false
  var isModelsSection: Bool = false
  var requiresFullAccess: Bool = true
}

struct MoreDestinationSpec: Equatable, Sendable {
  let order: Int
  var label: MoreLocalizedText? = nil
  var isShown: Bool = true
  var isChip: Bool = true
  /// True when the destination declares a trailing provider (even if its current value is nil).
  var declaresTrailing: Bool = false
  var trailingValue: MoreTrailingValue? = nil
}

struct MoreRailEntryRegistration: Equatable, Sendable {
  let id: String
  let title: MoreLocalizedText
  var iconName: String? = nil
  var mobileIconName: String? = nil
  var mobileDescription: MoreLocalizedText? = nil
  var scope: MoreToolScope = .theater
  var isVisible: Bool = true
  var isSettingsEntry: Bool = false
  var isDesktopOnly: Bool = false
  var surfaceId: String? = nil
  var destination: MoreDestinationSpec? = nil
  var requiresFullAccess: Bool = true
}

/// Single immutable snapshot consumed by More projection, coordinator, and views.
struct MoreInputSnapshot: Equatable, Sendable {
  let scope: MoreSessionScope
  var registrationVersion: UInt64 = 1
  // Assigned by the coordinator, not the feed. A full → restricted → full round trip
  // must not make callbacks from the first presentation valid again.
  var interactionEpoch: UInt64 = 0
  var language: MoreLanguage = .ko
  // The display owner's request, independent of the live SwiftUI accessibility setting.
  var lightMotion: Bool = false
  var core: MoreCoreRegistrations = MoreCoreRegistrations()
  var settingsSections: [MoreSettingsSectionRegistration] = []
  var railEntries: [MoreRailEntryRegistration] = []
  /// Valid deduplicated attention item count per plugin `entryId`.
  var pluginAttentionCounts: [String: Int] = [:]

  func reducesMotion(system: Bool) -> Bool {
    lightMotion || system
  }
}

enum MoreCardKind: Equatable, Hashable, Sendable {
  case attention
  case archive
  case commandBoard
  case search
  case settingsSection(sectionId: String)
  case pluginDestination(entryId: String)
  case railTool(entryId: String, surfaceId: String?, scope: MoreToolScope)
}

struct MoreToolCard: Identifiable, Equatable, Sendable {
  let key: String
  let kind: MoreCardKind
  let iconName: String
  let tone: MoreCardTone
  let title: String
  var subtitle: String? = nil
  var badge: MoreBadge? = nil
  var isDesktopOnly: Bool = false
  var isDisabled: Bool = false
  var requiresFullAccess: Bool = true

  var id: String { key }
}

enum MoreDrawerShortcutKind: Equatable, Hashable, Sendable {
  case pluginDestination(entryId: String)
  case archive
}

struct MoreDrawerShortcut: Identifiable, Equatable, Sendable {
  let key: String
  let kind: MoreDrawerShortcutKind
  let iconName: String
  let label: String
  var badge: MoreBadge? = nil
  var requiresFullAccess: Bool = true

  var id: String { key }
}

enum MoreSelectionKey: Equatable, Hashable, Sendable {
  case card(String)
  case archiveSearch

  var rawKey: String {
    switch self {
    case .card(let key): return key
    case .archiveSearch: return MoreKeys.archiveSearch
    }
  }
}

enum MoreReturnDestination: Equatable, Hashable, Sendable {
  case more
}

enum MoreBackDestination: Equatable, Hashable, Sendable {
  case more
  case home
}

struct MoreActiveTool: Equatable, Hashable, Sendable {
  let cardKey: String
  let entryId: String
  let surfaceId: String?
  let scope: MoreToolScope
  let title: String
  let requiresFullAccess: Bool
}

enum MoreNavigationTarget: Equatable, Hashable, Sendable {
  case attention
  case archive
  case archiveSearch
  case commandBoard
  case search
  case settings(sectionId: String?)
  case pluginDestination(entryId: String, theaterId: String?, commodoreId: String?)
  case railTool(entryId: String, surfaceId: String?)
}

struct MoreInteractionToken: Equatable, Hashable, Sendable {
  let scope: MoreSessionScope
  let registrationVersion: UInt64
  let interactionEpoch: UInt64
  let itemKey: String

  init(_ snapshot: MoreInputSnapshot, key: String) {
    scope = snapshot.scope
    registrationVersion = snapshot.registrationVersion
    interactionEpoch = snapshot.interactionEpoch
    itemKey = key
  }
}

enum MoreKeys {
  static let attention = "core:attention"
  static let archive = "core:archive"
  static let archiveSearch = "core:search:archive"
  static let commandBoard = "core:command-board"
  static let search = "core:search"
  static let settingsRoot = "core:settings"

  static func settingsSection(_ sectionId: String) -> String { "settings:\(sectionId)" }
  static func pluginDestination(_ entryId: String) -> String { "dest:\(entryId)" }
  static func railTool(_ entryId: String) -> String { "rail:\(entryId)" }
}

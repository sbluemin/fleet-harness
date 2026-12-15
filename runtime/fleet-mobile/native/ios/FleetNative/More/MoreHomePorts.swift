import Foundation
import SwiftUI

/// Display preferences owned by the Display/Settings slice and consumed read-only by More.
/// Updating `language` or `lightMotion` must never reset session generation, visit, or split selection.
struct MoreDisplaySettings: Equatable, Sendable {
  var language: MoreLanguage = .ko
  /// App-level light motion request (undetermined -> `false`). OR'd with system reduceMotion inside More.
  var lightMotion: Bool = false
}

/// Minimal Attention entry contract bridged from Home's live `attentionPorts: AttentionPorts?`.
/// Does NOT declare `AttentionPorts` (owned by Attention). Consumes only `count` and `openList`.
/// More never renders an attention list, subscribes to approvals, selects rows, or submits decisions.
struct MoreAttentionEntry {
  let count: Int
  let openList: @MainActor () -> Void
}

/// Injected Settings port. Passing `sectionId == nil` opens Settings root; non-nil passes raw section IDs
/// such as `quota:usage` or `commodore:models` (never prefixed with `settings:`).
struct MoreSettingsPort {
  let openSettings: @MainActor (_ sectionId: String?) -> Void
  var sections: [MoreSettingsSectionRegistration] = []
  var renderSplitSection: (@MainActor (_ sectionId: String, _ title: String) -> AnyView)? = nil
}

/// Injected Command Board (Flow) port. Read-only objective lists must never be passed here.
struct MoreCommandBoardPort {
  let reviewCount: Int
  let openBoard: @MainActor () -> Void
  var renderSplit: (@MainActor () -> AnyView)? = nil
}

/// Single injection unit passed from `CommodoreListView` into `MobileHomeRootView`.
/// Attention and Archive/Search are sourced exclusively from Home's live `attentionPorts` and
/// `ArchiveSearchHomeAssembler` (no stale fallback ports).
struct MoreHomePorts {
  var display: MoreDisplaySettings = MoreDisplaySettings()
  var settings: MoreSettingsPort? = nil
  var commandBoard: MoreCommandBoardPort? = nil
  var railEntries: [MoreRailEntryRegistration] = []
  var pluginAttentionCounts: [String: Int] = [:]
  var onOpenPluginDestination: (@MainActor (_ entryId: String, _ theaterId: String?, _ commodoreId: String?) -> Void)? = nil
  var onOpenRailTool: (@MainActor (_ entryId: String, _ surfaceId: String?) -> Void)? = nil
  var renderSplitPluginDestination: (@MainActor (_ entryId: String) -> AnyView)? = nil
  var renderToolContent: (@MainActor (_ tool: MoreActiveTool) -> AnyView)? = nil

  /// Builds the single `MoreInputSnapshot` consumed by `MoreCoordinator`.
  @MainActor
  func makeInputSnapshot(
    scope: MoreSessionScope,
    registrationVersion: UInt64,
    isSplit: Bool,
    attentionEntry: MoreAttentionEntry? = nil,
    archiveSearchStore: ArchiveSearchStore? = nil
  ) -> MoreInputSnapshot {
    let hasArchiveSearch = archiveSearchStore != nil
    let archiveTotal = archiveSearchStore?.archiveBadgeCount ?? 0

    let core = MoreCoreRegistrations(
      attention: attentionEntry.map { MoreAttentionRegistration(totalRowCount: $0.count) },
      archive: hasArchiveSearch
        ? MoreArchiveRegistration(snapshotTotal: archiveTotal, supportsArchiveSearch: true)
        : nil,
      commandBoard: commandBoard.flatMap { board in
        guard !isSplit || board.renderSplit != nil else { return nil }
        return MoreCommandBoardRegistration(reviewCount: board.reviewCount)
      },
      search: hasArchiveSearch ? MoreSearchRegistration() : nil,
      settings: settings != nil ? MoreSettingsRegistration() : nil
    )

    let settingsSections: [MoreSettingsSectionRegistration]
    if let settings {
      settingsSections = isSplit
        ? (settings.renderSplitSection != nil ? settings.sections : [])
        : settings.sections
    } else {
      settingsSections = []
    }

    return MoreInputSnapshot(
      scope: scope,
      registrationVersion: registrationVersion,
      language: display.language,
      lightMotion: display.lightMotion,
      core: core,
      settingsSections: settingsSections,
      railEntries: railEntries.filter { entry in
        if entry.isDesktopOnly { return true }
        if entry.destination != nil {
          return onOpenPluginDestination != nil && (!isSplit || renderSplitPluginDestination != nil)
        }
        return renderToolContent != nil
      },
      pluginAttentionCounts: pluginAttentionCounts
    )
  }
}

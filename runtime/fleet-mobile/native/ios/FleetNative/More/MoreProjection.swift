import Foundation

/// Pure deterministic projection, sorting, deduplication, selection, and validation rules
/// for the native More surface and Drawer shortcut fragment.
enum MoreProjection {

  struct ProjectedMore: Equatable, Sendable {
    let cards: [MoreToolCard]
    let attentionCount: Int
    let canOpenSettings: Bool
    let canOpenSearch: Bool
    let supportsArchiveSearch: Bool
  }

  struct ProjectedDrawerFragment: Equatable, Sendable {
    let shortcuts: [MoreDrawerShortcut]
    let canOpenSearch: Bool
    let canOpenSettings: Bool
  }

  // MARK: - Destination Filtering & Featured Selection

  /// Returns visible and shown plugin destinations ordered by `(destination.order, registrationIndex)`.
  static func shownDestinations(
    from entries: [MoreRailEntryRegistration],
    scope: MoreSessionScope
  ) -> [MoreRailEntryRegistration] {
    entries
      .enumerated()
      .compactMap { index, entry -> (entry: MoreRailEntryRegistration, order: Int, index: Int)? in
        guard let dest = entry.destination else { return nil }
        guard entry.isVisible, dest.isShown else { return nil }
        guard scope.permits(requiresFullAccess: entry.requiresFullAccess) else { return nil }
        return (entry, dest.order, index)
      }
      .sorted { left, right in
        if left.order != right.order { return left.order < right.order }
        return left.index < right.index
      }
      .map(\.entry)
  }

  /// First `isChip` destination declaring a trailing provider (even when its current value is nil).
  static func featuredDestinationId(from shown: [MoreRailEntryRegistration]) -> String? {
    shown.first(where: { entry in
      guard let dest = entry.destination else { return false }
      return dest.declaresTrailing && dest.isChip
    })?.id
  }

  /// Non-destination, non-settings, visible rail entries permitted by `scope`.
  static func generalPluginEntries(
    from entries: [MoreRailEntryRegistration],
    scope: MoreSessionScope
  ) -> [MoreRailEntryRegistration] {
    entries.filter { entry in
      entry.destination == nil
        && !entry.isSettingsEntry
        && entry.isVisible
        && scope.permits(requiresFullAccess: entry.requiresFullAccess)
    }
  }

  // MARK: - More Cards Projection

  static func projectMore(
    from input: MoreInputSnapshot,
    includeSearch: Bool
  ) -> ProjectedMore {
    guard input.scope.isValidSession else {
      return ProjectedMore(
        cards: [],
        attentionCount: 0,
        canOpenSettings: false,
        canOpenSearch: false,
        supportsArchiveSearch: false
      )
    }

    let strings = MoreStrings(language: input.language)
    let scope = input.scope

    var primaryCards: [MoreToolCard] = []
    var seenKeys: Set<String> = []

    func appendUnique(_ card: MoreToolCard, to target: inout [MoreToolCard]) {
      guard seenKeys.insert(card.key).inserted else { return }
      target.append(card)
    }

    // 1. Attention (console-wide row count; 0 hidden, >99 formatted as 99+)
    var effectiveAttentionCount = 0
    if let attention = input.core.attention,
       scope.permits(requiresFullAccess: attention.requiresFullAccess) {
      effectiveAttentionCount = attention.totalRowCount
      let badge: MoreBadge? = effectiveAttentionCount > 0
        ? MoreBadge(
            text: formatAttentionCount(effectiveAttentionCount),
            tone: .awaiting,
            count: effectiveAttentionCount
          )
        : nil
      appendUnique(
        MoreToolCard(
          key: MoreKeys.attention,
          kind: .attention,
          iconName: "bell.badge",
          tone: effectiveAttentionCount > 0 ? .awaiting : .amber,
          title: strings.attentionTitle,
          badge: badge,
          requiresFullAccess: attention.requiresFullAccess
        ),
        to: &primaryCards
      )
    }

    // 2. Archive
    var supportsArchiveSearch = false
    if let archive = input.core.archive,
       scope.permits(requiresFullAccess: archive.requiresFullAccess) {
      supportsArchiveSearch = archive.supportsArchiveSearch
      let badge: MoreBadge? = archive.snapshotTotal > 0
        ? MoreBadge(text: String(archive.snapshotTotal), tone: .neutral, count: archive.snapshotTotal)
        : nil
      appendUnique(
        MoreToolCard(
          key: MoreKeys.archive,
          kind: .archive,
          iconName: "archivebox",
          tone: .cerulean,
          title: strings.archiveTitle,
          badge: badge,
          requiresFullAccess: archive.requiresFullAccess
        ),
        to: &primaryCards
      )
    }

    // 3. Command Board (Flow) — real review count only
    if let board = input.core.commandBoard,
       scope.permits(requiresFullAccess: board.requiresFullAccess) {
      let badge: MoreBadge? = board.reviewCount > 0
        ? MoreBadge(text: String(board.reviewCount), tone: .awaiting, count: board.reviewCount)
        : nil
      appendUnique(
        MoreToolCard(
          key: MoreKeys.commandBoard,
          kind: .commandBoard,
          iconName: "rectangle.3.group",
          tone: .indigo,
          title: strings.commandBoardTitle,
          badge: badge,
          requiresFullAccess: board.requiresFullAccess
        ),
        to: &primaryCards
      )
    }

    // 4. Mobile settings plugin rows
    let permittedSections = input.settingsSections.filter {
      scope.permits(requiresFullAccess: $0.requiresFullAccess)
    }
    for section in permittedSections where section.hasMobilePluginRow {
      appendUnique(
        MoreToolCard(
          key: MoreKeys.settingsSection(section.id),
          kind: .settingsSection(sectionId: section.id),
          iconName: section.iconName ?? "chart.bar",
          tone: .teal,
          title: section.title.resolve(for: input.language),
          subtitle: section.subtitle?.resolve(for: input.language),
          requiresFullAccess: section.requiresFullAccess
        ),
        to: &primaryCards
      )
    }

    // 5. Deduplicated Models section (only when not already a mobile plugin row)
    if let modelsSection = permittedSections.first(where: { $0.isModelsSection && !$0.hasMobilePluginRow }) {
      appendUnique(
        MoreToolCard(
          key: MoreKeys.settingsSection(modelsSection.id),
          kind: .settingsSection(sectionId: modelsSection.id),
          iconName: modelsSection.iconName ?? "cpu",
          tone: .neutral,
          title: modelsSection.title.resolve(for: input.language),
          requiresFullAccess: modelsSection.requiresFullAccess
        ),
        to: &primaryCards
      )
    }

    // 6. Plugin destinations (excluding featured & chip == false; desktopOnly destinations disabled)
    let shown = shownDestinations(from: input.railEntries, scope: scope)
    let featuredId = featuredDestinationId(from: shown)
    for entry in shown {
      guard entry.id != featuredId, let dest = entry.destination, dest.isChip else { continue }
      let desktopOnly = entry.isDesktopOnly
      let badge = desktopOnly
        ? nil
        : resolvePluginDestinationBadge(
            entryId: entry.id,
            trailing: dest.trailingValue,
            pluginAttentionCounts: input.pluginAttentionCounts
          )
      let title = (dest.label ?? entry.title).resolve(for: input.language)
      let subtitle = joinSubtitleParts([
        entry.mobileDescription?.resolve(for: input.language),
        desktopOnly ? strings.desktopOnly : nil,
      ])
      appendUnique(
        MoreToolCard(
          key: MoreKeys.pluginDestination(entry.id),
          kind: .pluginDestination(entryId: entry.id),
          iconName: entry.mobileIconName ?? entry.iconName ?? "puzzlepiece.extension",
          tone: .indigo,
          title: title,
          subtitle: subtitle,
          badge: badge,
          isDesktopOnly: desktopOnly,
          isDisabled: desktopOnly,
          requiresFullAccess: entry.requiresFullAccess
        ),
        to: &primaryCards
      )
    }

    // 7. Split-only Search row immediately before general tools
    let canOpenSearch = input.core.search.map { scope.permits(requiresFullAccess: $0.requiresFullAccess) } ?? false
    if canOpenSearch, includeSearch, let search = input.core.search {
      appendUnique(
        MoreToolCard(
          key: MoreKeys.search,
          kind: .search,
          iconName: "magnifyingglass",
          tone: .neutral,
          title: strings.searchTitle,
          requiresFullAccess: search.requiresFullAccess
        ),
        to: &primaryCards
      )
    }

    // 8. General plugin tools
    var pluginCards: [MoreToolCard] = []
    for entry in generalPluginEntries(from: input.railEntries, scope: scope) {
      let desktopOnly = entry.isDesktopOnly
      let missingTheater = !scope.hasTheater && entry.scope != .fleet
      let subtitle = joinSubtitleParts([
        entry.mobileDescription?.resolve(for: input.language),
        desktopOnly ? strings.desktopOnly : nil,
        (!desktopOnly && missingTheater) ? strings.theaterRequiredHint : nil,
      ])

      appendUnique(
        MoreToolCard(
          key: MoreKeys.railTool(entry.id),
          kind: .railTool(entryId: entry.id, surfaceId: entry.surfaceId, scope: entry.scope),
          iconName: entry.mobileIconName ?? entry.iconName ?? "wrench.and.screwdriver",
          tone: .neutral,
          title: entry.title.resolve(for: input.language),
          subtitle: subtitle,
          isDesktopOnly: desktopOnly,
          isDisabled: desktopOnly || missingTheater,
          requiresFullAccess: entry.requiresFullAccess
        ),
        to: &pluginCards
      )
    }

    // Stable partition: non-desktop-only first, desktop-only stably at the end.
    let combined = primaryCards + pluginCards
    let orderedCards = combined.filter { !$0.isDesktopOnly } + combined.filter { $0.isDesktopOnly }
    let canOpenSettings = input.core.settings.map { scope.permits(requiresFullAccess: $0.requiresFullAccess) } ?? false

    return ProjectedMore(
      cards: orderedCards,
      attentionCount: effectiveAttentionCount,
      canOpenSettings: canOpenSettings,
      canOpenSearch: canOpenSearch,
      supportsArchiveSearch: supportsArchiveSearch
    )
  }

  // MARK: - Drawer Shortcut Fragment Projection

  static func projectDrawerFragment(from input: MoreInputSnapshot) -> ProjectedDrawerFragment {
    guard input.scope.isValidSession else {
      return ProjectedDrawerFragment(shortcuts: [], canOpenSearch: false, canOpenSettings: false)
    }

    let strings = MoreStrings(language: input.language)
    let scope = input.scope
    let shown = shownDestinations(from: input.railEntries, scope: scope)
    let featuredId = featuredDestinationId(from: shown)

    var shortcuts: [MoreDrawerShortcut] = []
    var seenKeys: Set<String> = []

    for entry in shown {
      guard entry.id != featuredId,
            let dest = entry.destination,
            dest.isChip,
            !entry.isDesktopOnly else { continue }
      let key = MoreKeys.pluginDestination(entry.id)
      guard seenKeys.insert(key).inserted else { continue }
      let badge = resolvePluginDestinationBadge(
        entryId: entry.id,
        trailing: dest.trailingValue,
        pluginAttentionCounts: input.pluginAttentionCounts
      )
      shortcuts.append(
        MoreDrawerShortcut(
          key: key,
          kind: .pluginDestination(entryId: entry.id),
          iconName: entry.mobileIconName ?? entry.iconName ?? "puzzlepiece.extension",
          label: (dest.label ?? entry.title).resolve(for: input.language),
          badge: badge,
          requiresFullAccess: entry.requiresFullAccess
        )
      )
    }

    if let archive = input.core.archive,
       scope.permits(requiresFullAccess: archive.requiresFullAccess),
       seenKeys.insert(MoreKeys.archive).inserted {
      // Drawer archive row intentionally carries no badge (`mobile-shortcut-sheet.tsx:76`).
      shortcuts.append(
        MoreDrawerShortcut(
          key: MoreKeys.archive,
          kind: .archive,
          iconName: "archivebox",
          label: strings.archiveTitle,
          badge: nil,
          requiresFullAccess: archive.requiresFullAccess
        )
      )
    }

    let canOpenSearch = input.core.search.map { scope.permits(requiresFullAccess: $0.requiresFullAccess) } ?? false
    let canOpenSettings = input.core.settings.map { scope.permits(requiresFullAccess: $0.requiresFullAccess) } ?? false

    return ProjectedDrawerFragment(
      shortcuts: shortcuts,
      canOpenSearch: canOpenSearch,
      canOpenSettings: canOpenSettings
    )
  }

  // MARK: - Split Selection Rules

  /// Pure default selection for Split More. Never triggers navigation or write side effects.
  static func resolveDefaultSelection(
    cards: [MoreToolCard],
    attentionCount: Int
  ) -> MoreSelectionKey? {
    if attentionCount > 0,
       cards.contains(where: { $0.key == MoreKeys.attention && !$0.isDisabled }) {
      return .card(MoreKeys.attention)
    }
    if cards.contains(where: { $0.key == MoreKeys.commandBoard && !$0.isDisabled }) {
      return .card(MoreKeys.commandBoard)
    }
    if let firstEnabled = cards.first(where: { !$0.isDisabled }) {
      return .card(firstEnabled.key)
    }
    return nil
  }

  static func resolveEffectiveSelection(
    selection: MoreSelectionKey?,
    cards: [MoreToolCard],
    attentionCount: Int,
    supportsArchiveSearch: Bool
  ) -> MoreSelectionKey? {
    if let selection {
      switch selection {
      case .archiveSearch:
        if supportsArchiveSearch,
           cards.contains(where: { $0.key == MoreKeys.archive && !$0.isDisabled }) {
          return .archiveSearch
        }
      case .card(let key):
        if cards.contains(where: { $0.key == key && !$0.isDisabled }) {
          return .card(key)
        }
      }
    }
    return resolveDefaultSelection(cards: cards, attentionCount: attentionCount)
  }

  static func highlightedRailKey(for effectiveSelection: MoreSelectionKey?) -> String? {
    guard let effectiveSelection else { return nil }
    switch effectiveSelection {
    case .archiveSearch: return MoreKeys.archive
    case .card(let key): return key
    }
  }

  // MARK: - Stale / Delayed Input Validation

  /// Validates that a captured interaction token is still valid against `currentInput`.
  /// Rejects any change in console, account, session generation, connection, access grade,
  /// commodore, theater, or registration version, as well as disabled/desktop-only/unregistered items.
  static func isTokenValid(
    _ token: MoreInteractionToken,
    against currentInput: MoreInputSnapshot,
    includeSearch: Bool
  ) -> Bool {
    guard currentInput.scope.isValidSession else { return false }
    guard token.scope == currentInput.scope else { return false }
    guard token.registrationVersion == currentInput.registrationVersion,
          token.interactionEpoch == currentInput.interactionEpoch else { return false }

    let projected = projectMore(from: currentInput, includeSearch: includeSearch)

    if token.itemKey == MoreKeys.settingsRoot {
      return projected.canOpenSettings
    }
    if token.itemKey == MoreKeys.search {
      return projected.canOpenSearch
    }
    if token.itemKey == MoreKeys.archiveSearch {
      return projected.supportsArchiveSearch
        && projected.cards.contains(where: { $0.key == MoreKeys.archive && !$0.isDisabled })
    }

    guard let card = projected.cards.first(where: { $0.key == token.itemKey }) else {
      return false
    }
    return !card.isDisabled
      && !card.isDesktopOnly
      && currentInput.scope.permits(requiresFullAccess: card.requiresFullAccess)
  }

  // MARK: - Helpers

  static func formatAttentionCount(_ count: Int) -> String {
    count > 99 ? "99+" : String(max(0, count))
  }

  private static func joinSubtitleParts(_ parts: [String?]) -> String? {
    let cleaned = parts.compactMap { raw -> String? in
      guard let raw else { return nil }
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      return trimmed.isEmpty ? nil : trimmed
    }
    return cleaned.isEmpty ? nil : cleaned.joined(separator: " — ")
  }

  private static func resolvePluginDestinationBadge(
    entryId: String,
    trailing: MoreTrailingValue?,
    pluginAttentionCounts: [String: Int]
  ) -> MoreBadge? {
    if let trailing, !trailing.text.isEmpty {
      let tone: MoreBadgeTone = trailing.tone == .danger ? .danger : .neutral
      return MoreBadge(text: trailing.text, tone: tone)
    }
    let count = max(0, pluginAttentionCounts[entryId] ?? 0)
    if count > 0 {
      return MoreBadge(text: String(count), tone: .awaiting, count: count)
    }
    return nil
  }
}

import Combine
import Foundation

/// Single-source return destination slot owned by the host shell.
/// When supplied, `MoreCoordinator` reads and writes only this slot without duplicating return state.
struct MoreReturnSlot {
  let get: () -> MoreReturnDestination?
  let set: (MoreReturnDestination?) -> Void
}

/// Host-injected callbacks for the More surface.
/// Contains no networking, persistence, or separate router state.
struct MoreHostCallbacks {
  let onNavigate: (MoreNavigationTarget) -> Void
  var returnSlot: MoreReturnSlot? = nil
  var onRequestDrawerClose: (() -> Void)? = nil
  var onPopInternalToolDetail: ((MoreActiveTool) -> Void)? = nil
  var onCloseTool: ((MoreActiveTool) -> Void)? = nil
  /// Invoked ONLY on explicit user tap of the Attention row in Split More (never on auto-selection or re-render).
  var onExplicitSplitAttentionTap: (() -> Void)? = nil
}

/// Request passed to the host's split-pane content builder for the right pane.
struct MoreSplitContentRequest: Equatable, Sendable {
  let selection: MoreSelectionKey
  let selectedCard: MoreToolCard?
  let scope: MoreSessionScope
  let language: MoreLanguage

  /// Full scope + selection identity for SwiftUI `.id(...)` so account/console/commodore/theater/grade
  /// changes always discard the previous detail view immediately.
  var paneIdentity: MoreSplitPaneIdentity {
    MoreSplitPaneIdentity(scope: scope, selection: selection)
  }
}

struct MoreSplitPaneIdentity: Equatable, Hashable, Sendable {
  let scope: MoreSessionScope
  let selection: MoreSelectionKey
}

/// State coordinator for Phone More, Split More, Tool Sheet, and Drawer shortcut deferral.
/// Strictly invalidates selection, active tool, return reservation, and deferred drawer actions
/// whenever console, account, session generation, connection, permission, commodore, theater,
/// or registration changes.
@MainActor
final class MoreCoordinator: ObservableObject {

  private struct PendingDrawerAction: Equatable {
    let token: MoreInteractionToken
    let target: MoreNavigationTarget
  }

  @Published private(set) var input: MoreInputSnapshot
  @Published private(set) var isSplitActive: Bool = false
  @Published private(set) var splitSelection: MoreSelectionKey?
  @Published private var showingSplitMenu = false
  @Published private(set) var activePhoneTool: MoreActiveTool?
  @Published var hasInternalToolDetail: Bool = false

  /// Used only when the host does not supply an external `MoreReturnSlot`.
  private var localReturnDestination: MoreReturnDestination?
  private var callbacks: MoreHostCallbacks
  private var activeToolToken: MoreInteractionToken?
  private var pendingDrawerAction: PendingDrawerAction?

  init(initialInput: MoreInputSnapshot, callbacks: MoreHostCallbacks) {
    self.input = initialInput
    self.callbacks = callbacks
  }

  func updateCallbacks(_ callbacks: MoreHostCallbacks) {
    self.callbacks = callbacks
  }

  /// Single source of truth for the phone return destination reservation.
  var returnDestination: MoreReturnDestination? {
    if let slot = callbacks.returnSlot { return slot.get() }
    return localReturnDestination
  }

  // MARK: - Split Lifecycle (`mobile-tools.tsx:349-354`)

  /// Called when the Split More surface is actually mounted/shown.
  /// Pins the initial default selection purely in state (no navigation/write side effects).
  func activateSplit() {
    isSplitActive = true
    pinSplitSelectionIfNeeded()
  }

  /// Called when leaving Split More (e.g. collapsing to Phone).
  func deactivateSplit() {
    isSplitActive = false
    showingSplitMenu = false
  }

  // MARK: - Single Input Synchronization & Stale Invalidation

  /// Synchronizes the latest snapshot from the host's single session/event source.
  /// Purely updates view state — never triggers navigation, write, or `onCloseTool` callbacks.
  func syncInput(_ nextInput: MoreInputSnapshot) {
    let scopeChanged = input.scope != nextInput.scope
    let invalidate = scopeChanged || input.registrationVersion != nextInput.registrationVersion
    var nextInput = nextInput
    nextInput.interactionEpoch = invalidate ? input.interactionEpoch &+ 1 : input.interactionEpoch
    input = nextInput

    if scopeChanged || !nextInput.scope.isValidSession {
      invalidateAllForScopeChange()
      if isSplitActive && nextInput.scope.isValidSession {
        pinSplitSelectionIfNeeded()
      }
      return
    }

    if let token = activeToolToken,
       !MoreProjection.isTokenValid(token, against: nextInput, includeSearch: false) {
      clearPhoneToolWithoutCallback()
    }

    if let pending = pendingDrawerAction,
       !MoreProjection.isTokenValid(pending.token, against: nextInput, includeSearch: true) {
      pendingDrawerAction = nil
    }

    if let currentSelection = splitSelection, !isSelectionValid(currentSelection, in: splitProjection) {
      splitSelection = nil
    }

    if isSplitActive {
      pinSplitSelectionIfNeeded()
    }
  }

  // MARK: - Projected Views

  var phoneProjection: MoreProjection.ProjectedMore {
    MoreProjection.projectMore(from: input, includeSearch: false)
  }

  var splitProjection: MoreProjection.ProjectedMore {
    MoreProjection.projectMore(from: input, includeSearch: true)
  }

  var drawerProjection: MoreProjection.ProjectedDrawerFragment {
    MoreProjection.projectDrawerFragment(from: input)
  }

  var effectiveSplitSelection: MoreSelectionKey? {
    guard !showingSplitMenu else { return nil }
    let projected = splitProjection
    return MoreProjection.resolveEffectiveSelection(
      selection: splitSelection,
      cards: projected.cards,
      attentionCount: projected.attentionCount,
      supportsArchiveSearch: projected.supportsArchiveSearch
    )
  }

  var highlightedSplitRailKey: String? {
    MoreProjection.highlightedRailKey(for: effectiveSplitSelection)
  }

  var splitContentRequest: MoreSplitContentRequest? {
    guard input.scope.isValidSession else { return nil }
    let projected = splitProjection
    guard let effective = effectiveSplitSelection else { return nil }
    let cardKey = MoreProjection.highlightedRailKey(for: effective)
    let card = cardKey.flatMap { key in projected.cards.first(where: { $0.key == key }) }
    return MoreSplitContentRequest(
      selection: effective,
      selectedCard: card,
      scope: input.scope,
      language: input.language
    )
  }

  // MARK: - Phone More Interactions

  /// Consume the rendered interaction before invoking the host. A second callback from
  /// the same presentation must not open another destination or replace a pending tap.
  private func accept(_ token: MoreInteractionToken, includeSearch: Bool) -> Bool {
    guard activePhoneTool == nil, pendingDrawerAction == nil,
          MoreProjection.isTokenValid(token, against: input, includeSearch: includeSearch) else { return false }
    input.interactionEpoch &+= 1
    return true
  }

  @discardableResult
  func tapPhoneCard(_ card: MoreToolCard, capturedAt snapshot: MoreInputSnapshot? = nil) -> Bool {
    let token = MoreInteractionToken(snapshot ?? input, key: card.key)
    guard accept(token, includeSearch: false) else {
      return false
    }

    switch card.kind {
    case .attention:
      setReturnDestination(.more)
      callbacks.onNavigate(.attention)
    case .archive:
      setReturnDestination(.more)
      callbacks.onNavigate(.archive)
    case .commandBoard:
      // Command Board Back always returns to Home (`mobile-shell.tsx:623`).
      setReturnDestination(nil)
      callbacks.onNavigate(.commandBoard)
    case .search:
      setReturnDestination(.more)
      callbacks.onNavigate(.search)
    case .settingsSection(let sectionId):
      callbacks.onNavigate(.settings(sectionId: sectionId))
    case .pluginDestination(let entryId):
      callbacks.onNavigate(
        .pluginDestination(
          entryId: entryId,
          theaterId: input.scope.theaterId,
          commodoreId: input.scope.commodoreId
        )
      )
    case .railTool(let entryId, let surfaceId, let toolScope):
      guard toolScope == .fleet || input.scope.hasTheater else { return false }
      let tool = MoreActiveTool(
        cardKey: card.key,
        entryId: entryId,
        surfaceId: surfaceId,
        scope: toolScope,
        title: card.title,
        requiresFullAccess: card.requiresFullAccess
      )
      activePhoneTool = tool
      activeToolToken = MoreInteractionToken(input, key: card.key)
      hasInternalToolDetail = false
      callbacks.onNavigate(.railTool(entryId: entryId, surfaceId: surfaceId))
    }
    return true
  }

  @discardableResult
  func tapPhoneBottomSearch(capturedAt snapshot: MoreInputSnapshot? = nil) -> Bool {
    let token = MoreInteractionToken(snapshot ?? input, key: MoreKeys.search)
    guard accept(token, includeSearch: false) else {
      return false
    }
    setReturnDestination(.more)
    callbacks.onNavigate(.search)
    return true
  }

  @discardableResult
  func tapSettingsButton(capturedAt snapshot: MoreInputSnapshot? = nil) -> Bool {
    let token = MoreInteractionToken(snapshot ?? input, key: MoreKeys.settingsRoot)
    guard accept(token, includeSearch: true) else {
      return false
    }
    callbacks.onNavigate(.settings(sectionId: nil))
    return true
  }

  // MARK: - Split More Interactions

  @discardableResult
  func selectSplitCard(_ card: MoreToolCard, capturedAt snapshot: MoreInputSnapshot? = nil) -> Bool {
    let token = MoreInteractionToken(snapshot ?? input, key: card.key)
    guard accept(token, includeSearch: true) else {
      return false
    }
    showingSplitMenu = false
    let reselected = splitSelection == .card(card.key)
    splitSelection = .card(card.key)
    if reselected && (card.kind == .archive || card.kind == .search) {
      // A closed split visit can leave its rail item selected. No selection change fires then.
      setReturnDestination(.more)
      callbacks.onNavigate(card.kind == .archive ? .archive : .search)
    } else if case .attention = card.kind {
      setReturnDestination(.more)
      callbacks.onExplicitSplitAttentionTap?()
    }
    return true
  }

  @discardableResult
  func openSplitArchiveSearch(capturedAt snapshot: MoreInputSnapshot? = nil) -> Bool {
    let token = MoreInteractionToken(snapshot ?? input, key: MoreKeys.archiveSearch)
    guard accept(token, includeSearch: true) else {
      return false
    }
    splitSelection = .archiveSearch
    return true
  }

  /// The split Settings coordinator has popped its detail. Leave the rail available
  /// and unpin its row so the same section can be opened again with a fresh visit.
  func handleSplitSettingsBack() {
    guard input.scope.isValidSession, isSplitActive, case .card(let key) = splitSelection,
          key.hasPrefix("settings:") else { return }
    showingSplitMenu = true
    splitSelection = nil
    input.interactionEpoch &+= 1
  }

  func handleSplitArchiveSearchBack() {
    let projected = splitProjection
    if projected.cards.contains(where: { $0.key == MoreKeys.archive && !$0.isDisabled }) {
      splitSelection = .card(MoreKeys.archive)
    } else {
      splitSelection = MoreProjection.resolveDefaultSelection(
        cards: projected.cards,
        attentionCount: projected.attentionCount
      )
    }
  }

  /// The host has closed the whole visit, not just Archive's nested search.
  /// A newer rail selection must win over the previous visit's dismissal.
  func handleSplitVisitClosed() {
    switch splitSelection {
    case .card(MoreKeys.search), .card(MoreKeys.archive), .archiveSearch:
      handleSplitGlobalSearchBack()
    default:
      break
    }
  }

  func handleSplitGlobalSearchBack() {
    let projected = splitProjection
    splitSelection = MoreProjection.resolveDefaultSelection(
      cards: projected.cards,
      attentionCount: projected.attentionCount
    )
  }

  // MARK: - Phone Tool Sheet Back / Close

  func handleToolSheetBack(capturedAt snapshot: MoreInputSnapshot? = nil) {
    guard let tool = activePhoneTool, activeToolToken == MoreInteractionToken(snapshot ?? input, key: tool.cardKey) else { return }
    if hasInternalToolDetail {
      callbacks.onPopInternalToolDetail?(tool)
    } else {
      handleToolSheetClose()
    }
  }

  func handleToolSheetClose(capturedAt snapshot: MoreInputSnapshot? = nil) {
    guard let tool = activePhoneTool, activeToolToken == MoreInteractionToken(snapshot ?? input, key: tool.cardKey) else { return }
    clearPhoneToolWithoutCallback()
    callbacks.onCloseTool?(tool)
  }

  // MARK: - Drawer Fragment Deferred Post-Close Navigation

  @discardableResult
  func tapDrawerShortcut(_ shortcut: MoreDrawerShortcut, capturedAt snapshot: MoreInputSnapshot? = nil) -> Bool {
    let token = MoreInteractionToken(snapshot ?? input, key: shortcut.key)
    guard accept(token, includeSearch: true) else {
      return false
    }

    let target: MoreNavigationTarget
    switch shortcut.kind {
    case .pluginDestination(let entryId):
      target = .pluginDestination(
        entryId: entryId,
        theaterId: input.scope.theaterId,
        commodoreId: input.scope.commodoreId
      )
    case .archive:
      target = .archive
    }

    pendingDrawerAction = PendingDrawerAction(token: MoreInteractionToken(input, key: token.itemKey), target: target)
    callbacks.onRequestDrawerClose?()
    return true
  }

  @discardableResult
  func tapDrawerFooterSearch(capturedAt snapshot: MoreInputSnapshot? = nil) -> Bool {
    let token = MoreInteractionToken(snapshot ?? input, key: MoreKeys.search)
    guard accept(token, includeSearch: true) else {
      return false
    }
    pendingDrawerAction = PendingDrawerAction(token: MoreInteractionToken(input, key: token.itemKey), target: .search)
    callbacks.onRequestDrawerClose?()
    return true
  }

  @discardableResult
  func tapDrawerFooterSettings(capturedAt snapshot: MoreInputSnapshot? = nil) -> Bool {
    let token = MoreInteractionToken(snapshot ?? input, key: MoreKeys.settingsRoot)
    guard accept(token, includeSearch: true) else {
      return false
    }
    pendingDrawerAction = PendingDrawerAction(token: MoreInteractionToken(input, key: token.itemKey), target: .settings(sectionId: nil))
    callbacks.onRequestDrawerClose?()
    return true
  }

  @discardableResult
  func notifyDrawerDidClose(currentInput: MoreInputSnapshot? = nil) -> Bool {
    if let currentInput {
      syncInput(currentInput)
    }
    guard let pending = pendingDrawerAction else { return false }
    pendingDrawerAction = nil

    guard MoreProjection.isTokenValid(pending.token, against: input, includeSearch: true) else {
      return false
    }
    // Settings covers the current visit and owns only its own return path.
    if pending.target != .settings(sectionId: nil) {
      setReturnDestination(nil)
    }
    callbacks.onNavigate(pending.target)
    return true
  }

  func cancelPendingDrawerAction() {
    pendingDrawerAction = nil
  }

  // MARK: - Single Host Return Contract

  func clearReturnDestinationForResultNavigation() {
    setReturnDestination(nil)
  }

  func consumeBackDestination() -> MoreBackDestination {
    let current = returnDestination
    setReturnDestination(nil)
    guard input.scope.isValidSession, current == .more else {
      return .home
    }
    return .more
  }

  // MARK: - Private Helpers

  private func pinSplitSelectionIfNeeded() {
    guard !showingSplitMenu else { return }
    let projected = splitProjection
    if let current = splitSelection, isSelectionValid(current, in: projected) {
      return
    }
    splitSelection = MoreProjection.resolveDefaultSelection(
      cards: projected.cards,
      attentionCount: projected.attentionCount
    )
  }

  private func isSelectionValid(_ selection: MoreSelectionKey, in projected: MoreProjection.ProjectedMore) -> Bool {
    switch selection {
    case .archiveSearch:
      return projected.supportsArchiveSearch
        && projected.cards.contains(where: { $0.key == MoreKeys.archive && !$0.isDisabled })
    case .card(let key):
      return projected.cards.contains(where: { $0.key == key && !$0.isDisabled })
    }
  }

  private func setReturnDestination(_ destination: MoreReturnDestination?) {
    if let slot = callbacks.returnSlot {
      slot.set(destination)
    } else {
      localReturnDestination = destination
    }
    objectWillChange.send()
  }

  private func invalidateAllForScopeChange() {
    showingSplitMenu = false
    splitSelection = nil
    pendingDrawerAction = nil
    setReturnDestination(nil)
    clearPhoneToolWithoutCallback()
  }

  private func clearPhoneToolWithoutCallback() {
    if activePhoneTool != nil { input.interactionEpoch &+= 1 }
    activePhoneTool = nil
    activeToolToken = nil
    hasInternalToolDetail = false
  }
}

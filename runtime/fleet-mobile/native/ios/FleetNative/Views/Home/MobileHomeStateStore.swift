import Foundation
import SwiftUI

/// Per-scope persisted navigation snapshot keyed by `(activeConsoleId, accountKey)`.
struct MobileHomeScopeSnapshot: Equatable, Sendable {
  var activeTab: MobileHomeTab = .home
  var selectedCommodoreId: String? = nil
  var homeScrollAnchorId: String? = nil
}

/// Manages Fleet Mobile Home navigation, selection, overlays, and per-scope state.
@MainActor
@Observable
final class MobileHomeStateStore {
  private(set) var scopeKey: MobileHomeScopeKey
  private(set) var activeTab: MobileHomeTab = .home
  private(set) var selectedCommodoreId: String?
  private(set) var isDrawerOpen = false
  private(set) var drawerGuidesToConversationSelection = false
  private(set) var isSearchPresented = false
  var searchQuery = ""
  var homeScrollAnchorId: String?
  private(set) var isAttentionListOpen = false
  private(set) var attentionReturnOrigin: MobileHomeTab? = nil
  private(set) var isApprovalPanelOpen = false
  private(set) var focusedQuestionAskId: String? = nil

  // One source of truth on both phone and split. Changing tabs must not also
  // publish a second, temporarily inconsistent conversation flag.
  var isConversationPresented: Bool { activeTab == .conversation && selectedCommodoreId != nil }

  @ObservationIgnored private var snapshots: [MobileHomeScopeKey: MobileHomeScopeSnapshot] = [:]

  init(initialScope: MobileHomeScopeKey = MobileHomeScopeKey(activeConsoleId: "")) {
    self.scopeKey = initialScope
  }

  /// Returns the live state when aligned, or the target scope's saved snapshot on frame 0
  /// before `onChange(of: scopeKey)` commits, preventing cross-account/console afterimages.
  func effectiveSnapshot(for key: MobileHomeScopeKey) -> MobileHomeScopeSnapshot {
    if key == scopeKey {
      return MobileHomeScopeSnapshot(
        activeTab: activeTab,
        selectedCommodoreId: selectedCommodoreId,
        homeScrollAnchorId: homeScrollAnchorId
      )
    }
    return snapshots[key] ?? MobileHomeScopeSnapshot()
  }

  /// Switches active state to `(activeConsoleId, accountKey)` without resetting when unchanged.
  func switchScope(to newScope: MobileHomeScopeKey) {
    guard newScope != scopeKey else { return }

    snapshots[scopeKey] = effectiveSnapshot(for: scopeKey)

    scopeKey = newScope
    let restored = snapshots[newScope] ?? MobileHomeScopeSnapshot()
    activeTab = restored.activeTab
    selectedCommodoreId = restored.selectedCommodoreId
    homeScrollAnchorId = restored.homeScrollAnchorId

    // Dismiss transient overlays on console/account switch.
    isDrawerOpen = false
    drawerGuidesToConversationSelection = false
    isSearchPresented = false
    searchQuery = ""
    isAttentionListOpen = false
    attentionReturnOrigin = nil
    isApprovalPanelOpen = false
    focusedQuestionAskId = nil
  }

  /// Keeps selection consistent with the live roster.
  /// Clears stale selection on a succeeded empty list, while preserving state during loading/errors.
  func reconcileCommodores(
    _ commodores: [CommodoreSummary],
    isLoading: Bool = false,
    isRefreshing: Bool = false,
    errorMessage: String? = nil
  ) {
    guard let selected = selectedCommodoreId else { return }
    let hasError = !(errorMessage?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    if commodores.isEmpty {
      guard !isLoading, !isRefreshing, !hasError else { return }
      clearSelection()
      return
    }
    if !commodores.contains(where: { $0.commodoreId == selected }) {
      clearSelection()
    }
  }

  private func clearSelection() {
    selectedCommodoreId = nil
    if activeTab == .conversation {
      activeTab = .home
    }
  }

  func selectedCommodore(in commodores: [CommodoreSummary]) -> CommodoreSummary? {
    guard let selectedCommodoreId else { return nil }
    return commodores.first { $0.commodoreId == selectedCommodoreId }
  }

  /// Tapping a commodore goes directly into conversation without an intermediate detail step.
  func openCommodore(_ commodoreId: String, isSplit: Bool) {
    if selectedCommodoreId != commodoreId {
      selectedCommodoreId = commodoreId
      focusedQuestionAskId = nil
    }
    if isDrawerOpen { closeDrawer() }
    if isSearchPresented { closeSearch() }
    clearAttentionReturnOrigin()
    if activeTab != .conversation { activeTab = .conversation }
    _ = isSplit
    MobileHomeHaptics.selection()
  }

  /// Opens an owner's conversation targeted at a specific ask ID, preserving drafts and clearing
  /// temporary attention-list return state so Back returns normally instead of forcing the list.
  func openQuestion(commodoreId: String, askId: String, isSplit: Bool) {
    selectedCommodoreId = commodoreId
    focusedQuestionAskId = askId
    if isDrawerOpen { closeDrawer() }
    if isSearchPresented { closeSearch() }
    clearAttentionReturnOrigin()
    if activeTab != .conversation { activeTab = .conversation }
    _ = isSplit
    MobileHomeHaptics.selection()
  }

  func clearFocusedQuestionAskId() {
    focusedQuestionAskId = nil
  }

  func openHomeAttention(rows: [AttentionRow]) {
    if rows.count == 1, let row = rows.first, row.destination == .approvals, row.expiresAt != nil {
      openApprovalPanel()
    } else {
      openAttentionList(from: .home)
    }
  }

  /// Shared entry API for Home "See all" and More's attention adapter.
  func openAttentionList(from origin: MobileHomeTab?) {
    if isDrawerOpen { closeDrawer() }
    if isSearchPresented { closeSearch() }
    attentionReturnOrigin = origin
    isAttentionListOpen = true
    MobileHomeHaptics.selection()
  }

  func closeAttentionList(returnToOrigin: Bool) {
    let origin = attentionReturnOrigin
    attentionReturnOrigin = nil
    isAttentionListOpen = false
    if returnToOrigin {
      activeTab = origin ?? .home
    }
    MobileHomeHaptics.lightImpact()
  }

  func clearAttentionReturnOrigin() {
    attentionReturnOrigin = nil
    isAttentionListOpen = false
  }

  func openApprovalPanel() {
    if isDrawerOpen { closeDrawer() }
    if isSearchPresented { closeSearch() }
    isApprovalPanelOpen = true
    MobileHomeHaptics.lightImpact()
  }

  func closeApprovalPanel() {
    guard isApprovalPanelOpen else { return }
    isApprovalPanelOpen = false
  }

  /// Selects a bottom tab. In conversation tab with no selected commodore, opens the drawer
  /// and guides the user to select a commodore from the roster.
  func selectTab(_ tab: MobileHomeTab, isSplit: Bool) {
    if isSearchPresented { closeSearch() }
    clearAttentionReturnOrigin()
    switch tab {
    case .home:
      if isDrawerOpen { closeDrawer() }
      if activeTab != .home { activeTab = .home }
      MobileHomeHaptics.selection()
    case .conversation:
      if selectedCommodoreId != nil {
        isDrawerOpen = false
        drawerGuidesToConversationSelection = false
        activeTab = .conversation
        MobileHomeHaptics.selection()
      } else {
        drawerGuidesToConversationSelection = true
        isDrawerOpen = true
        MobileHomeHaptics.lightImpact()
      }
    case .more:
      isDrawerOpen = false
      drawerGuidesToConversationSelection = false
      activeTab = .more
      MobileHomeHaptics.selection()
    }
    _ = isSplit
  }

  /// Returns to Home while preserving the selected commodore so Home shows the restored state.
  func returnToHomeFromConversation() {
    activeTab = .home
    MobileHomeHaptics.lightImpact()
  }

  func openDrawer() {
    guard !isDrawerOpen else { return }
    isSearchPresented = false
    drawerGuidesToConversationSelection = false
    isDrawerOpen = true
    MobileHomeHaptics.lightImpact()
  }

  func closeDrawer() {
    drawerGuidesToConversationSelection = false
    guard isDrawerOpen else { return }
    isDrawerOpen = false
  }

  func guideDrawerToConversationSelection() {
    drawerGuidesToConversationSelection = true
    MobileHomeHaptics.lightImpact()
  }

  func openSearch() {
    isDrawerOpen = false
    drawerGuidesToConversationSelection = false
    searchQuery = ""
    isSearchPresented = true
    MobileHomeHaptics.lightImpact()
  }

  func closeSearch() {
    guard isSearchPresented else { return }
    isSearchPresented = false
    searchQuery = ""
  }

  /// Deterministic back/dismiss priority: ApprovalPanel -> Search -> Drawer -> AttentionList -> Conversation -> More->Home.
  @discardableResult
  func handleBack(isSplit: Bool) -> Bool {
    if isApprovalPanelOpen {
      closeApprovalPanel()
      return true
    }
    if isSearchPresented {
      closeSearch()
      return true
    }
    if isDrawerOpen {
      closeDrawer()
      return true
    }
    if isAttentionListOpen {
      closeAttentionList(returnToOrigin: !isSplit)
      return true
    }
    if isConversationPresented {
      returnToHomeFromConversation()
      return true
    }
    if activeTab == .more {
      activeTab = .home
      MobileHomeHaptics.selection()
      return true
    }
    return false
  }

  func filteredCommodores(from commodores: [CommodoreSummary]) -> [CommodoreSummary] {
    let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return commodores }
    let needle = trimmed.localizedLowercase
    return commodores.filter { item in
      if item.displayName.localizedLowercase.contains(needle) { return true }
      if item.commodoreId.localizedLowercase.contains(needle) { return true }
      if let alias = item.alias?.localizedLowercase, alias.contains(needle) { return true }
      if let lastText = item.last?.text.localizedLowercase, lastText.contains(needle) { return true }
      if item.theaters.contains(where: { $0.label.localizedLowercase.contains(needle) }) { return true }
      return false
    }
  }
}

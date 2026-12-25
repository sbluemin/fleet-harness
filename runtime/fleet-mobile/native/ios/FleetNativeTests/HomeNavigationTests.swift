import SwiftUI
import XCTest
@testable import FleetNative

final class HomeNavigationTests: XCTestCase {
  @MainActor
  func testOnlyAnswersAfterTheLastVisitAreUnread() throws {
    let suite = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    func roster(_ a: Double, _ b: Double?) -> [CommodoreSummary] {
      [("a", a), ("b", b)].map { id, at in
        CommodoreSummary(
          commodoreId: id, alias: nil, label: id, theaters: [], active: false,
          run: CommodoreRunStatus(phase: "idle", step: nil, reason: nil, nextWakeAt: nil),
          last: CommodoreLastMessage(at: 9_000, text: "", from: "human"),
          lastResponse: at.map { CommodoreLastMessage(at: $0, text: "", from: "commodore") }
        )
      }
    }
    let reads = CommodoreReads(scope: MobileHomeScopeKey(activeConsoleId: "c", accountKey: "x"), defaults: defaults)
    XCTAssertEqual(reads.unreadIDs(roster(100, nil)), [])
    XCTAssertEqual(reads.unreadIDs(roster(200, 50)), ["a", "b"])
    XCTAssertEqual(reads.unreadIDs(roster(200, 50), viewing: "a"), ["b"])
    XCTAssertEqual(reads.unreadIDs(roster(0, 50)), ["b"])
    XCTAssertEqual(reads.unreadIDs(roster(200, 50)), ["b"])
    let other = CommodoreReads(scope: MobileHomeScopeKey(activeConsoleId: "c", accountKey: "y"), defaults: defaults)
    XCTAssertEqual(other.unreadIDs(roster(200, 50)), [])
  }

  func testSplitUsesSafeAreaInBothAxes() {
    XCTAssertNil(MobileSplitLayout.resolveListWidth(for: CGSize(width: 639, height: 900)))
    XCTAssertNil(MobileSplitLayout.resolveListWidth(for: CGSize(width: 900, height: 479)))
    XCTAssertEqual(MobileSplitLayout.resolveListWidth(for: CGSize(width: 640, height: 480)), 240)
    XCTAssertEqual(MobileSplitLayout.resolveListWidth(for: CGSize(width: 1400, height: 900)), 380)
  }

  @MainActor
  func testAccountSwitchDropsTransientOverlaysAndNeverShowsTheOldOwner() {
    let first = MobileHomeScopeKey(activeConsoleId: "console", accountKey: "first")
    let second = MobileHomeScopeKey(activeConsoleId: "console", accountKey: "second")
    let state = MobileHomeStateStore(initialScope: first)
    state.openCommodore("owner", isSplit: false)
    state.homeScrollAnchorId = "row"
    state.openSearch()
    state.searchQuery = "transient"
    XCTAssertNil(state.effectiveSnapshot(for: second).selectedCommodoreId)
    state.switchScope(to: second)
    XCTAssertFalse(state.isSearchPresented)
    XCTAssertEqual(state.searchQuery, "")
    XCTAssertNil(state.selectedCommodoreId)
    state.switchScope(to: first)
    XCTAssertEqual(state.homeScrollAnchorId, "row")
    XCTAssertEqual(state.selectedCommodoreId, "owner")
  }

  @MainActor
  func testBackUnwindsTheVisibleSurfaceBeforeTheConversation() {
    let state = MobileHomeStateStore()
    state.openCommodore("owner", isSplit: true)
    state.openDrawer()
    XCTAssertTrue(state.handleBack(isSplit: true))
    XCTAssertFalse(state.isDrawerOpen)
    XCTAssertTrue(state.isConversationPresented)
    state.openSearch()
    XCTAssertTrue(state.handleBack(isSplit: true))
    XCTAssertFalse(state.isSearchPresented)
    XCTAssertTrue(state.handleBack(isSplit: true))
    XCTAssertEqual(state.activeTab, .home)
    XCTAssertEqual(state.selectedCommodoreId, "owner")
    XCTAssertFalse(state.handleBack(isSplit: true))
  }

  @MainActor
  func testTabChangesKeepSelectionAndConversationVisibilityInSync() {
    let state = MobileHomeStateStore()
    state.selectTab(.conversation, isSplit: false)
    XCTAssertFalse(state.isConversationPresented)
    XCTAssertTrue(state.isDrawerOpen)
    state.openCommodore("owner", isSplit: false)
    XCTAssertTrue(state.isConversationPresented)
    state.selectTab(.home, isSplit: false)
    XCTAssertFalse(state.isConversationPresented)
    XCTAssertEqual(state.selectedCommodoreId, "owner")
    state.selectTab(.conversation, isSplit: true)
    XCTAssertTrue(state.isConversationPresented)
    state.selectTab(.more, isSplit: true)
    XCTAssertFalse(state.isConversationPresented)
    XCTAssertEqual(state.selectedCommodoreId, "owner")
  }

  @MainActor
  func testEmptyRosterOnlyClearsSelectionAfterSuccessfulLoad() {
    let state = MobileHomeStateStore()
    state.openCommodore("owner", isSplit: false)
    state.reconcileCommodores([], isLoading: true)
    state.reconcileCommodores([], isRefreshing: true)
    state.reconcileCommodores([], errorMessage: "offline")
    XCTAssertTrue(state.isConversationPresented)
    state.reconcileCommodores([])
    XCTAssertFalse(state.isConversationPresented)
    XCTAssertNil(state.selectedCommodoreId)
  }

  func testDrawerAvatarHorizontalVisibilityPrewarmsBeforeEntryAndHandlesReversalAndReduceMotion() {
    let width: CGFloat = 360
    // Closed or early edge drag: avatar (trailing inset 54pt) is still far off-screen to the left.
    XCTAssertFalse(MobileHomeDrawerAvatarVisibility.isHorizontallyReady(progress: 0, drawerWidth: width, reduceMotion: false))
    XCTAssertFalse(MobileHomeDrawerAvatarVisibility.isHorizontallyReady(progress: 0.2, drawerWidth: width, reduceMotion: false))
    XCTAssertFalse(MobileHomeDrawerAvatarVisibility.isHorizontallyReady(progress: 0.6, drawerWidth: width, reduceMotion: false))

    // Slightly before crossing x = 0 (360 * (1 - 0.68) = 115.2 <= 54 + 64): wakes up to prewarm first frame.
    XCTAssertTrue(MobileHomeDrawerAvatarVisibility.isHorizontallyReady(progress: 0.68, drawerWidth: width, reduceMotion: false))
    XCTAssertTrue(MobileHomeDrawerAvatarVisibility.isHorizontallyReady(progress: 1.0, drawerWidth: width, reduceMotion: false))

    // Mid-drag reversal back past threshold pauses again cleanly.
    XCTAssertFalse(MobileHomeDrawerAvatarVisibility.isHorizontallyReady(progress: 0.63, drawerWidth: width, reduceMotion: false))

    // Reduce Motion fades in place (x = 0), so any positive progress wakes visible avatars immediately.
    XCTAssertFalse(MobileHomeDrawerAvatarVisibility.isHorizontallyReady(progress: 0, drawerWidth: width, reduceMotion: true))
    XCTAssertTrue(MobileHomeDrawerAvatarVisibility.isHorizontallyReady(progress: 0.05, drawerWidth: width, reduceMotion: true))
  }

  func testDrawerAvatarVerticalVisibilityClipsOffscreenRows() {
    let viewport: CGFloat = 400
    XCTAssertFalse(MobileHomeDrawerAvatarVisibility.isVerticallyVisible(minY: 0, maxY: 30, viewportHeight: 0))
    // Fully scrolled past top clip beyond prewarm margin.
    XCTAssertFalse(MobileHomeDrawerAvatarVisibility.isVerticallyVisible(minY: -48, maxY: -10, viewportHeight: viewport))
    // Partially or fully inside clip bounds.
    XCTAssertTrue(MobileHomeDrawerAvatarVisibility.isVerticallyVisible(minY: -5, maxY: 25, viewportHeight: viewport))
    XCTAssertTrue(MobileHomeDrawerAvatarVisibility.isVerticallyVisible(minY: 120, maxY: 150, viewportHeight: viewport))
    // Just approaching bottom edge within prewarm margin.
    XCTAssertTrue(MobileHomeDrawerAvatarVisibility.isVerticallyVisible(minY: 405, maxY: 435, viewportHeight: viewport))
    // Fully below bottom clip beyond prewarm margin.
    XCTAssertFalse(MobileHomeDrawerAvatarVisibility.isVerticallyVisible(minY: 420, maxY: 450, viewportHeight: viewport))
  }

  func testDrawerAvatarEffectiveScenePhasePreservesAppPhaseAndPausesHiddenAvatars() {
    XCTAssertEqual(
      MobileHomeDrawerAvatarVisibility.effectiveScenePhase(
        appPhase: .active, horizontallyReady: true, verticallyVisible: true
      ),
      .active
    )
    // Never promotes background/inactive app phase back to active.
    XCTAssertEqual(
      MobileHomeDrawerAvatarVisibility.effectiveScenePhase(
        appPhase: .background, horizontallyReady: true, verticallyVisible: true
      ),
      .background
    )
    XCTAssertEqual(
      MobileHomeDrawerAvatarVisibility.effectiveScenePhase(
        appPhase: .inactive, horizontallyReady: true, verticallyVisible: true
      ),
      .inactive
    )
    // Any hidden axis pauses that individual avatar only.
    XCTAssertEqual(
      MobileHomeDrawerAvatarVisibility.effectiveScenePhase(
        appPhase: .active, horizontallyReady: false, verticallyVisible: true
      ),
      .inactive
    )
    XCTAssertEqual(
      MobileHomeDrawerAvatarVisibility.effectiveScenePhase(
        appPhase: .active, horizontallyReady: true, verticallyVisible: false
      ),
      .inactive
    )
  }

  func testFocusCoordinatorWaitsForOcclusionClearAndRestoresTrigger() {
    var coordinator = MobileHomeFocusCoordinator()
    // Tapping unselected Conversation tab opens drawer, then closing waits until drawerVisible clears.
    coordinator.captureReturnTarget(.tab(.conversation))
    coordinator.queueReturn(fallback: .menuButton)
    XCTAssertNil(coordinator.consumeIfReady(isOccluded: true))
    XCTAssertEqual(coordinator.consumeIfReady(isOccluded: false), .tab(.conversation))
    // Consumed once; subsequent checks do not re-fire.
    XCTAssertNil(coordinator.consumeIfReady(isOccluded: false))
  }

  func testCancelledOpeningAndConversationDrawerRestoreTheirOwnTrigger() {
    var coordinator = MobileHomeFocusCoordinator()
    let triggers: [MobileHomeAccessibilityTarget] = [
      .menuButton, .conversationMenuButton, .searchButton, .moreSearch, .commodoreRow("selected")
    ]
    for trigger in triggers {
      coordinator.captureReturnTarget(trigger)
      coordinator.queueReturn(fallback: .menuButton)
      XCTAssertNil(coordinator.consumeIfReady(isOccluded: true))
      XCTAssertEqual(coordinator.consumeIfReady(isOccluded: false), trigger)
      XCTAssertNil(coordinator.returnTarget)
    }
  }

  func testFocusCoordinatorCancelsStaleRestoreOnReopenTabSwitchAndScopeChange() {
    var coordinator = MobileHomeFocusCoordinator()
    coordinator.captureReturnTarget(.menuButton)
    coordinator.queueReturn(fallback: .menuButton)
    let queuedGen = coordinator.generation

    // Re-opening drawer mid-close cancels pending restore and advances generation.
    coordinator.cancelPending()
    XCTAssertGreaterThan(coordinator.generation, queuedGen)
    XCTAssertNil(coordinator.consumeIfReady(isOccluded: false))

    // Chaining drawer -> search preserves the original trigger; cancelling search restores it.
    coordinator.captureReturnTarget(.searchButton, preserveExisting: true)
    coordinator.queueReturn(fallback: .menuButton)
    XCTAssertEqual(coordinator.consumeIfReady(isOccluded: false), .menuButton)

    // Scope/account switch or tab switch clears both pending and captured trigger.
    coordinator.captureReturnTarget(.commodoreRow("old-account-row"))
    coordinator.queueReturn(fallback: .menuButton)
    coordinator.cancelPending(clearReturnTarget: true)
    XCTAssertNil(coordinator.returnTarget)
    XCTAssertNil(coordinator.consumeIfReady(isOccluded: false))
  }
}

import Foundation
import XCTest
@testable import FleetNative

@MainActor
final class MoreTests: XCTestCase {

  private func fullScope(
    consoleId: String = "console-1",
    accountKey: String = "acct-1",
    sessionGeneration: UInt64 = 1,
    commodoreId: String? = "comm-1",
    theaterId: String? = "theater-1",
    accessGrade: MoreAccessGrade? = .full,
    isConnected: Bool = true
  ) -> MoreSessionScope {
    MoreSessionScope(
      consoleId: consoleId,
      accountKey: accountKey,
      sessionGeneration: sessionGeneration,
      commodoreId: commodoreId,
      theaterId: theaterId,
      accessGrade: accessGrade,
      isConnected: isConnected
    )
  }

  private func fullInput(
    scope: MoreSessionScope? = nil,
    registrationVersion: UInt64 = 1,
    attentionCount: Int = 3,
    archiveTotal: Int = 7,
    boardReview: Int = 2,
    includeSettings: Bool = true,
    includeSearch: Bool = true
  ) -> MoreInputSnapshot {
    MoreInputSnapshot(
      scope: scope ?? fullScope(),
      registrationVersion: registrationVersion,
      language: .ko,
      core: MoreCoreRegistrations(
        attention: MoreAttentionRegistration(totalRowCount: attentionCount),
        archive: MoreArchiveRegistration(snapshotTotal: archiveTotal, supportsArchiveSearch: true),
        commandBoard: MoreCommandBoardRegistration(reviewCount: boardReview),
        search: includeSearch ? MoreSearchRegistration() : nil,
        settings: includeSettings ? MoreSettingsRegistration() : nil
      ),
      settingsSections: [
        MoreSettingsSectionRegistration(
          id: "usage",
          title: MoreLocalizedText(ko: "사용량", en: "Usage"),
          subtitle: MoreLocalizedText(ko: "요약", en: "Summary"),
          hasMobilePluginRow: true
        ),
        MoreSettingsSectionRegistration(
          id: "models",
          title: MoreLocalizedText(ko: "모델", en: "Models"),
          hasMobilePluginRow: false,
          isModelsSection: true
        ),
        // Duplicate models section with mobilePluginRow should not duplicate Models card
        MoreSettingsSectionRegistration(
          id: "usage",
          title: MoreLocalizedText(ko: "중복 사용량", en: "Duplicate Usage"),
          hasMobilePluginRow: true
        ),
      ],
      railEntries: [
        // Featured: first chip destination declaring trailing (even with nil trailingValue)
        MoreRailEntryRegistration(
          id: "commodore",
          title: MoreLocalizedText(ko: "사령관", en: "Commodore"),
          destination: MoreDestinationSpec(order: 1, isShown: true, isChip: true, declaresTrailing: true, trailingValue: nil)
        ),
        // Non-chip destination: excluded from More & Drawer and never reappears in general tools
        MoreRailEntryRegistration(
          id: "hidden-chip",
          title: MoreLocalizedText(ko: "숨김 칩", en: "Hidden Chip"),
          destination: MoreDestinationSpec(order: 2, isShown: true, isChip: false)
        ),
        // Second destination with trailing danger badge (beats pluginAttentionCounts)
        MoreRailEntryRegistration(
          id: "dest-danger",
          title: MoreLocalizedText(ko: "알림 플러그인", en: "Alert Plugin"),
          destination: MoreDestinationSpec(
            order: 5,
            isShown: true,
            isChip: true,
            declaresTrailing: true,
            trailingValue: MoreTrailingValue(text: "경고", tone: .danger)
          )
        ),
        // Earlier order destination using pluginAttentionCounts fallback
        MoreRailEntryRegistration(
          id: "dest-alpha",
          title: MoreLocalizedText(ko: "알파", en: "Alpha"),
          destination: MoreDestinationSpec(order: 3, isShown: true, isChip: true)
        ),
        // Desktop-only destination: disabled and stably moved to end, excluded from drawer
        MoreRailEntryRegistration(
          id: "dest-desktop",
          title: MoreLocalizedText(ko: "데스크톱 입구", en: "Desktop Dest"),
          isDesktopOnly: true,
          destination: MoreDestinationSpec(order: 4, isShown: true, isChip: true)
        ),
        // Settings rail entry: excluded from general tools
        MoreRailEntryRegistration(
          id: "settings",
          title: MoreLocalizedText(ko: "설정", en: "Settings"),
          isSettingsEntry: true
        ),
        // Desktop-only general tool
        MoreRailEntryRegistration(
          id: "tool-desktop",
          title: MoreLocalizedText(ko: "데스크톱 도구", en: "Desktop Tool"),
          scope: .fleet,
          isDesktopOnly: true
        ),
        // Theater-scoped general tool
        MoreRailEntryRegistration(
          id: "tool-theater",
          title: MoreLocalizedText(ko: "구역 도구", en: "Theater Tool"),
          scope: .theater
        ),
        // Global fleet-scoped general tool
        MoreRailEntryRegistration(
          id: "tool-fleet",
          title: MoreLocalizedText(ko: "전역 도구", en: "Fleet Tool"),
          scope: .fleet
        ),
      ],
      pluginAttentionCounts: [
        "dest-alpha": 4,
        "dest-danger": 9,
      ]
    )
  }

  func testRegistrationOrderingDeduplicationAndDesktopOnlyPlacement() {
    let input = fullInput(attentionCount: 120, archiveTotal: 0, boardReview: 2)
    let phone = MoreProjection.projectMore(from: input, includeSearch: false)
    let split = MoreProjection.projectMore(from: input, includeSearch: true)
    let drawer = MoreProjection.projectDrawerFragment(from: input)

    XCTAssertEqual(phone.cards.map(\.key), [
      MoreKeys.attention,
      MoreKeys.archive,
      MoreKeys.commandBoard,
      "settings:usage",
      "settings:models",
      "dest:dest-alpha",
      "dest:dest-danger",
      "rail:tool-theater",
      "rail:tool-fleet",
      "dest:dest-desktop",
      "rail:tool-desktop",
    ])

    // Split adds core:search immediately before general tools
    XCTAssertEqual(split.cards.map(\.key), [
      MoreKeys.attention,
      MoreKeys.archive,
      MoreKeys.commandBoard,
      "settings:usage",
      "settings:models",
      "dest:dest-alpha",
      "dest:dest-danger",
      MoreKeys.search,
      "rail:tool-theater",
      "rail:tool-fleet",
      "dest:dest-desktop",
      "rail:tool-desktop",
    ])

    // Badges: attention > 99 -> "99+", archive 0 -> nil, danger trailing beats pluginAttentionCounts
    XCTAssertEqual(phone.cards.first(where: { $0.key == MoreKeys.attention })?.badge, MoreBadge(text: "99+", tone: .awaiting, count: 120))
    XCTAssertNil(phone.cards.first(where: { $0.key == MoreKeys.archive })?.badge)
    XCTAssertEqual(phone.cards.first(where: { $0.key == "dest:dest-danger" })?.badge, MoreBadge(text: "경고", tone: .danger))
    XCTAssertEqual(phone.cards.first(where: { $0.key == "dest:dest-alpha" })?.badge, MoreBadge(text: "4", tone: .awaiting, count: 4))

    // Drawer: non-featured chip non-desktop destinations + archive with NO badge
    XCTAssertEqual(drawer.shortcuts.map(\.key), ["dest:dest-alpha", "dest:dest-danger", MoreKeys.archive])
    XCTAssertNil(drawer.shortcuts.last?.badge)

    // Missing theater disables non-global tool with reason and blocks execution; desktop destination also blocked
    let noTheater = fullInput(scope: fullScope(theaterId: nil))
    let noTheaterProjected = MoreProjection.projectMore(from: noTheater, includeSearch: false)
    let theaterTool = noTheaterProjected.cards.first(where: { $0.key == "rail:tool-theater" })
    XCTAssertEqual(theaterTool?.isDisabled, true)
    XCTAssertNotNil(theaterTool?.subtitle)

    var navigated: [MoreNavigationTarget] = []
    let coordinator = MoreCoordinator(initialInput: noTheater, callbacks: MoreHostCallbacks(onNavigate: { navigated.append($0) }))
    if let theaterTool {
      XCTAssertFalse(coordinator.tapPhoneCard(theaterTool))
      XCTAssertFalse(coordinator.selectSplitCard(theaterTool))
    }
    if let desktopDest = noTheaterProjected.cards.first(where: { $0.key == "dest:dest-desktop" }) {
      XCTAssertTrue(desktopDest.isDisabled)
      XCTAssertFalse(coordinator.tapPhoneCard(desktopDest))
      XCTAssertFalse(coordinator.selectSplitCard(desktopDest))
    }
    XCTAssertTrue(navigated.isEmpty)

    // Unregistered screens cannot execute from phone or split
    let minimal = MoreInputSnapshot(scope: fullScope(), core: MoreCoreRegistrations())
    let minCoord = MoreCoordinator(initialInput: minimal, callbacks: MoreHostCallbacks(onNavigate: { navigated.append($0) }))
    XCTAssertTrue(minCoord.phoneProjection.cards.isEmpty)
    XCTAssertFalse(minCoord.tapPhoneBottomSearch())
    XCTAssertFalse(minCoord.tapSettingsButton())
    XCTAssertFalse(minCoord.openSplitArchiveSearch())
    XCTAssertNil(minCoord.effectiveSplitSelection)
    XCTAssertTrue(navigated.isEmpty)
  }

  func testSplitSelectionPreservationDefaultPriorityAndBackTransitions() {
    var navigated: [MoreNavigationTarget] = []
    let zeroAttention = fullInput(attentionCount: 0, archiveTotal: 5, boardReview: 1)
    let coordinator = MoreCoordinator(initialInput: zeroAttention, callbacks: MoreHostCallbacks(onNavigate: { navigated.append($0) }))

    // Phone mode must NOT pre-pin splitSelection before Split is actually shown
    XCTAssertNil(coordinator.splitSelection)

    // Activating Split pins the initial default (commandBoard when attention == 0) without firing callbacks
    coordinator.activateSplit()
    XCTAssertEqual(coordinator.splitSelection, .card(MoreKeys.commandBoard))
    XCTAssertEqual(coordinator.effectiveSplitSelection, .card(MoreKeys.commandBoard))
    XCTAssertTrue(navigated.isEmpty)

    // Subsequent 0 -> pending attention badge update must NOT jump away from pinned commandBoard
    coordinator.syncInput(fullInput(attentionCount: 4, archiveTotal: 5, boardReview: 1))
    XCTAssertEqual(coordinator.splitSelection, .card(MoreKeys.commandBoard))
    XCTAssertEqual(coordinator.effectiveSplitSelection, .card(MoreKeys.commandBoard))

    // When the pinned selection disappears (unregistered), Split pins the next default (pending attention)
    let withoutBoard = MoreInputSnapshot(
      scope: fullScope(),
      registrationVersion: 2,
      language: .ko,
      core: MoreCoreRegistrations(
        attention: MoreAttentionRegistration(totalRowCount: 4),
        archive: MoreArchiveRegistration(snapshotTotal: 5, supportsArchiveSearch: true),
        commandBoard: nil,
        search: MoreSearchRegistration(),
        settings: MoreSettingsRegistration()
      )
    )
    coordinator.syncInput(withoutBoard)
    XCTAssertEqual(coordinator.splitSelection, .card(MoreKeys.attention))

    // Explicit valid selection is preserved across badge changes
    let archiveCard = coordinator.splitProjection.cards.first(where: { $0.key == MoreKeys.archive })!
    XCTAssertTrue(coordinator.selectSplitCard(archiveCard))
    coordinator.syncInput(fullInput(attentionCount: 9, archiveTotal: 0, boardReview: 4))
    XCTAssertEqual(coordinator.effectiveSplitSelection, .card(MoreKeys.archive))

    // Archive search highlights Archive and backs to Archive
    XCTAssertTrue(coordinator.openSplitArchiveSearch())
    XCTAssertEqual(coordinator.effectiveSplitSelection, .archiveSearch)
    XCTAssertEqual(coordinator.highlightedSplitRailKey, MoreKeys.archive)
    coordinator.handleSplitArchiveSearchBack()
    XCTAssertEqual(coordinator.effectiveSplitSelection, .card(MoreKeys.archive))
    coordinator.handleSplitVisitClosed()
    XCTAssertEqual(coordinator.effectiveSplitSelection, .card(MoreKeys.attention))
    let board = coordinator.splitProjection.cards.first { $0.key == MoreKeys.commandBoard }!
    XCTAssertTrue(coordinator.selectSplitCard(board))
    coordinator.handleSplitVisitClosed()
    XCTAssertEqual(coordinator.effectiveSplitSelection, .card(MoreKeys.commandBoard))

    // Quota refresh updates both layouts without replacing the currently visible settings detail.
    let usage = coordinator.splitProjection.cards.first { $0.key == MoreKeys.settingsSection("usage") }!
    XCTAssertTrue(coordinator.selectSplitCard(usage))
    let usagePane = coordinator.splitContentRequest?.paneIdentity
    var refreshed = coordinator.input
    refreshed.settingsSections[0].subtitle = MoreLocalizedText("Weekly 31%")
    coordinator.syncInput(refreshed)
    XCTAssertEqual(coordinator.splitContentRequest?.paneIdentity, usagePane)
    XCTAssertEqual(coordinator.splitContentRequest?.selectedCard?.subtitle, "Weekly 31%")
    XCTAssertEqual(coordinator.phoneProjection.cards.first { $0.key == usage.key }?.subtitle, "Weekly 31%")
    coordinator.handleSplitSettingsBack()
    XCTAssertNil(coordinator.splitContentRequest)
    coordinator.syncInput(refreshed)
    XCTAssertNil(coordinator.highlightedSplitRailKey)
    XCTAssertTrue(coordinator.selectSplitCard(usage))
    XCTAssertEqual(coordinator.splitContentRequest?.selectedCard?.key, usage.key)

    // Global search backs to default (commandBoard when attention == 0)
    coordinator.syncInput(fullInput(attentionCount: 0, archiveTotal: 5, boardReview: 1))
    let searchCard = coordinator.splitProjection.cards.first(where: { $0.key == MoreKeys.search })!
    XCTAssertTrue(coordinator.selectSplitCard(searchCard))
    XCTAssertEqual(coordinator.effectiveSplitSelection, .card(MoreKeys.search))
    coordinator.handleSplitGlobalSearchBack()
    XCTAssertEqual(coordinator.effectiveSplitSelection, .card(MoreKeys.commandBoard))
    XCTAssertTrue(navigated.isEmpty)
  }

  func testPhoneReturnReservationCommandBoardHomeAndToolSheetBackVsClose() {
    var navigated: [MoreNavigationTarget] = []
    var poppedDetails = 0
    var closedTools = 0
    let coordinator = MoreCoordinator(
      initialInput: fullInput(),
      callbacks: MoreHostCallbacks(
        onNavigate: { navigated.append($0) },
        onPopInternalToolDetail: { _ in poppedDetails += 1 },
        onCloseTool: { _ in closedTools += 1 }
      )
    )

    // Attention / Archive / Search from Phone More reserve return to .more
    let attentionCard = coordinator.phoneProjection.cards.first(where: { $0.key == MoreKeys.attention })!
    let captured = coordinator.input
    XCTAssertTrue(coordinator.tapPhoneCard(attentionCard, capturedAt: captured))
    XCTAssertFalse(coordinator.tapPhoneCard(attentionCard, capturedAt: captured))
    XCTAssertEqual(coordinator.consumeBackDestination(), .more)
    XCTAssertEqual(coordinator.consumeBackDestination(), .home)

    // Result navigation clears reservation
    XCTAssertTrue(coordinator.tapPhoneBottomSearch())
    coordinator.clearReturnDestinationForResultNavigation()
    XCTAssertEqual(coordinator.consumeBackDestination(), .home)

    // Command Board Back always goes to Home (`mobile-shell.tsx:623`)
    let boardCard = coordinator.phoneProjection.cards.first(where: { $0.key == MoreKeys.commandBoard })!
    XCTAssertTrue(coordinator.tapPhoneCard(boardCard))
    XCTAssertEqual(coordinator.consumeBackDestination(), .home)

    // Tool sheet Back pops internal detail first; Close closes entire tool immediately
    let fleetTool = coordinator.phoneProjection.cards.first(where: { $0.key == "rail:tool-fleet" })!
    XCTAssertTrue(coordinator.tapPhoneCard(fleetTool))
    XCTAssertFalse(coordinator.tapPhoneCard(fleetTool))
    let toolVisit = coordinator.input
    XCTAssertEqual(coordinator.activePhoneTool?.entryId, "tool-fleet")
    coordinator.hasInternalToolDetail = true
    coordinator.handleToolSheetBack()
    XCTAssertEqual(poppedDetails, 1)
    XCTAssertNotNil(coordinator.activePhoneTool)

    coordinator.handleToolSheetClose()
    XCTAssertEqual(closedTools, 1)
    XCTAssertNil(coordinator.activePhoneTool)
    XCTAssertEqual(navigated.count, 4)
    XCTAssertTrue(coordinator.tapPhoneCard(fleetTool))
    coordinator.handleToolSheetClose(capturedAt: toolVisit)
    XCTAssertNotNil(coordinator.activePhoneTool)
    XCTAssertEqual(closedTools, 1)
  }

  func testSessionPermissionAndContextBoundaries() {
    // Invalid or disconnected scopes hide everything
    for invalidScope in [
      fullScope(consoleId: ""),
      fullScope(accountKey: "   "),
      fullScope(sessionGeneration: 0),
      fullScope(accessGrade: nil),
      fullScope(isConnected: false),
    ] {
      let projected = MoreProjection.projectMore(from: fullInput(scope: invalidScope), includeSearch: true)
      XCTAssertTrue(projected.cards.isEmpty, "Expected empty cards for \(invalidScope)")
      XCTAssertEqual(projected.attentionCount, 0)
      XCTAssertFalse(projected.canOpenSearch)
      XCTAssertFalse(projected.canOpenSettings)
    }

    var inactive = fullScope()
    inactive.isForeground = false
    XCTAssertFalse(MoreProjection.projectMore(from: fullInput(scope: inactive), includeSearch: true).canOpenSettings)

    // Monitoring hides full-access data & badges but can still open Settings
    let monitoring = MoreProjection.projectMore(
      from: fullInput(scope: fullScope(accessGrade: .monitoring)), includeSearch: true)
    XCTAssertTrue(monitoring.cards.isEmpty)
    XCTAssertEqual(monitoring.attentionCount, 0)
    XCTAssertFalse(monitoring.canOpenSearch)
    XCTAssertTrue(monitoring.canOpenSettings)

    // Active session -> theater / commodore / session change discards selection, return, tool, detail
    // WITHOUT invoking old onCloseTool callback on the new context
    var navigated: [MoreNavigationTarget] = []
    var closedTools = 0
    var hostReturn: MoreReturnDestination? = nil
    let startInput = fullInput(attentionCount: 0, archiveTotal: 5, boardReview: 1)
    let coordinator = MoreCoordinator(
      initialInput: startInput,
      callbacks: MoreHostCallbacks(
        onNavigate: { navigated.append($0) },
        returnSlot: MoreReturnSlot(get: { hostReturn }, set: { hostReturn = $0 }),
        onCloseTool: { _ in closedTools += 1 }
      )
    )
    coordinator.activateSplit()

    let archiveCard = coordinator.splitProjection.cards.first(where: { $0.key == MoreKeys.archive })!
    XCTAssertTrue(coordinator.selectSplitCard(archiveCard))
    let firstPaneId = coordinator.splitContentRequest?.paneIdentity
    XCTAssertTrue(coordinator.tapPhoneCard(archiveCard))
    XCTAssertEqual(hostReturn, .more)
    let theaterTool = coordinator.phoneProjection.cards.first(where: { $0.key == "rail:tool-theater" })!
    XCTAssertTrue(coordinator.tapPhoneCard(theaterTool))
    coordinator.hasInternalToolDetail = true
    XCTAssertNotNil(coordinator.activePhoneTool)

    // Changing theaterId discards selection (re-pins default for split), return reservation, tool & detail,
    // changes paneIdentity, and does NOT invoke onCloseTool
    coordinator.syncInput(fullInput(scope: fullScope(theaterId: "theater-2"), attentionCount: 0, archiveTotal: 5, boardReview: 1))
    XCTAssertNil(coordinator.activePhoneTool)
    XCTAssertFalse(coordinator.hasInternalToolDetail)
    XCTAssertNil(hostReturn)
    XCTAssertEqual(closedTools, 0)
    XCTAssertEqual(coordinator.splitSelection, .card(MoreKeys.commandBoard))
    XCTAssertNotEqual(coordinator.splitContentRequest?.paneIdentity, firstPaneId)
    XCTAssertFalse(coordinator.tapPhoneCard(archiveCard, capturedAt: startInput))

    // Changing commodoreId also discards explicit selection and stale token
    let afterTheater = coordinator.input
    XCTAssertTrue(coordinator.selectSplitCard(archiveCard))
    coordinator.syncInput(fullInput(scope: fullScope(commodoreId: "comm-2", theaterId: "theater-2"), attentionCount: 2))
    XCTAssertEqual(coordinator.splitSelection, .card(MoreKeys.attention))
    XCTAssertFalse(coordinator.tapPhoneCard(archiveCard, capturedAt: afterTheater))

    // Changing accountKey changes paneIdentity and resets selection when Split is inactive
    coordinator.deactivateSplit()
    coordinator.syncInput(fullInput(scope: fullScope(accountKey: "acct-2", commodoreId: "comm-2", theaterId: "theater-2")))
    XCTAssertNil(coordinator.splitSelection)
    XCTAssertEqual(closedTools, 0)
    XCTAssertEqual(navigated.count, 2)
  }

  func testDrawerDeferredNavigationFiresOnceAndDropsStaleOrRevoked() {
    var navigated: [MoreNavigationTarget] = []
    var closeRequests = 0
    let startInput = fullInput()
    let coordinator = MoreCoordinator(
      initialInput: startInput,
      callbacks: MoreHostCallbacks(
        onNavigate: { navigated.append($0) },
        onRequestDrawerClose: { closeRequests += 1 }
      )
    )

    // Tap shortcut -> requests close, does NOT navigate yet
    let archiveShortcut = coordinator.drawerProjection.shortcuts.first(where: { $0.key == MoreKeys.archive })!
    XCTAssertTrue(coordinator.tapDrawerShortcut(archiveShortcut, capturedAt: startInput))
    XCTAssertFalse(coordinator.tapDrawerFooterSearch(capturedAt: coordinator.input))
    XCTAssertEqual(closeRequests, 1)
    XCTAssertTrue(navigated.isEmpty)

    // Drawer finishes closing -> fires once; second close notification is a no-op
    XCTAssertTrue(coordinator.notifyDrawerDidClose())
    XCTAssertFalse(coordinator.notifyDrawerDidClose())
    XCTAssertEqual(navigated, [.archive])
    XCTAssertEqual(coordinator.consumeBackDestination(), .home)

    // Losing foreground focus cancels deferred navigation, even if the same login resumes.
    let foreground = coordinator.input
    XCTAssertTrue(coordinator.tapDrawerFooterSettings(capturedAt: foreground))
    var unfocused = foreground.scope
    unfocused.hasWindowFocus = false
    coordinator.syncInput(fullInput(scope: unfocused))
    XCTAssertFalse(coordinator.tapSettingsButton())
    coordinator.syncInput(startInput)
    XCTAssertFalse(coordinator.notifyDrawerDidClose())
    XCTAssertFalse(coordinator.tapSettingsButton(capturedAt: foreground))
    XCTAssertEqual(navigated, [.archive])

    // Permission downgrade before drawer close completes -> dropped
    let beforeDowngrade = coordinator.input
    XCTAssertTrue(coordinator.tapDrawerFooterSearch(capturedAt: beforeDowngrade))
    let downgraded = fullInput(scope: fullScope(accessGrade: .monitoring))
    XCTAssertFalse(coordinator.notifyDrawerDidClose(currentInput: downgraded))
    XCTAssertEqual(navigated, [.archive])

    // Registration revocation before drawer close completes -> dropped
    coordinator.syncInput(startInput)
    // Restoring full access must not revive a tap from before the downgrade.
    XCTAssertFalse(coordinator.tapDrawerFooterSettings(capturedAt: beforeDowngrade))
    XCTAssertTrue(coordinator.tapDrawerFooterSettings(capturedAt: coordinator.input))
    let revoked = fullInput(registrationVersion: 2, includeSettings: false)
    XCTAssertFalse(coordinator.notifyDrawerDidClose(currentInput: revoked))
    XCTAssertEqual(navigated, [.archive])
  }
}

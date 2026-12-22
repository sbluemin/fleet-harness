package com.dotobokuri.fleet.nativeapp.more

import androidx.compose.runtime.Composable
import androidx.compose.runtime.snapshots.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MoreBoundaryTest {

  private val emptyComposable: @Composable () -> Unit = {}
  private val emptyMenuComposable: @Composable (() -> Unit) -> Unit = {}
  private val emptyEmbeddedComposable: @Composable (Boolean) -> Unit = {}
  private val emptyObjectiveComposable: @Composable ((String, String) -> Unit) -> Unit = {}

  private fun fullSession(
    consoleId: String = "console-1",
    accountId: String = "acct-1",
    generation: Long = 1L,
    commodoreId: String? = "cmd-1",
    theaterId: String? = "th-1",
    permissions: Set<String> = setOf("perm.tools", "perm.settings"),
  ) = MoreSessionSnapshot(
    consoleId = consoleId,
    accountId = accountId,
    sessionGeneration = generation,
    sessionActive = true,
    accessLevel = MoreAccessLevel.FULL,
    commodoreId = commodoreId,
    theaterId = theaterId,
    grantedPermissions = permissions,
  )

  private fun fullRegistrations(
    events: MutableList<String> = mutableListOf(),
    toolHasDetail: Boolean = false,
  ) = MoreRegistrations(
    attention = MoreAttentionRegistration(
      onOpen = { events += "open:attention" },
      splitContent = emptyMenuComposable,
    ),
    archive = MoreArchiveRegistration(
      onOpen = { events += "open:archive" },
      splitContent = emptyMenuComposable,
    ),
    commandBoard = MoreCommandBoardRegistration(
      onOpen = { events += "open:board" },
      onOpenObjective = { c, o -> events += "open:objective:$c:$o" },
      splitContent = emptyObjectiveComposable,
    ),
    search = MoreSearchRegistration(
      onOpenGlobal = { events += "open:search" },
      splitGlobalContent = emptyMenuComposable,
      splitArchiveContent = emptyMenuComposable,
    ),
    settingsRoot = MoreSettingsRootRegistration(
      onOpenRoot = { events += "open:settingsRoot" },
    ),
    settingsSections = listOf(
      MoreSettingsSectionEntry(
        sectionId = "usage",
        title = "사용량",
        isPluginRow = true,
        onOpen = { events += "open:settings:$it" },
        splitContent = emptyComposable,
      ),
      MoreSettingsSectionEntry(
        sectionId = "models",
        title = "모델",
        isPluginRow = false,
        isModelsSection = true,
        onOpen = { events += "open:settings:$it" },
        splitContent = emptyComposable,
      ),
      // Duplicate models section must be deduplicated.
      MoreSettingsSectionEntry(
        sectionId = "models",
        title = "모델 중복",
        isPluginRow = false,
        isModelsSection = true,
        onOpen = { events += "open:settings:dup:$it" },
        splitContent = emptyComposable,
      ),
    ),
    destinations = listOf(
      // Featured destination: hasTrailingProvider=true even though trailingValue is null -> excluded!
      MoreDestinationEntry(
        entryId = "commodore",
        title = "사령관",
        order = 1,
        chip = true,
        hasTrailingProvider = true,
        trailingValue = null,
        onOpen = { id, _, _ -> events += "open:dest:$id" },
        splitContent = emptyEmbeddedComposable,
      ),
      // chip=false -> excluded from More and Drawer!
      MoreDestinationEntry(
        entryId = "hidden-chip",
        title = "숨김 입구",
        order = 2,
        chip = false,
        onOpen = { id, _, _ -> events += "open:dest:$id" },
        splitContent = emptyEmbeddedComposable,
      ),
      MoreDestinationEntry(
        entryId = "tasks",
        title = "태스크",
        order = 10,
        chip = true,
        hasTrailingProvider = true,
        trailingValue = MoreTrailingValue("경고", MoreTrailingTone.DANGER),
        onOpen = { id, _, _ -> events += "open:dest:$id" },
        splitContent = emptyEmbeddedComposable,
      ),
      MoreDestinationEntry(
        entryId = "wiki",
        title = "위키",
        order = 10,
        chip = true,
        onOpen = { id, _, _ -> events += "open:dest:$id" },
        splitContent = emptyEmbeddedComposable,
      ),
    ),
    railTools = listOf(
      // Declared destination ID must never re-appear as general rail tool.
      MoreRailToolEntry(
        entryId = "commodore",
        title = "사령관 레일 중복",
        onOpen = { id, _, _ -> events += "open:rail:$id" },
        splitContent = emptyComposable,
      ),
      // Settings rail entry must be excluded from general rail tools.
      MoreRailToolEntry(
        entryId = MoreKeys.SETTINGS_RAIL_ENTRY_ID,
        title = "설정 레일",
        onOpen = { id, _, _ -> events += "open:rail:$id" },
        splitContent = emptyComposable,
      ),
      // Desktop-only item must stably sort to the very end and be disabled.
      MoreRailToolEntry(
        entryId = "desktop-tool",
        title = "데스크톱 도구",
        mobileAvailable = false,
        scope = MoreToolScope.FLEET,
        onOpen = { id, _, _ -> events += "open:rail:$id" },
      ),
      MoreRailToolEntry(
        entryId = "files",
        title = "파일",
        scope = MoreToolScope.THEATER,
        hasDetail = toolHasDetail,
        onOpen = { id, t, _ -> events += "open:rail:$id:$t" },
        onCloseDetail = { events += "close:detail:files" },
        onCloseTool = { events += "close:tool:files" },
        sheetContent = emptyComposable,
        splitContent = emptyComposable,
      ),
      MoreRailToolEntry(
        entryId = "fleet-util",
        title = "전역 도구",
        scope = MoreToolScope.FLEET,
        onOpen = { id, _, _ -> events += "open:rail:$id" },
        splitContent = emptyComposable,
      ),
    ),
  )

  @Test
  fun projectionOrderExclusionBadgesAndDrawerRules() {
    val session = fullSession(theaterId = null) // no theater -> non-fleet rail tool disabled
    val regs = fullRegistrations()
    val counts = MoreLiveCounts(
      attentionCount = 120,
      archiveTotal = 7,
      commandBoardReviewCount = 0,
      pluginAttentionCounts = mapOf("tasks" to 5, "wiki" to 2),
    )

    val phone = MoreProjection.projectMoreSurface(session, regs, counts, MoreStrings.KO, isSplit = false)
    assertEquals(
      listOf(
        MoreKeys.CORE_ATTENTION,
        MoreKeys.CORE_ARCHIVE,
        MoreKeys.CORE_COMMAND_BOARD,
        MoreKeys.settings("usage"),
        MoreKeys.settings("models"),
        MoreKeys.destination("tasks"),
        MoreKeys.destination("wiki"),
        MoreKeys.rail("files"),
        MoreKeys.rail("fleet-util"),
        MoreKeys.rail("desktop-tool"),
      ),
      phone.cards.map { it.key },
    )
    assertTrue(phone.showBottomSearchPill)
    assertTrue(phone.showSettingsButton)

    // Attention >99 formats as "99+", Command Board 0 has no badge, trailing beats plugin count.
    assertEquals("99+", phone.cards.first { it.key == MoreKeys.CORE_ATTENTION }.badge?.text)
    assertNull(phone.cards.first { it.key == MoreKeys.CORE_COMMAND_BOARD }.badge)
    val tasksCard = phone.cards.first { it.key == MoreKeys.destination("tasks") }
    assertEquals("경고", tasksCard.badge?.text)
    assertEquals(MoreBadgeTone.DANGER, tasksCard.badge?.tone)
    assertEquals("2", phone.cards.first { it.key == MoreKeys.destination("wiki") }.badge?.text)

    // Non-fleet rail tool disabled without theater; fleet tool enabled; desktopOnly disabled.
    assertTrue(phone.cards.first { it.key == MoreKeys.rail("files") }.disabled)
    assertFalse(phone.cards.first { it.key == MoreKeys.rail("fleet-util") }.disabled)
    assertTrue(phone.cards.first { it.key == MoreKeys.rail("desktop-tool") }.disabled)

    // Split inserts core:search immediately before general rail tools and hides bottom pill.
    val split = MoreProjection.projectMoreSurface(session, regs, counts, MoreStrings.KO, isSplit = true)
    assertFalse(split.showBottomSearchPill)
    val searchIdx = split.cards.indexOfFirst { it.key == MoreKeys.CORE_SEARCH }
    val firstRailIdx = split.cards.indexOfFirst { it.kind == MoreItemKind.RAIL_TOOL }
    assertEquals(firstRailIdx - 1, searchIdx)

    // Drawer: chip destinations (excluding featured & chip=false), then archive with NO badge.
    val drawer = MoreProjection.projectDrawerShortcuts(session, regs, counts, MoreStrings.KO)
    assertEquals(
      listOf(MoreKeys.destination("tasks"), MoreKeys.destination("wiki"), MoreKeys.CORE_ARCHIVE),
      drawer.rows.map { it.key },
    )
    assertNull(drawer.rows.last().badge)
    assertTrue(drawer.showSearchButton)
    assertTrue(drawer.showSettingsButton)
  }

  @Test
  fun authorityAndRegistrationBoundariesBlockMonitoringEmptySessionAndNullSplitContent() {
    val regs = fullRegistrations()
    val counts = MoreLiveCounts(attentionCount = 4, archiveTotal = 9, commandBoardReviewCount = 3)

    // Read-only (monitoring), NONE, empty account, and inactive sessions expose no protected items/badges.
    val blockedSessions = listOf(
      fullSession().copy(accessLevel = MoreAccessLevel.READ_ONLY),
      fullSession().copy(accessLevel = MoreAccessLevel.NONE),
      fullSession(accountId = ""),
      fullSession(generation = 0L),
      fullSession().copy(sessionActive = false),
    )
    for (blocked in blockedSessions) {
      val proj = MoreProjection.projectMoreSurface(blocked, regs, counts, MoreStrings.KO, isSplit = false)
      assertTrue(proj.cards.isEmpty())
      assertFalse(proj.showSettingsButton)
      assertFalse(proj.showBottomSearchPill)
      assertEquals(0, proj.attentionCount)
    }

    // In split mode, registrations with splitContent == null are omitted and never selectable.
    val phoneOnlyRegs = MoreRegistrations(
      attention = MoreAttentionRegistration(onOpen = {}, splitContent = null),
      archive = MoreArchiveRegistration(onOpen = {}, splitContent = null),
      commandBoard = MoreCommandBoardRegistration(onOpen = {}, splitContent = emptyObjectiveComposable),
      search = MoreSearchRegistration(onOpenGlobal = {}, splitGlobalContent = null, splitArchiveContent = null),
    )
    val splitProj = MoreProjection.projectMoreSurface(fullSession(), phoneOnlyRegs, counts, MoreStrings.KO, isSplit = true)
    assertEquals(listOf(MoreKeys.CORE_COMMAND_BOARD), splitProj.cards.map { it.key })
    assertEquals(
      MoreKeys.CORE_COMMAND_BOARD,
      MoreProjection.resolveEffectiveSelection(MoreKeys.CORE_ATTENTION, splitProj.cards, splitProj.attentionCount, false),
    )
  }

  @Test
  fun splitSelectionPreservesAcrossBadgeChangesAndHandlesSearchBackWithoutSideEffects() {
    val events = mutableListOf<String>()
    val session = fullSession()
    val regs = fullRegistrations(events)
    val controller = MoreNavigationController()

    // Initial auto-selection pins command-board when attentionCount == 0 with zero callback side-effects.
    assertEquals(
      MoreKeys.CORE_COMMAND_BOARD,
      controller.syncSplitSelection(session, regs, MoreLiveCounts(attentionCount = 0), MoreStrings.KO),
    )
    assertTrue(events.isEmpty())

    // Badge transition 0 -> 5 must NOT jump away from already-pinned command-board.
    assertEquals(
      MoreKeys.CORE_COMMAND_BOARD,
      controller.syncSplitSelection(session, regs, MoreLiveCounts(attentionCount = 5), MoreStrings.KO),
    )

    // When the pinned selection disappears, syncSplitSelection pins the next default (attention because > 0).
    val withoutBoard = regs.copy(commandBoard = null)
    assertEquals(
      MoreKeys.CORE_ATTENTION,
      controller.syncSplitSelection(session, withoutBoard, MoreLiveCounts(attentionCount = 5), MoreStrings.KO),
    )

    // User selects archive; badge fluctuations must NOT override valid selection.
    val archiveStamp = controller.captureStamp(session, regs, MoreKeys.CORE_ARCHIVE)
    assertTrue(controller.selectSplitItem(archiveStamp, session, regs, MoreLiveCounts(attentionCount = 0), MoreStrings.KO))
    assertEquals(
      MoreKeys.CORE_ARCHIVE,
      controller.syncSplitSelection(session, regs, MoreLiveCounts(attentionCount = 5), MoreStrings.KO),
    )

    // Changing commodore/theater clears previous split selection cleanly.
    val switchedTheater = session.copy(theaterId = "th-2")
    controller.reconcile(switchedTheater, regs)
    assertNull(controller.currentSplitSelection)
    assertEquals(
      MoreKeys.CORE_ARCHIVE,
      controller.selectSplitItem(
        controller.captureStamp(switchedTheater, regs, MoreKeys.CORE_ARCHIVE),
        switchedTheater,
        regs,
        MoreLiveCounts(),
        MoreStrings.KO,
      ).let { controller.currentSplitSelection },
    )

    // Archive search highlights archive and backs to archive.
    val arcSearchStamp = controller.captureStamp(switchedTheater, regs, MoreKeys.CORE_SEARCH_ARCHIVE)
    assertTrue(controller.selectSplitItem(arcSearchStamp, switchedTheater, regs, MoreLiveCounts(), MoreStrings.KO))
    assertEquals(MoreKeys.CORE_ARCHIVE, MoreProjection.highlightedSplitKey(controller.currentSplitSelection))
    assertEquals(
      MoreKeys.CORE_ARCHIVE,
      controller.handleSplitArchiveSearchBack(switchedTheater, regs, MoreLiveCounts(), MoreStrings.KO),
    )

    // Global search backs to default selection (command-board when attentionCount == 0).
    val globalSearchStamp = controller.captureStamp(switchedTheater, regs, MoreKeys.CORE_SEARCH)
    assertTrue(controller.selectSplitItem(globalSearchStamp, switchedTheater, regs, MoreLiveCounts(), MoreStrings.KO))
    assertEquals(
      MoreKeys.CORE_COMMAND_BOARD,
      controller.handleSplitGlobalSearchBack(switchedTheater, regs, MoreLiveCounts(attentionCount = 0), MoreStrings.KO),
    )
    val usage = controller.captureStamp(switchedTheater, regs, MoreKeys.settings("usage"))
    assertTrue(controller.selectSplitItem(usage, switchedTheater, regs, MoreLiveCounts(), MoreStrings.KO))
    assertTrue(controller.returnToSplitMenu(usage, switchedTheater, regs))
    assertNull(controller.syncSplitSelection(switchedTheater, regs, MoreLiveCounts(attentionCount = 3), MoreStrings.KO))
    assertTrue(controller.selectSplitItem(globalSearchStamp, switchedTheater, regs, MoreLiveCounts(), MoreStrings.KO))
    assertFalse(controller.returnToSplitMenu(usage, switchedTheater, regs))
    assertEquals(MoreKeys.CORE_SEARCH, controller.currentSplitSelection)
    assertTrue(events.isEmpty())
  }

  @Test
  fun replacingScopedEntryRejectsPendingDrawerAndDisplayedCardEvenWithIdenticalKeys() {
    val events = mutableListOf<String>()
    val session = fullSession()
    val first = fullRegistrations(events).copy(archiveBinding = Any())
    val next = first.copy(archiveBinding = Any())
    val controller = MoreNavigationController()
    val stamp = controller.captureStamp(session, first, MoreKeys.CORE_ARCHIVE)
    controller.queueDrawerSearchTap(session, first)
    assertFalse(controller.onDrawerClosed(session, next, MoreLiveCounts(), MoreStrings.KO) { events.add("dismiss") })
    assertFalse(controller.selectSplitItem(stamp, session, next, MoreLiveCounts(), MoreStrings.KO))
    assertTrue(events.isEmpty())
  }

  @Test
  fun phoneReturnContractCommandBoardHomeAndToolSheetBackClosePriority() {
    val events = mutableListOf<String>()
    val session = fullSession()
    val regs = fullRegistrations(events, toolHasDetail = true)
    val controller = MoreNavigationController()

    // Attention from More reserves MORE; consuming returns MORE and clears.
    val attStamp = controller.captureStamp(session, regs, MoreKeys.CORE_ATTENTION)
    assertTrue(controller.executePhoneCardTap(attStamp, session, regs, MoreLiveCounts(), MoreStrings.KO))
    assertEquals(MoreReturnTarget.MORE, controller.consumeReturnTarget())
    assertNull(controller.consumeReturnTarget())

    // Archive reserves MORE, then navigating to a result clears the reservation.
    val arcStamp = controller.captureStamp(session, regs, MoreKeys.CORE_ARCHIVE)
    assertTrue(controller.executePhoneCardTap(arcStamp, session, regs, MoreLiveCounts(), MoreStrings.KO))
    controller.clearReturnTargetOnResultNavigation()
    assertNull(controller.consumeReturnTarget())

    // Command Board clears any return reservation so Back returns to Home.
    val searchStamp = controller.captureStamp(session, regs, MoreKeys.CORE_SEARCH)
    assertTrue(controller.executePhoneCardTap(searchStamp, session, regs, MoreLiveCounts(), MoreStrings.KO))
    val boardStamp = controller.captureStamp(session, regs, MoreKeys.CORE_COMMAND_BOARD)
    assertTrue(controller.executePhoneCardTap(boardStamp, session, regs, MoreLiveCounts(), MoreStrings.KO))
    assertNull(controller.consumeReturnTarget())

    // Tool sheet: Back closes internal detail first, then closes tool; Close closes immediately.
    val filesStamp = controller.captureStamp(session, regs, MoreKeys.rail("files"))
    assertTrue(controller.executePhoneCardTap(filesStamp, session, regs, MoreLiveCounts(), MoreStrings.KO))
    assertTrue(controller.currentToolSheet?.hasDetail == true)

    val visit = checkNotNull(controller.currentToolSheet)
    assertTrue(controller.dismissTool(filesStamp, visit, session, regs, back = true))
    assertTrue(controller.currentToolSheet != null && controller.currentToolSheet?.hasDetail == false)
    assertEquals("close:detail:files", events.last())

    assertTrue(controller.dismissTool(filesStamp, visit, session, regs, back = false))
    assertNull(controller.currentToolSheet)
    assertEquals("close:tool:files", events.last())

    // Reopening the same tool must not revive a delayed close from the previous visit.
    assertTrue(controller.executePhoneCardTap(filesStamp, session, regs, MoreLiveCounts(), MoreStrings.KO))
    assertFalse(controller.dismissTool(filesStamp, visit, session, regs, back = false))
    val reopened = checkNotNull(controller.currentToolSheet)
    assertTrue(controller.dismissTool(filesStamp, reopened, session, regs, back = true))
    assertTrue(controller.dismissTool(filesStamp, reopened, session, regs, back = true))
    assertNull(controller.currentToolSheet)
  }

  @Test
  fun moreEntryAndReturnRequireTheSameForegroundWindow() {
    val controller = MoreNavigationController()
    val departures = mutableListOf<com.dotobokuri.fleet.nativeapp.archivesearch.SearchReturnTarget>()
    var settingsOpens = 0
    val ports = MoreHomePorts(
      sessionGeneration = 4,
      archiveSearch = MoreArchiveSearchPort(openArchive = { departures.add(it) }),
      settings = MoreSettingsPort(openRoot = { settingsOpens++ }),
    )
    fun snapshot(visible: Boolean = true, focused: Boolean = true) = MoreHomePortsBridge.buildSessionSnapshot(
      "console", "account", true, "full", true, null, ports.copy(isForeground = visible, hasWindowFocus = focused),
    )
    val current = snapshot()
    val regs = MoreHomePortsBridge.buildRegistrations(ports, controller)
    val archive = controller.captureStamp(current, regs, MoreKeys.CORE_ARCHIVE)
    assertTrue(controller.executePhoneCardTap(archive, current, regs, MoreLiveCounts(), MoreStrings.KO))
    assertEquals(listOf(com.dotobokuri.fleet.nativeapp.archivesearch.SearchReturnTarget.MORE), departures)
    val gear = controller.captureStamp(current, regs, MoreKeys.SETTINGS_RAIL_ENTRY_ID)
    assertFalse(controller.executeSettingsRootTap(gear, snapshot(focused = false), regs))
    assertNull(controller.currentReturnTarget)
    assertFalse(controller.executeSettingsRootTap(gear, current, regs))
    assertFalse(controller.executePhoneCardTap(archive, snapshot(visible = false), regs, MoreLiveCounts(), MoreStrings.KO))
    assertEquals(1, departures.size)
    assertEquals(0, settingsOpens)
    val fresh = controller.captureStamp(current, regs, MoreKeys.SETTINGS_RAIL_ENTRY_ID)
    assertTrue(controller.executeSettingsRootTap(fresh, current, regs))
    assertEquals(1, settingsOpens)
  }

  @Test
  fun staleTapAndDrawerActionsInvalidatedAcrossChangesAndRecovery() {
    val events = mutableListOf<String>()
    val sessionA = fullSession(permissions = setOf("perm.tools"))
    val regsWithPerm = fullRegistrations(events).copy(
      archive = MoreArchiveRegistration(
        requiredPermission = "perm.tools",
        onOpen = { events += "open:archive" },
        splitContent = emptyMenuComposable,
      ),
    )
    val controller = MoreNavigationController()

    // Capture a display-time stamp, revoke permission, then re-grant permission -> old stamp MUST still be rejected!
    controller.reconcile(sessionA, regsWithPerm)
    val oldDisplayStamp = controller.snapshotStamp(sessionA, MoreKeys.CORE_ARCHIVE)
    controller.reconcile(sessionA.copy(grantedPermissions = emptySet()), regsWithPerm)
    controller.reconcile(sessionA, regsWithPerm)
    assertFalse(controller.executePhoneCardTap(oldDisplayStamp, sessionA, regsWithPerm, MoreLiveCounts(), MoreStrings.KO))
    assertTrue(events.isEmpty())

    // Display-time stamp from an older session generation is rejected against live session and cannot overwrite it.
    val gen2Session = sessionA.copy(sessionGeneration = 2L)
    controller.reconcile(gen2Session, regsWithPerm)
    assertFalse(controller.executePhoneCardTap(oldDisplayStamp, gen2Session, regsWithPerm, MoreLiveCounts(), MoreStrings.KO))
    assertTrue(events.isEmpty())

    // Drawer action runs once on close with no More return reservation, and drops if session changes before close.
    val drawerStamp = controller.snapshotStamp(gen2Session, MoreKeys.CORE_ARCHIVE)
    assertTrue(controller.queueDrawerShortcutTap(drawerStamp, gen2Session, regsWithPerm))
    assertTrue(controller.onDrawerClosed(gen2Session, regsWithPerm, MoreLiveCounts(), MoreStrings.KO))
    assertEquals(listOf("open:archive"), events)
    assertNull(controller.consumeReturnTarget())
    // Second close callback must not fire again.
    assertFalse(controller.onDrawerClosed(gen2Session, regsWithPerm, MoreLiveCounts(), MoreStrings.KO))

    // Queue drawer action, then change theater/generation before drawer finishes closing -> dropped.
    controller.queueDrawerSearchTap(gen2Session, regsWithPerm)
    val rotatedSession = gen2Session.copy(sessionGeneration = 3L)
    assertFalse(controller.onDrawerClosed(rotatedSession, regsWithPerm, MoreLiveCounts(), MoreStrings.KO))
    assertEquals(listOf("open:archive"), events)
  }

  @Test
  fun drawerDisplayEpochObservesReconcileForSingleTapWhileRejectingStaleStamps() {
    val events = mutableListOf<String>()
    val session = fullSession()
    val regs = fullRegistrations(events)
    val controller = MoreNavigationController()

    val observedReads = LinkedHashSet<Any>()
    fun composeDisplayStamp(): MoreActionStamp {
      observedReads.clear()
      val readSnapshot = Snapshot.takeSnapshot(readObserver = { observedReads.add(it) })
      return try {
        readSnapshot.enter {
          val displayEpoch = controller.currentStateEpoch
          controller.snapshotStamp(session, MoreKeys.CORE_SEARCH, displayEpoch)
        }
      } finally {
        readSnapshot.dispose()
      }
    }

    var invalidations = 0
    val applyObserver = Snapshot.registerApplyObserver { changed, _ ->
      if (changed.any { it in observedReads }) {
        invalidations += 1
      }
    }
    try {
      // Initial offscreen drawer composition reads epoch 0 before host LaunchedEffect reconciles.
      val initialStaleStamp = composeDisplayStamp()
      assertEquals(0L, initialStaleStamp.stateEpoch)
      assertTrue(observedReads.isNotEmpty())

      // Host reconcile advances stateEpoch; snapshot invalidation must trigger recomposition.
      Snapshot.withMutableSnapshot {
        controller.reconcile(session, regs)
      }
      assertEquals(1, invalidations)

      // Unrefreshed stamp from epoch 0 must still be rejected (safety invariant preserved).
      assertFalse(controller.queueDrawerSearchTap(initialStaleStamp, session, regs))
      assertFalse(controller.hasPendingDrawerAction)

      // Recomposition reads the updated epoch so a single tap queues drawer close and opens Search.
      val freshStamp = composeDisplayStamp()
      assertEquals(controller.currentStateEpoch, freshStamp.stateEpoch)
      assertTrue(controller.queueDrawerSearchTap(freshStamp, session, regs))
      assertTrue(controller.onDrawerClosed(session, regs, MoreLiveCounts(), MoreStrings.KO))
      assertEquals(listOf("open:search"), events)

      // Registration replacement advances epoch again: earlier stamp is rejected until recomposed.
      val replacedRegs = regs.copy(archiveBinding = Any())
      Snapshot.withMutableSnapshot {
        controller.reconcile(session, replacedRegs)
      }
      assertEquals(2, invalidations)
      assertFalse(controller.queueDrawerSearchTap(freshStamp, session, replacedRegs))

      val refreshedAfterReplace = composeDisplayStamp()
      assertTrue(controller.queueDrawerSearchTap(refreshedAfterReplace, session, replacedRegs))
      assertTrue(controller.onDrawerClosed(session, replacedRegs, MoreLiveCounts(), MoreStrings.KO))
      assertEquals(listOf("open:search", "open:search"), events)
    } finally {
      applyObserver.dispose()
    }
  }
}

package com.dotobokuri.fleet.nativeapp.archivesearch

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale
import kotlin.coroutines.Continuation
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine
import kotlin.coroutines.suspendCoroutine

class ArchiveSearchTest {

  private fun baseAuthority(
    consoleId: String = "console-1",
    accountKey: String = "acct-1",
    loginGeneration: Long = 1L,
    hasFullAccess: Boolean = true,
    isConnected: Boolean = true,
    isForeground: Boolean = true,
    hasWindowFocus: Boolean = true,
    knownCommodoreIds: Set<String> = setOf("cmd-1", "cmd-2"),
  ) = ArchiveAuthorityContext(
    consoleId = consoleId,
    accountKey = accountKey,
    loginGeneration = loginGeneration,
    hasFullAccess = hasFullAccess,
    isConnected = isConnected,
    isForeground = isForeground,
    hasWindowFocus = hasWindowFocus,
    knownCommodoreIds = knownCommodoreIds,
  )

  private fun <T> runSuspend(block: suspend () -> T): T {
    var outcome: Result<T>? = null
    block.startCoroutine(
      object : Continuation<T> {
        override val context: CoroutineContext = EmptyCoroutineContext
        override fun resumeWith(result: Result<T>) {
          outcome = result
        }
      },
    )
    return checkNotNull(outcome) { "Coroutine did not complete synchronously" }.getOrThrow()
  }

  private fun <T> startSuspend(block: suspend () -> T): () -> Result<T>? {
    var outcome: Result<T>? = null
    block.startCoroutine(
      object : Continuation<T> {
        override val context: CoroutineContext = EmptyCoroutineContext
        override fun resumeWith(result: Result<T>) {
          outcome = result
        }
      },
    )
    return { outcome }
  }

  private class RecordingGateway : ArchiveOperationGateway {
    data class RestoreCall(val commodoreId: String, val targetId: String, val rootObjectiveId: String)
    data class UndoCall(val commodoreId: String, val targetId: String, val archiveId: String)

    val restoreCalls = mutableListOf<RestoreCall>()
    val rootArchiveCalls = mutableListOf<Pair<String, String>>()
    val standaloneArchiveCalls = mutableListOf<Pair<String, String>>()
    val undoCalls = mutableListOf<UndoCall>()
    var generalRefreshes = 0
    var archiveRefreshes = 0

    var restoreHandler: (suspend (String, String, String) -> Result<RestoreOperationResult>)? = null

    override suspend fun restoreEnsureActive(
      commodoreId: String,
      targetId: String,
      rootObjectiveId: String,
    ): Result<RestoreOperationResult> {
      restoreCalls.add(RestoreCall(commodoreId, targetId, rootObjectiveId))
      return restoreHandler?.invoke(commodoreId, targetId, rootObjectiveId)
        ?: Result.success(RestoreOperationResult(targetId, rootObjectiveId, listOf(targetId)))
    }

    override suspend fun archiveRootRecord(
      commodoreId: String,
      targetId: String,
    ): Result<RootArchiveOperationResult> {
      rootArchiveCalls.add(commodoreId to targetId)
      return Result.success(RootArchiveOperationResult(targetId, "arch-${rootArchiveCalls.size}"))
    }

    override suspend fun archiveStandaloneObjective(
      commodoreId: String,
      objectiveId: String,
    ): Result<StandaloneArchiveOperationResult> {
      standaloneArchiveCalls.add(commodoreId to objectiveId)
      return Result.success(StandaloneArchiveOperationResult(commodoreId, objectiveId, restorable = true))
    }

    override suspend fun undoRootArchive(
      commodoreId: String,
      targetId: String,
      archiveId: String,
    ): Result<Unit> {
      undoCalls.add(UndoCall(commodoreId, targetId, archiveId))
      return Result.success(Unit)
    }

    override suspend fun refreshGeneralObjectives() {
      generalRefreshes += 1
    }

    override suspend fun refreshArchiveSnapshot() {
      archiveRefreshes += 1
    }
  }

  private class RecordingNavigation : ArchiveSearchNavigationCallbacks {
    val openedCommodores = mutableListOf<Pair<String, String?>>()
    val openedTaskForces = mutableListOf<String>()
    val openedObjectives = mutableListOf<Pair<String, String>>()
    val openedFresh = mutableListOf<Pair<String, String>>()
    val openedArchivedFinished = mutableListOf<Pair<String, String>>()
    val closedTo = mutableListOf<SearchReturnTarget>()
    var clearedReturnTarget = 0

    override fun onOpenCommodore(commodoreId: String, initialTheaterId: String?) {
      openedCommodores.add(commodoreId to initialTheaterId)
    }
    override fun onOpenTaskForce(taskForceId: String) {
      openedTaskForces.add(taskForceId)
    }
    override fun onOpenObjectiveConversation(commodoreId: String, objectiveId: String) {
      openedObjectives.add(commodoreId to objectiveId)
    }
    override fun onOpenFreshObjective(commodoreId: String, objectiveId: String) {
      openedFresh.add(commodoreId to objectiveId)
    }
    override fun onOpenArchivedFinishedReadOnly(commodoreId: String, objectiveId: String) {
      openedArchivedFinished.add(commodoreId to objectiveId)
    }
    override fun onOpenArchiveScreen() = Unit
    override fun onOpenArchiveSearch() = Unit
    override fun onClose(returnTarget: SearchReturnTarget) {
      closedTo.add(returnTarget)
    }
    override fun onClearReturnTarget() {
      clearedReturnTarget += 1
    }
  }

  @Test
  fun unifiedSearchExcludesPreviewCapsRecentAtEightAndHidesAllInMonitoring() {
    val commodores = (1..5).map { idx ->
      SearchableCommodore(
        commodoreId = "cmd-$idx",
        displayName = "Admiral $idx",
        theaters = listOf(SearchableTheater("th-$idx", "Sector-$idx", isAvailable = true)),
        lastMessagePreview = "PREVIEW_ONLY_SECRET",
        lastMessageAt = 1000L * idx,
      )
    }
    val taskForces = listOf(
      SearchableTaskForce(id = "tf-1", name = "Alpha Squad", topic = "Release ops", previewText = "PREVIEW_ONLY_SECRET"),
    )
    val objectives = (1..6).map { idx ->
      SearchableObjectiveConversation("cmd-1", "obj-$idx", "Objective $idx", updatedAt = 2000L * idx)
    }
    val fresh = listOf(
      SearchableFreshCluster("cmd-2", "fresh-ok", "Unstarted Plan"),
      SearchableFreshCluster("cmd-2", "fresh-root", "Unstarted Plan", hasRootConversation = true),
      SearchableFreshCluster("cmd-2", "fresh-done", "Unstarted Plan", isDone = true),
      SearchableFreshCluster("cmd-2", "fresh-cmd", "Unstarted Plan", isCommodoreRow = true),
    )
    val archived = listOf(
      ArchivedRecordItem("arch-1", "arch-1", "cmd-1", "Archived Alpha", theaterLabel = "Sector-1", archivedAt = 500L),
      ArchivedRecordItem("arch-2", "arch-2", "cmd-1", "Archived Beta", theaterLabel = "Sector-1", archivedAt = 900L, isIncomplete = true),
    )
    val input = ArchiveSearchInput(
      commodores = commodores,
      taskForces = taskForces,
      activeObjectives = objectives,
      freshClusters = fresh,
      archiveState = ArchiveSnapshotState.Ready(revision = 2L, total = 2, entries = archived),
    )

    val emptyAll = ArchiveSearchEngine.searchUnified(input, "  ", UnifiedSearchFilter.ALL)
    assertTrue(emptyAll.showRecentRail)
    assertEquals(8, emptyAll.recentItems.size)
    assertEquals("conv:cmd-1:obj-6", emptyAll.recentItems.first().key)
    assertEquals(listOf("fresh-ok"), emptyAll.freshClusters.map { it.objectiveId })
    assertEquals(listOf("arch-2", "arch-1"), emptyAll.archivedRecords.map { it.targetId })

    assertFalse(ArchiveSearchEngine.searchUnified(input, "preview_only_secret", UnifiedSearchFilter.ALL).hasAnyResult)

    val tfTopic = ArchiveSearchEngine.searchUnified(input, " RELEASE OPS ", UnifiedSearchFilter.COMMODORE)
    assertFalse(tfTopic.showRecentRail)
    assertEquals(listOf("tf-1"), tfTopic.taskForces.map { it.id })

    // Monitoring / unauthorized hides ALL unified search results including commodores & recent rail.
    val blocked = ArchiveSearchEngine.searchUnified(input, "", UnifiedSearchFilter.ALL, canReadSensitiveData = false)
    assertFalse(blocked.showRecentRail)
    assertFalse(blocked.hasAnyResult)
    assertTrue(blocked.recentItems.isEmpty())

    // Archive-scoped search matches title only and omits restored IDs.
    assertTrue(ArchiveSearchEngine.searchArchive(input.archiveState, "Sector-1").archivedRecords.isEmpty())
    assertEquals(
      listOf("arch-1"),
      ArchiveSearchEngine.searchArchive(input.archiveState, "archived", setOf("arch-2")).archivedRecords.map { it.targetId },
    )
  }

  @Test
  fun selectionLockBlocksRapidCrossTaskForceTapsDisappearedRoomAndAuthoritySwitch() {
    val controller = ArchiveSearchStateController(RecordingGateway())
    controller.updateAuthority(baseAuthority(loginGeneration = 1L))
    val gen1 = controller.captureGeneration()

    val sameNameList = listOf(
      SearchableTaskForce(id = "tf-a", name = "Ops Room", topic = "Alpha"),
      SearchableTaskForce(id = "tf-b", name = "Ops Room", topic = "Beta"),
    )
    val nav = RecordingNavigation()

    // Valid selection opens tf-b once, clears return target once, closes 0 times.
    assertTrue(controller.selectTaskForce("tf-b", gen1, sameNameList, nav))
    // Rapid tap on a DIFFERENT TaskForce (tf-a) is also blocked by per-screen single selection lock.
    assertFalse(controller.selectTaskForce("tf-a", gen1, sameNameList, nav))
    assertEquals(listOf("tf-b"), nav.openedTaskForces)
    assertEquals(1, nav.clearedReturnTarget)
    assertTrue(nav.closedTo.isEmpty())

    // Disappeared room (tf-b removed while same-name tf-a remains) -> safe return without fallback.
    controller.resetSelectionGuard()
    val afterRemoval = listOf(SearchableTaskForce(id = "tf-a", name = "Ops Room", topic = "Alpha"))
    assertFalse(controller.selectTaskForce("tf-b", gen1, afterRemoval, nav))
    assertEquals(listOf("tf-b"), nav.openedTaskForces)
    assertTrue(nav.closedTo.isEmpty())

    // Authority generation switch rejects late tap.
    controller.updateAuthority(baseAuthority(loginGeneration = 2L))
    assertFalse(controller.selectTaskForce("tf-a", gen1, afterRemoval, nav))
    assertEquals(listOf("tf-b"), nav.openedTaskForces)
  }

  @Test
  fun emptyRosterHasZeroOwnersAndWindowInactiveOrRosterShrinkInvalidatesState() {
    val gateway = RecordingGateway()
    val controller = ArchiveSearchStateController(gateway)

    // Empty knownCommodoreIds means 0 owners (never wildcard).
    val emptyRosterAuth = baseAuthority(knownCommodoreIds = emptySet())
    assertFalse(emptyRosterAuth.ownsCommodore("cmd-1"))
    controller.updateAuthority(emptyRosterAuth)
    val genEmpty = controller.captureGeneration()
    val entry = ArchivedRecordItem("arch-1", "arch-1", "cmd-1", "Hidden", archivedAt = 100L)
    controller.applyArchiveSnapshot(genEmpty, revision = 1L, total = 1, entries = listOf(entry))
    assertTrue((controller.state.archiveState as ArchiveSnapshotState.Ready).entries.isEmpty())
    assertFalse(runSuspend { controller.restoreEntry(entry) })

    // Active session with 2 owners, snapshot + undo receipt loaded.
    controller.updateAuthority(baseAuthority(knownCommodoreIds = setOf("cmd-1", "cmd-2")))
    val genActive = controller.captureGeneration()
    controller.applyArchiveSnapshot(genActive, revision = 2L, total = 1, entries = listOf(entry))
    assertNotNull(runSuspend { controller.archiveRootRecord("cmd-1", "rec-1", "Root") })
    assertNotNull(controller.state.activeUndoReceipt)

    // Losing window focus invalidates generation and immediately discards snapshot, receipt, and toast.
    controller.updateAuthority(baseAuthority(hasWindowFocus = false, knownCommodoreIds = setOf("cmd-1", "cmd-2")))
    assertFalse(controller.isGenerationCurrent(genActive))
    assertEquals(ArchiveSnapshotState.Blocked(ArchiveBlockReason.INACTIVE_WINDOW), controller.state.archiveState)
    assertNull(controller.state.activeUndoReceipt)
    assertNull(controller.state.latestToast)
    assertEquals(0, controller.state.archiveBadgeCount)

    // Roster shrink (cmd-2 removed) invalidates generation and discards cached snapshot/finished/receipt.
    controller.updateAuthority(baseAuthority(knownCommodoreIds = setOf("cmd-1", "cmd-2")))
    val genBeforeShrink = controller.captureGeneration()
    controller.applyArchiveSnapshot(genBeforeShrink, revision = 3L, total = 1, entries = listOf(entry))
    controller.applyArchivedFinished(
      genBeforeShrink,
      "cmd-2",
      listOf(ArchivedFinishedItem("cmd-2", "done-2", "Done")),
    )
    controller.updateAuthority(baseAuthority(knownCommodoreIds = setOf("cmd-1")))
    assertFalse(controller.isGenerationCurrent(genBeforeShrink))
    assertEquals(ArchiveSnapshotState.Loading, controller.state.archiveState)
    assertTrue(controller.state.archivedFinishedByCommodore.isEmpty())
    assertNull(controller.state.activeUndoReceipt)
    assertFalse(controller.applyArchiveSnapshot(genBeforeShrink, revision = 4L, total = 1, entries = listOf(entry)))
  }

  @Test
  fun snapshotRevisionIsMonotonicReArchivedIdIsVisibleAndRestorePreFlightRejectsStaleOrDuplicate() {
    val gateway = RecordingGateway()
    val controller = ArchiveSearchStateController(gateway)
    controller.updateAuthority(baseAuthority())
    val gen = controller.captureGeneration()

    val childEntry = ArchivedRecordItem("child-1", "root-1", "cmd-1", "Child Task", archivedAt = 100L)
    val otherEntry = ArchivedRecordItem("other-2", "other-2", "cmd-1", "Other Task", archivedAt = 200L)
    assertTrue(controller.applyArchiveSnapshot(gen, revision = 5L, total = 2, entries = listOf(childEntry, otherEntry)))

    // Older revision (< 5) is rejected and does not overwrite newer snapshot.
    assertFalse(controller.applyArchiveSnapshot(gen, revision = 4L, total = 0, entries = emptyList()))
    assertEquals(2, (controller.state.archiveState as ArchiveSnapshotState.Ready).entries.size)

    // Mismatched root/owner or unknown entry is rejected before gateway call.
    assertFalse(runSuspend { controller.restoreEntry(childEntry.copy(rootObjectiveId = "wrong-root")) })
    assertFalse(runSuspend { controller.restoreEntry(childEntry.copy(commodoreId = "cmd-2")) })
    assertTrue(gateway.restoreCalls.isEmpty())

    // Concurrent click blocked by shared lock; empty restoredIds succeeds; second duplicate call rejected.
    var pendingResume: Continuation<Result<RestoreOperationResult>>? = null
    gateway.restoreHandler = { _, _, _ -> suspendCoroutine { cont -> pendingResume = cont } }
    val firstJob = startSuspend { controller.restoreEntry(childEntry) }
    assertTrue(controller.state.isRestoreBusy)
    assertFalse(runSuspend { controller.restoreEntry(otherEntry) })
    assertEquals(1, gateway.restoreCalls.size)

    pendingResume!!.resumeWith(
      Result.success(Result.success(RestoreOperationResult("child-1", "root-1", emptyList(), alreadyActive = true))),
    )
    assertEquals(true, firstJob()?.getOrNull())
    assertFalse(controller.state.isRestoreBusy)
    // Consecutive restore tap on already-hidden ID is blocked pre-flight.
    assertFalse(runSuspend { controller.restoreEntry(childEntry) })
    assertEquals(1, gateway.restoreCalls.size)

    // Newer server revision (6 > 5) containing re-archived child-1 un-hides it so it is visible again!
    assertTrue(controller.applyArchiveSnapshot(gen, revision = 6L, total = 2, entries = listOf(childEntry, otherEntry)))
    assertFalse("child-1" in controller.state.locallyRestoredIds)
    assertEquals(
      listOf("other-2", "child-1"),
      ArchiveSearchEngine.visibleArchiveEntries(controller.state.archiveState, controller.state.locallyRestoredIds)
        .map { it.targetId },
    )

    // Failed restore keeps row visible for retry.
    gateway.restoreHandler = { _, _, _ -> Result.failure(IllegalStateException("network")) }
    assertFalse(runSuspend { controller.restoreEntry(otherEntry) })
    assertFalse("other-2" in controller.state.locallyRestoredIds)
    assertEquals(ArchiveToastKind.RESTORE_FAILED, controller.state.latestToast?.kind)
  }

  @Test
  fun archiveEntryPointsAndStrictEightSecondUndoEnforceReceiptAndOwnerBoundaries() {
    var nowMs = 10_000L
    val gateway = RecordingGateway()
    val controller = ArchiveSearchStateController(gateway, clockMs = { nowMs })
    controller.updateAuthority(baseAuthority())

    assertTrue(runSuspend { controller.archiveStandaloneObjective("cmd-1", "obj-1", "Standalone") })
    assertNull(controller.state.activeUndoReceipt)

    val receipt1 = runSuspend { controller.archiveRootRecord("cmd-1", "rec-1", "Root") }!!
    assertEquals("cmd-1", receipt1.commodoreId)
    assertEquals(18_000L, receipt1.expiresAtMs)

    // Clock reversal and exact 8000ms boundary are invalid.
    assertFalse(receipt1.isValidAt(9_999L))
    assertFalse(receipt1.isValidAt(18_000L))
    assertTrue(receipt1.isValidAt(17_999L))

    // Re-archive replaces receipt -> older archiveId is rejected.
    nowMs = 20_000L
    val receipt2 = runSuspend { controller.archiveRootRecord("cmd-1", "rec-1", "Root") }!!
    nowMs = 25_000L
    assertFalse(runSuspend { controller.undoArchive(receipt1) })
    assertTrue(gateway.undoCalls.isEmpty())

    // Undo at +7999ms succeeds with matching commodoreId + targetId + archiveId.
    nowMs = 27_999L
    assertTrue(runSuspend { controller.undoArchive(receipt2) })
    assertEquals(listOf(RecordingGateway.UndoCall("cmd-1", "rec-1", "arch-2")), gateway.undoCalls)

    // Undo at exact +8000ms fails and clears receipt.
    nowMs = 30_000L
    val receipt3 = runSuspend { controller.archiveRootRecord("cmd-1", "rec-2", "Expiring") }!!
    nowMs = 38_000L
    assertFalse(runSuspend { controller.undoArchive(receipt3) })
    assertNull(controller.state.activeUndoReceipt)
  }

  @Test
  fun archivedFinishedReadOnlySocketBadgeAndBilingualStrings() {
    val gateway = RecordingGateway()
    val controller = ArchiveSearchStateController(gateway)
    controller.updateAuthority(baseAuthority())
    val gen = controller.captureGeneration()
    val nav = RecordingNavigation()

    controller.applyArchivedFinished(
      gen,
      "cmd-1",
      listOf(ArchivedFinishedItem("cmd-1", "done-1", "Finished", detail = "Done", completedAt = 500L)),
    )
    assertTrue(controller.openArchivedFinishedReadOnly("cmd-1", "done-1", gen, nav))
    assertEquals(listOf("cmd-1" to "done-1"), nav.openedArchivedFinished)
    assertTrue(gateway.restoreCalls.isEmpty())

    runSuspend { controller.onSocketArchiveChanged(revision = 4L, total = 3) }
    assertEquals(3, controller.state.archiveBadgeCount)
    assertEquals(1, gateway.archiveRefreshes)

    val ko = ArchiveSearchStrings.forLocale(Locale.KOREAN)
    val en = ArchiveSearchStrings.forLocale(Locale.ENGLISH)
    assertEquals("보관함", ko.archiveTitle)
    assertEquals("Archive", en.archiveTitle)
    assertEquals("5분 전", ko.formatRelativeTime(1_000L, nowMs = 301_000L))
    assertEquals("5m ago", en.formatRelativeTime(1_000L, nowMs = 301_000L))
  }
}

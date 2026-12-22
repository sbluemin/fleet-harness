package com.dotobokuri.fleet.nativeapp.archivesearch

import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.settings.ConsoleSessionDisplaySettingsPort
import com.dotobokuri.fleet.nativeapp.settings.DeviceAppearancePreferences
import com.dotobokuri.fleet.nativeapp.settings.DeviceAppearanceStore
import com.dotobokuri.fleet.nativeapp.settings.DeviceColorMode
import com.dotobokuri.fleet.nativeapp.settings.DisplaySettingsOwnerContext
import com.dotobokuri.fleet.nativeapp.settings.SettingsCoordinator
import com.dotobokuri.fleet.nativeapp.settings.SettingsRegistry
import com.dotobokuri.fleet.nativeapp.settings.SettingsSessionBinding
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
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

    val batches = mutableListOf<Pair<List<ArchivedRecordItem>, Long>>()
    override suspend fun restoreBatch(entries: List<ArchivedRecordItem>, revision: Long): Result<Unit> {
      batches.add(entries to revision)
      return Result.success(Unit)
    }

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
  fun tokenSearchRanksExactPhrasesAndMergesOnlyNewOwnedServerHits() = runBlocking {
    val auth = baseAuthority()
    val input = ArchiveSearchInput(
      commodores = listOf(SearchableCommodore("cmd-1", "서윤")),
      activeObjectives = listOf(
        SearchableObjectiveConversation("cmd-1", "a", "Inbox review"),
        SearchableObjectiveConversation("cmd-1", "b", "Inside box review", updatedAt = 1000L),
        SearchableObjectiveConversation("cmd-1", "c", "항해일지 발행"),
      ),
    )
    fun search(query: String) = ArchiveSearchEngine.searchUnified(input, query, UnifiedSearchFilter.ALL)
    val local = search("review   Inbox")
    assertEquals(listOf("a", "b"), local.activeObjectives.map { it.objectiveId })
    assertEquals("c", search("서윤 발행").activeObjectives.single().objectiveId)
    assertFalse(search("review 발행").hasAnyResult)
    assertFalse(search("> review").hasAnyResult)

    val api = ArchiveRecordsApi(auth.identity, { auth }, {}, {}) { call ->
      assertEquals("POST", call.method)
      assertEquals("/api/v1/objectives/palette-search", call.path)
      val request = JSONObject(call.body!!)
      assertEquals("cmd-1", request.getString("commodoreId"))
      assertEquals("review Inbox", request.getString("query"))
      assertEquals("ko", request.getString("language"))
      assertTrue(request.getInt("limit") in 1..50)
      ConsoleJSONResponse(200, """{"objectives":[{"id":"a","title":"stale"},
        {"id":"old","title":"review Inbox","done":true,"archived":true}]}""".toByteArray())
    }
    val remote = api.paletteSearch("cmd-1", "ko", "review Inbox")
    val hits = additionalHits(remote + remote + remote.last().copy(owner = "removed"), input, UnifiedSearchFilter.ALL)
    assertEquals(listOf(PaletteHit("cmd-1", "old", "review Inbox", done = true, archived = true)), hits)
    assertTrue(additionalHits(remote, input, UnifiedSearchFilter.OBJECTIVE).isEmpty())
    assertTrue(additionalHits(emptyList(), input, UnifiedSearchFilter.ALL).isEmpty())
    assertEquals("Inbox review", local.activeObjectives.first().title)
  }

  @Test
  fun commandsUseRegisteredDestinationsAndRestrictConsoleActionsByAccess() = runBlocking {
    val settings = SettingsCoordinator(
      scope = this,
      appearanceStore = object : DeviceAppearanceStore {
        override fun load() = DeviceAppearancePreferences()
        override fun save(preferences: DeviceAppearancePreferences) = Unit
      },
      displaySettingsPort = ConsoleSessionDisplaySettingsPort { null },
      initialOwnerContext = DisplaySettingsOwnerContext(
        activeSession = SettingsSessionBinding("console", "acct", "login", "full"),
      ),
    )
    settings.syncRegistry(SettingsRegistry(registrationVersion = 1))
    val routes = SearchRoutes(settings, openFlow = {}, openAdmiral = {}, openAttention = {})
    val full = buildShortcuts(routes, settings.state.value, full = true, korean = true, openArchive = {})
    assertEquals(ShortcutKind.ADMIRAL, full.matching("admiral").first().kind)
    full.matching("실험 기능").single().run()
    assertEquals("experiments", settings.state.value.phoneActiveSectionId)
    assertTrue(full.matching(">admiral").isEmpty())
    full.matching(">what's new").single().run()
    assertEquals("whatsnew", settings.state.value.phoneActiveSectionId)
    settings.syncOwnerContext(DisplaySettingsOwnerContext(
      activeSession = SettingsSessionBinding("console", "acct", "monitor", "monitoring", isReadOnly = true),
    ))
    val restricted = buildShortcuts(routes, settings.state.value, full = false, korean = true, openArchive = null)
    assertTrue(restricted.matching("experiments").isEmpty())
    assertTrue(restricted.matching(">archive").isEmpty())
    assertTrue(restricted.matching(">models").isEmpty())
    assertTrue(restricted.matching(">flow").isEmpty())
    assertTrue(restricted.matching(">what's new").isEmpty())
    restricted.matching("help").single().run()
    assertEquals("help", settings.state.value.phoneActiveSectionId)
    restricted.matching(">theme dark").single().run()
    assertEquals(DeviceColorMode.DARK, settings.state.value.deviceAppearance.colorMode)
  }

  @Test
  fun archiveBatchPinsRevisionAndOwnerAndSingleRestoreStaysUntilVisitEnds() {
    val gateway = RecordingGateway()
    val controller = ArchiveSearchStateController(gateway)
    controller.updateAuthority(baseAuthority())
    val visit = controller.beginVisit(ArchiveSearchVisitSurface.ARCHIVE)
    val first = ArchivedRecordItem("a", "a", "cmd-1", "First")
    val second = ArchivedRecordItem("b", "b", "cmd-2", "Second")
    val both = listOf(first, second)
    controller.applyArchiveSnapshot(visit.generation, 8, 2, both)
    assertFalse(runSuspend { controller.restoreBatch(both, 7) })
    assertFalse(runSuspend { controller.restoreBatch(listOf(first, second.copy(commodoreId = "cmd-1")), 8) })
    assertTrue(gateway.batches.isEmpty())
    assertTrue(runSuspend { controller.restoreEntry(first) })
    assertFalse(runSuspend { controller.restoreBatch(both, 8) })
    controller.applyArchiveSnapshot(visit.generation, 9, 1, listOf(second))
    assertEquals(listOf(first), controller.state.restoredRows)
    assertEquals(1, controller.state.archiveBadgeCount)
    controller.cancelVisit(visit)
    assertTrue(controller.state.restoredRows.isEmpty())

    controller.applyArchiveSnapshot(visit.generation, 10, 2, both)
    assertTrue(runSuspend { controller.restoreBatch(both, 10) })
    assertEquals(listOf(both to 10L), gateway.batches)
    assertEquals(0, controller.state.archiveBadgeCount)
    controller.updateAuthority(baseAuthority(hasFullAccess = false))
    assertFalse(runSuspend { controller.restoreEntry(second) })
    assertFalse(runSuspend { controller.restoreBatch(both, 10) })
    assertFalse(runSuspend { controller.archiveStandaloneObjective("cmd-1", "a", "First") })
    assertNull(runSuspend { controller.archiveRootRecord("cmd-1", "a", "First") })
    assertEquals(1, gateway.batches.size)
    assertEquals(1, gateway.restoreCalls.size)
    assertTrue(gateway.standaloneArchiveCalls.isEmpty() && gateway.rootArchiveCalls.isEmpty())
  }

  @Test
  fun archiveBatchVerifiesAtomicResponseAndExpiryIncludesDueItems() = runBlocking {
    val auth = baseAuthority()
    val rows = listOf(ArchivedRecordItem("a", "a", "cmd-1", "First"), ArchivedRecordItem("b", "b", "cmd-2", "Second"))
    var owner = "cmd-2"
    val api = ArchiveRecordsApi(auth.identity, { auth }, {}, {}) { call ->
      if (call.path == "/api/v1/objectives/records/a/access") {
        return@ArchiveRecordsApi ConsoleJSONResponse(200, """{"targetId":"a","rootObjectiveId":"a","restoredIds":["a"],
          "objectiveRecords":[{"id":"a","commodoreId":"cmd-1"}]}""".toByteArray())
      }
      assertEquals("/api/v1/objectives/records/archive/restore", call.path)
      val request = JSONObject(call.body!!)
      assertEquals(12L, request.getLong("revision"))
      assertEquals("a", request.getString("targetId"))
      assertEquals("""["a","b"]""", request.getJSONArray("objectiveIds").toString())
      ConsoleJSONResponse(200, """{"revision":13,"objectiveRecords":[
        {"id":"b","commodoreId":"$owner","restoredDormant":true},
        {"id":"a","commodoreId":"cmd-1","restoredDormant":true}]}""".toByteArray())
    }
    assertTrue(api.restoreEnsureActive("cmd-1", "a", "a").isSuccess)
    assertTrue(api.restoreBatch(rows, 12).isSuccess)
    owner = "cmd-1"
    assertTrue(api.restoreBatch(rows, 12).isFailure)
    val days = ArchiveRetention.decode("""{"archiveRetentionDays":30}""".toByteArray()).days
    val day = 86_400_000L
    assertFalse(ArchiveAge.EXPIRING.matches(day + 1L, 30 * day, days))
    assertTrue(ArchiveAge.EXPIRING.matches(day, 30 * day, days))
    assertTrue(ArchiveAge.EXPIRING.matches(day, 31 * day, days))
    assertTrue(ArchiveAge.OLD.matches(day, 31 * day, days))
    assertFalse(ArchiveAge.EXPIRING.matches(day, 31 * day, null))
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

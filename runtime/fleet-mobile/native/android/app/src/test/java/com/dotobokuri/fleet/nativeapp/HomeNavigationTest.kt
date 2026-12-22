package com.dotobokuri.fleet.nativeapp

import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreSidebarLayout
import com.dotobokuri.fleet.nativeapp.data.CommodoreSidebarSection
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.mongle.MongleSharedRenderer
import com.dotobokuri.fleet.nativeapp.profile.ProfileConstants
import com.dotobokuri.fleet.nativeapp.profile.ProfileJsonParser
import com.dotobokuri.fleet.nativeapp.ui.home.HomeNavigationStore
import com.dotobokuri.fleet.nativeapp.ui.home.HomeScopeKey
import com.dotobokuri.fleet.nativeapp.ui.home.HomeScopeState
import com.dotobokuri.fleet.nativeapp.ui.home.HomeSidebarApi
import com.dotobokuri.fleet.nativeapp.ui.home.HomeSidebarLayoutLogic
import com.dotobokuri.fleet.nativeapp.ui.home.HomeSidebarMutationResult
import com.dotobokuri.fleet.nativeapp.ui.home.HomeSidebarMutationSnapshot
import com.dotobokuri.fleet.nativeapp.ui.home.HomeTab
import com.dotobokuri.fleet.nativeapp.ui.home.partitionSplitOverviewHighlights
import com.dotobokuri.fleet.nativeapp.ui.home.resolveHomeSplitListWidthDp
import com.dotobokuri.fleet.nativeapp.ui.home.selectRecentActivityCommodores
import java.text.Normalizer
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HomeNavigationTest {
  private val scope = HomeScopeKey("console", "first")

  @Test
  fun splitDependsOnUsableWidthAndHeightNotTheModel() {
    // Fold 2 cover (~320-360dp) and Flip 5 (~360-411dp) stay single-pane.
    assertNull(resolveHomeSplitListWidthDp(320f, 780f))
    assertNull(resolveHomeSplitListWidthDp(360f, 800f))
    assertNull(resolveHomeSplitListWidthDp(411f, 890f))
    assertNull(resolveHomeSplitListWidthDp(559f, 700f))
    // Galaxy Z Fold 2 unfolded portrait (1768x2208 ≈ 589.33dp x 691.67dp) enters 2-pane split.
    assertEquals(236.dp, resolveHomeSplitListWidthDp(589.33f, 691.67f))
    assertEquals(240.dp, resolveHomeSplitListWidthDp(706.67f, 550.33f))
    assertNull(resolveHomeSplitListWidthDp(800.67f, 330f))
    assertEquals(240.dp, resolveHomeSplitListWidthDp(640f, 480f))
    assertEquals(380.dp, resolveHomeSplitListWidthDp(1400f, 900f))
    assertNull(resolveHomeSplitListWidthDp(Float.NaN, 600f))
  }

  @Test
  fun splitOverviewHighlightsPrioritizeNeedsAttentionBeforeWorkingWithoutDuplicates() {
    val err = CommodoreItem("err", "Err", CommodoreStatus.ERROR, runPhase = "error")
    val retry = CommodoreItem("retry", "Retry", CommodoreStatus.RETRYING, runPhase = "retrying")
    val attnWorking = CommodoreItem("aw", "AttnWorking", CommodoreStatus.WORKING, runPhase = "turn")
    val working = CommodoreItem("work", "Working", CommodoreStatus.WORKING, runPhase = "turn")
    val idle = CommodoreItem("idle", "Idle", CommodoreStatus.IDLE, runPhase = "idle")

    val highlights = partitionSplitOverviewHighlights(
      commodores = listOf(idle, working, attnWorking, retry, err),
      attentionCountsByOwner = mapOf("aw" to 2),
    )
    assertEquals(listOf("err", "retry", "aw"), highlights.needsAttention.map { it.id })
    assertEquals(listOf("work"), highlights.working.map { it.id })
  }

  @Test
  fun sidebarLayoutParsesBucketsAndRollsBackImmediatelyOnMutationFailure() = runBlocking {
    val payload = JSONObject()
      .put(
        "commodores",
        JSONArray()
          .put(JSONObject("""{"commodoreId":"c1","label":"One"}"""))
          .put(JSONObject("""{"commodoreId":"c2","label":"Two"}"""))
          .put(JSONObject("""{"commodoreId":"c3","label":"Three"}""")),
      )
      .put("order", JSONArray(listOf("c2", "c1", "c3")))
      .put(
        "sidebarLayout",
        JSONObject()
          .put("sections", JSONArray().put(JSONObject("""{"id":"s1","name":"Work","collapsed":false}""")))
          .put("membership", JSONObject().put("c2", "s1").put("c3", "unknown-sec"))
          .put("unsectionedCollapsed", true),
      )
      .toString()

    val snap = FleetRemoteClient.parseCommodoreListSnapshot(payload)
    assertEquals(listOf("c2", "c1", "c3"), snap.commodores.map { it.id })
    assertEquals(1, snap.sidebarLayout.sections.size)
    assertEquals(mapOf("c2" to "s1"), snap.sidebarLayout.membership)
    assertTrue(snap.sidebarLayout.unsectionedCollapsed)

    val buckets = HomeSidebarLayoutLogic.buildBuckets(snap.sidebarLayout, snap.commodores)
    assertEquals(2, buckets.size)
    assertEquals(listOf("c2"), buckets[0].items.map { it.id })
    assertEquals(listOf("c1", "c3"), buckets[1].items.map { it.id })
    assertTrue(buckets[1].collapsed)

    // Rollback contract: failed order or sidebar save restores exact previous state immediately.
    val initial = HomeSidebarMutationSnapshot(snap.commodores, snap.order, snap.sidebarLayout)
    val reordered = HomeSidebarLayoutLogic.reorderCommodoreInBucket(snap.commodores, snap.sidebarLayout, "c3", moveUp = true)!!
    var current = initial
    val orderFail = HomeSidebarApi.runOrderMutation(
      previous = initial,
      optimistic = initial.copy(commodores = reordered, order = reordered.map { it.id }),
      applyState = { current = it },
      postOrder = { throw IllegalStateException("http_500") },
    )
    assertTrue(orderFail is HomeSidebarMutationResult.Failure)
    assertEquals(initial, current)

    val movedLayout = HomeSidebarLayoutLogic.optimisticMoveToSection(snap.sidebarLayout, "c1", "s1")
    val sidebarFail = HomeSidebarApi.runSidebarMutation(
      previous = initial,
      optimistic = initial.copy(sidebarLayout = movedLayout),
      applyState = { current = it },
      postSidebar = { throw IllegalStateException("http_500") },
    )
    assertTrue(sidebarFail is HomeSidebarMutationResult.Failure)
    assertEquals(initial, current)
  }

  @Test
  fun deleteConfirmationNormalizesUnicodeNfcAndTrimsAndModelHelpersParseContracts() {
    val nfc = Normalizer.normalize("해솔 · 대화", Normalizer.Form.NFC)
    val nfd = Normalizer.normalize("해솔 · 대화", Normalizer.Form.NFD)
    assertTrue(ProfileConstants.matchesDeleteConfirmationAlias("  $nfd  ", nfc))
    assertFalse(ProfileConstants.matchesDeleteConfirmationAlias("해솔", nfc))

    assertEquals("Opus", ProfileConstants.prettyModelId("opus[1m]"))
    assertEquals("Fable", ProfileConstants.prettyModelId("fable[1m]"))
    assertEquals("Gemini 4 Neon", ProfileConstants.prettyModelId("antigravity--gemini-4-neon"))
    assertEquals(
      "high" to 59,
      ProfileConstants.lowestQualifyingEffort(
        scores = mapOf("low" to 45, "medium" to 52, "high" to 59, "xhigh" to 63),
        efforts = listOf("low", "medium", "high", "xhigh"),
        threshold = 57,
      ),
    )

    val ctx = ProfileJsonParser.parseContextUsage(
      JSONObject("""{"window":200000,"inputTokens":50000,"compactAt":160000}"""),
    )
    assertNotNull(ctx)
    assertEquals(25, ctx!!.percent)
    assertEquals(80, ctx.compactPercent)

    val crumbs = ProfileConstants.buildFolderBreadcrumbs("/Users/dev/project")
    assertEquals(listOf("/", "Users", "dev", "project"), crumbs.map { it.label })
    assertEquals("/Users/dev", crumbs[2].path)
  }

  @Test
  fun restoringASelectionDoesNotRestoreSearchOrExposeAnotherAccount() {
    val store = HomeNavigationStore()
    val state = store.scopeFor(scope)
    state.openCommodoreConversation("owner")
    state.openSearch()
    state.updateSearchQuery("transient query")
    val snapshot = store.snapshotEntries()
    assertFalse(snapshot.flatten().contains("transient query"))
    val restored = HomeNavigationStore().apply { restoreEntries(snapshot) }
    assertNull(restored.scopeFor(HomeScopeKey("console", "second")).selectedCommodoreId)
    assertNull(restored.scopeFor(HomeScopeKey("other", "first")).selectedCommodoreId)
    val active = restored.scopeFor(scope)
    assertFalse(active.isSearchOpen)
    assertEquals(HomeTab.CONVERSATION, active.activeTab)
    active.returnToHome()
    assertEquals("owner", active.selectedCommodoreId)
  }

  @Test
  fun emptyRosterOnlyClearsSelectionAfterSuccessfulLoad() {
    val state = HomeScopeState(scope)
    state.openCommodoreConversation("owner")
    state.reconcileCommodores(emptyList(), true, null)
    state.reconcileCommodores(emptyList(), false, "offline")
    assertEquals(HomeTab.CONVERSATION, state.activeTab)
    state.reconcileCommodores(emptyList(), false, null)
    assertNull(state.selectedCommodoreId)
    assertEquals(HomeTab.HOME, state.activeTab)
  }

  @Test
  fun textureBudgetUsesMeasuredPixelsAndDensityWithoutUpsamplingSmallViews() {
    assertEquals(64, MongleSharedRenderer.computeRenderResolution(96, 96, 320, 3f))
    assertEquals(88, MongleSharedRenderer.computeRenderResolution(132, 132, 320, 3f))
    assertEquals(44, MongleSharedRenderer.computeRenderResolution(44, 44, 320, 1f))
    assertEquals(72, MongleSharedRenderer.computeRenderResolution(132, 132, 72, 3f))
  }

  @Test
  fun recentActivityParsesLastAtPreservesRosterOrderSortsTiesAndCapsAtEight() {
    val rows = JSONArray()
      .put(JSONObject("""{"commodoreId":"no-last","label":"무시","last":null}"""))
      .put(JSONObject("""{"commodoreId":"zero-at","label":"영시각","last":{"text":"preview only","at":0}}"""))
      .put(JSONObject("""{"commodoreId":"tie-a","label":"동률A","last":{"text":"a","at":500}}"""))
      .put(JSONObject("""{"commodoreId":"tie-b","label":"동률B","last":{"text":"b","at":500}}"""))
      .put(JSONObject("""{"commodoreId":"newest","label":"최신","last":{"text":"n","at":900}}"""))
    for (i in 1..7) {
      rows.put(JSONObject("""{"commodoreId":"old-$i","label":"구$i","last":{"text":"o$i","at":${100 + i}}}"""))
    }
    val payload = JSONObject()
      .put("commodores", rows)
      .put("order", JSONArray(listOf("no-last", "zero-at", "tie-a", "tie-b", "newest")))
      .toString()

    val roster = FleetRemoteClient.parseCommodoreListResponse(payload)
    // Original roster order is preserved.
    assertEquals(listOf("no-last", "zero-at", "tie-a", "tie-b", "newest"), roster.take(5).map { it.id })
    assertNull(roster[0].lastAt)
    assertNull(roster[1].lastAt)
    assertEquals(500L, roster[2].lastAt)
    assertEquals(900L, roster[4].lastAt)

    // Preview-only item without lastAt is excluded; ties keep roster order; max 8 items.
    val withPreviewOnly = roster + CommodoreItem(
      id = "preview-only",
      name = "텍스트만",
      status = CommodoreStatus.IDLE,
      preview = "has text without lastAt",
      lastAt = null,
    )
    val recent = selectRecentActivityCommodores(withPreviewOnly)
    assertEquals(8, recent.size)
    assertEquals(
      listOf("newest", "tie-a", "tie-b", "old-7", "old-6", "old-5", "old-4", "old-3"),
      recent.map { it.id },
    )
  }
}

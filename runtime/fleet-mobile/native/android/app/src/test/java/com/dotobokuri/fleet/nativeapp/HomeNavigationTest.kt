package com.dotobokuri.fleet.nativeapp

import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.mongle.MongleSharedRenderer
import com.dotobokuri.fleet.nativeapp.ui.home.HomeNavigationStore
import com.dotobokuri.fleet.nativeapp.ui.home.HomeScopeKey
import com.dotobokuri.fleet.nativeapp.ui.home.HomeScopeState
import com.dotobokuri.fleet.nativeapp.ui.home.HomeTab
import com.dotobokuri.fleet.nativeapp.ui.home.resolveHomeSplitListWidthDp
import com.dotobokuri.fleet.nativeapp.ui.home.selectRecentActivityCommodores
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class HomeNavigationTest {
  private val scope = HomeScopeKey("console", "first")

  @Test
  fun splitDependsOnUsableWidthAndHeightNotTheModel() {
    assertNull(resolveHomeSplitListWidthDp(589.33f, 691.67f))
    assertEquals(240.dp, resolveHomeSplitListWidthDp(706.67f, 550.33f))
    assertNull(resolveHomeSplitListWidthDp(800.67f, 330f))
    assertEquals(240.dp, resolveHomeSplitListWidthDp(640f, 480f))
    assertEquals(380.dp, resolveHomeSplitListWidthDp(1400f, 900f))
    assertNull(resolveHomeSplitListWidthDp(Float.NaN, 600f))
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

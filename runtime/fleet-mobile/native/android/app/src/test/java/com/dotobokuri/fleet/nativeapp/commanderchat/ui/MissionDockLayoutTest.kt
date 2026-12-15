package com.dotobokuri.fleet.nativeapp.commanderchat.ui

import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderMissionVisualState
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveMissionItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * UI-layer dock layout, edge-node pan-into-view, dock height clamp, and back-order tests.
 * Mission state calculation (J2) is owned and tested by the data layer (`uiState.missionStates`).
 */
class MissionDockLayoutTest {

  private fun mission(
    id: String,
    done: Boolean = false,
    unplaced: Boolean = false,
    prerequisites: List<String> = emptyList(),
  ) = ObjectiveMissionItem(
    id = id,
    title = id,
    text = id,
    done = done,
    memberId = null,
    unplaced = unplaced,
    prerequisites = prerequisites,
    records = emptyList(),
    seen = 0,
  )

  @Test
  fun edgeNodePanIntoViewBringsClippedNodeInsideViewport() {
    val missions = listOf(
      mission("m1", done = true),
      mission("m2", prerequisites = listOf("m1")),
      mission("m3", prerequisites = listOf("m2")),
      mission("m4", prerequisites = listOf("m3")),
      mission("m5", unplaced = true),
    )
    val states = mapOf(
      "m1" to CommanderMissionVisualState.DONE,
      "m2" to CommanderMissionVisualState.RUNNING,
      "m3" to CommanderMissionVisualState.BLOCKED,
      "m4" to CommanderMissionVisualState.BLOCKED,
      "m5" to CommanderMissionVisualState.UNPLACED,
    )
    val viewW = 320f
    val viewH = 152f

    val initial = computeMissionDockLayout(missions, states, viewW = viewW, viewH = viewH)
    assertTrue("4-column chain + unplaced should overflow compact phone width", initial.isPannable)
    val m4Before = initial.nodes.getValue("m4")
    assertTrue("m4 should initially extend past right edge", m4Before.right > viewW - MissionDockBounds.EDGE_FOCUS_MARGIN_DP)

    val (panX, panY) = bringNodeIntoViewPan(initial, "m4", viewW = viewW, viewH = viewH)
    val panned = computeMissionDockLayout(missions, states, viewW = viewW, viewH = viewH, panX = panX, panY = panY)
    val m4After = panned.nodes.getValue("m4")
    assertTrue("m4 should fit inside right margin after pan-into-view", m4After.right <= viewW - MissionDockBounds.EDGE_FOCUS_MARGIN_DP + 0.5f)
    assertTrue("m4 left edge should remain visible", m4After.x >= 0f)
  }

  @Test
  fun dockHeightClampPreservesMinimumTimelineHeightUnderImeAndLandscape() {
    val underIme = MissionDockBounds.clampDockHeightDp(requestedDp = 300f, availableBodyAndDockDp = 280f)
    assertEquals(140f, underIme, 0.01f)

    val cramped = MissionDockBounds.clampDockHeightDp(requestedDp = 220f, availableBodyAndDockDp = 200f)
    assertEquals(MissionDockBounds.MIN_COMPACT_DOCK_HEIGHT_DP, cramped, 0.01f)
  }

  @Test
  fun backActionOrderClosesOverlayThenMemberLedgerThenExitsRoot() {
    assertEquals(
      CommanderBackAction.CLOSE_TOP_OVERLAY,
      resolveCommanderBackAction(hasTopOverlay = true, inMemberLedger = true),
    )
    assertEquals(
      CommanderBackAction.RETURN_TO_GROUP_ROOT,
      resolveCommanderBackAction(hasTopOverlay = false, inMemberLedger = true),
    )
    assertEquals(
      CommanderBackAction.EXIT_SCREEN,
      resolveCommanderBackAction(hasTopOverlay = false, inMemberLedger = false),
    )
  }
}

package com.dotobokuri.fleet.nativeapp.commanderchat.ui

import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderMissionVisualState
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveMissionItem
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Cycle-safe topological depth for placed missions (`missionDepths` equivalent).
 * Missing/deleted prerequisite IDs are ignored (treated as satisfied).
 */
fun computeMissionDepths(placed: List<ObjectiveMissionItem>): Map<String, Int> {
  if (placed.isEmpty()) return emptyMap()
  val byId = placed.associateBy { it.id }
  val memo = HashMap<String, Int>(placed.size)
  val visiting = HashSet<String>()

  fun depthOf(id: String): Int {
    memo[id]?.let { return it }
    if (!visiting.add(id)) return 0
    val mission = byId[id]
    var maxParent = -1
    if (mission != null) {
      for (prereqId in mission.prerequisites) {
        if (prereqId != id && byId.containsKey(prereqId)) {
          val d = depthOf(prereqId)
          if (d > maxParent) maxParent = d
        }
      }
    }
    visiting.remove(id)
    val depth = maxParent + 1
    memo[id] = depth
    return depth
  }

  for (mission in placed) {
    depthOf(mission.id)
  }
  return memo
}

data class MissionDockNodeBox(
  val x: Float,
  val y: Float,
  val w: Float,
  val h: Float,
  val scale: Float,
) {
  val right: Float get() = x + w * scale
  val bottom: Float get() = y + h * scale
}

data class MissionDockEdge(
  val id: String,
  val fromId: String,
  val toId: String,
  val state: CommanderMissionVisualState,
)

data class MissionDockPoint(
  val x: Float,
  val y: Float,
)

data class MissionDockCubic(
  val p0: MissionDockPoint,
  val p1: MissionDockPoint,
  val p2: MissionDockPoint,
  val p3: MissionDockPoint,
)

data class MissionDockLayout(
  val nodes: Map<String, MissionDockNodeBox>,
  val edges: List<MissionDockEdge>,
  val scale: Float,
  val contentW: Float,
  val contentH: Float,
  val offsetX: Float,
  val offsetY: Float,
  val isPannable: Boolean,
  val panX: Float,
  val panY: Float,
  val panMinX: Float,
  val panMaxX: Float,
  val panMinY: Float,
  val panMaxY: Float,
  val overflowX: Float,
  val overflowY: Float,
) {
  companion object {
    val EMPTY = MissionDockLayout(
      nodes = emptyMap(),
      edges = emptyList(),
      scale = 1f,
      contentW = 0f,
      contentH = 0f,
      offsetX = 0f,
      offsetY = 0f,
      isPannable = false,
      panX = 0f,
      panY = 0f,
      panMinX = 0f,
      panMaxX = 0f,
      panMinY = 0f,
      panMaxY = 0f,
      overflowX = 0f,
      overflowY = 0f,
    )
  }
}

/**
 * Reference dock height limits (`mission-dock.tsx` compact horizontal bounds).
 * Callers clamp against actual available height minus minimum chat height so IME,
 * landscape, and large font never occlude the timeline or composer.
 */
object MissionDockBounds {
  const val MIN_COMPACT_DOCK_HEIGHT_DP = 128f
  const val DEFAULT_DOCK_HEIGHT_DP = 196f
  const val MAX_COMPACT_DOCK_HEIGHT_DP = 360f
  const val MIN_COMPACT_CHAT_HEIGHT_DP = 140f
  const val MIN_READABLE_SCALE = 0.68f
  const val EDGE_FOCUS_MARGIN_DP = 16f

  fun clampDockHeightDp(requestedDp: Float, availableBodyAndDockDp: Float): Float {
    val maxForChat = (availableBodyAndDockDp - MIN_COMPACT_CHAT_HEIGHT_DP)
      .coerceAtLeast(MIN_COMPACT_DOCK_HEIGHT_DP)
    val upper = min(MAX_COMPACT_DOCK_HEIGHT_DP, maxForChat)
    return requestedDp.coerceIn(MIN_COMPACT_DOCK_HEIGHT_DP, upper)
  }
}

/**
 * Mobile horizontal DAG layout for the bottom mission dock.
 * Ported from `6272638ac:runtime/fleet-screen/features/objectives/client/graph-dock-layout.ts`.
 *
 * Consumes pre-computed [states] from `uiState.missionStates` (single source of truth in data layer).
 * - Placed missions flow left-to-right by topological depth.
 * - Unplaced (`mission.unplaced`) missions continue to the right of the last placed column.
 * - Each rank is ordered by average parent lane to minimize edge crossings.
 * - Scales between `0.68` and `1.0`; when overflowing, start-aligns X (leftmost mission visible first)
 *   and centers Y, providing clamped pan bounds.
 */
fun computeMissionDockLayout(
  missions: List<ObjectiveMissionItem>,
  states: Map<String, CommanderMissionVisualState>,
  viewW: Float,
  viewH: Float,
  panX: Float = 0f,
  panY: Float = 0f,
): MissionDockLayout {
  if (missions.isEmpty()) return MissionDockLayout.EMPTY

  val safeW = max(160f, viewW)
  val safeH = max(96f, viewH)
  val orderIndex = HashMap<String, Int>(missions.size)
  missions.forEachIndexed { index, mission -> orderIndex[mission.id] = index + 1 }

  val placed = ArrayList<ObjectiveMissionItem>(missions.size)
  val loose = ArrayList<ObjectiveMissionItem>()
  for (mission in missions) {
    if (mission.unplaced) loose.add(mission) else placed.add(mission)
  }

  val placedById = placed.associateBy { it.id }
  val prereqsById = HashMap<String, List<String>>(placed.size)
  for (mission in placed) {
    val valid = mission.prerequisites
      .distinct()
      .filter { it != mission.id && placedById.containsKey(it) }
    prereqsById[mission.id] = valid
  }

  val depths = computeMissionDepths(placed)
  val maxPlacedDepth = if (placed.isEmpty()) -1 else placed.maxOf { depths[it.id] ?: 0 }
  val rankOf = HashMap<String, Int>(missions.size)
  for (mission in placed) {
    rankOf[mission.id] = depths[mission.id] ?: 0
  }
  loose.forEachIndexed { idx, mission ->
    rankOf[mission.id] = maxPlacedDepth + 1 + idx
  }

  val maxRank = rankOf.values.maxOrNull() ?: 0
  val ranks = List(maxRank + 1) { ArrayList<ObjectiveMissionItem>() }
  for (mission in missions) {
    val r = rankOf[mission.id] ?: 0
    ranks[r].add(mission)
  }

  // Order each rank by average parent lane to reduce edge crossings.
  val laneOrder = HashMap<String, Int>(missions.size)
  for (rank in 0..maxRank) {
    ranks[rank].sortWith { a, b ->
      fun avgLane(m: ObjectiveMissionItem): Float {
        val parents = prereqsById[m.id].orEmpty()
        if (parents.isEmpty()) return (orderIndex[m.id] ?: 0).toFloat()
        var sum = 0f
        for (p in parents) sum += (laneOrder[p] ?: 0).toFloat()
        return sum / parents.size
      }
      val diff = avgLane(a) - avgLane(b)
      if (abs(diff) > 0.01f) diff.compareTo(0f) else (orderIndex[a.id] ?: 0) - (orderIndex[b.id] ?: 0)
    }
    ranks[rank].forEachIndexed { idx, m -> laneOrder[m.id] = idx }
  }

  val maxLanes = max(1, ranks.maxOf { it.size })
  val padX = 18f
  val padY = if (safeH < 150f) 10f else 18f
  val innerW = max(120f, safeW - padX * 2f)
  val innerH = max(64f, safeH - padY * 2f)

  val nodeW = min(186f, max(152f, ((innerW - maxRank * 44f) / (maxRank + 1)).roundToInt().toFloat()))
  val nodeH = if (maxLanes == 1) 56f else 50f
  val idealRankGap = if (maxRank > 0) ((innerW - (maxRank + 1) * nodeW) / (maxRank + 1.4f)).roundToInt().toFloat() else 44f
  val rankGap = idealRankGap.coerceIn(40f, 76f)
  val laneGap = if (maxLanes > 1) {
    ((innerH - maxLanes * nodeH) / (maxLanes + 1)).roundToInt().toFloat().coerceIn(10f, 26f)
  } else {
    0f
  }

  val rankHeights = ranks.map { group ->
    group.size * nodeH + max(0, group.size - 1) * laneGap
  }
  val contentW = (maxRank + 1) * nodeW + maxRank * rankGap
  val contentH = max(1f, rankHeights.maxOrNull() ?: 1f)

  val rawNodes = LinkedHashMap<String, MissionDockNodeBox>(missions.size)
  ranks.forEachIndexed { rank, group ->
    val colH = rankHeights[rank]
    val startY = (contentH - colH) / 2f
    val x = rank * (nodeW + rankGap)
    group.forEachIndexed { idx, mission ->
      val y = startY + idx * (nodeH + laneGap)
      rawNodes[mission.id] = MissionDockNodeBox(x = x, y = y, w = nodeW, h = nodeH, scale = 1f)
    }
  }

  val fitScale = min(1f, min(innerW / max(1f, contentW), innerH / max(1f, contentH)))
  val scale = max(MissionDockBounds.MIN_READABLE_SCALE, fitScale)
  val scaledW = contentW * scale
  val scaledH = contentH * scale
  val excessW = max(0f, scaledW - innerW)
  val excessH = max(0f, scaledH - innerH)
  val overflowX = excessW / 2f
  val overflowY = excessH / 2f
  val isPannable = overflowX > 2f || overflowY > 2f

  val startAlignX = overflowX > 2f
  val panMinX = if (overflowX > 2f) (if (startAlignX) -excessW else -overflowX) else 0f
  val panMaxX = if (overflowX > 2f) (if (startAlignX) 0f else overflowX) else 0f
  val panMinY = if (overflowY > 2f) -overflowY else 0f
  val panMaxY = if (overflowY > 2f) overflowY else 0f

  val clampedPanX = panX.coerceIn(panMinX, panMaxX)
  val clampedPanY = panY.coerceIn(panMinY, panMaxY)
  val baseOffsetX = if (startAlignX) padX else (safeW - scaledW) / 2f
  val baseOffsetY = (safeH - scaledH) / 2f
  val offsetX = baseOffsetX + clampedPanX
  val offsetY = baseOffsetY + clampedPanY

  val nodes = LinkedHashMap<String, MissionDockNodeBox>(rawNodes.size)
  for ((id, box) in rawNodes) {
    nodes[id] = MissionDockNodeBox(
      x = offsetX + box.x * scale,
      y = offsetY + box.y * scale,
      w = box.w,
      h = box.h,
      scale = scale,
    )
  }

  val edges = ArrayList<MissionDockEdge>()
  for (mission in placed) {
    val targetState = states[mission.id] ?: CommanderMissionVisualState.BLOCKED
    val prereqs = prereqsById[mission.id].orEmpty()
    for (prereqId in prereqs) {
      val sourceState = states[prereqId] ?: CommanderMissionVisualState.BLOCKED
      val edgeState = when {
        sourceState == CommanderMissionVisualState.DONE && targetState == CommanderMissionVisualState.DONE -> CommanderMissionVisualState.DONE
        targetState == CommanderMissionVisualState.ERROR -> CommanderMissionVisualState.ERROR
        targetState == CommanderMissionVisualState.RUNNING -> CommanderMissionVisualState.RUNNING
        targetState == CommanderMissionVisualState.AWAITING -> CommanderMissionVisualState.AWAITING
        sourceState == CommanderMissionVisualState.DONE && targetState == CommanderMissionVisualState.READY -> CommanderMissionVisualState.READY
        else -> CommanderMissionVisualState.BLOCKED
      }
      edges.add(
        MissionDockEdge(
          id = "$prereqId->${mission.id}",
          fromId = prereqId,
          toId = mission.id,
          state = edgeState,
        ),
      )
    }
  }

  return MissionDockLayout(
    nodes = nodes,
    edges = edges,
    scale = scale,
    contentW = contentW,
    contentH = contentH,
    offsetX = offsetX,
    offsetY = offsetY,
    isPannable = isPannable,
    panX = clampedPanX,
    panY = clampedPanY,
    panMinX = panMinX,
    panMaxX = panMaxX,
    panMinY = panMinY,
    panMaxY = panMaxY,
    overflowX = overflowX,
    overflowY = overflowY,
  )
}

/**
 * Computes the pan position needed to pull a partially clipped edge node completely inside the dock viewport.
 * Mirrors `mission-dock-graph.tsx:587–610`.
 */
fun bringNodeIntoViewPan(
  layout: MissionDockLayout,
  missionId: String,
  viewW: Float,
  viewH: Float,
  margin: Float = MissionDockBounds.EDGE_FOCUS_MARGIN_DP,
): Pair<Float, Float> {
  if (!layout.isPannable) return layout.panX to layout.panY
  val box = layout.nodes[missionId] ?: return layout.panX to layout.panY

  var deltaX = 0f
  var deltaY = 0f
  if (layout.overflowX > 2f) {
    if (box.x < margin) deltaX = margin - box.x
    else if (box.right > viewW - margin) deltaX = (viewW - margin) - box.right
  }
  if (layout.overflowY > 2f) {
    if (box.y < margin) deltaY = margin - box.y
    else if (box.bottom > viewH - margin) deltaY = (viewH - margin) - box.bottom
  }
  val nextX = if (layout.overflowX > 2f) (layout.panX + deltaX).coerceIn(layout.panMinX, layout.panMaxX) else 0f
  val nextY = if (layout.overflowY > 2f) (layout.panY + deltaY).coerceIn(layout.panMinY, layout.panMaxY) else 0f
  return nextX to nextY
}

/**
 * Horizontal cubic bezier points connecting [fromBox] right port to [toBox] left port.
 */
fun missionDockBezierPoints(
  fromBox: MissionDockNodeBox,
  toBox: MissionDockNodeBox,
): MissionDockCubic {
  val p0 = MissionDockPoint(fromBox.right, fromBox.y + (fromBox.h * fromBox.scale) / 2f)
  val p3 = MissionDockPoint(toBox.x, toBox.y + (toBox.h * toBox.scale) / 2f)
  val dx = max(24f, abs(p3.x - p0.x) * 0.45f)
  return MissionDockCubic(
    p0 = p0,
    p1 = MissionDockPoint(p0.x + dx, p0.y),
    p2 = MissionDockPoint(p3.x - dx, p3.y),
    p3 = p3,
  )
}

/**
 * Deterministic close/back navigation order:
 * topmost overlay (relay / recipient picker / sheet) -> member ledger -> root exit.
 */
enum class CommanderBackAction {
  CLOSE_TOP_OVERLAY,
  RETURN_TO_GROUP_ROOT,
  EXIT_SCREEN,
}

fun resolveCommanderBackAction(
  hasTopOverlay: Boolean,
  inMemberLedger: Boolean,
): CommanderBackAction = when {
  hasTopOverlay -> CommanderBackAction.CLOSE_TOP_OVERLAY
  inMemberLedger -> CommanderBackAction.RETURN_TO_GROUP_ROOT
  else -> CommanderBackAction.EXIT_SCREEN
}

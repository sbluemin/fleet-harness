package com.dotobokuri.fleet.nativeapp.commanderchat.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderChatScopeKey
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderMissionVisualState
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveMissionItem
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import kotlinx.coroutines.delay
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.roundToInt

/**
 * Process-scoped UI position memory for the mission dock, keyed by [CommanderChatScopeKey].
 * Preserves expanded state, height, pan coordinates, and focused mission ID across
 * rotation/split/fold Activity recreations and detail round-trips without writing to `Bundle`.
 */
private data class MissionDockSavedPosition(
  val expanded: Boolean = true,
  val requestedHeightDp: Float = MissionDockBounds.DEFAULT_DOCK_HEIGHT_DP,
  val panX: Float = 0f,
  val panY: Float = 0f,
  val focusedMissionId: String? = null,
)

private object MissionDockPositionMemory {
  private val byScope = ConcurrentHashMap<CommanderChatScopeKey, MissionDockSavedPosition>()

  fun load(scope: CommanderChatScopeKey): MissionDockSavedPosition =
    byScope[scope] ?: MissionDockSavedPosition()

  fun save(scope: CommanderChatScopeKey, position: MissionDockSavedPosition) {
    byScope[scope] = position
  }
}

private const val DOCK_ENTER_MOVE_MS = 320
private const val DOCK_EXIT_MS = 200
private val DockEaseOutQuart = Easing { t ->
  val inv = 1f - t.coerceIn(0f, 1f)
  1f - inv * inv * inv * inv
}

private data class ExitingDockMission(
  val mission: ObjectiveMissionItem,
  val index: Int,
  val state: CommanderMissionVisualState,
  val box: MissionDockNodeBox,
)

/**
 * Collapsible and resizable bottom mission graph dock above the composer.
 * Mobile always docks horizontally at the bottom (no vertical/horizontal toggle).
 * Consumes pre-computed [missionStates] directly from `uiState.missionStates`.
 */
@Composable
internal fun MissionDockView(
  scopeKey: CommanderChatScopeKey,
  objective: ObjectiveItem,
  missionStates: Map<String, CommanderMissionVisualState>,
  availableBodyAndDockDp: Float,
  strings: CommanderChatStrings,
  reducedMotion: Boolean,
  onMissionClick: (missionId: String) -> Unit,
  modifier: Modifier = Modifier,
  returnedMissionId: String? = null,
  onConsumedReturnedMission: (() -> Unit)? = null,
) {
  if (objective.missions.isEmpty()) return

  val isDark = LocalFleetDarkTheme.current
  val density = LocalDensity.current

  val initialPos = remember(scopeKey) { MissionDockPositionMemory.load(scopeKey) }
  var expanded by remember(scopeKey) { mutableStateOf(initialPos.expanded) }
  var requestedHeightDp by remember(scopeKey) { mutableFloatStateOf(initialPos.requestedHeightDp) }
  // The drag handle and header consume 18dp and 48dp outside the graph canvas.
  // Temporarily fold the graph instead of clipping the last row or hiding the chat under the IME.
  val roomForGraph = availableBodyAndDockDp >= 18f + 48f + 84f + MissionDockBounds.MIN_COMPACT_CHAT_HEIGHT_DP
  val focusManager = androidx.compose.ui.platform.LocalFocusManager.current
  val showGraph = expanded && roomForGraph
  val toggleGraph: () -> Unit = {
    if (!roomForGraph) focusManager.clearFocus()
    expanded = !showGraph
  }
  val clampedHeightDp = MissionDockBounds.clampDockHeightDp(requestedHeightDp, availableBodyAndDockDp - 22f)

  var panX by remember(scopeKey) { mutableFloatStateOf(initialPos.panX) }
  var panY by remember(scopeKey) { mutableFloatStateOf(initialPos.panY) }
  var focusedMissionId by remember(scopeKey) { mutableStateOf(initialPos.focusedMissionId) }
  var exitingMissions by remember(scopeKey) { mutableStateOf<List<ExitingDockMission>>(emptyList()) }
  var prevMissions by remember(scopeKey) { mutableStateOf<List<ObjectiveMissionItem>>(emptyList()) }
  var prevBoxes by remember(scopeKey) { mutableStateOf<Map<String, MissionDockNodeBox>>(emptyMap()) }
  var prevStates by remember(scopeKey) { mutableStateOf<Map<String, CommanderMissionVisualState>>(emptyMap()) }

  val focusRequesters = remember(scopeKey) { HashMap<String, FocusRequester>() }

  LaunchedEffect(scopeKey, expanded, requestedHeightDp, panX, panY, focusedMissionId) {
    MissionDockPositionMemory.save(
      scopeKey,
      MissionDockSavedPosition(
        expanded = expanded,
        requestedHeightDp = requestedHeightDp,
        panX = panX,
        panY = panY,
        focusedMissionId = focusedMissionId,
      ),
    )
  }

  // Clear stale focus if the focused mission was removed from the board (never substitute by title).
  LaunchedEffect(objective.missions) {
    val activeIds = objective.missions.mapTo(HashSet()) { it.id }
    if (focusedMissionId != null && focusedMissionId !in activeIds) {
      focusedMissionId = null
    }
    focusRequesters.keys.retainAll(activeIds)
  }

  val dockBg = if (isDark) Color(0xFF141417) else Color(0xFFFFFFFF)
  val dockBorder = if (isDark) Color(0xFF27272A) else Color(0xFFE4E4E7)
  val dotColor = if (isDark) Color(0xFF27272A) else Color(0xFFE4E4E7)

  Column(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 12.dp)
      .semantics { contentDescription = strings.dockRegionAria },
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    // Drag handle to resize dock height (clamped against available body+dock height).
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .height(18.dp)
        .semantics { contentDescription = strings.dockResizeAria }
        .pointerInput(objective.id, availableBodyAndDockDp, showGraph) {
          if (!showGraph) return@pointerInput
          detectDragGestures { change, dragAmount ->
            change.consume()
            val deltaDp = -dragAmount.y / density.density
            requestedHeightDp = MissionDockBounds.clampDockHeightDp(
              requestedDp = requestedHeightDp + deltaDp,
              availableBodyAndDockDp = availableBodyAndDockDp,
            )
          }
        },
      contentAlignment = Alignment.Center,
    ) {
      Box(
        modifier = Modifier
          .width(36.dp)
          .height(4.dp)
          .clip(CircleShape)
          .background(MaterialTheme.colorScheme.outlineVariant),
      )
    }

    Surface(
      modifier = Modifier.fillMaxWidth(),
      shape = RoundedCornerShape(16.dp),
      color = dockBg,
      border = BorderStroke(1.dp, dockBorder),
      tonalElevation = 0.dp,
    ) {
      Column(modifier = Modifier.fillMaxWidth()) {
        // Dock header: status dot + "임무 그래프 1/2 완료" + collapse/expand toggle.
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = toggleGraph)
            .padding(start = 14.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          val activeDotColor = when {
            missionStates.values.any { it == CommanderMissionVisualState.ERROR } ->
              MaterialTheme.colorScheme.error
            missionStates.values.any {
              it == CommanderMissionVisualState.RUNNING || it == CommanderMissionVisualState.AWAITING
            } -> Color(0xFF6B5CE7)
            else -> MaterialTheme.colorScheme.onSurfaceVariant
          }
          Box(
            modifier = Modifier
              .size(8.dp)
              .clip(CircleShape)
              .background(activeDotColor),
          )
          Spacer(Modifier.width(8.dp))
          Text(
            text = strings.missionGraphTitle,
            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onSurface,
          )
          Spacer(Modifier.width(8.dp))
          Text(
            text = strings.missionProgress(objective.missionsDoneCount, objective.missionsTotalCount),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Spacer(Modifier.weight(1f))
          IconButton(
            onClick = toggleGraph,
            modifier = Modifier
              .defaultMinSize(minWidth = 36.dp, minHeight = 36.dp)
              .size(36.dp),
          ) {
            Icon(
              imageVector = if (showGraph) Icons.Outlined.ExpandMore else Icons.Outlined.ExpandLess,
              contentDescription = if (showGraph) strings.dockCollapseAria else strings.dockExpandAria,
              tint = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.size(18.dp),
            )
          }
        }

        AnimatedVisibility(
          visible = showGraph,
          enter = if (reducedMotion) fadeIn(tween(0)) else fadeIn(tween(180)) + expandVertically(tween(220)),
          exit = if (reducedMotion) fadeOut(tween(0)) else fadeOut(tween(140)) + shrinkVertically(tween(180)),
        ) {
          BoxWithConstraints(
            modifier = Modifier
              .fillMaxWidth()
              .height((clampedHeightDp - 44f).coerceAtLeast(84f).dp)
              .clipToBounds(),
          ) {
            val viewW = maxWidth.value
            val viewH = maxHeight.value
            val layout = remember(objective.missions, missionStates, viewW, viewH, panX, panY) {
              computeMissionDockLayout(
                missions = objective.missions,
                states = missionStates,
                viewW = viewW,
                viewH = viewH,
                panX = panX,
                panY = panY,
              )
            }

            // Reset pan when graph becomes non-pannable.
            LaunchedEffect(layout.isPannable) {
              if (!layout.isPannable && (panX != 0f || panY != 0f)) {
                panX = 0f
                panY = 0f
              }
            }

            // Track removed missions for brief exit animation when motion is allowed.
            LaunchedEffect(objective.missions, reducedMotion) {
              val activeIds = objective.missions.mapTo(HashSet()) { it.id }
              val removed = if (reducedMotion || prevMissions.isEmpty()) {
                emptyList()
              } else {
                prevMissions.mapIndexedNotNull { idx, m ->
                  if (m.id in activeIds) null
                  else prevBoxes[m.id]?.let { box ->
                    ExitingDockMission(
                      mission = m,
                      index = idx + 1,
                      state = prevStates[m.id] ?: CommanderMissionVisualState.BLOCKED,
                      box = box,
                    )
                  }
                }
              }
              prevMissions = objective.missions
              prevBoxes = layout.nodes
              prevStates = missionStates
              if (removed.isNotEmpty()) {
                exitingMissions = removed
                delay(DOCK_EXIT_MS.toLong())
                exitingMissions = emptyList()
              } else {
                exitingMissions = emptyList()
              }
            }

            // Return from mission detail -> pan node into view & restore focus (only if mission still exists).
            LaunchedEffect(returnedMissionId, objective.missions, viewW, viewH) {
              val targetId = returnedMissionId ?: return@LaunchedEffect
              val exists = objective.missions.any { it.id == targetId }
              if (exists) {
                focusedMissionId = targetId
                val (nextX, nextY) = bringNodeIntoViewPan(layout, targetId, viewW, viewH)
                panX = nextX
                panY = nextY
                runCatching { focusRequesters[targetId]?.requestFocus() }
              } else {
                focusedMissionId = null
              }
              onConsumedReturnedMission?.invoke()
            }

            var isPanning by remember(objective.id) { mutableStateOf(false) }

            // Pan surface: drag pans only when overflowing; node clicks remain separate.
            Box(
              modifier = Modifier
                .fillMaxSize()
                .pointerInput(
                  objective.id,
                  layout.isPannable,
                  layout.panMinX,
                  layout.panMaxX,
                  layout.panMinY,
                  layout.panMaxY,
                ) {
                  if (!layout.isPannable) return@pointerInput
                  detectDragGestures(
                    onDragStart = { isPanning = true },
                    onDragEnd = { isPanning = false },
                    onDragCancel = { isPanning = false },
                  ) { change, dragAmount ->
                    change.consume()
                    panX = (panX + dragAmount.x / density.density)
                      .coerceIn(layout.panMinX, layout.panMaxX)
                    panY = (panY + dragAmount.y / density.density)
                      .coerceIn(layout.panMinY, layout.panMaxY)
                  }
                },
            ) {
              // Dot grid + cubic bezier dependency edges.
              Canvas(modifier = Modifier.fillMaxSize()) {
                val spacingPx = 16.dp.toPx()
                val dotRadius = 1.2.dp.toPx()
                var gx = spacingPx / 2f
                while (gx < size.width) {
                  var gy = spacingPx / 2f
                  while (gy < size.height) {
                    drawCircle(color = dotColor, radius = dotRadius, center = Offset(gx, gy))
                    gy += spacingPx
                  }
                  gx += spacingPx
                }

                for (edge in layout.edges) {
                  val fromBox = layout.nodes[edge.fromId] ?: continue
                  val toBox = layout.nodes[edge.toId] ?: continue
                  val cubic = missionDockBezierPoints(fromBox, toBox)
                  val path = Path().apply {
                    moveTo(cubic.p0.x.dp.toPx(), cubic.p0.y.dp.toPx())
                    cubicTo(
                      cubic.p1.x.dp.toPx(),
                      cubic.p1.y.dp.toPx(),
                      cubic.p2.x.dp.toPx(),
                      cubic.p2.y.dp.toPx(),
                      cubic.p3.x.dp.toPx(),
                      cubic.p3.y.dp.toPx(),
                    )
                  }
                  val strokeColor = missionEdgeColor(edge.state, isDark)
                  drawPath(
                    path = path,
                    color = strokeColor,
                    style = Stroke(width = 1.8.dp.toPx(), cap = StrokeCap.Round),
                  )
                }
              }

              // Exiting nodes (non-interactive, hidden from accessibility).
              for (exiting in exitingMissions) {
                key("exit:${exiting.mission.id}") {
                  val ownerName = objective.memberRole(exiting.mission.memberId) ?: strings.commanderRole
                  ExitingMissionNodeCard(
                    exiting = exiting,
                    ownerName = ownerName,
                    stateLabel = strings.missionStateLabel(exiting.state),
                    isDark = isDark,
                  )
                }
              }

              // Active mission nodes keyed by stable mission.id.
              val hasInSet = remember(layout.edges) { layout.edges.mapTo(HashSet()) { it.toId } }
              val hasOutSet = remember(layout.edges) { layout.edges.mapTo(HashSet()) { it.fromId } }

              objective.missions.forEachIndexed { idx, mission ->
                val box = layout.nodes[mission.id] ?: return@forEachIndexed
                val state = missionStates[mission.id] ?: CommanderMissionVisualState.BLOCKED
                val ownerName = objective.memberRole(mission.memberId) ?: strings.commanderRole
                val requester = focusRequesters.getOrPut(mission.id) { FocusRequester() }
                key(mission.id) {
                  AnimatedMissionNodeCard(
                    mission = mission,
                    index = idx + 1,
                    ownerName = ownerName,
                    state = state,
                    stateLabel = strings.missionStateLabel(state),
                    box = box,
                    hasInPort = mission.id in hasInSet,
                    hasOutPort = mission.id in hasOutSet,
                    isFocused = focusedMissionId == mission.id,
                    isDark = isDark,
                    instantMove = reducedMotion || isPanning,
                    focusRequester = requester,
                    nodeAria = strings.missionNodeAria(
                      idx + 1,
                      mission.displayTitle,
                      ownerName,
                      strings.missionStateLabel(state),
                    ),
                    onClick = {
                      focusedMissionId = mission.id
                      val (nextX, nextY) = bringNodeIntoViewPan(layout, mission.id, viewW, viewH)
                      panX = nextX
                      panY = nextY
                      onMissionClick(mission.id)
                    },
                  )
                }
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun AnimatedMissionNodeCard(
  mission: ObjectiveMissionItem,
  index: Int,
  ownerName: String,
  state: CommanderMissionVisualState,
  stateLabel: String,
  box: MissionDockNodeBox,
  hasInPort: Boolean,
  hasOutPort: Boolean,
  isFocused: Boolean,
  isDark: Boolean,
  instantMove: Boolean,
  focusRequester: FocusRequester,
  nodeAria: String,
  onClick: () -> Unit,
) {
  val animX = remember { Animatable(box.x) }
  val animY = remember { Animatable(box.y) }
  LaunchedEffect(box.x, instantMove) {
    if (instantMove) animX.snapTo(box.x)
    else animX.animateTo(box.x, tween(DOCK_ENTER_MOVE_MS, easing = DockEaseOutQuart))
  }
  LaunchedEffect(box.y, instantMove) {
    if (instantMove) animY.snapTo(box.y)
    else animY.animateTo(box.y, tween(DOCK_ENTER_MOVE_MS, easing = DockEaseOutQuart))
  }

  val palette = missionNodePalette(state, isDark)
  val scaledW = (box.w * box.scale).dp
  val scaledH = (box.h * box.scale).dp
  val density = LocalDensity.current

  Box(
    modifier = Modifier
      .offset {
        IntOffset(
          x = with(density) { animX.value.dp.roundToPx() },
          y = with(density) { animY.value.dp.roundToPx() },
        )
      }
      .size(width = scaledW, height = scaledH),
  ) {
    Surface(
      modifier = Modifier
        .fillMaxSize()
        .focusRequester(focusRequester)
        .focusable()
        .semantics(mergeDescendants = true) { contentDescription = nodeAria }
        .clickable(role = Role.Button, onClick = onClick),
      shape = RoundedCornerShape(12.dp),
      color = palette.fill,
      border = BorderStroke(
        width = if (isFocused) 2.dp else 1.dp,
        color = if (isFocused) MaterialTheme.colorScheme.primary else palette.border,
      ),
    ) {
      Column(
        modifier = Modifier
          .fillMaxSize()
          .padding(horizontal = 9.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.SpaceBetween,
      ) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Box(
            modifier = Modifier
              .size(16.dp)
              .clip(CircleShape)
              .background(palette.badgeFill),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = index.toString(),
              style = MaterialTheme.typography.labelSmall.copy(
                fontSize = 10.sp,
                fontWeight = FontWeight.SemiBold,
              ),
              color = palette.badgeInk,
            )
          }
          Spacer(Modifier.width(5.dp))
          Text(
            text = mission.displayTitle,
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
            color = palette.titleInk,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          Spacer(Modifier.width(4.dp))
          Text(
            text = stateLabel,
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp),
            color = palette.stateInk,
            maxLines = 1,
          )
        }

        val subtitle = mission.latestSummaryLine?.let { "$ownerName · $it" } ?: ownerName
        Text(
          text = subtitle,
          style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }

    if (hasInPort) {
      Box(
        modifier = Modifier
          .align(Alignment.CenterStart)
          .offset(x = (-3).dp)
          .size(6.dp)
          .clip(CircleShape)
          .background(palette.portColor),
      )
    }
    if (hasOutPort) {
      Box(
        modifier = Modifier
          .align(Alignment.CenterEnd)
          .offset(x = 3.dp)
          .size(6.dp)
          .clip(CircleShape)
          .background(palette.portColor),
      )
    }
  }
}

@Composable
private fun ExitingMissionNodeCard(
  exiting: ExitingDockMission,
  ownerName: String,
  stateLabel: String,
  isDark: Boolean,
) {
  val progress = remember { Animatable(1f) }
  LaunchedEffect(exiting.mission.id) {
    progress.animateTo(0f, tween(DOCK_EXIT_MS))
  }
  val palette = missionNodePalette(exiting.state, isDark)
  val density = LocalDensity.current
  val scaledW = (exiting.box.w * exiting.box.scale).dp
  val scaledH = (exiting.box.h * exiting.box.scale).dp

  Box(
    modifier = Modifier
      .offset {
        IntOffset(
          x = with(density) { exiting.box.x.dp.roundToPx() },
          y = with(density) { exiting.box.y.dp.roundToPx() },
        )
      }
      .size(width = scaledW, height = scaledH)
      .graphicsLayer {
        alpha = progress.value
        val s = 0.88f + 0.12f * progress.value
        scaleX = s
        scaleY = s
      }
      .clearAndSetSemantics {},
  ) {
    Surface(
      modifier = Modifier.fillMaxSize(),
      shape = RoundedCornerShape(12.dp),
      color = palette.fill,
      border = BorderStroke(1.dp, palette.border),
    ) {
      Column(
        modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.SpaceBetween,
      ) {
        Text(
          text = "${exiting.index}. ${exiting.mission.displayTitle}",
          style = MaterialTheme.typography.labelMedium,
          color = palette.titleInk,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        Text(
          text = "$ownerName · $stateLabel",
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  }
}

private data class MissionNodePalette(
  val fill: Color,
  val border: Color,
  val badgeFill: Color,
  val badgeInk: Color,
  val titleInk: Color,
  val stateInk: Color,
  val portColor: Color,
)

private fun missionNodePalette(
  state: CommanderMissionVisualState,
  isDark: Boolean,
): MissionNodePalette = when (state) {
  CommanderMissionVisualState.DONE -> MissionNodePalette(
    fill = if (isDark) Color(0xFF1A1A22) else Color(0xFFFAFAFD),
    border = if (isDark) Color(0xFF3A3A48) else Color(0xFFD9D8E6),
    badgeFill = if (isDark) Color(0xFF33304A) else Color(0xFFECEAF8),
    badgeInk = if (isDark) Color(0xFFC4BFEF) else Color(0xFF5D54A4),
    titleInk = if (isDark) Color(0xFFD4D4D8) else Color(0xFF3F3F46),
    stateInk = if (isDark) Color(0xFFA1A1AA) else Color(0xFF71717A),
    portColor = if (isDark) Color(0xFF8A82C8) else Color(0xFF9C94D6),
  )
  CommanderMissionVisualState.RUNNING -> MissionNodePalette(
    fill = if (isDark) Color(0xFF1D1B30) else Color(0xFFF6F5FF),
    border = if (isDark) Color(0xFF7B6FF0) else Color(0xFF7C70E6),
    badgeFill = if (isDark) Color(0xFF473E99) else Color(0xFFE4E0FF),
    badgeInk = if (isDark) Color(0xFFFFFFFF) else Color(0xFF4C3FD1),
    titleInk = if (isDark) Color(0xFFF4F4F5) else Color(0xFF18181B),
    stateInk = if (isDark) Color(0xFFB3AAFF) else Color(0xFF5647D6),
    portColor = if (isDark) Color(0xFF8F84F5) else Color(0xFF6B5CE7),
  )
  CommanderMissionVisualState.AWAITING -> MissionNodePalette(
    fill = if (isDark) Color(0xFF262014) else Color(0xFFFFFBF0),
    border = if (isDark) Color(0xFFD99B26) else Color(0xFFD99B26),
    badgeFill = if (isDark) Color(0xFF523D12) else Color(0xFFFEF0C7),
    badgeInk = if (isDark) Color(0xFFFDE68A) else Color(0xFF92400E),
    titleInk = if (isDark) Color(0xFFF4F4F5) else Color(0xFF18181B),
    stateInk = if (isDark) Color(0xFFFBBF24) else Color(0xFFB45309),
    portColor = if (isDark) Color(0xFFF59E0B) else Color(0xFFD97706),
  )
  CommanderMissionVisualState.READY -> MissionNodePalette(
    fill = if (isDark) Color(0xFF142224) else Color(0xFFF7FCFC),
    border = if (isDark) Color(0xFF2B6F76) else Color(0xFF8CC4C9),
    badgeFill = if (isDark) Color(0xFF1D3F44) else Color(0xFFE0F2F4),
    badgeInk = if (isDark) Color(0xFF9AE6EC) else Color(0xFF1E646B),
    titleInk = if (isDark) Color(0xFFF4F4F5) else Color(0xFF18181B),
    stateInk = if (isDark) Color(0xFF7CD4DC) else Color(0xFF237078),
    portColor = if (isDark) Color(0xFF3E9AA3) else Color(0xFF2F848D),
  )
  CommanderMissionVisualState.ERROR -> MissionNodePalette(
    fill = if (isDark) Color(0xFF2B1515) else Color(0xFFFEF2F2),
    border = if (isDark) Color(0xFFE66767) else Color(0xFFDC2626),
    badgeFill = if (isDark) Color(0xFF5C1E1E) else Color(0xFFFEE2E2),
    badgeInk = if (isDark) Color(0xFFFECACA) else Color(0xFF991B1B),
    titleInk = if (isDark) Color(0xFFFEE2E2) else Color(0xFF7F1D1D),
    stateInk = if (isDark) Color(0xFFF87171) else Color(0xFFB91C1C),
    portColor = if (isDark) Color(0xFFE66767) else Color(0xFFDC2626),
  )
  CommanderMissionVisualState.UNPLACED,
  CommanderMissionVisualState.BLOCKED,
  -> MissionNodePalette(
    fill = if (isDark) Color(0xFF18181B) else Color(0xFFF9F9FB),
    border = if (isDark) Color(0xFF2E2E34) else Color(0xFFE0E0E6),
    badgeFill = if (isDark) Color(0xFF27272A) else Color(0xFFECECF0),
    badgeInk = if (isDark) Color(0xFFA1A1AA) else Color(0xFF52525B),
    titleInk = if (isDark) Color(0xFFA1A1AA) else Color(0xFF52525B),
    stateInk = if (isDark) Color(0xFF71717A) else Color(0xFF71717A),
    portColor = if (isDark) Color(0xFF52525B) else Color(0xFFB4B4BE),
  )
}

private fun missionEdgeColor(
  state: CommanderMissionVisualState,
  isDark: Boolean,
): Color = when (state) {
  CommanderMissionVisualState.DONE -> if (isDark) Color(0xFF8A82C8) else Color(0xFFB3ABE3)
  CommanderMissionVisualState.RUNNING -> if (isDark) Color(0xFF8F84F5) else Color(0xFF6B5CE7)
  CommanderMissionVisualState.AWAITING -> if (isDark) Color(0xFFF59E0B) else Color(0xFFD97706)
  CommanderMissionVisualState.READY -> if (isDark) Color(0xFF3E9AA3) else Color(0xFF4CA0A8)
  CommanderMissionVisualState.ERROR -> if (isDark) Color(0xFFE66767) else Color(0xFFDC2626)
  CommanderMissionVisualState.UNPLACED,
  CommanderMissionVisualState.BLOCKED,
  -> if (isDark) Color(0xFF3F3F46) else Color(0xFFD4D4D8)
}

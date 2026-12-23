package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.objectives.drawSwarmGlyph
import com.dotobokuri.fleet.nativeapp.objectives.isSwarmExecutionMode
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/*
 * The phone renderer of 6272638ac (`orbit/map-orbit-renderer.ts`) on a Compose Canvas: radial sectors per
 * branch, pinch to zoom, drag to move, double tap to fit, tap to pick. It draws only when the view, the
 * selection, the filter or the data change — there is no frame loop. The one animation is the 320 ms
 * focus move after choosing a row in the panel, skipped under reduced motion.
 *
 * The old renderer measured in CSS px; here those numbers are dp, multiplied by the density when drawn.
 */

/** Map palette for one polarity — the mobile `--m-map-*`, `--m-awaiting` (fresh), `--m-running` (stale) tokens. */
internal class CommodoreMapPalette(
  val dark: Boolean,
  val core: Color,
  val description: Color,
  val objective: Color,
  val link: Color,
  val person: Color,
  val theater: Color,
  val lessons: Color,
  val crew: Color,
  val customBranch: Color,
  val ink: Color,
  val inkDim: Color,
  val hair: Color,
  val stageCore: Color,
  val stageEdge: Color,
  val grid: Color,
  val fresh: Color,
  val stale: Color,
) {
  fun branch(key: MapBranchKey): Color = when (key) {
    MapBranchKey.DESCRIPTION -> description
    MapBranchKey.PERSON -> person
    MapBranchKey.THEATER -> theater
    MapBranchKey.LESSONS -> lessons
    MapBranchKey.CREW -> crew
    else -> customBranch
  }

  fun node(node: MapNode): Color = when (node.kind) {
    MapNodeKind.CORE -> core
    MapNodeKind.DESCRIPTION -> description
    MapNodeKind.OBJECTIVE -> objective
    else -> node.branch?.let(::branch) ?: inkDim
  }

  fun edge(graph: MapGraph, edge: MapEdge): Color = when (edge.kind) {
    MapEdgeKind.LINK -> link
    MapEdgeKind.OBJECTIVE -> inkDim
    MapEdgeKind.TREE -> graph.byId[edge.to]?.let(::node) ?: inkDim
  }
}

/**
 * Colours resolved from the 6272638ac mobile theme (oklch converted to sRGB). The core and description take
 * the commodore's avatar tone when there is one: `--mongle-<tone>` in dark, `--m-id-<tone>` in light.
 */
internal fun commodoreMapPalette(dark: Boolean, tone: String?): CommodoreMapPalette {
  val toneColor = if (dark) {
    when (tone) {
      "crimson" -> Color(0xFFE9A29C)
      "amber" -> Color(0xFFEDC291)
      "moss" -> Color(0xFFABD1A3)
      "teal" -> Color(0xFF8ED3CE)
      "cerulean" -> Color(0xFF8EC6E7)
      "indigo" -> Color(0xFFACB3E8)
      "plum" -> Color(0xFFD2AFDD)
      "rose" -> Color(0xFFE7AEC8)
      else -> null
    }
  } else {
    when (tone) {
      "crimson" -> Color(0xFF924C47)
      "amber" -> Color(0xFF85581B)
      "moss" -> Color(0xFF44703B)
      "teal" -> Color(0xFF00746F)
      "cerulean" -> Color(0xFF1C6B91)
      "indigo" -> Color(0xFF575D99)
      "plum" -> Color(0xFF7A5186)
      "rose" -> Color(0xFF8B4B6B)
      else -> null
    }
  }
  return if (dark) {
    val core = toneColor ?: Color(0xFF8ED3CE)
    CommodoreMapPalette(
      dark = true, core = core, description = core,
      objective = Color(0xFF8F9AA3), link = Color(0xFFACB9C3),
      person = Color(0xFFF1B45E), theater = Color(0xFF69B4F9), lessons = Color(0xFFD295EB), crew = Color(0xFFBDCE76),
      customBranch = Color(0xFF9BA6B0),
      ink = Color(0xFFF5F5F5), inkDim = Color(0xFFF5F5F5), hair = Color(0xFF3D3D3D),
      stageCore = Color(0xFF10161A), stageEdge = Color(0xFF050709), grid = Color(0xFFAFB9C1).copy(alpha = 0.065f),
      fresh = Color(0xFF6FC6D6), stale = Color(0xFFD9B46A),
    )
  } else {
    val core = toneColor ?: Color(0xFF007D78)
    CommodoreMapPalette(
      dark = false, core = core, description = core,
      objective = Color(0xFF616A73), link = Color(0xFF545F68),
      person = Color(0xFFAF6700), theater = Color(0xFF0065B1), lessons = Color(0xFF84419D), crew = Color(0xFF587C18),
      customBranch = Color(0xFF68727B),
      ink = Color(0xFF1C1C1C), inkDim = Color(0xFF1C1C1C), hair = Color(0xFFD3D3D3),
      stageCore = Color(0xFFFDFCFA), stageEdge = Color(0xFFE8ECF0), grid = Color(0xFF2A343D).copy(alpha = 0.07f),
      fresh = Color(0xFF0F7487), stale = Color(0xFF8F6512),
    )
  }
}

/** Fit margins in dp: the chip row on top, room for the notice and legend below. */
internal data class MapInsets(val top: Float, val right: Float, val bottom: Float, val left: Float)

/** px per world unit, origin in px, and the fit scale that counts as zoom 1. */
internal data class OrbitView(val k: Double, val tx: Double, val ty: Double, val fitK: Double)

/** What one composition of the stage draws; rebuilt only when the data or filter change. */
internal class OrbitScene(
  val graph: MapGraph,
  val points: Map<String, OrbitPoint>,
  val visible: Set<String>,
  val sectors: Map<MapBranchKey, OrbitSector>,
) {
  val shownCount: Int = graph.nodes.count { it.id in visible && it.id in points }
  val leafCount: Int = graph.nodes.count { it.kind == MapNodeKind.MEMORY && it.id in visible }
  val partial: Boolean = mapFilterIsPartial(graph, visible)
  val density: Double = orbitDensity(shownCount)
  val roles: Map<MapEdge, MapEdgeRole> = graph.edges.associateWith { mapEdgeRole(graph, it) }
  fun isVisible(id: String) = id in visible
}

/**
 * Owns the view transform and the focus tween. The transform is one snapshot state read only in the draw
 * phase, so a pinch or drag redraws the canvas without recomposing the screen.
 */
@Stable
internal class OrbitController(private val scope: CoroutineScope) {
  var view by mutableStateOf(OrbitView(1.0, 0.0, 0.0, 1.0))
    private set
  var selection by mutableStateOf<String?>(null)
  var reducedMotion: Boolean = false
  private var scene: OrbitScene? = null
  private var widthPx = 0f
  private var heightPx = 0f
  private var densityPx = 1f
  private var insets = MapInsets(64f, 24f, 52f, 24f)
  private var tween: Job? = null
  private var tweenTicket = 0

  val zoom: Double get() = if (view.fitK > 0) view.k / view.fitK else 1.0

  fun attach(next: OrbitScene, refit: Boolean) {
    scene = next
    if (refit) fit()
  }

  fun resize(width: Float, height: Float, density: Float) {
    if (width == widthPx && height == heightPx && density == densityPx) return
    widthPx = width
    heightPx = height
    densityPx = density
    fit()
  }

  fun setInsets(next: MapInsets) {
    if (next == insets) return
    val old = availableRect(insets)
    insets = next
    if (widthPx <= 0f || heightPx <= 0f) return
    if (tween == null && abs(zoom - 1) < 0.02) {
      fit()
    } else {
      val now = availableRect(next)
      view = view.copy(tx = view.tx + (now.cx - old.cx) * densityPx, ty = view.ty + (now.cy - old.cy) * densityPx)
    }
  }

  private data class Avail(val w: Double, val h: Double, val cx: Double, val cy: Double)

  /** `clampMapInsets` + available rectangle, all in dp. */
  private fun availableRect(raw: MapInsets): Avail {
    val w = (widthPx / densityPx).toDouble()
    val h = (heightPx / densityPx).toDouble()
    fun scale(a: Float, b: Float, total: Double): Double {
      val maxSum = max(0.0, total - min(total, 160.0))
      val sum = (max(0f, a) + max(0f, b)).toDouble()
      return if (sum > maxSum && sum > 0) maxSum / sum else 1.0
    }
    val sx = scale(raw.left, raw.right, w)
    val sy = scale(raw.top, raw.bottom, h)
    val left = max(0f, raw.left) * sx
    val right = max(0f, raw.right) * sx
    val top = max(0f, raw.top) * sy
    val bottom = max(0f, raw.bottom) * sy
    val availW = max(1.0, w - left - right)
    val availH = max(1.0, h - top - bottom)
    return Avail(availW, availH, left + availW / 2, top + availH / 2)
  }

  fun cancelTween() {
    tweenTicket += 1
    tween?.cancel()
    tween = null
  }

  /** Fit: the shown nodes into the available area, without shrinking too far on a narrow stage. */
  fun fit() {
    cancelTween()
    val scene = scene ?: return
    if (widthPx <= 0f || heightPx <= 0f) return
    val w = (widthPx / densityPx).toDouble()
    val h = (heightPx / densityPx).toDouble()
    val avail = availableRect(insets)
    var maxRadius = 1.0
    var minX = Double.POSITIVE_INFINITY
    var maxX = Double.NEGATIVE_INFINITY
    var minY = Double.POSITIVE_INFINITY
    var maxY = Double.NEGATIVE_INFINITY
    for (node in scene.graph.nodes) {
      if (!scene.isVisible(node.id)) continue
      val point = scene.points[node.id] ?: continue
      maxRadius = max(maxRadius, orbitNodeRadius(node, scene.graph.degree(node.id), scene.density, Double.POSITIVE_INFINITY, 1.0, node.id == selection))
      minX = min(minX, point.x)
      maxX = max(maxX, point.x)
      minY = min(minY, point.y)
      maxY = max(maxY, point.y)
    }
    if (!minX.isFinite()) {
      view = OrbitView(densityPx.toDouble(), avail.cx * densityPx, avail.cy * densityPx, densityPx.toDouble())
      return
    }
    val margin = maxRadius * 1.15
    val worldW = max(1.5, maxX - minX)
    val worldH = max(1.5, maxY - minY)
    val fitW = max(avail.w, min(w, max(180.0, w * 0.45)))
    val fitH = max(avail.h, min(h, max(180.0, h * 0.45)))
    val innerW = max(1.0, fitW - margin * 2)
    val innerH = max(1.0, fitH - margin * 2)
    val kDp = min(OrbitGeometry.MAX_K, max(OrbitGeometry.MIN_K, min(innerW / worldW, innerH / worldH)))
    val k = kDp * densityPx
    view = OrbitView(k, avail.cx * densityPx - (minX + maxX) / 2 * k, avail.cy * densityPx - (minY + maxY) / 2 * k, k)
  }

  /** Zoom about the centre of the available stage — the TalkBack stand-in for pinch. */
  fun zoomBy(factor: Double) {
    cancelTween()
    if (widthPx <= 0f) return
    val avail = availableRect(insets)
    val c = Offset((avail.cx * densityPx).toFloat(), (avail.cy * densityPx).toFloat())
    pinch(factor.toFloat(), c, c)
  }

  fun panBy(dx: Float, dy: Float) {
    view = view.copy(tx = view.tx + dx, ty = view.ty + dy)
  }

  /** Pinch: the world point under the previous centroid stays under the new one. */
  fun pinch(zoomBy: Float, previous: Offset, current: Offset) {
    val v = view
    val k = min(OrbitGeometry.MAX_K * densityPx, max(OrbitGeometry.MIN_K * densityPx, v.k * zoomBy))
    val worldX = (previous.x - v.tx) / v.k
    val worldY = (previous.y - v.ty) / v.k
    view = OrbitView(k, current.x - worldX * k, current.y - worldY * k, v.fitK)
  }

  /** Move a node to the centre of the available stage (instant under reduced motion). */
  fun focusNode(id: String) {
    val scene = scene ?: return
    if (!scene.isVisible(id) || widthPx <= 0f) return
    val point = scene.points[id] ?: return
    cancelTween()
    val start = view
    val targetK = max(start.k, start.fitK)
    fun target(): Pair<Double, Double> {
      val avail = availableRect(insets)
      return avail.cx * densityPx - point.x * targetK to avail.cy * densityPx - point.y * targetK
    }
    if (reducedMotion) {
      val (tx, ty) = target()
      view = OrbitView(targetK, tx, ty, start.fitK)
      return
    }
    val ticket = tweenTicket
    tween = scope.launch {
      try {
        val t0 = withFrameNanos { it }
        while (true) {
          val now = withFrameNanos { it }
          val t = ((now - t0) / 1_000_000.0 / OrbitGeometry.FOCUS_TWEEN_MS).coerceIn(0.0, 1.0)
          val e = if (t < 0.5) 2 * t * t else 1 - (-2 * t + 2).pow(2) / 2
          val (tx1, ty1) = target()
          view = OrbitView(start.k + (targetK - start.k) * e, start.tx + (tx1 - start.tx) * e, start.ty + (ty1 - start.ty) * e, view.fitK)
          if (t >= 1.0) break
        }
      } catch (cancel: CancellationException) {
        throw cancel
      } finally {
        if (ticket == tweenTicket) tween = null
      }
    }
  }

  /** Nearest visible node within its visible radius (at least 5dp), or null. */
  fun pick(x: Float, y: Float): String? {
    val scene = scene ?: return null
    val v = view
    val metrics = frameMetrics(scene, v)
    var best: String? = null
    var bestDistance = Double.POSITIVE_INFINITY
    for (node in scene.graph.nodes) {
      if (!scene.isVisible(node.id)) continue
      val point = scene.points[node.id] ?: continue
      val sx = v.tx + point.x * v.k
      val sy = v.ty + point.y * v.k
      val body = nodeRadiusDp(scene, node, metrics) * densityPx
      val r = max(if (node.kind == MapNodeKind.DESCRIPTION) body * OrbitGeometry.DIAMOND_TIP else body, OrbitGeometry.MIN_HIT_PX * densityPx)
      val distance = hypot(sx - x, sy - y)
      if (distance <= r && distance < bestDistance) {
        best = node.id
        bestDistance = distance
      }
    }
    return best
  }

  internal class FrameMetrics(val zoom: Double, val spacingDp: Double)

  internal fun frameMetrics(scene: OrbitScene, v: OrbitView): FrameMetrics {
    val zoom = if (v.fitK > 0) v.k / v.fitK else 1.0
    val spacing = if (scene.leafCount == 0) {
      Double.POSITIVE_INFINITY
    } else {
      PI * 2 * (v.k / densityPx) * OrbitGeometry.LEAF_RADII.sum() / scene.leafCount
    }
    return FrameMetrics(zoom, spacing)
  }

  internal fun nodeRadiusDp(scene: OrbitScene, node: MapNode, metrics: FrameMetrics): Double =
    orbitNodeRadius(node, scene.graph.degree(node.id), scene.density, metrics.spacingDp, metrics.zoom, node.id == selection)
}

/**
 * The stage canvas. [onTap] receives the picked node id or null for empty space; a quick second tap fits
 * the view instead.
 */
@Composable
internal fun CommodoreMapCanvas(
  scene: OrbitScene,
  controller: OrbitController,
  palette: CommodoreMapPalette,
  onTap: (String?) -> Unit,
  modifier: Modifier = Modifier,
  objectiveModes: Map<String, String?> = emptyMap(),
) {
  val density = LocalDensity.current
  val measurer = rememberTextMeasurer(cacheSize = 256)
  val dashObjective = remember(density.density) { PathEffect.dashPathEffect(floatArrayOf(2.5f * density.density, 3.5f * density.density)) }
  val dashRing = remember(density.density) { PathEffect.dashPathEffect(floatArrayOf(3f * density.density, 5f * density.density)) }
  val dashCore = remember(density.density) { PathEffect.dashPathEffect(floatArrayOf(3f * density.density, 4f * density.density)) }
  val dashStale = remember(density.density) { PathEffect.dashPathEffect(floatArrayOf(2.5f * density.density, 2.2f * density.density)) }
  val dashes = remember(dashObjective, dashRing, dashCore, dashStale) { OrbitDashes(dashObjective, dashRing, dashCore, dashStale) }
  val path = remember { Path() }
  val tap by rememberUpdatedState(onTap)

  Box(
    modifier
      .onSizeChanged { controller.resize(it.width.toFloat(), it.height.toFloat(), density.density) }
      // Static stage backdrop (CSS `.commodore-map-stage` background): cached, never redrawn by gestures.
      .drawWithCache {
        val glow = Brush.radialGradient(
          0f to palette.stageCore,
          0.74f to palette.stageEdge,
          center = Offset(size.width * 0.5f, size.height * 0.48f),
          radius = max(size.width, size.height) * 0.62f,
        )
        val step = 28f * density.density
        onDrawBehind {
          drawRect(glow)
          var gy = (size.height / 2) % step
          while (gy < size.height) {
            var gx = (size.width / 2) % step
            while (gx < size.width) {
              drawCircle(palette.grid, radius = density.density, center = Offset(gx, gy))
              gx += step
            }
            gy += step
          }
        }
      }
      .pointerInput(controller) {
        var lastTapAt = 0L
        var lastTap = Offset.Zero
        val tapSlop = 10f * density.density
        val doubleSlop = 26f * density.density
        awaitEachGesture {
          val down = awaitFirstDown(requireUnconsumed = false)
          controller.cancelTween()
          val startAt = down.uptimeMillis
          val start = down.position
          var multi = false
          var travelled = 0f
          var end = start
          var endAt = startAt
          while (true) {
            val event = awaitPointerEvent()
            val pressed = event.changes.count { it.pressed }
            if (pressed >= 2) {
              multi = true
              val zoomBy = event.calculateZoom()
              val previous = event.calculateCentroid(useCurrent = false)
              val current = event.calculateCentroid(useCurrent = true)
              if (previous != Offset.Unspecified && current != Offset.Unspecified) controller.pinch(zoomBy, previous, current)
            } else if (pressed == 1) {
              val change = event.changes.first { it.pressed }
              val delta = change.positionChange()
              travelled = max(travelled, (change.position - start).getDistance())
              if (delta != Offset.Zero) controller.panBy(delta.x, delta.y)
            }
            event.changes.forEach { change ->
              if (change.positionChange() != Offset.Zero) change.consume()
              if (!change.pressed) {
                end = change.position
                endAt = change.uptimeMillis
              }
            }
            if (event.changes.none { it.pressed }) break
          }
          if (!multi && travelled < tapSlop && endAt - startAt < 320) {
            if (endAt - lastTapAt < 340 && (end - lastTap).getDistance() < doubleSlop) {
              lastTapAt = 0L
              controller.fit()
            } else {
              lastTapAt = endAt
              lastTap = end
              tap(controller.pick(end.x, end.y))
            }
          }
        }
      },
  ) {
    // Its own layer: a pinch or drag re-records only this canvas, not the cached backdrop above.
    Canvas(Modifier.fillMaxSize().graphicsLayer()) {
      drawOrbit(scene, controller, palette, measurer, dashes, path, objectiveModes)
    }
  }
}

internal class OrbitDashes(val objective: PathEffect, val ring: PathEffect, val core: PathEffect, val stale: PathEffect)

private fun Color.a(alpha: Double): Color = copy(alpha = (alpha * this.alpha).coerceIn(0.0, 1.0).toFloat())

private fun mix(a: Color, b: Color, t: Float): Color =
  Color(a.red + (b.red - a.red) * t, a.green + (b.green - a.green) * t, a.blue + (b.blue - a.blue) * t, 1f)

private val WHITE = Color(0xFFFFFFFF)
private val DEEP = Color(0xFF0E121A)
private const val LABEL_SIZE = 11.5f
private const val LABEL_STRONG_SIZE = 12.5f

private enum class LabelSide { RIGHT, LEFT, TOP, BOTTOM, BOTTOM_RIGHT, TOP_RIGHT, BOTTOM_LEFT, TOP_LEFT }

private class LabelCandidate(
  val id: String,
  val text: String,
  val x: Float,
  val y: Float,
  val radius: Float,
  val priority: Double,
  val color: Color,
  val alpha: Float,
  val strong: Boolean,
  val prefer: LabelSide,
  val isSwarm: Boolean = false,
)

private class Obstacle(val id: String, val x: Float, val y: Float, val radius: Float)

private class Rect4(val x0: Float, val y0: Float, val x1: Float, val y1: Float)

private fun DrawScope.drawOrbit(
  scene: OrbitScene,
  controller: OrbitController,
  palette: CommodoreMapPalette,
  measurer: TextMeasurer,
  dashes: OrbitDashes,
  path: Path,
  objectiveModes: Map<String, String?> = emptyMap(),
) {
  val v = controller.view
  val selection = controller.selection
  val d = density
  val graph = scene.graph
  val metrics = controller.frameMetrics(scene, v)
  val light = !palette.dark
  val w = size.width
  val h = size.height

  fun sx(p: OrbitPoint) = (v.tx + p.x * v.k).toFloat()
  fun sy(p: OrbitPoint) = (v.ty + p.y * v.k).toFloat()
  val coreP = scene.points["core"]
  val cx = coreP?.let(::sx) ?: 0f
  val cy = coreP?.let(::sy) ?: 0f

  val selected = selection?.takeIf { scene.isVisible(it) && graph.byId.containsKey(it) }
  val focus: Set<String>? = selected?.let { id -> HashSet<String>().apply { add(id); addAll(graph.adjacent[id].orEmpty()) } }
  val search = scene.partial

  // 1) Space guide: commodore-tone aura, branch sector tints, polar rings and compass ticks.
  if (coreP != null) {
    val outerR = max(24f * d, (OrbitGeometry.OBJECTIVE_RADIUS * v.k).toFloat())
    val fade = if (focus != null) 0.4 else 1.0
    val auraR = outerR * 0.86f
    drawCircle(
      Brush.radialGradient(
        0f to palette.core.a((if (light) 0.08 else 0.14) * fade),
        0.55f to palette.core.a((if (light) 0.025 else 0.04) * fade),
        1f to palette.core.a(0.0),
        center = Offset(cx, cy), radius = auraR,
      ),
      radius = auraR, center = Offset(cx, cy),
    )
    val wedgeR = outerR * 1.06f
    val inner = 0.08f / 1.06f
    for (branch in graph.branchOrder) {
      val sector = scene.sectors[branch] ?: continue
      val color = palette.branch(branch)
      val brush = Brush.radialGradient(
        0f to color.a(0.0),
        inner to color.a(0.0),
        inner + (1 - inner) * 0.55f to color.a((if (light) 0.068 else 0.075) * fade),
        1f to color.a(0.0),
        center = Offset(cx, cy), radius = wedgeR,
      )
      val pad = min(0.03, (sector.end - sector.start) * 0.15)
      val startDeg = Math.toDegrees(sector.start + pad).toFloat()
      val sweepDeg = Math.toDegrees(sector.end - sector.start - pad * 2).toFloat()
      drawArc(brush, startDeg, sweepDeg, useCenter = true, topLeft = Offset(cx - wedgeR, cy - wedgeR), size = Size(wedgeR * 2, wedgeR * 2))
    }
    val rings = listOf(
      OrbitGeometry.HUB_RADIUS to (0.16 to null),
      OrbitGeometry.TOPIC_RADIUS to (0.14 to dashes.ring),
      OrbitGeometry.LEAF_RADII[1] to (0.15 to null),
      OrbitGeometry.OBJECTIVE_RADIUS to (0.22 to null),
    )
    for ((r, spec) in rings) {
      drawCircle(palette.hair.a(spec.first * fade), radius = (r * v.k).toFloat(), center = Offset(cx, cy), style = Stroke(1f * d, pathEffect = spec.second))
    }
    val tick = palette.inkDim.a(0.18 * fade)
    for (i in 0 until 36) {
      val a = i / 36.0 * PI * 2
      val r0 = outerR * (if (i % 3 == 0) 0.945f else 0.968f)
      val r1 = outerR * 1.01f
      drawLine(tick, Offset(cx + cos(a).toFloat() * r0, cy + sin(a).toFloat() * r0), Offset(cx + cos(a).toFloat() * r1, cy + sin(a).toFloat() * r1), 0.85f * d)
    }
    val cross = palette.inkDim.a(0.07 * fade)
    drawLine(cross, Offset(cx - outerR * 1.04f, cy), Offset(cx + outerR * 1.04f, cy), 0.85f * d)
    drawLine(cross, Offset(cx, cy - outerR * 1.04f), Offset(cx, cy + outerR * 1.04f), 0.85f * d)
  }

  // 2) Curved synapses: trunk → branch → twig thickness, trunk colour shift, dark glow sheath.
  for (edge in graph.edges) {
    if (!scene.isVisible(edge.from) || !scene.isVisible(edge.to)) continue
    val pa = scene.points[edge.from] ?: continue
    val pb = scene.points[edge.to] ?: continue
    val ax = sx(pa)
    val ay = sy(pa)
    val bx = sx(pb)
    val by = sy(pb)
    val role = scene.roles[edge] ?: MapEdgeRole.BRANCH
    val base = mapEdgeAlpha(role)
    val touches = focus != null && (edge.from in focus || edge.to in focus)
    val alpha = when {
      search -> min(1.0, base * 2)
      focus != null -> if (touches) min(0.95, base * 2.4 + 0.28) else base * 0.11
      else -> base
    }
    val color = palette.edge(graph, edge)
    val mx = (ax + bx) / 2
    val my = (ay + by) / 2
    val qx = if (coreP != null) mx + (cx - mx) * 0.14f else mx
    val qy = if (coreP != null) my + (cy - my) * 0.14f else my
    val lw = when {
      touches -> 2.0f
      role == MapEdgeRole.TRUNK -> 1.9f
      role == MapEdgeRole.LINK -> 1.3f
      role == MapEdgeRole.BRANCH -> 1.2f
      else -> 0.85f
    }
    val effect = if (edge.kind == MapEdgeKind.OBJECTIVE) dashes.objective else null
    path.reset()
    path.moveTo(ax, ay)
    path.quadraticTo(qx, qy, bx, by)
    if (!light && (role == MapEdgeRole.TRUNK || touches || role == MapEdgeRole.LINK)) {
      drawPath(path, color.a(alpha * 0.28), style = Stroke((lw + 2.8f) * d, pathEffect = effect))
    }
    if (role == MapEdgeRole.TRUNK) {
      drawPath(
        path,
        Brush.linearGradient(listOf(palette.core.a(min(1.0, alpha * 1.1)), color.a(min(1.0, alpha))), Offset(ax, ay), Offset(bx, by)),
        style = Stroke(lw * d, pathEffect = effect),
      )
    } else {
      drawPath(path, color.a(if (light) alpha * 0.88 else alpha), style = Stroke(lw * d, pathEffect = effect))
    }
  }

  // 3) Optical nodes: dark glowing beads / light enamel beads; shapes match the legend.
  val radii = HashMap<String, Float>(scene.shownCount * 2)
  for (node in graph.nodes) {
    if (!scene.isVisible(node.id)) continue
    val p = scene.points[node.id] ?: continue
    val x = sx(p)
    val y = sy(p)
    val r = (controller.nodeRadiusDp(scene, node, metrics) * d).toFloat()
    radii[node.id] = r
    val dim = focus != null && node.id !in focus
    val color = palette.node(node)
    val alpha = 0.96 * (if (dim) 0.14 else 1.0) * (if (node.stale) 0.6 else 1.0) * (if (node.kind == MapNodeKind.TOPIC) 0.78 else 1.0)
    val major = node.kind == MapNodeKind.CORE || node.kind == MapNodeKind.DESCRIPTION || node.kind == MapNodeKind.BRANCH

    if (!light) {
      if (major || r >= 3.5f * d) {
        val haloR = max(2f * d, r * (if (node.kind == MapNodeKind.CORE) 3.4f else if (major) 2.8f else 2.1f))
        val s0 = (r * 0.2f / haloR).coerceIn(0f, 0.99f)
        val c0 = color.a((if (node.kind == MapNodeKind.CORE) 0.48 else if (major) 0.34 else 0.22) * alpha)
        drawCircle(
          Brush.radialGradient(0f to c0, s0 to c0, s0 + (1 - s0) * 0.45f to color.a(0.12 * alpha), 1f to color.a(0.0), center = Offset(x, y), radius = haloR),
          radius = haloR, center = Offset(x, y),
        )
      }
    } else {
      val shadow = Color(0xFF161E2C).a(0.12 * alpha)
      val shY = y + max(0.8f * d, r * 0.2f)
      if (node.kind == MapNodeKind.DESCRIPTION) {
        val tip = r * OrbitGeometry.DIAMOND_TIP.toFloat() * 1.06f
        path.reset()
        path.moveTo(x, shY - tip)
        path.lineTo(x + tip, shY)
        path.lineTo(x, shY + tip)
        path.lineTo(x - tip, shY)
        path.close()
        drawPath(path, shadow)
      } else {
        drawCircle(shadow, radius = r * 1.06f, center = Offset(x, shY))
      }
    }

    when (node.kind) {
      MapNodeKind.CORE -> {
        drawCircle(color.a((if (light) 0.42 else 0.48) * alpha), radius = r * 1.38f, center = Offset(x, y), style = Stroke(1.3f * d))
        drawCircle(color.a((if (light) 0.22 else 0.24) * alpha), radius = r * 1.82f, center = Offset(x, y), style = Stroke(1f * d, pathEffect = dashes.core))
        val tick = color.a(0.5 * alpha)
        for (k in 0 until 4) {
          val ka = k * PI / 2
          drawLine(tick, Offset(x + cos(ka).toFloat() * r * 1.25f, y + sin(ka).toFloat() * r * 1.25f), Offset(x + cos(ka).toFloat() * r * 1.98f, y + sin(ka).toFloat() * r * 1.98f), 1f * d)
        }
        drawBead(x, y, r, color, alpha, true, light)
      }
      MapNodeKind.DESCRIPTION -> drawDiamond(path, x, y, r, color, alpha, light)
      MapNodeKind.OBJECTIVE -> {
        drawCircle(palette.stageCore.a(0.94 * alpha), radius = r, center = Offset(x, y))
        drawCircle(color.a(0.92 * alpha), radius = r, center = Offset(x, y), style = Stroke(1.5f * d))
        drawCircle(color.a(0.92 * alpha), radius = max(1.4f * d, r * 0.34f), center = Offset(x, y))
      }
      else -> {
        if (major) drawCircle(color.a(0.46 * alpha), radius = r * 1.38f, center = Offset(x, y), style = Stroke(1.15f * d))
        drawBead(x, y, r, color, alpha, major, light)
      }
    }

    // Status: fresh = an outer arc, stale = a dashed ring; neither tints the branch colour.
    if (node.fresh && !dim && node.kind != MapNodeKind.CORE) {
      val fr = if (node.kind == MapNodeKind.DESCRIPTION) r * OrbitGeometry.DIAMOND_TIP.toFloat() * 1.32f + 1.5f * d else r + 2.8f * d
      drawArc(
        palette.fresh.a(if (light) 0.86 else 0.92), startAngle = (-0.65 * 180).toFloat(), sweepAngle = (1.25 * 180).toFloat(), useCenter = false,
        topLeft = Offset(x - fr, y - fr), size = Size(fr * 2, fr * 2), style = Stroke(1.4f * d),
      )
    }
    if (node.stale && !dim) {
      drawCircle(palette.stale.a(0.9 * 0.9), radius = r + 3.4f * d, center = Offset(x, y), style = Stroke(1.3f * d, pathEffect = dashes.stale))
    }
    if (node.id == selection) {
      val rr = if (node.kind == MapNodeKind.DESCRIPTION) r * OrbitGeometry.DIAMOND_TIP.toFloat() * 1.32f + 4.5f * d else r + 5.2f * d
      for (k in 0 until 4) {
        val start = Math.toDegrees(k * PI / 2 + 0.24).toFloat()
        val sweep = Math.toDegrees(PI / 2 - 0.48).toFloat()
        drawArc(palette.ink.a(0.94), start, sweep, false, Offset(x - rr, y - rr), Size(rr * 2, rr * 2), style = Stroke(1.8f * d))
      }
    }
  }

  // 4) Labels: selection → direct neighbours → hubs; topic labels open in steps with zoom.
  val focusNeighbors = if (focus != null && selected != null && focus.size <= OrbitGeometry.LABEL_FOCUS_LIMIT) {
    orbitFocusNeighbors(graph, selected, focus, scene.visible)
  } else {
    null
  }
  val searchHits = if (focus == null && search && scene.shownCount <= OrbitGeometry.LABEL_FOCUS_LIMIT) scene.visible else null
  val topicRanks = orbitTopicRanks(graph, scene.visible, metrics.zoom)
  val obstacles = ArrayList<Obstacle>()
  val candidates = ArrayList<LabelCandidate>()
  for (node in graph.nodes) {
    if (!scene.isVisible(node.id)) continue
    val p = scene.points[node.id] ?: continue
    val x = sx(p)
    val y = sy(p)
    if (x < -40 * d || x > w + 40 * d || y < -20 * d || y > h + 20 * d) continue
    val r = radii[node.id] ?: continue
    val outside = focus != null && node.id !in focus
    val outerR = visualOuterRadius(node, r, outside, selection, d)
    val major = node.kind == MapNodeKind.CORE || node.kind == MapNodeKind.DESCRIPTION || node.kind == MapNodeKind.BRANCH
    if (major || node.id == selection || (!outside && focus != null)) obstacles.add(Obstacle(node.id, x, y, outerR))
    if (node.label.isEmpty()) continue
    val priority = orbitLabelPriority(node, selection, focus, focusNeighbors, searchHits, topicRanks) ?: continue
    val strong = major || node.id == selection || (focusNeighbors?.contains(node.id) == true)
    val isSwarm = node.kind == MapNodeKind.OBJECTIVE &&
      isSwarmExecutionMode(node.objectiveId?.let { objectiveModes[it] })
    candidates.add(
      LabelCandidate(
        node.id, node.label, x, y, outerR, priority,
        if (outside) palette.inkDim else if (strong) palette.ink else palette.inkDim,
        if (outside) 0.35f else 1f, strong, preferSide(node, x, y, coreP?.let { Offset(cx, cy) }, d),
        isSwarm = isSwarm,
      ),
    )
  }
  drawLabels(measurer, palette.stageEdge.a(0.9), candidates, obstacles, min(OrbitGeometry.LABEL_MAX.toFloat() * d, max(56f * d, w * 0.42f)))
}

private fun DrawScope.drawBead(x: Float, y: Float, r: Float, color: Color, a: Double, major: Boolean, light: Boolean) {
  if (r <= 0.1f || a <= 0.005) return
  val alpha = min(1.0, a)
  if (major || r >= 3.8f * density) {
    // Canvas 2D used a focal gradient (highlight up-left); a single-centre gradient from that point stands in.
    drawCircle(
      Brush.radialGradient(
        0f to mix(color, WHITE, if (major) 0.56f else 0.44f).a(alpha),
        0.48f to color.a(alpha),
        1f to mix(color, DEEP, if (light) 0.28f else 0.34f).a(alpha),
        center = Offset(x - r * 0.32f, y - r * 0.34f), radius = r * 1.34f,
      ),
      radius = r, center = Offset(x, y),
    )
  } else {
    drawCircle(color.a(alpha), radius = r, center = Offset(x, y))
  }
  val rim = if (light) WHITE.a(0.72 * alpha) else mix(color, WHITE, 0.36f).a((if (major) 0.54 else 0.32) * alpha)
  drawCircle(rim, radius = r, center = Offset(x, y), style = Stroke((if (major) 1.15f else 0.75f) * density))
}

private fun DrawScope.drawDiamond(path: Path, x: Float, y: Float, r: Float, color: Color, a: Double, light: Boolean) {
  if (r <= 0.1f || a <= 0.005) return
  val alpha = min(1.0, a)
  val tip = r * OrbitGeometry.DIAMOND_TIP.toFloat()
  val collar = tip * 1.24f
  fun diamond(s: Float) {
    path.reset()
    path.moveTo(x, y - s)
    path.lineTo(x + s, y)
    path.lineTo(x, y + s)
    path.lineTo(x - s, y)
    path.close()
  }
  diamond(collar)
  drawPath(path, color.a(0.5 * alpha), style = Stroke(1.15f * density))
  diamond(tip)
  drawPath(
    path,
    Brush.linearGradient(
      listOf(mix(color, WHITE, if (light) 0.38f else 0.5f).a(alpha), color.a(alpha), mix(color, DEEP, if (light) 0.24f else 0.32f).a(alpha)),
      Offset(x - tip * 0.72f, y - tip * 0.72f), Offset(x + tip * 0.72f, y + tip * 0.72f),
    ),
    style = Fill,
  )
  path.reset()
  path.moveTo(x, y - tip)
  path.lineTo(x, y)
  path.lineTo(x - tip, y)
  path.close()
  drawPath(path, WHITE.a((if (light) 0.14 else 0.18) * alpha))
  diamond(tip)
  drawPath(path, if (light) WHITE.a(0.82 * alpha) else mix(color, WHITE, 0.52f).a(0.72 * alpha), style = Stroke(1.25f * density))
}

/** The outer radius of body, rings, diamond collar, status rings and reticle (px). */
private fun visualOuterRadius(node: MapNode, r: Float, dimmed: Boolean, selection: String?, d: Float): Float {
  val tip = OrbitGeometry.DIAMOND_TIP.toFloat()
  var outer = r
  when (node.kind) {
    MapNodeKind.CORE -> outer = max(outer, r * 1.94f)
    MapNodeKind.DESCRIPTION -> outer = max(outer, r * tip * 1.26f)
    MapNodeKind.BRANCH -> outer = max(outer, r * 1.4f)
    else -> Unit
  }
  if (node.fresh && !dimmed && node.kind != MapNodeKind.CORE) {
    outer = max(outer, if (node.kind == MapNodeKind.DESCRIPTION) r * tip * 1.32f + 2 * d else r + 3.6f * d)
  }
  if (node.stale && !dimmed) outer = max(outer, r + 4.4f * d)
  if (node.id == selection) outer = max(outer, if (node.kind == MapNodeKind.DESCRIPTION) r * tip * 1.32f + 5.6f * d else r + 6.4f * d)
  return outer
}

/** Labels lean outward from the core so they keep clear of the neighbouring hub. */
private fun preferSide(node: MapNode, x: Float, y: Float, core: Offset?, d: Float): LabelSide {
  if (core == null || node.kind == MapNodeKind.CORE) return LabelSide.RIGHT
  val dx = x - core.x
  val dy = y - core.y
  if (abs(dx) < 12 * d && abs(dy) < 12 * d) return LabelSide.RIGHT
  if (abs(dx) >= abs(dy) * 0.72f) return if (dx < 0) LabelSide.LEFT else LabelSide.RIGHT
  return if (dy < 0) LabelSide.TOP else LabelSide.BOTTOM
}

private fun sideOrder(prefer: LabelSide, diagonals: Boolean): List<LabelSide> {
  val (cardinal, diagonal) = when (prefer) {
    LabelSide.LEFT -> listOf(LabelSide.LEFT, LabelSide.TOP, LabelSide.BOTTOM, LabelSide.RIGHT) to
      listOf(LabelSide.TOP_LEFT, LabelSide.BOTTOM_LEFT, LabelSide.TOP_RIGHT, LabelSide.BOTTOM_RIGHT)
    LabelSide.TOP -> listOf(LabelSide.TOP, LabelSide.RIGHT, LabelSide.LEFT, LabelSide.BOTTOM) to
      listOf(LabelSide.TOP_RIGHT, LabelSide.TOP_LEFT, LabelSide.BOTTOM_RIGHT, LabelSide.BOTTOM_LEFT)
    LabelSide.BOTTOM -> listOf(LabelSide.BOTTOM, LabelSide.RIGHT, LabelSide.LEFT, LabelSide.TOP) to
      listOf(LabelSide.BOTTOM_RIGHT, LabelSide.BOTTOM_LEFT, LabelSide.TOP_RIGHT, LabelSide.TOP_LEFT)
    else -> listOf(LabelSide.RIGHT, LabelSide.LEFT, LabelSide.TOP, LabelSide.BOTTOM) to
      listOf(LabelSide.BOTTOM_RIGHT, LabelSide.TOP_RIGHT, LabelSide.BOTTOM_LEFT, LabelSide.TOP_LEFT)
  }
  return if (diagonals) cardinal + diagonal else cardinal
}

private fun circleHitsRect(cx: Float, cy: Float, r: Float, rect: Rect4): Boolean {
  val nx = max(rect.x0, min(cx, rect.x1))
  val ny = max(rect.y0, min(cy, rect.y1))
  val dx = cx - nx
  val dy = cy - ny
  return dx * dx + dy * dy < r * r
}

/**
 * `drawMapLabels`: no pill, a backdrop-coloured halo around the glyphs, placed outside the node's outer
 * radius. Tries four sides in priority order (eight for strong labels); the selection always draws, on the
 * side with the fewest collisions.
 */
private fun DrawScope.drawLabels(
  measurer: TextMeasurer,
  halo: Color,
  candidates: List<LabelCandidate>,
  obstacles: List<Obstacle>,
  maxWidth: Float,
) {
  val d = density
  val w = size.width
  val h = size.height
  if (w <= 8 * d || h <= 8 * d) return
  val placed = ArrayList<Rect4>()
  val haloStroke = Stroke(3.2f * d, join = StrokeJoin.Round)
  val offset = 5f * d
  val pad = 4f * d
  for (candidate in candidates.sortedBy { it.priority }) {
    val fontSizeSp = (if (candidate.strong) LABEL_STRONG_SIZE else LABEL_SIZE).sp
    val style = TextStyle(fontSize = fontSizeSp, fontWeight = FontWeight.SemiBold)
    val fontSizePx = fontSizeSp.toPx()
    val glyphSize = if (candidate.isSwarm) fontSizePx * 1.12f else 0f
    val glyphAdvance = if (candidate.isSwarm) glyphSize + fontSizePx * 0.24f else 0f
    val textMaxWidth = max(1, (maxWidth - glyphAdvance).toInt())
    val layout: TextLayoutResult = measurer.measure(
      candidate.text, style, overflow = TextOverflow.Ellipsis, softWrap = false, maxLines = 1,
      constraints = Constraints(maxWidth = textMaxWidth),
    )
    val tw = layout.size.width.toFloat() + glyphAdvance
    val th = max(layout.size.height.toFloat(), glyphSize)
    if (tw <= 0f) continue
    val diagonal = candidate.strong || candidate.priority <= MapLabelPriority.HUB
    var chosen: Triple<Float, Float, Rect4>? = null
    var fallback: Triple<Float, Float, Rect4>? = null
    var fallbackScore = Int.MAX_VALUE
    for (side in sideOrder(candidate.prefer, diagonal)) {
      val diag = (candidate.radius + offset) * 0.70710677f
      var x: Float
      var y: Float
      when (side) {
        LabelSide.RIGHT -> { x = candidate.x + candidate.radius + offset; y = candidate.y - th / 2 }
        LabelSide.LEFT -> { x = candidate.x - candidate.radius - offset - tw; y = candidate.y - th / 2 }
        LabelSide.TOP -> { x = candidate.x - tw / 2; y = candidate.y - candidate.radius - offset - th }
        LabelSide.BOTTOM -> { x = candidate.x - tw / 2; y = candidate.y + candidate.radius + offset }
        LabelSide.BOTTOM_RIGHT -> { x = candidate.x + diag; y = candidate.y + diag }
        LabelSide.TOP_RIGHT -> { x = candidate.x + diag; y = candidate.y - diag - th }
        LabelSide.BOTTOM_LEFT -> { x = candidate.x - diag - tw; y = candidate.y + diag }
        LabelSide.TOP_LEFT -> { x = candidate.x - diag - tw; y = candidate.y - diag - th }
      }
      x = max(pad, min(w - tw - pad, x))
      y = max(pad, min(h - th - pad, y))
      val rect = Rect4(x - 1.5f * d, y - d, x + tw + 1.5f * d, y + th + d)
      val hitsSelf = circleHitsRect(candidate.x, candidate.y, max(d, candidate.radius - d), rect)
      val labelHits = placed.count { rect.x0 < it.x1 && it.x0 < rect.x1 && rect.y0 < it.y1 && it.y0 < rect.y1 }
      val obstacleHits = obstacles.count { it.id != candidate.id && circleHitsRect(it.x, it.y, it.radius + 1.5f * d, rect) }
      if (!hitsSelf && labelHits == 0 && obstacleHits == 0) {
        chosen = Triple(x, y, rect)
        break
      }
      if (candidate.priority < 0) {
        val score = (if (hitsSelf) 1000 else 0) + obstacleHits * 10 + labelHits
        if (score < fallbackScore) {
          fallbackScore = score
          fallback = Triple(x, y, rect)
        }
      }
    }
    val final = chosen ?: fallback ?: continue
    placed.add(final.third)
    if (candidate.isSwarm) {
      val glyphTopLeft = Offset(final.first, final.second + (th - glyphSize) / 2f)
      drawSwarmGlyph(color = candidate.color, topLeft = glyphTopLeft, glyphSize = glyphSize, alpha = candidate.alpha)
    }
    val textTopLeft = Offset(final.first + glyphAdvance, final.second + (th - layout.size.height.toFloat()) / 2f)
    drawText(layout, color = halo, topLeft = textTopLeft, alpha = candidate.alpha, drawStyle = haloStroke)
    // Fill must be explicit: a null drawStyle keeps the text paint's last style, so the glyphs would be
    // stroked again in ink at halo width (white blobs on dark).
    drawText(layout, color = candidate.color, topLeft = textTopLeft, alpha = candidate.alpha, drawStyle = Fill)
  }
}

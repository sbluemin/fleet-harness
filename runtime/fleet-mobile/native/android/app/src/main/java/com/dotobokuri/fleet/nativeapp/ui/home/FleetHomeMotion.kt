package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.ui.FleetMotion
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

internal object HomeMotionSpecs {
  const val DRAWER_MS = FleetMotion.PANEL_MS
  const val PUSH_MS = FleetMotion.PANEL_MS
  const val POP_MS = FleetMotion.APPEAR_MS
  const val TAB_MS = FleetMotion.APPEAR_MS
  const val REDUCED_FADE_MS = 60
  const val FALLBACK_EDGE_GUARD_DP = 32f
  const val FLING_VELOCITY_THRESHOLD_DP_PER_SEC = 480f
  const val OPEN_PROGRESS_THRESHOLD = 0.42f

  val EaseOut = FleetMotion.Ease
}

internal fun resolveOsBackGuardPx(
  systemGestureEdgePx: Int,
  density: Density,
): Float = if (systemGestureEdgePx > 0) {
  systemGestureEdgePx.toFloat()
} else {
  with(density) { HomeMotionSpecs.FALLBACK_EDGE_GUARD_DP.dp.toPx() }
}

internal fun scaledMotionDurationMs(
  baseDurationMs: Int,
  remainingFraction: Float,
  reducedMotion: Boolean,
): Int {
  if (reducedMotion) return HomeMotionSpecs.REDUCED_FADE_MS
  return (baseDurationMs * remainingFraction.coerceIn(0.25f, 1f))
    .roundToInt()
    .coerceIn(90, baseDurationMs)
}

@Stable
internal class HomeDrawerController(
  private val scope: CoroutineScope,
) {
  private val animatable = Animatable(0f)
  private var activeJob: Job? = null
  private var liveDragProgress: Float by mutableFloatStateOf(0f)
  private var originOpenBeforeDrag: Boolean = false

  var isDragging: Boolean by mutableStateOf(false)
    private set

  var isTargetOpen: Boolean by mutableStateOf(false)
    private set

  val progress: Float
    get() = if (isDragging) liveDragProgress else animatable.value

  val isVisible: Boolean by derivedStateOf {
    isDragging || isTargetOpen || progress > 0.001f
  }

  fun open(reducedMotion: Boolean) {
    val start = progress
    isTargetOpen = true
    isDragging = false
    launchSettle(
      target = 1f,
      velocityPxPerSec = 0f,
      drawerWidthPx = 1f,
      reducedMotion = reducedMotion,
      startFrom = start,
    )
  }

  fun close(reducedMotion: Boolean) {
    val start = progress
    isTargetOpen = false
    isDragging = false
    launchSettle(
      target = 0f,
      velocityPxPerSec = 0f,
      drawerWidthPx = 1f,
      reducedMotion = reducedMotion,
      startFrom = start,
    )
  }

  fun catchAndBeginDrag() {
    val current = progress
    originOpenBeforeDrag = isTargetOpen
    activeJob?.cancel()
    activeJob = null
    liveDragProgress = current
    isDragging = true
    scope.launch(start = CoroutineStart.UNDISPATCHED) {
      animatable.snapTo(current)
    }
  }

  fun dragBy(deltaPx: Float, drawerWidthPx: Float) {
    if (drawerWidthPx <= 0f) return
    val next = (liveDragProgress + deltaPx / drawerWidthPx).coerceIn(0f, 1f)
    liveDragProgress = next
    scope.launch(start = CoroutineStart.UNDISPATCHED) {
      animatable.snapTo(next)
    }
  }

  fun settleAfterDrag(
    velocityPxPerSec: Float,
    drawerWidthPx: Float,
    velocityThresholdPxPerSec: Float,
    reducedMotion: Boolean,
  ) {
    val current = liveDragProgress
    isDragging = false
    val shouldOpen = when {
      velocityPxPerSec >= velocityThresholdPxPerSec -> true
      velocityPxPerSec <= -velocityThresholdPxPerSec -> false
      else -> current >= HomeMotionSpecs.OPEN_PROGRESS_THRESHOLD
    }
    isTargetOpen = shouldOpen
    launchSettle(
      target = if (shouldOpen) 1f else 0f,
      velocityPxPerSec = velocityPxPerSec,
      drawerWidthPx = drawerWidthPx.coerceAtLeast(1f),
      reducedMotion = reducedMotion,
      startFrom = current,
    )
  }

  fun cancelDrag(reducedMotion: Boolean) {
    if (!isDragging) return
    val current = liveDragProgress
    isDragging = false
    isTargetOpen = originOpenBeforeDrag
    launchSettle(
      target = if (originOpenBeforeDrag) 1f else 0f,
      velocityPxPerSec = 0f,
      drawerWidthPx = 1f,
      reducedMotion = reducedMotion,
      startFrom = current,
    )
  }

  fun updatePredictiveBack(backProgress: Float) {
    activeJob?.cancel()
    activeJob = null
    isDragging = true
    val next = 1f - backProgress.coerceIn(0f, 1f)
    liveDragProgress = next
    scope.launch(start = CoroutineStart.UNDISPATCHED) {
      animatable.snapTo(next)
    }
  }

  fun cancelPredictiveBack(reducedMotion: Boolean) {
    val current = liveDragProgress
    isDragging = false
    isTargetOpen = true
    launchSettle(
      target = 1f,
      velocityPxPerSec = 0f,
      drawerWidthPx = 1f,
      reducedMotion = reducedMotion,
      startFrom = current,
    )
  }

  private fun launchSettle(
    target: Float,
    velocityPxPerSec: Float,
    drawerWidthPx: Float,
    reducedMotion: Boolean,
    startFrom: Float,
  ) {
    activeJob?.cancel()
    activeJob = scope.launch {
      if (abs(animatable.value - startFrom) > 0.0005f) {
        animatable.snapTo(startFrom)
      }
      val remaining = abs(target - animatable.value)
      if (remaining <= 0.001f) {
        animatable.snapTo(target)
        return@launch
      }
      val movingTowardTarget =
        (target > animatable.value && velocityPxPerSec > 0f) ||
          (target < animatable.value && velocityPxPerSec < 0f)

      val durationMs = if (reducedMotion) {
        HomeMotionSpecs.REDUCED_FADE_MS
      } else if (movingTowardTarget && abs(velocityPxPerSec) > 120f) {
        val remainingPx = remaining * drawerWidthPx
        ((remainingPx / abs(velocityPxPerSec)) * 1000f * 1.15f)
          .roundToInt()
          .coerceIn(100, HomeMotionSpecs.DRAWER_MS)
      } else {
        scaledMotionDurationMs(HomeMotionSpecs.DRAWER_MS, remaining, reducedMotion = false)
      }

      animatable.animateTo(
        targetValue = target,
        animationSpec = tween(durationMillis = durationMs, easing = HomeMotionSpecs.EaseOut),
      )
    }
  }
}

@Composable
internal fun rememberHomeDrawerController(): HomeDrawerController {
  val scope = rememberCoroutineScope()
  return remember(scope) { HomeDrawerController(scope) }
}

internal fun Modifier.homeDrawerSwipeGesture(
  enabled: Boolean,
  allowInteriorOpen: Boolean,
  controller: HomeDrawerController,
  drawerWidthPx: Float,
  osBackGuardLeftPx: Float,
  osBackGuardRightPx: Float,
  reducedMotion: Boolean,
  onThresholdHaptic: () -> Unit,
  onDragStarted: () -> Unit = {},
): Modifier = composed {
  val density = LocalDensity.current
  val velocityThresholdPx = with(density) {
    HomeMotionSpecs.FLING_VELOCITY_THRESHOLD_DP_PER_SEC.dp.toPx()
  }

  pointerInput(
    enabled,
    allowInteriorOpen,
    controller,
    drawerWidthPx,
    osBackGuardLeftPx,
    osBackGuardRightPx,
    reducedMotion,
  ) {
    if (!enabled || drawerWidthPx <= 0f) {
      if (controller.isDragging) controller.cancelDrag(reducedMotion)
      return@pointerInput
    }

    val touchSlop = viewConfiguration.touchSlop

    awaitEachGesture {
      val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
      val wasClosedAtDown = !controller.isVisible
      // Rows consume the initial press. Yield only if a child actually consumes movement.
      val observePass = if (wasClosedAtDown) PointerEventPass.Main else PointerEventPass.Initial
      if (down.position.x < osBackGuardLeftPx || down.position.x > size.width - osBackGuardRightPx ||
        (wasClosedAtDown && !allowInteriorOpen)) return@awaitEachGesture

      val pointerId = down.id
      var totalDx = 0f
      var totalDy = 0f
      var lockedHorizontal = false
      var settledNormally = false
      var crossedOpenThreshold = controller.progress >= HomeMotionSpecs.OPEN_PROGRESS_THRESHOLD
      val velocityTracker = VelocityTracker()
      velocityTracker.addPosition(down.uptimeMillis, down.position)

      try {
        while (true) {
          val event = awaitPointerEvent(pass = observePass)

          if (event.changes.count { it.pressed } > 1) break
          val change = event.changes.firstOrNull { it.id == pointerId } ?: break
          if (!change.previousPressed) continue
          // Compose synthesizes a consumed up event on platform cancellation.
          if (!change.pressed && change.isConsumed) break
          if (!change.pressed) {
            if (lockedHorizontal) {
              controller.settleAfterDrag(
                velocityPxPerSec = velocityTracker.calculateVelocity().x,
                drawerWidthPx = drawerWidthPx,
                velocityThresholdPxPerSec = velocityThresholdPx,
                reducedMotion = reducedMotion,
              )
              settledNormally = true
            }
            break
          }

          if (!lockedHorizontal && wasClosedAtDown && change.isConsumed) {
            return@awaitEachGesture
          }

          val delta = change.positionChange()
          totalDx += delta.x
          totalDy += delta.y

          if (!lockedHorizontal) {
            val absDx = abs(totalDx)
            val absDy = abs(totalDy)

            if (absDy > touchSlop && absDy >= absDx * 0.85f) {
              return@awaitEachGesture
            }

            if (absDx > touchSlop && absDx > absDy * 1.2f) {
              if (wasClosedAtDown && totalDx <= 0f) {
                return@awaitEachGesture
              }
              lockedHorizontal = true
              onDragStarted()
              controller.catchAndBeginDrag()
              velocityTracker.addPosition(change.uptimeMillis, change.position)
              controller.dragBy(delta.x, drawerWidthPx)
              change.consume()
            }
          } else {
            velocityTracker.addPosition(change.uptimeMillis, change.position)
            if (delta.x != 0f) {
              controller.dragBy(delta.x, drawerWidthPx)
              val nowCrossed = controller.progress >= HomeMotionSpecs.OPEN_PROGRESS_THRESHOLD
              if (nowCrossed != crossedOpenThreshold) {
                crossedOpenThreshold = nowCrossed
                onThresholdHaptic()
              }
            }
            change.consume()
          }
        }
      } finally {
        if (lockedHorizontal && !settledNormally) {
          controller.cancelDrag(reducedMotion)
        }
      }
    }
  }
}

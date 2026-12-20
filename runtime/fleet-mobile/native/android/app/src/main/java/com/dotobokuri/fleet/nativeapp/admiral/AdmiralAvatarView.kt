package com.dotobokuri.fleet.nativeapp.admiral

import android.graphics.SurfaceTexture
import android.view.TextureView
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme

internal val LocalAdmiralRenderGroup = compositionLocalOf<AdmiralRenderGroup?> { null }
internal val LocalAdmiralReducedMotion = compositionLocalOf { false }

@Composable
internal fun BindAdmiralRendererLifecycle() {
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val renderer = remember(context) { AdmiralSharedRenderer.getInstance(context) }

  DisposableEffect(lifecycleOwner, renderer) {
    var acquired = false
    val acquire = {
      if (!acquired) {
        acquired = true
        renderer.acquireForeground()
      }
    }
    val release = {
      if (acquired) {
        acquired = false
        renderer.releaseForeground()
      }
    }

    if (lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
      acquire()
    }

    val observer = LifecycleEventObserver { _, event ->
      when (event) {
        Lifecycle.Event.ON_START -> acquire()
        Lifecycle.Event.ON_RESUME -> renderer.refreshReducedMotion()
        Lifecycle.Event.ON_STOP -> release()
        else -> Unit
      }
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose {
      lifecycleOwner.lifecycle.removeObserver(observer)
      release()
    }
  }
}

@Composable
internal fun AdmiralVisibilityGroup(covered: Boolean, content: @Composable () -> Unit) {
  val context = LocalContext.current
  val renderer = remember(context) { AdmiralSharedRenderer.getInstance(context) }
  val group = remember(renderer) { AdmiralRenderGroup(covered) }
  LaunchedEffect(group, covered) { renderer.setCovered(group, covered) }
  CompositionLocalProvider(LocalAdmiralRenderGroup provides group, content = content)
}

private class AdmiralSurfaceSlotBridge {
  var slotId: Long? = null
  var pendingSurface: SurfaceTexture? = null
  var pendingWidth: Int = 0
  var pendingHeight: Int = 0
}

/**
 * 3D OpenGL ES 3.0 Starlight Fairy Admiral avatar with automatic 2D [Starlight] fallback
 * while the first GL frame renders or when GLES 3.0 is unavailable.
 */
@Composable
internal fun AdmiralAvatarView(
  style: AdmiralStyle,
  state: String = "idle",
  activity: String? = null,
  attentionTone: String = "warn",
  sizeDp: Dp = 44.dp,
  reducedMotion: Boolean = LocalAdmiralReducedMotion.current,
  modifier: Modifier = Modifier,
) {
  val context = LocalContext.current
  val renderer = remember(context) { AdmiralSharedRenderer.getInstance(context) }
  val lightBg = !LocalFleetDarkTheme.current
  val mini = sizeDp <= 24.dp

  var glUnavailable by remember(renderer) { mutableStateOf(renderer.glUnavailable) }
  if (glUnavailable) {
    Box(modifier = modifier.size(sizeDp), contentAlignment = Alignment.Center) {
      Starlight(style.tone, sizeDp)
    }
    return
  }

  val input = remember(style, state, activity, attentionTone, mini, lightBg, reducedMotion) {
    AdmiralAvatarInput(
      style = style,
      state = state,
      activity = activity,
      attentionTone = attentionTone,
      mini = mini,
      lightBg = lightBg,
      reducedMotion = reducedMotion,
    )
  }

  val latestInput by rememberUpdatedState(input)
  val bridge = remember(renderer) { AdmiralSurfaceSlotBridge() }
  var hasRenderedFrame by remember(renderer) { mutableStateOf(false) }

  val group = LocalAdmiralRenderGroup.current
  DisposableEffect(renderer, bridge, group) {
    val id = renderer.registerSlot(latestInput, group) {
      glUnavailable = true
    }
    bridge.slotId = id
    val pending = bridge.pendingSurface
    if (pending != null) {
      bridge.pendingSurface = null
      renderer.attachSurface(id, pending, bridge.pendingWidth, bridge.pendingHeight)
    }
    onDispose {
      bridge.slotId = null
      bridge.pendingSurface = null
      hasRenderedFrame = false
      renderer.unregisterSlot(id)
    }
  }

  LaunchedEffect(renderer, input, group) {
    bridge.slotId?.let { id -> renderer.updateSlot(id, input) }
  }

  Box(
    modifier = modifier.size(sizeDp),
    contentAlignment = Alignment.Center,
  ) {
    if (!hasRenderedFrame) {
      Starlight(style.tone, sizeDp)
    }

    AndroidView(
      modifier = Modifier.fillMaxSize(),
      factory = { viewContext ->
        TextureView(viewContext).apply {
          isOpaque = false
          surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
              hasRenderedFrame = false
              val id = bridge.slotId
              if (id != null) {
                renderer.attachSurface(id, surface, width, height)
              } else {
                bridge.pendingSurface = surface
                bridge.pendingWidth = width
                bridge.pendingHeight = height
              }
            }

            override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
              bridge.slotId?.let { id ->
                renderer.resizeSurface(id, width, height)
              } ?: run {
                if (bridge.pendingSurface === surface) {
                  bridge.pendingWidth = width
                  bridge.pendingHeight = height
                }
              }
            }

            override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
              hasRenderedFrame = false
              if (bridge.pendingSurface === surface) {
                bridge.pendingSurface = null
                return true
              }
              val id = bridge.slotId
              if (id != null) {
                renderer.detachSurface(id, surface)
                return false
              }
              return true
            }

            override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {
              if (!hasRenderedFrame) {
                hasRenderedFrame = true
              }
            }
          }
        }
      },
    )
  }
}

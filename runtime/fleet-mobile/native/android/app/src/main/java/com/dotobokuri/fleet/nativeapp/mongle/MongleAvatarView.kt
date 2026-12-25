package com.dotobokuri.fleet.nativeapp.mongle

import android.graphics.SurfaceTexture
import android.view.TextureView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.dotobokuri.fleet.nativeapp.admiral.AdmiralVisibilityGroup
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import kotlinx.coroutines.delay

@Composable
fun BindMongleRendererLifecycle() {
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val renderer = remember(context) { MongleSharedRenderer.getInstance(context) }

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

private class SurfaceSlotBridge {
  var slotId: Long? = null
  var pendingSurface: SurfaceTexture? = null
  var pendingWidth: Int = 0
  var pendingHeight: Int = 0
}

private val LocalMongleGroup = compositionLocalOf<MongleRenderGroup?> { null }
private val LocalMongleCovered = compositionLocalOf { false }
private const val SETTLE_MS = 900L

/** In a list only the ones at work move. Others keep the picture they settled into. */
@Composable
internal fun ListAvatar(working: Boolean, content: @Composable () -> Unit) {
  var settled by remember { mutableStateOf(!working) }
  LaunchedEffect(working) {
    // Let the pose return to rest before the frame is kept.
    if (!working) delay(SETTLE_MS)
    settled = !working
  }
  MongleVisibilityGroup(covered = LocalMongleCovered.current || (settled && !working), content = content)
}

/** A visibility transition is one GL command, not a new effect for every avatar. */
@Composable
internal fun MongleVisibilityGroup(covered: Boolean, content: @Composable () -> Unit) {
  val context = LocalContext.current
  val renderer = remember(context) { MongleSharedRenderer.getInstance(context) }
  val group = remember(renderer) { MongleRenderGroup(covered) }
  LaunchedEffect(group, covered) { renderer.setCovered(group, covered) }
  CompositionLocalProvider(LocalMongleGroup provides group, LocalMongleCovered provides covered) {
    AdmiralVisibilityGroup(covered = covered, content = content)
  }
}

@Composable
fun MongleObjectiveAvatarView(
  objectiveId: String,
  avatarLooks: Map<String, AvatarLook>,
  fallbackInitial: String,
  size: Dp = 24.dp,
  modifier: Modifier = Modifier,
  state: String = MongleSpec.STATE_IDLE,
  role: String = MongleSpec.ROLE_COMMANDER,
) {
  val context = LocalContext.current
  val renderer = remember(context) { MongleSharedRenderer.getInstance(context) }
  val lightBg = !LocalFleetDarkTheme.current

  val look = remember(renderer, objectiveId, avatarLooks) {
    renderer.spec.resolveObjectiveLook(objectiveId, avatarLooks)
  }
  val input = remember(look, role, state, lightBg) {
    MongleAvatarInput(
      baseId = look.base,
      tone = look.tone,
      role = role,
      state = state,
      activity = null,
      lightBg = lightBg,
    )
  }

  val slotKey = "$role:$objectiveId"
  MongleRenderedAvatarBox(
    renderer = renderer,
    slotKey = slotKey,
    input = input,
    fallbackInitial = fallbackInitial,
    size = size,
    modifier = modifier,
  )
}

@Composable
fun MongleAvatarView(
  commodoreId: String,
  avatarLooks: Map<String, AvatarLook>,
  runPhase: String?,
  runStep: String?,
  fallbackInitial: String,
  size: Dp = 44.dp,
  modifier: Modifier = Modifier,
  /** A spec state the look editor previews (running, awaiting, unseen, idle, ended) instead of the run phase. */
  previewState: String? = null,
) {
  val context = LocalContext.current
  val renderer = remember(context) { MongleSharedRenderer.getInstance(context) }
  val lightBg = !LocalFleetDarkTheme.current

  val look = remember(renderer, commodoreId, avatarLooks) {
    renderer.spec.resolveCommodoreLook(commodoreId, avatarLooks)
  }
  val state = remember(runPhase, previewState) { previewState ?: MongleSpec.mapRunPhaseToState(runPhase) }
  val input = remember(look, state, runStep, lightBg) {
    MongleAvatarInput(
      baseId = look.base,
      tone = look.tone,
      role = MongleSpec.ROLE_COMMODORE,
      state = state,
      activity = runStep,
      lightBg = lightBg,
    )
  }

  MongleRenderedAvatarBox(
    renderer = renderer,
    slotKey = commodoreId,
    input = input,
    fallbackInitial = fallbackInitial,
    size = size,
    modifier = modifier,
  )
}

@Composable
private fun MongleRenderedAvatarBox(
  renderer: MongleSharedRenderer,
  slotKey: String,
  input: MongleAvatarInput,
  fallbackInitial: String,
  size: Dp,
  modifier: Modifier,
) {
  val latestInput by rememberUpdatedState(input)
  val bridge = remember(renderer, slotKey) { SurfaceSlotBridge() }
  var hasRenderedFrame by remember(renderer, slotKey) { mutableStateOf(false) }

  val group = LocalMongleGroup.current
  DisposableEffect(renderer, slotKey, bridge, group) {
    val id = renderer.registerSlot(latestInput, group)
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

  LaunchedEffect(renderer, slotKey, input, group) {
    bridge.slotId?.let { id -> renderer.updateSlot(id, input) }
  }

  Box(
    modifier = modifier.size(size),
    contentAlignment = Alignment.Center,
  ) {
    if (!hasRenderedFrame) {
      Box(
        modifier = Modifier
          .fillMaxSize()
          .clip(CircleShape)
          .background(MaterialTheme.colorScheme.surfaceVariant),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          text = fallbackInitial,
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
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

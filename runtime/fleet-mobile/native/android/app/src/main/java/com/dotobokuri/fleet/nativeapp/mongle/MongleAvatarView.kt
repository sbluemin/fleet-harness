package com.dotobokuri.fleet.nativeapp.mongle

import android.graphics.SurfaceTexture
import android.view.TextureView
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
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
import com.dotobokuri.fleet.nativeapp.data.AvatarLook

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

@Composable
fun MongleAvatarView(
  commodoreId: String,
  avatarLooks: Map<String, AvatarLook>,
  runPhase: String?,
  runStep: String?,
  fallbackInitial: String,
  size: Dp = 44.dp,
  modifier: Modifier = Modifier,
) {
  val context = LocalContext.current
  val renderer = remember(context) { MongleSharedRenderer.getInstance(context) }
  val lightBg = !isSystemInDarkTheme()

  val look = remember(renderer, commodoreId, avatarLooks) {
    renderer.spec.resolveCommodoreLook(commodoreId, avatarLooks)
  }
  val state = remember(runPhase) { MongleSpec.mapRunPhaseToState(runPhase) }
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

  if (!renderer.isGlAvailable()) {
    Box(
      modifier = modifier
        .size(size)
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
    return
  }

  val slotId = remember(renderer, commodoreId) {
    renderer.registerSlot(input)
  }

  LaunchedEffect(renderer, slotId, input) {
    renderer.updateSlot(slotId, input)
  }

  DisposableEffect(renderer, slotId) {
    onDispose {
      renderer.unregisterSlot(slotId)
    }
  }

  Box(modifier = modifier.size(size)) {
    AndroidView(
      modifier = Modifier.fillMaxSize(),
      factory = { viewContext ->
        TextureView(viewContext).apply {
          isOpaque = false
          surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
              renderer.attachSurface(slotId, surface, width, height)
            }

            override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
              renderer.resizeSurface(slotId, width, height)
            }

            override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
              renderer.detachSurface(slotId, surface)
              return false
            }

            override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit
          }
        }
      },
    )
  }
}

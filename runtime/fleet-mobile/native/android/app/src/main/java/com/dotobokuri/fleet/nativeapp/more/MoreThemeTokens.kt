package com.dotobokuri.fleet.nativeapp.more

import android.animation.ValueAnimator
import android.content.ContentResolver
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Dashboard
import androidx.compose.material.icons.outlined.Extension
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.outlined.Hub
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens

@Composable
internal fun moreBadgeColor(tone: MoreBadgeTone): Color {
  val tokens = LocalFleetTokens.current
  return when (tone) {
    MoreBadgeTone.AWAITING -> tokens.warnInk
    MoreBadgeTone.DANGER -> tokens.coralInk
    MoreBadgeTone.NEUTRAL -> tokens.textSecondary
  }
}

internal fun MoreIconKey.toImageVector(): ImageVector = when (this) {
  MoreIconKey.BELL -> Icons.Outlined.Notifications
  MoreIconKey.ARCHIVE -> Icons.Outlined.Archive
  MoreIconKey.COMMAND_BOARD -> Icons.Outlined.Dashboard
  MoreIconKey.CHART -> Icons.Outlined.BarChart
  MoreIconKey.GATE -> Icons.Outlined.Hub
  MoreIconKey.SEARCH -> Icons.Outlined.Search
  MoreIconKey.SETTINGS -> Icons.Outlined.Settings
  MoreIconKey.GRID -> Icons.Outlined.GridView
  MoreIconKey.EXTENSION -> Icons.Outlined.Extension
  MoreIconKey.FOLDER -> Icons.Outlined.Folder
  MoreIconKey.TERMINAL -> Icons.Outlined.Terminal
  MoreIconKey.INFO -> Icons.Outlined.Info
  MoreIconKey.MENU -> Icons.Outlined.Menu
  MoreIconKey.BACK -> Icons.AutoMirrored.Outlined.ArrowBack
  MoreIconKey.CLOSE -> Icons.Outlined.Close
}

private fun systemReducesMotion(resolver: ContentResolver): Boolean = try {
  Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE) <= 0f
} catch (_: Settings.SettingNotFoundException) {
  !ValueAnimator.areAnimatorsEnabled()
} catch (_: SecurityException) {
  !ValueAnimator.areAnimatorsEnabled()
}

@Composable
internal fun rememberMoreReducedMotion(appRequest: Boolean? = null): Boolean {
  val resolver = LocalContext.current.contentResolver
  var systemRequest by remember(resolver) { mutableStateOf(systemReducesMotion(resolver)) }

  // Keep listening even when the app requests reduced motion: it may turn off first.
  DisposableEffect(resolver) {
    val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
      override fun onChange(selfChange: Boolean) {
        systemRequest = systemReducesMotion(resolver)
      }
    }
    val registered = try {
      resolver.registerContentObserver(Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, observer)
      true
    } catch (_: SecurityException) {
      false
    }
    systemRequest = systemReducesMotion(resolver)
    onDispose { if (registered) resolver.unregisterContentObserver(observer) }
  }
  LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
    systemRequest = systemReducesMotion(resolver)
  }
  return appRequest == true || systemRequest
}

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
import androidx.compose.material.icons.outlined.AutoAwesome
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
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect

@Immutable
internal data class MoreToneColors(
  val container: Color,
  val content: Color,
)

@Composable
internal fun moreToneColors(
  tone: MoreTone,
  darkTheme: Boolean = com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme.current,
): MoreToneColors = when (tone) {
  MoreTone.AMBER -> if (darkTheme) {
    MoreToneColors(container = Color(0x2EF59E0B), content = Color(0xFFFBBF24))
  } else {
    MoreToneColors(container = Color(0x1FD97706), content = Color(0xFFB45309))
  }
  MoreTone.AWAITING -> if (darkTheme) {
    MoreToneColors(container = Color(0x30F97316), content = Color(0xFFFB923C))
  } else {
    MoreToneColors(container = Color(0x1FEA580C), content = Color(0xFFC2410C))
  }
  MoreTone.CERULEAN -> if (darkTheme) {
    MoreToneColors(container = Color(0x2E38BDF8), content = Color(0xFF38BDF8))
  } else {
    MoreToneColors(container = Color(0x1F0284C7), content = Color(0xFF0369A1))
  }
  MoreTone.TEAL -> if (darkTheme) {
    MoreToneColors(container = Color(0x2E2DD4BF), content = Color(0xFF2DD4BF))
  } else {
    MoreToneColors(container = Color(0x1F0D9488), content = Color(0xFF0F766E))
  }
  MoreTone.PLUM -> if (darkTheme) {
    MoreToneColors(container = Color(0x2EC084FC), content = Color(0xFFC084FC))
  } else {
    MoreToneColors(container = Color(0x1F9333EA), content = Color(0xFF7E22CE))
  }
  MoreTone.INDIGO -> if (darkTheme) {
    MoreToneColors(container = Color(0x2E818CF8), content = Color(0xFF818CF8))
  } else {
    MoreToneColors(container = Color(0x1F4F46E5), content = Color(0xFF4338CA))
  }
  MoreTone.NEUTRAL -> MoreToneColors(
    container = MaterialTheme.colorScheme.surfaceVariant,
    content = MaterialTheme.colorScheme.onSurfaceVariant,
  )
}

@Composable
internal fun moreBadgeColors(
  tone: MoreBadgeTone,
  darkTheme: Boolean = com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme.current,
): MoreToneColors = when (tone) {
  MoreBadgeTone.AWAITING -> moreToneColors(MoreTone.AWAITING, darkTheme)
  MoreBadgeTone.DANGER -> MoreToneColors(
    container = MaterialTheme.colorScheme.errorContainer,
    content = MaterialTheme.colorScheme.onErrorContainer,
  )
  MoreBadgeTone.NEUTRAL -> MoreToneColors(
    container = MaterialTheme.colorScheme.surfaceVariant,
    content = MaterialTheme.colorScheme.onSurfaceVariant,
  )
}

internal fun MoreIconKey.toImageVector(): ImageVector = when (this) {
  MoreIconKey.SPARK -> Icons.Outlined.AutoAwesome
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

package com.dotobokuri.fleet.nativeapp.settings

import android.animation.ValueAnimator
import android.content.Context
import android.content.SharedPreferences
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner

/**
 * SharedPreferences-backed store for device-local appearance preferences (`colorMode`, `fontScale`)
 * and the last server-confirmed display language preference (never optimistic edits or `lightMotion`).
 */
class SharedPreferencesDeviceAppearanceStore(
  private val prefs: SharedPreferences,
) : DeviceAppearanceStore {
  override fun load(): DeviceAppearancePreferences = DeviceAppearancePreferences(
    colorMode = DeviceColorMode.fromWireValue(prefs.getString(KEY_COLOR_MODE, null)),
    fontScale = DeviceFontScale.fromWireValue(prefs.getString(KEY_FONT_SCALE, null)),
  )

  override fun save(preferences: DeviceAppearancePreferences) {
    prefs.edit()
      .putString(KEY_COLOR_MODE, preferences.colorMode.wireValue)
      .putString(KEY_FONT_SCALE, preferences.fontScale.wireValue)
      .apply()
  }

  override fun loadConfirmedLanguage(): DisplayLanguagePreference? =
    DisplayLanguagePreference.fromWireValue(prefs.getString(KEY_CONFIRMED_LANGUAGE, null))

  override fun saveConfirmedLanguage(preference: DisplayLanguagePreference) {
    prefs.edit()
      .putString(KEY_CONFIRMED_LANGUAGE, preference.wireValue)
      .apply()
  }

  companion object {
    const val PREFS_NAME = "fleet_native_device_appearance"
    const val KEY_COLOR_MODE = "color_mode"
    const val KEY_FONT_SCALE = "font_scale"
    const val KEY_CONFIRMED_LANGUAGE = "confirmed_language"

    fun create(context: Context): SharedPreferencesDeviceAppearanceStore =
      SharedPreferencesDeviceAppearanceStore(
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE),
      )
  }
}

/**
 * Combines the app-level `lightMotion` request with the OS reduced-motion setting.
 * Matches `mobile-motion.ts:31-39` and `motion-delta/README.ko.md`:
 * - App `false` or `null` never overrides a system reduced-motion request.
 * - Normal smooth motion resumes only when BOTH app and system requests are off.
 */
fun resolveEffectiveReducedMotion(
  appLightMotionRequest: Boolean?,
  systemReducedMotion: Boolean,
): Boolean = (appLightMotionRequest == true) || systemReducedMotion

/**
 * Computes the effective font scale multiplier by multiplying the OS accessibility scale
 * with the device-local Fleet preference (`0.9 / 1.0 / 1.15`). Never replaces OS font scaling.
 */
fun resolveEffectiveFontScale(
  systemFontScale: Float,
  preference: DeviceFontScale,
): Float = systemFontScale.coerceAtLeast(0.5f) * preference.multiplier

/**
 * Pure abstraction over OS reduced-motion reading and observation so unit/state tests
 * can exercise live OS changes, resume re-reads, and permission-fallback paths without Android UI.
 */
interface SystemMotionProbe {
  fun readSystemReducedMotion(): Boolean
  fun observeSystemMotionChanges(onChanged: () -> Unit): (() -> Unit)?
}

/**
 * Android platform implementation reading `Settings.Global.ANIMATOR_DURATION_SCALE`
 * with fallback to `!ValueAnimator.areAnimatorsEnabled()` when unavailable or denied.
 */
class AndroidSystemMotionProbe(
  private val context: Context,
) : SystemMotionProbe {
  override fun readSystemReducedMotion(): Boolean {
    return try {
      val scale = Settings.Global.getFloat(
        context.contentResolver,
        Settings.Global.ANIMATOR_DURATION_SCALE,
      )
      scale <= 0f
    } catch (_: Settings.SettingNotFoundException) {
      !ValueAnimator.areAnimatorsEnabled()
    } catch (_: SecurityException) {
      !ValueAnimator.areAnimatorsEnabled()
    } catch (_: Throwable) {
      !ValueAnimator.areAnimatorsEnabled()
    }
  }

  override fun observeSystemMotionChanges(onChanged: () -> Unit): (() -> Unit)? {
    val uri = Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE) ?: return null
    val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
      override fun onChange(selfChange: Boolean) {
        onChanged()
      }
    }
    return try {
      context.contentResolver.registerContentObserver(uri, false, observer)
      val unregister: () -> Unit = {
        runCatching { context.contentResolver.unregisterContentObserver(observer) }
      }
      unregister
    } catch (_: SecurityException) {
      null
    } catch (_: Throwable) {
      null
    }
  }
}

/**
 * Observes OS reduced-motion live while mounted, re-reads immediately after observer registration
 * and on `Lifecycle.Event.ON_RESUME`, and combines with the app `lightMotion` request.
 */
@Composable
fun rememberEffectiveReducedMotion(
  appLightMotionRequest: Boolean?,
): Boolean {
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val probe = remember(context) { AndroidSystemMotionProbe(context.applicationContext) }
  var systemReduced by remember(probe) { mutableStateOf(probe.readSystemReducedMotion()) }

  DisposableEffect(probe, lifecycleOwner) {
    val refresh = { systemReduced = probe.readSystemReducedMotion() }
    val unregisterObserver = probe.observeSystemMotionChanges(refresh)
    // Re-read immediately after registration so changes between initial read and register are never missed.
    refresh()
    val lifecycleObserver = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_RESUME) {
        refresh()
      }
    }
    lifecycleOwner.lifecycle.addObserver(lifecycleObserver)
    onDispose {
      lifecycleOwner.lifecycle.removeObserver(lifecycleObserver)
      unregisterObserver?.invoke()
    }
  }

  return resolveEffectiveReducedMotion(
    appLightMotionRequest = appLightMotionRequest,
    systemReducedMotion = systemReduced,
  )
}

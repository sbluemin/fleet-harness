package com.dotobokuri.fleet.nativeapp

import android.app.UiModeManager
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.dotobokuri.fleet.nativeapp.settings.DeviceColorMode
import com.dotobokuri.fleet.nativeapp.settings.FleetSettingsEnvironment
import com.dotobokuri.fleet.nativeapp.ui.CommodoresScreen
import com.dotobokuri.fleet.nativeapp.ui.ConnectScreen
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import com.dotobokuri.fleet.nativeapp.ui.FleetViewModel
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme

class MainActivity : ComponentActivity() {
  private val viewModel: FleetViewModel by viewModels()
  private var systemBarsDark: Boolean? = null
  private var appliedNightMode: DeviceColorMode? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    applyAppNightMode(viewModel.settingsCoordinator.state.value.deviceAppearance.colorMode)
    // The stored appearance loads synchronously, so the first frame already has matching bar icons.
    val systemDark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    applySystemBars(viewModel.settingsCoordinator.state.value.deviceAppearance.colorMode.isDark(systemDark))
    setContent {
      val settingsState by viewModel.settingsCoordinator.state.collectAsStateWithLifecycle()
      val colorMode = settingsState.deviceAppearance.colorMode
      LaunchedEffect(colorMode) { applyAppNightMode(colorMode) }
      FleetSettingsEnvironment(
        appearance = settingsState.deviceAppearance,
        resolvedLanguage = settingsState.resolvedLanguage,
        appLightMotionRequest = settingsState.appLightMotionRequest,
      ) {
        // Follow the app's appearance choice, not the device mode, when the person changes it.
        val dark = LocalFleetDarkTheme.current
        LaunchedEffect(dark) { applySystemBars(dark) }
        val uiState by viewModel.uiState.collectAsStateWithLifecycle()
        when (val state = uiState) {
          is FleetUiState.Disconnected -> ConnectScreen(
            state = state,
            onLinkChange = viewModel::onLinkInputChange,
            onConnect = viewModel::connect,
          )
          is FleetUiState.Connected -> CommodoresScreen(state, viewModel)
        }
      }
    }
  }

  /**
   * Android 12+ keeps the app's own night mode and draws the next launch's splash and window from it,
   * so a dark choice never starts on a light screen. System follows the device (AUTO). The activity
   * handles `uiMode` itself (manifest), so a change re-themes Compose without recreating the screen.
   * Before Android 12 the starting window can only follow the device's mode (values-night).
   */
  private fun applyAppNightMode(mode: DeviceColorMode) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || appliedNightMode == mode) return
    appliedNightMode = mode
    val night = when (mode) {
      DeviceColorMode.SYSTEM -> UiModeManager.MODE_NIGHT_AUTO
      DeviceColorMode.LIGHT -> UiModeManager.MODE_NIGHT_NO
      DeviceColorMode.DARK -> UiModeManager.MODE_NIGHT_YES
    }
    runCatching { getSystemService(UiModeManager::class.java)?.setApplicationNightMode(night) }
  }

  /** Status and navigation bar icons follow the app appearance; bars stay transparent edge to edge. */
  private fun applySystemBars(dark: Boolean) {
    if (systemBarsDark == dark) return
    systemBarsDark = dark
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT) { dark },
      navigationBarStyle = SystemBarStyle.auto(NAV_LIGHT_SCRIM, NAV_DARK_SCRIM) { dark },
    )
  }

  private companion object {
    // androidx.activity's defaults for three-button navigation, kept so only the light/dark choice changes.
    val NAV_LIGHT_SCRIM = Color.argb(0xe6, 0xFF, 0xFF, 0xFF)
    val NAV_DARK_SCRIM = Color.argb(0x80, 0x1b, 0x1b, 0x1b)
  }
}

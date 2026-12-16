package com.dotobokuri.fleet.nativeapp

import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.dotobokuri.fleet.nativeapp.settings.FleetSettingsEnvironment
import com.dotobokuri.fleet.nativeapp.ui.CommodoresScreen
import com.dotobokuri.fleet.nativeapp.ui.ConnectScreen
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import com.dotobokuri.fleet.nativeapp.ui.FleetViewModel
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme

class MainActivity : ComponentActivity() {
  private val viewModel: FleetViewModel by viewModels()
  private var systemBarsDark: Boolean? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // The stored appearance loads synchronously, so the first frame already has matching bar icons.
    val systemDark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    applySystemBars(viewModel.settingsCoordinator.state.value.deviceAppearance.colorMode.isDark(systemDark))
    setContent {
      val settingsState by viewModel.settingsCoordinator.state.collectAsStateWithLifecycle()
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

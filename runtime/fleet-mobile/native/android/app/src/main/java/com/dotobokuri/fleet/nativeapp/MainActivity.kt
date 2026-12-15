package com.dotobokuri.fleet.nativeapp

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.dotobokuri.fleet.nativeapp.settings.FleetSettingsEnvironment
import com.dotobokuri.fleet.nativeapp.ui.CommodoresScreen
import com.dotobokuri.fleet.nativeapp.ui.ConnectScreen
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import com.dotobokuri.fleet.nativeapp.ui.FleetViewModel

class MainActivity : ComponentActivity() {
  private val viewModel: FleetViewModel by viewModels()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    setContent {
      val settingsState by viewModel.settingsCoordinator.state.collectAsStateWithLifecycle()
      FleetSettingsEnvironment(
        appearance = settingsState.deviceAppearance,
        resolvedLanguage = settingsState.resolvedLanguage,
        appLightMotionRequest = settingsState.appLightMotionRequest,
      ) {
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
}

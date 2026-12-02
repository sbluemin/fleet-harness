package com.dotobokuri.fleet.mobile

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class FleetMobileModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("FleetConsoleView")

    OnActivityResult { activity, payload ->
      FileChooserRelay.complete(payload.requestCode, payload.resultCode, payload.data) { uri ->
        val provider = try { activity.packageManager.resolveContentProvider(uri.authority ?: "", 0) } catch (_: Exception) { null }
        provider?.packageName != activity.packageName
      }
    }

    View(FleetConsoleView::class) {
      Events("onFleetEvent")

      AsyncFunction("getAppearance") { view: FleetConsoleView ->
        view.getAppearance()
      }

      AsyncFunction("setNavigationBarStyle") { view: FleetConsoleView, dark: Boolean ->
        view.setNavigationBarStyle(dark)
      }

      AsyncFunction("retry") { view: FleetConsoleView ->
        view.retry()
      }

      AsyncFunction("resume") { view: FleetConsoleView ->
        view.resume()
      }

      AsyncFunction("navigateBack") { view: FleetConsoleView, promise: Promise ->
        view.navigateBack(promise)
      }

      AsyncFunction("completeScan") { view: FleetConsoleView, requestId: String, accessLink: String? ->
        view.completeScan(requestId, accessLink)
      }

      AsyncFunction("getLocale") { view: FleetConsoleView ->
        view.getLocale()
      }
    }
  }
}

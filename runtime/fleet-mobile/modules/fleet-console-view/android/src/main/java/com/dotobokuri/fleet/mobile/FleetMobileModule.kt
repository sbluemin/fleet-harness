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

      AsyncFunction("retry") { view: FleetConsoleView ->
        view.retry()
      }

      AsyncFunction("resume") { view: FleetConsoleView ->
        view.resume()
      }

      AsyncFunction("dismissLinkError") { view: FleetConsoleView ->
        view.dismissLinkError()
      }

      AsyncFunction("submitAccessLink") { view: FleetConsoleView, link: String ->
        view.submitAccessLink(link)
      }

      AsyncFunction("connectTo") { view: FleetConsoleView, origin: String ->
        view.connectTo(origin)
      }

      AsyncFunction("removeTarget") { view: FleetConsoleView, origin: String ->
        view.removeTarget(origin)
      }

      AsyncFunction("renameTarget") { view: FleetConsoleView, origin: String, label: String, promise: Promise ->
        view.renameTarget(origin, label, promise)
      }

      AsyncFunction("listTargets") { view: FleetConsoleView ->
        view.listTargets()
      }

      AsyncFunction("navigateBack") { view: FleetConsoleView, promise: Promise ->
        view.navigateBack(promise)
      }

      AsyncFunction("getAppearance") { view: FleetConsoleView ->
        view.getAppearance()
      }

      AsyncFunction("setNavigationBarStyle") { view: FleetConsoleView, dark: Boolean ->
        view.setNavigationBarStyle(dark)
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

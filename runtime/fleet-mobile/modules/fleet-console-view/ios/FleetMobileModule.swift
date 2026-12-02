import ExpoModulesCore

// FleetMobileModule.kt의 iOS 이식. JS가 requireNativeModule/requireNativeViewManager로 찾는
// 이름은 "FleetConsoleView"이고, 뷰는 onFleetEvent를 발생시키며 명령을 노출한다 —
// JS 셸(FleetConsoleView.tsx)이 Android와 동일 계약으로 동작하도록.
public final class FleetMobileModule: Module {
  public func definition() -> ModuleDefinition {
    Name("FleetConsoleView")

    View(FleetConsoleView.self) {
      Events("onFleetEvent")

      AsyncFunction("retry") { (view: FleetConsoleView) in view.retry() }
      AsyncFunction("resume") { (view: FleetConsoleView) in view.resume() }
      AsyncFunction("dismissLinkError") { (view: FleetConsoleView) in view.dismissLinkError() }
      AsyncFunction("submitAccessLink") { (view: FleetConsoleView, link: String) in view.submitAccessLink(link) }
      AsyncFunction("connectTo") { (view: FleetConsoleView, origin: String) in view.connectTo(origin) }
      AsyncFunction("removeTarget") { (view: FleetConsoleView, origin: String) in view.removeTarget(origin) }
      AsyncFunction("renameTarget") { (view: FleetConsoleView, origin: String, label: String, promise: Promise) in
        view.renameTarget(origin, label) { promise.resolve($0) }
      }
      AsyncFunction("listTargets") { (view: FleetConsoleView) -> [[String: Any]] in view.listTargets() }
      AsyncFunction("navigateBack") { (view: FleetConsoleView, promise: Promise) in
        view.navigateBack { promise.resolve($0) }
      }
      AsyncFunction("completeScan") { (view: FleetConsoleView, requestId: String, accessLink: String?) in
        view.completeScan(requestId, accessLink)
      }
      AsyncFunction("getAppearance") { (view: FleetConsoleView) -> [String: Any] in view.getAppearance() }
      AsyncFunction("getLocale") { (view: FleetConsoleView) -> String? in view.getLocale() }
      AsyncFunction("setNavigationBarStyle") { (view: FleetConsoleView, dark: Bool) in view.setNavigationBarStyle(dark) }
    }
  }
}

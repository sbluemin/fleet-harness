import ExpoModulesCore

// FleetMobileModule.kt의 iOS 이식(규격 8.1절). JS가 requireNativeViewManager로 찾는
// 이름은 "FleetConsoleView"이고, 뷰는 onFleetEvent를 발생시키며 7개 명령만 노출한다.
public final class FleetMobileModule: Module {
  public func definition() -> ModuleDefinition {
    Name("FleetConsoleView")

    View(FleetConsoleView.self) {
      Events("onFleetEvent")

      AsyncFunction("retry") { (view: FleetConsoleView) in view.retry() }
      AsyncFunction("resume") { (view: FleetConsoleView) in view.resume() }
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

import SwiftUI

@main
struct FleetNativeApp: App {
  @StateObject private var viewModel = ConsoleSessionViewModel()

  var body: some Scene {
    WindowGroup {
      Group {
        if viewModel.isConnected {
          CommodoreListView(
            viewModel: viewModel,
            morePortsForSession: { handle in
              viewModel.settingsEnvironment.moreHomePorts(
                for: handle,
                currentSession: viewModel.session
              )
            }
          )
        } else {
          ConnectView(viewModel: viewModel)
        }
      }
      .fleetDisplayEnvironment(viewModel.settingsEnvironment)
    }
  }
}

import SwiftUI

@main
struct FleetNativeApp: App {
  @StateObject private var viewModel = ConsoleSessionViewModel()

  var body: some Scene {
    WindowGroup {
      if viewModel.isConnected {
        CommodoreListView(viewModel: viewModel)
      } else {
        ConnectView(viewModel: viewModel)
      }
    }
  }
}

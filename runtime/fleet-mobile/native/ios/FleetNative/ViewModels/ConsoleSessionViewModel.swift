import Foundation
import SwiftUI
import UIKit

@MainActor
final class ConsoleSessionViewModel: ObservableObject {
  @Published var linkInput: String = ""
  @Published var isConnecting: Bool = false
  @Published var connectError: String? = nil

  @Published var connectedEndpoint: ConsoleEndpoint? = nil
  @Published var accessGrade: ConsoleAccessGrade? = nil
  @Published var commodores: [CommodoreSummary] = []
  @Published var isRefreshing: Bool = false
  @Published var listError: String? = nil
  @Published var lastUpdatedAt: Date? = nil

  private var activeClient: PinnedHTTPClient? = nil
  private var sessionGeneration: UInt64 = 0

  var isConnected: Bool {
    connectedEndpoint != nil
  }

  var canSubmitLink: Bool {
    !isConnecting && !linkInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  func pasteLinkFromClipboard() {
    guard let text = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
      return
    }
    linkInput = text
    connectError = nil
  }

  func connect() async {
    let raw = linkInput.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !raw.isEmpty else { return }
    await connect(withRawLink: raw)
  }

  func connect(withRawLink raw: String) async {
    guard !isConnecting else { return }
    connectError = nil
    listError = nil

    let target: AccessTarget
    do {
      target = try AccessLinkParser.parse(raw)
    } catch {
      connectError = ConsoleClientError.invalidLink.koreanMessage
      return
    }

    sessionGeneration &+= 1
    let attemptGeneration = sessionGeneration
    isConnecting = true
    defer {
      if sessionGeneration == attemptGeneration {
        isConnecting = false
      }
    }

    let endpoint = target.withoutCredential()
    // Each connection attempt owns an isolated, origin+port-bound in-memory cookie store.
    let attemptStore = FleetCookieStore(boundOrigin: endpoint.origin, boundPort: endpoint.port)
    let attemptClient = PinnedHTTPClient(cookieStore: attemptStore)
    let deviceName = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
    let safeDeviceName = deviceName.isEmpty ? "iPhone" : deviceName

    do {
      let grade = try await attemptClient.join(target: target, deviceName: safeDeviceName)
      guard sessionGeneration == attemptGeneration else {
        attemptClient.resetSession()
        return
      }
      let list = try await attemptClient.fetchCommodores(endpoint: endpoint)
      guard sessionGeneration == attemptGeneration else {
        attemptClient.resetSession()
        return
      }

      activeClient?.resetSession()
      activeClient = attemptClient
      connectedEndpoint = endpoint
      accessGrade = grade
      commodores = list.orderedCommodores
      lastUpdatedAt = Date()
      linkInput = ""
      connectError = nil
      listError = nil
    } catch let error as ConsoleClientError {
      attemptClient.resetSession()
      guard sessionGeneration == attemptGeneration else { return }
      connectError = error.koreanMessage
    } catch {
      attemptClient.resetSession()
      guard sessionGeneration == attemptGeneration else { return }
      connectError = ConsoleClientError.unreachable.koreanMessage
    }
  }

  func refresh() async {
    guard let endpoint = connectedEndpoint, let client = activeClient, !isRefreshing else { return }
    let expectedGeneration = sessionGeneration
    isRefreshing = true
    listError = nil
    defer {
      if sessionGeneration == expectedGeneration {
        isRefreshing = false
      }
    }

    do {
      let list = try await client.fetchCommodores(endpoint: endpoint)
      guard sessionGeneration == expectedGeneration else { return }
      commodores = list.orderedCommodores
      lastUpdatedAt = Date()
      listError = nil
    } catch let error as ConsoleClientError {
      guard sessionGeneration == expectedGeneration else { return }
      switch error {
      case .unauthorized, .monitoringAccessDenied, .hostMismatch:
        disconnect()
        connectError = error.koreanMessage
      default:
        listError = error.koreanMessage
      }
    } catch {
      guard sessionGeneration == expectedGeneration else { return }
      listError = ConsoleClientError.unreachable.koreanMessage
    }
  }

  func disconnect() {
    sessionGeneration &+= 1
    activeClient?.resetSession()
    activeClient = nil
    isConnecting = false
    isRefreshing = false
    connectedEndpoint = nil
    accessGrade = nil
    commodores = []
    listError = nil
    connectError = nil
    lastUpdatedAt = nil
  }
}

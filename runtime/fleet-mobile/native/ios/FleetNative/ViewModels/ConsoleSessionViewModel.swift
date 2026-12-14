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
  @Published var avatarBook: [String: MongleLook] = [:]
  @Published var isRefreshing: Bool = false
  @Published var listError: String? = nil
  @Published var lastUpdatedAt: Date? = nil

  private var activeClient: PinnedHTTPClient? = nil
  private var sessionGeneration: UInt64 = 0
  private var listGeneration: UInt64 = 0
  private var avatarFetchTask: Task<Void, Never>? = nil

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

      avatarFetchTask?.cancel()
      avatarFetchTask = nil
      activeClient?.resetSession()
      activeClient = attemptClient
      listGeneration &+= 1
      let currentListGeneration = listGeneration
      connectedEndpoint = endpoint
      accessGrade = grade
      commodores = list.orderedCommodores
      avatarBook = [:]
      lastUpdatedAt = Date()
      linkInput = ""
      connectError = nil
      listError = nil
      scheduleAvatarRefresh(
        endpoint: endpoint,
        client: attemptClient,
        sessionGen: attemptGeneration,
        listGen: currentListGeneration
      )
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
      listGeneration &+= 1
      let currentListGeneration = listGeneration
      commodores = list.orderedCommodores
      lastUpdatedAt = Date()
      listError = nil
      scheduleAvatarRefresh(
        endpoint: endpoint,
        client: client,
        sessionGen: expectedGeneration,
        listGen: currentListGeneration
      )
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
    avatarFetchTask?.cancel()
    avatarFetchTask = nil
    sessionGeneration &+= 1
    listGeneration &+= 1
    activeClient?.resetSession()
    activeClient = nil
    isConnecting = false
    isRefreshing = false
    connectedEndpoint = nil
    accessGrade = nil
    commodores = []
    avatarBook = [:]
    listError = nil
    connectError = nil
    lastUpdatedAt = nil
  }

  private func scheduleAvatarRefresh(
    endpoint: ConsoleEndpoint,
    client: PinnedHTTPClient,
    sessionGen: UInt64,
    listGen: UInt64
  ) {
    avatarFetchTask?.cancel()
    avatarFetchTask = Task { [weak self] in
      do {
        let book = try await client.fetchAvatars(endpoint: endpoint)
        guard
          let self,
          !Task.isCancelled,
          self.sessionGeneration == sessionGen,
          self.listGeneration == listGen,
          self.activeClient === client
        else {
          return
        }
        self.avatarBook = book
      } catch {
        // Avatar fetch failure must not escalate to list failure or alter session state.
      }
    }
  }
}

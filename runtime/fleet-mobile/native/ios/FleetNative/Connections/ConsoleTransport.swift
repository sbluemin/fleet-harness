import Foundation

/// Each attempt gets a fresh cookie jar, including when two origins share a port.
protocol ConsoleTransportClient: AnyObject, Sendable {
  var pairingSecret: String? { get }
  func restorePairing(_ secret: String) throws
  func join(target: AccessTarget, deviceName: String) async throws -> ConsoleAccessGrade?
  func resume(endpoint: ConsoleEndpoint, deviceName: String) async throws -> ConsoleAccessGrade?
  func fetchCommodores(endpoint: ConsoleEndpoint) async throws -> CommodoreListResponse
  func fetchRoster(endpoint: ConsoleEndpoint) async throws -> [CommodoreSummary]
  func fetchAvatars(endpoint: ConsoleEndpoint) async throws -> [String: MongleLook]
  func post(endpoint: ConsoleEndpoint, route: ConsoleRoute, body: Data, clientSendId: UUID?,
            request: RequestLifetime) async throws -> ConsoleJSONResponse
  func resetSession()
}

/// Only the two display preferences may be written through this capability.
protocol ConsoleDisplayTransport: Sendable {
  func displaySettings(endpoint: ConsoleEndpoint, change: DisplaySettingsMutationPayload?,
                       request: RequestLifetime) async throws -> ConsoleJSONResponse
}

/// Monitoring can read only the minimized roster, not the POST-only full list.
struct ConsoleRoster: Decodable {
  private struct Row: Decodable {
    enum Run: String, Decodable { case working, waiting, quiet }
    let id: String
    let name: String
    let run: Run
  }
  private let v: Int
  private let commodores: [Row]

  static func decode(_ body: Data) throws -> [CommodoreSummary] {
    guard let roster = try? JSONDecoder().decode(Self.self, from: body), roster.v == 1,
          roster.commodores.count <= 40,
          Set(roster.commodores.map(\.id)).count == roster.commodores.count else {
      throw ConsoleClientError.invalidResponse
    }
    return try roster.commodores.map { row in
      guard !row.id.isEmpty, !row.name.isEmpty else { throw ConsoleClientError.invalidResponse }
      let phase = row.run == .working ? "turn" : "idle"
      let run = CommodoreRunStatus(phase: phase, step: nil, reason: nil, nextWakeAt: nil)
      return CommodoreSummary(commodoreId: row.id, alias: nil, label: row.name, theaters: [],
                              active: row.run != .quiet, run: run, last: nil)
    }
  }
}

extension PinnedHTTPClient: ConsoleTransportClient, ConsoleDisplayTransport {
  var pairingSecret: String? { cookieStore.pairingSecret }
  func restorePairing(_ secret: String) throws { try cookieStore.restorePairing(secret) }
}

protocol ConsoleTransportFactory: Sendable {
  func makeClient(origin: String, port: Int) -> any ConsoleTransportClient
}

struct PinnedConsoleTransportFactory: ConsoleTransportFactory {
  func makeClient(origin: String, port: Int) -> any ConsoleTransportClient {
    PinnedHTTPClient(cookieStore: FleetCookieStore(boundOrigin: origin, boundPort: port))
  }
}

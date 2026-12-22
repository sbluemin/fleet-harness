import Foundation

enum RemoteControlReadRoute: String, CaseIterable, Sendable {
  case browser = "/api/v1/browser/objectives/global/state"
  case computerUse = "/api/v1/objective-use"
  case screenShare = "/api/v1/computer-preview/state"

  /// Monitoring has no approval list to show a handoff in, and the server refuses it every preview.
  var monitoringCanRead: Bool { self == .computerUse }
}

enum ScreenShareFrameResult: Sendable {
  case frame(jpeg: Data, seq: Int, ageMs: Int)
  /// Nothing newer yet, or another request of this session took the wait over.
  case none
  case busy
  /// The host stopped sending this window. Only a new state may start it again.
  case ended
}

@MainActor
protocol RemoteControlTransport: AnyObject {
  var isValid: Bool { get }
  var accessGrade: ConsoleAccessGrade { get }
  func remoteControlRead(_ route: RemoteControlReadRoute) async throws -> ConsoleJSONResponse
  func screenShareFrame(target: String, afterSeq: Int) async throws -> ScreenShareFrameResult
}

extension PinnedHTTPClient {
  /// The server holds a frame request for up to 10 s, longer than an ordinary read may take.
  static let screenShareTimeoutSeconds: TimeInterval = 15
  static let maxScreenShareBytes = 256 * 1024

  /// The same rule the server applies to a target id, so nothing else can reach the query.
  static func screenSharePath(target: String, afterSeq: Int) -> String? {
    guard target.range(of: #"\A[A-Za-z0-9-]{1,64}\z"#, options: .regularExpression) != nil, afterSeq >= 0 else { return nil }
    return "/api/v1/computer-preview/frame?target=\(target)&afterSeq=\(afterSeq)"
  }

  static func screenShareFrame(from response: HTTPResponseData) throws -> ScreenShareFrameResult {
    switch response.statusCode {
    case 200:
      guard let seq = response.firstHeader("x-fleet-preview-seq").flatMap(Int.init), seq > 0,
            response.body.starts(with: [0xFF, 0xD8, 0xFF]) else { throw ConsoleClientError.invalidResponse }
      let age = response.firstHeader("x-fleet-preview-age-ms").flatMap(Int.init) ?? 0
      return .frame(jpeg: response.body, seq: seq, ageMs: max(0, age))
    case 204: return .none
    case 429: return .busy
    case 400, 403, 404, 409: return .ended
    default: throw ConsoleClientError.httpStatus(response.statusCode)
    }
  }
}

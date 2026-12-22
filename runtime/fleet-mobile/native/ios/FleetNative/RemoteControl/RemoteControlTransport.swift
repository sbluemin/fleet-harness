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

enum StopOperatorResult: Equatable, Sendable {
  case stopped
  case notFound
  case forbidden
  case failed(status: Int)
}

enum BrowserPreviewFrameResult: Equatable, Sendable {
  case frame(jpeg: Data)
  case none
  /// `404` (`browser_preview_not_current`): card must be removed immediately and not re-polled until state changes.
  case notCurrent
  case forbidden
}

enum BrowserHandoffExtendResult: Equatable, Sendable {
  /// HTTP 200 accepted. Never treated as confirmed until `WS browser:state` advances `attention.expiresAt`.
  case accepted
  case forbidden
  case failed(status: Int)
}

@MainActor
protocol RemoteControlTransport: AnyObject {
  var isValid: Bool { get }
  var accessGrade: ConsoleAccessGrade { get }
  func remoteControlRead(_ route: RemoteControlReadRoute) async throws -> ConsoleJSONResponse
  func screenShareFrame(target: String, afterSeq: Int) async throws -> ScreenShareFrameResult
  func stopComputerOperator(id: String) async throws -> StopOperatorResult
  func browserPreviewFrame(spaceId: String, participantId: String, tabId: String) async throws -> BrowserPreviewFrameResult
  func extendBrowserHandoff(spaceId: String, extendMs: Int) async throws -> BrowserHandoffExtendResult
}

extension PinnedHTTPClient {
  /// The server holds a frame request for up to 10 s, longer than an ordinary read may take.
  static let screenShareTimeoutSeconds: TimeInterval = 15
  static let maxScreenShareBytes = 256 * 1024

  /// Matches Console `REQUEST_TIMEOUT_MS` (`5000ms`) for single-frame browser preview polling.
  static let browserPreviewTimeoutSeconds: TimeInterval = 5
  static let maxBrowserPreviewBytes = 2 * 1024 * 1024
  static let browserHandoffExtendMs = 120_000

  /// RFC 3986 / JS `encodeURIComponent` unreserved set.
  private static let uriComponentAllowed = CharacterSet(
    charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"
  )

  static func encodeURIComponent(_ value: String) -> String? {
    guard !value.isEmpty,
          value.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value != 0x7F }) else {
      return nil
    }
    return value.addingPercentEncoding(withAllowedCharacters: uriComponentAllowed)
  }

  /// `GET /api/v1/objective-use` requires `X-Fleet-Presence: 1/ios` on full sessions so the host returns
  /// `computerOperators` (and future `browserPreviews`). Monitoring reads never send presence.
  static func remoteControlReadIncludesPresence(
    route: RemoteControlReadRoute,
    accessGrade: ConsoleAccessGrade
  ) -> Bool {
    accessGrade == .full && route == .computerUse
  }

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

  static func stopOperatorBody(id: String) throws -> Data {
    let trimmed = id.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.count <= 256,
          !trimmed.contains("\r"), !trimmed.contains("\n") else {
      throw ConsoleClientError.invalidRequest
    }
    return try JSONSerialization.data(withJSONObject: ["id": trimmed], options: [.sortedKeys])
  }

  static func stopOperatorResult(from response: HTTPResponseData) -> StopOperatorResult {
    switch response.statusCode {
    case 200...299:
      return .stopped
    case 403:
      return .forbidden
    case 404:
      let code = remoteControlErrorCode(from: response.body)
      return code == "operator_not_found" ? .notFound : .failed(status: 404)
    default:
      return .failed(status: response.statusCode)
    }
  }

  static func browserPreviewPath(spaceId: String, participantId: String, tabId: String) -> String? {
    guard spaceId != ".", spaceId != "..",
          let encodedSpace = encodeURIComponent(spaceId),
          let encodedParticipant = encodeURIComponent(participantId),
          let encodedTab = encodeURIComponent(tabId) else {
      return nil
    }
    return "/api/v1/browser/objectives/\(encodedSpace)/preview-frame?participantId=\(encodedParticipant)&tabId=\(encodedTab)"
  }

  static func browserPreviewFrame(from response: HTTPResponseData) throws -> BrowserPreviewFrameResult {
    switch response.statusCode {
    case 200:
      guard response.body.starts(with: [0xFF, 0xD8, 0xFF]) else {
        throw ConsoleClientError.invalidResponse
      }
      return .frame(jpeg: response.body)
    case 204:
      return .none
    case 403:
      return .forbidden
    case 404:
      let code = remoteControlErrorCode(from: response.body)
      if code == "browser_preview_not_current" || code == nil {
        return .notCurrent
      }
      throw ConsoleClientError.httpStatus(404)
    default:
      throw ConsoleClientError.httpStatus(response.statusCode)
    }
  }

  static func browserHandoffExtendBody(spaceId: String, extendMs: Int = browserHandoffExtendMs) throws -> Data {
    let trimmed = spaceId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.count <= 256, extendMs > 0,
          !trimmed.contains("\r"), !trimmed.contains("\n") else {
      throw ConsoleClientError.invalidRequest
    }
    let payload: [String: Any] = [
      "spaceId": trimmed,
      "action": "extend",
      "extendMs": extendMs,
    ]
    return try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
  }

  static func browserHandoffExtendResult(from response: HTTPResponseData) -> BrowserHandoffExtendResult {
    switch response.statusCode {
    case 200...299:
      return .accepted
    case 403:
      return .forbidden
    default:
      return .failed(status: response.statusCode)
    }
  }

  private static func remoteControlErrorCode(from body: Data) -> String? {
    guard !body.isEmpty,
          let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
          let code = (obj["error"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
          !code.isEmpty else {
      return nil
    }
    return code
  }
}

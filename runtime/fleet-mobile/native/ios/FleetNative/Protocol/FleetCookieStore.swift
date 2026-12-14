import Foundation

enum FleetCookieError: Error, Equatable, Sendable {
  case invalidSetCookie
}

/// Memory-only, origin- and port-scoped cookie store enforcing Fleet's strict Set-Cookie policy.
/// Never persists cookies to disk or shares them with URLSession / HTTPCookieStorage.
final class FleetCookieStore: @unchecked Sendable {
  private let lock = NSLock()
  private let boundOrigin: String?
  private let boundPort: Int?
  private var cookiesByName: [String: String] = [:]

  private static let valuePattern = "^[A-Za-z0-9_-]*$"

  init(boundOrigin: String? = nil, boundPort: Int? = nil) {
    self.boundOrigin = boundOrigin
    self.boundPort = boundPort
  }

  var pairingSecret: String? {
    guard let boundPort else { return nil }
    return lock.withLock { cookiesByName[Self.pairingName(boundPort)] }
  }

  func restorePairing(_ secret: String) throws {
    guard boundOrigin != nil, let boundPort, !secret.isEmpty,
          Self.matchesFull(Self.valuePattern, secret) else { throw FleetCookieError.invalidSetCookie }
    lock.withLock { cookiesByName = [Self.pairingName(boundPort): secret] }
  }

  func clear() {
    lock.lock()
    cookiesByName.removeAll()
    lock.unlock()
  }

  func requestHeader(forOrigin origin: String, port: Int) -> String? {
    if let boundOrigin, boundOrigin != origin { return nil }
    if let boundPort, boundPort != port { return nil }
    return requestHeader(forPort: port)
  }

  func requestHeader(forPort port: Int) -> String? {
    if let boundPort, boundPort != port { return nil }
    lock.lock()
    let allowed = Self.allowedNames(forPort: port)
    let orderedNames = [Self.sessionName(port), Self.pairingName(port)]
    var parts: [String] = []
    for name in orderedNames where allowed.contains(name) {
      if let value = cookiesByName[name], !value.isEmpty {
        parts.append("\(name)=\(value)")
      }
    }
    lock.unlock()
    return parts.isEmpty ? nil : parts.joined(separator: "; ")
  }

  func applySetCookieHeaders(_ rawHeaders: [String], origin: String? = nil, port: Int) throws {
    if let boundOrigin, let origin, boundOrigin != origin {
      throw FleetCookieError.invalidSetCookie
    }
    if let boundPort, boundPort != port {
      throw FleetCookieError.invalidSetCookie
    }
    let parsed = try Self.validateSetCookieHeaders(rawHeaders, port: port)
    lock.lock()
    for item in parsed {
      if item.expired {
        cookiesByName.removeValue(forKey: item.name)
      } else {
        cookiesByName[item.name] = item.value
      }
    }
    lock.unlock()
  }

  struct ValidatedCookie: Equatable, Sendable {
    let name: String
    let value: String
    let expired: Bool
  }

  static func validateSetCookieHeaders(_ values: [String], port: Int) throws -> [ValidatedCookie] {
    var seen = Set<String>()
    var out: [ValidatedCookie] = []
    let allowed = allowedNames(forPort: port)

    for value in values {
      let parts = value
        .split(separator: ";", omittingEmptySubsequences: false)
        .map { $0.trimmingCharacters(in: .whitespaces) }
      let pair = (parts.first ?? "")
        .split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
        .map(String.init)
      guard
        pair.count == 2,
        allowed.contains(pair[0]),
        seen.insert(pair[0]).inserted,
        matchesFull(valuePattern, pair[1])
      else {
        throw FleetCookieError.invalidSetCookie
      }

      let cookieName = pair[0]
      let cookieValue = pair[1]

      var attrNames = Set<String>()
      var attrValues: [String: String] = [:]
      for raw in parts.dropFirst() {
        let attr = raw.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
        let name = attr[0].lowercased()
        guard ["httponly", "secure", "samesite", "path", "max-age"].contains(name), !attrNames.contains(name) else {
          throw FleetCookieError.invalidSetCookie
        }
        attrNames.insert(name)
        if attr.count > 1 {
          attrValues[name] = attr[1]
        }
      }

      guard attrNames.contains("httponly"), attrValues["httponly"] == nil else {
        throw FleetCookieError.invalidSetCookie
      }
      guard attrNames.contains("secure"), attrValues["secure"] == nil else {
        throw FleetCookieError.invalidSetCookie
      }
      guard attrValues["samesite"]?.caseInsensitiveCompare("Strict") == .orderedSame else {
        throw FleetCookieError.invalidSetCookie
      }
      guard attrValues["path"] == "/" else {
        throw FleetCookieError.invalidSetCookie
      }

      let maxAge = attrValues["max-age"]
      if attrNames.contains("max-age") {
        guard let maxAge, let parsedAge = Int64(maxAge), parsedAge >= 0 else {
          throw FleetCookieError.invalidSetCookie
        }
      }
      guard maxAge == nil || cookieName == pairingName(port) else {
        throw FleetCookieError.invalidSetCookie
      }
      guard !cookieValue.isEmpty || maxAge == "0" else {
        throw FleetCookieError.invalidSetCookie
      }

      out.append(ValidatedCookie(name: cookieName, value: cookieValue, expired: maxAge == "0" || cookieValue.isEmpty))
    }

    return out
  }

  static func sessionName(_ port: Int) -> String { "fleet_console_session_\(port)" }
  static func pairingName(_ port: Int) -> String { "fleet_console_pairing_\(port)" }
  private static func allowedNames(forPort port: Int) -> Set<String> { [sessionName(port), pairingName(port)] }

  private static func matchesFull(_ pattern: String, _ input: String) -> Bool {
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return false }
    let range = NSRange(input.startIndex..<input.endIndex, in: input)
    guard let match = regex.firstMatch(in: input, options: [], range: range) else { return false }
    return match.range == range
  }
}

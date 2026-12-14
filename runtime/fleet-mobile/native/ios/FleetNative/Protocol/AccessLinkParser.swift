import Foundation

enum AccessLinkError: Error, Equatable, Sendable {
  case invalid
}

enum AccessLinkParser {
  static let maxInputLength = 4096
  private static let expectedKeys: Set<String> = ["v", "endpoint", "token", "fingerprint", "label"]
  private static let tokenPattern = "^[A-Za-z0-9_-]{16,512}$"
  private static let fingerprintPattern = "^[0-9A-F]{64}$"
  private static let codePattern = "^[A-Za-z0-9_-]+$"

  static func parse(_ raw: String) throws -> AccessTarget {
    let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    try require(!value.isEmpty && value.utf16.count <= maxInputLength)
    try require(!containsWhitespaceOrControl(value))

    let uri = try parseLinkUri(value)
    try require(
      uri.scheme.caseInsensitiveCompare("fleet") == .orderedSame
        && uri.host.caseInsensitiveCompare("join") == .orderedSame
        && uri.port == -1
    )
    try require(uri.userInfo == nil && uri.fragment == nil && uri.path.isEmpty)
    try require(uri.queryParameterNames == ["code"] && uri.codeValues.count == 1)
    guard let code = uri.codeValues.first else { throw AccessLinkError.invalid }

    try require(matches(codePattern, code) && code.utf16.count % 4 != 1)
    guard let decodedBytes = decodeBase64Url(padBase64Url(code)) else { throw AccessLinkError.invalid }
    try require(encodeBase64UrlNoPadding(decodedBytes) == code)
    guard let decoded = strictUtf8(decodedBytes) else { throw AccessLinkError.invalid }

    guard let payload = parseJsonObject(decoded) else { throw AccessLinkError.invalid }
    try require(Set(payload.keys) == expectedKeys)
    try require(intValue(payload["v"]) == 1)

    let endpoint = try strictString(payload, "endpoint")
    let token = try strictString(payload, "token")
    let fingerprint = normalizeFingerprint(try strictString(payload, "fingerprint"))
    let label = sanitizeLabel(try strictString(payload, "label"))
    try require(matches(tokenPattern, token) && matches(fingerprintPattern, fingerprint) && !label.isEmpty)

    let parsedEndpoint = try parseEndpoint(endpoint)
    return AccessTarget(
      origin: parsedEndpoint.origin,
      hostname: parsedEndpoint.hostname,
      port: parsedEndpoint.port,
      label: label,
      token: token,
      fingerprint: fingerprint
    )
  }

  static func normalizeFingerprint(_ value: String) -> String {
    String(value.unicodeScalars.filter { isHexDigit($0) }).uppercased()
  }

  // MARK: - Endpoint

  private struct ParsedEndpoint {
    let origin: String
    let hostname: String
    let port: Int
  }

  private static func parseEndpoint(_ value: String) throws -> ParsedEndpoint {
    try require(!value.isEmpty && !containsWhitespaceOrControl(value))
    let uri = try parseGenericUri(value)
    try require(uri.scheme == "https" && uri.rawUserInfo == nil && uri.rawQuery == nil && uri.rawFragment == nil)
    try require(uri.rawPath.isEmpty || uri.rawPath == "/")
    guard let rawHost = uri.host?.lowercased(), !rawHost.isEmpty else { throw AccessLinkError.invalid }
    let host: String
    if rawHost.hasPrefix("[") && rawHost.hasSuffix("]") && rawHost.count >= 2 {
      host = String(rawHost.dropFirst().dropLast())
      try require(isValidIPv6Host(host))
    } else {
      host = rawHost
      try require(!host.contains("[") && !host.contains("]") && !host.contains(":"))
      try require(isValidIPv4OrDNSHost(host))
    }
    let port = uri.port == -1 ? 443 : uri.port
    try require(port >= 1 && port <= 65535)
    let renderedHost = host.contains(":") ? "[\(host)]" : host
    let origin = port == 443 ? "https://\(renderedHost)" : "https://\(renderedHost):\(port)"
    return ParsedEndpoint(origin: origin, hostname: host, port: port)
  }

  private static func isValidIPv6Host(_ host: String) -> Bool {
    guard !host.isEmpty, host.contains(":") else { return false }
    guard matches("^[0-9a-f:.]+$", host) else { return false }
    return CertificatePinning.ipAddressBytes(host)?.count == 16
  }

  private static func isValidIPv4OrDNSHost(_ host: String) -> Bool {
    guard !host.isEmpty, host.utf8.count <= 253 else { return false }
    if CertificatePinning.isIpLiteral(host) {
      return CertificatePinning.ipAddressBytes(host)?.count == 4
    }
    return matches("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$", host)
  }

  private static func parseStrictPort(_ text: String) -> Int {
    guard matches("^[1-9][0-9]{0,4}$", text), let value = Int(text), value >= 1, value <= 65535 else {
      return -2
    }
    return value
  }

  // MARK: - URI Parsers

  private struct LinkUri {
    let scheme: String
    let userInfo: String?
    let host: String
    let port: Int
    let path: String
    let fragment: String?
    let queryParameterNames: Set<String>
    let codeValues: [String]
  }

  private static func parseLinkUri(_ value: String) throws -> LinkUri {
    guard let schemeRange = value.range(of: "://") else { throw AccessLinkError.invalid }
    let scheme = String(value[value.startIndex..<schemeRange.lowerBound])
    try require(!scheme.isEmpty && isValidScheme(scheme))
    var rest = String(value[schemeRange.upperBound...])

    var fragment: String?
    if let hash = rest.firstIndex(of: "#") {
      fragment = String(rest[rest.index(after: hash)...])
      rest = String(rest[rest.startIndex..<hash])
    }

    var query: String?
    if let q = rest.firstIndex(of: "?") {
      query = String(rest[rest.index(after: q)...])
      rest = String(rest[rest.startIndex..<q])
    }

    let authority: String
    let path: String
    if let slash = rest.firstIndex(of: "/") {
      authority = String(rest[rest.startIndex..<slash])
      path = String(rest[slash...])
    } else {
      authority = rest
      path = ""
    }

    var userInfo: String?
    var hostPort = authority
    if let at = authority.lastIndex(of: "@") {
      userInfo = String(authority[authority.startIndex..<at])
      hostPort = String(authority[authority.index(after: at)...])
    }

    var host = hostPort
    var port = -1
    if !hostPort.hasPrefix("[") {
      if let colon = hostPort.lastIndex(of: ":") {
        host = String(hostPort[hostPort.startIndex..<colon])
        let portText = String(hostPort[hostPort.index(after: colon)...])
        port = Int(portText) ?? -2
      }
    }

    var names: Set<String> = []
    var codeValues: [String] = []
    if let query, !query.isEmpty {
      for pair in query.split(separator: "&", omittingEmptySubsequences: false) {
        let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
        let name = String(parts[0])
        names.insert(name)
        if name == "code" {
          codeValues.append(parts.count > 1 ? String(parts[1]) : "")
        }
      }
    }

    return LinkUri(
      scheme: scheme,
      userInfo: userInfo,
      host: host,
      port: port,
      path: path,
      fragment: fragment,
      queryParameterNames: names,
      codeValues: codeValues
    )
  }

  private struct GenericUri {
    let scheme: String?
    let rawUserInfo: String?
    let host: String?
    let port: Int
    let rawPath: String
    let rawQuery: String?
    let rawFragment: String?
  }

  private static func parseGenericUri(_ value: String) throws -> GenericUri {
    guard let schemeRange = value.range(of: "://") else { throw AccessLinkError.invalid }
    let scheme = String(value[value.startIndex..<schemeRange.lowerBound]).lowercased()
    var rest = String(value[schemeRange.upperBound...])

    var fragment: String?
    if let hash = rest.firstIndex(of: "#") {
      fragment = String(rest[rest.index(after: hash)...])
      rest = String(rest[rest.startIndex..<hash])
    }

    var query: String?
    if let q = rest.firstIndex(of: "?") {
      query = String(rest[rest.index(after: q)...])
      rest = String(rest[rest.startIndex..<q])
    }

    let authority: String
    let path: String
    if let slash = rest.firstIndex(of: "/") {
      authority = String(rest[rest.startIndex..<slash])
      path = String(rest[slash...])
    } else {
      authority = rest
      path = ""
    }

    var userInfo: String?
    var hostPort = authority
    if let at = authority.lastIndex(of: "@") {
      userInfo = String(authority[authority.startIndex..<at])
      hostPort = String(authority[authority.index(after: at)...])
    }

    var host: String?
    var port = -1
    if hostPort.hasPrefix("[") {
      guard let close = hostPort.firstIndex(of: "]") else { throw AccessLinkError.invalid }
      host = String(hostPort[hostPort.startIndex...close])
      let after = String(hostPort[hostPort.index(after: close)...])
      if after.hasPrefix(":") {
        port = parseStrictPort(String(after.dropFirst()))
      } else if !after.isEmpty {
        throw AccessLinkError.invalid
      }
    } else if !hostPort.isEmpty {
      if let colon = hostPort.lastIndex(of: ":") {
        host = String(hostPort[hostPort.startIndex..<colon])
        port = parseStrictPort(String(hostPort[hostPort.index(after: colon)...]))
      } else {
        host = hostPort
      }
    }

    return GenericUri(
      scheme: scheme,
      rawUserInfo: userInfo,
      host: host,
      port: port,
      rawPath: path,
      rawQuery: query,
      rawFragment: fragment
    )
  }

  // MARK: - Helpers

  private static func padBase64Url(_ value: String) -> String {
    let remainder = value.count % 4
    let padding = (4 - remainder) % 4
    return value + String(repeating: "=", count: padding)
  }

  private static func decodeBase64Url(_ padded: String) -> [UInt8]? {
    let standard = padded
      .replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    guard let data = Data(base64Encoded: standard) else { return nil }
    return [UInt8](data)
  }

  private static func encodeBase64UrlNoPadding(_ bytes: [UInt8]) -> String {
    Data(bytes).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  private static func strictUtf8(_ bytes: [UInt8]) -> String? {
    var result = ""
    var decoder = UTF8()
    var iterator = bytes.makeIterator()
    while true {
      switch decoder.decode(&iterator) {
      case .scalarValue(let scalar):
        result.unicodeScalars.append(scalar)
      case .emptyInput:
        return result
      case .error:
        return nil
      }
    }
  }

  private static func parseJsonObject(_ text: String) -> [String: Any]? {
    guard let data = text.data(using: .utf8) else { return nil }
    guard let object = try? JSONSerialization.jsonObject(with: data, options: []) else { return nil }
    return object as? [String: Any]
  }

  private static func strictString(_ payload: [String: Any], _ key: String) throws -> String {
    guard let value = payload[key], !(value is NSNumber), let string = value as? String else {
      throw AccessLinkError.invalid
    }
    return string
  }

  private static func intValue(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber else { return nil }
    if CFGetTypeID(number) == CFBooleanGetTypeID() { return nil }
    return number.intValue
  }

  private static func sanitizeLabel(_ value: String) -> String {
    let stripped = String(value.unicodeScalars.filter { !isHiddenLabelChar($0) })
    let collapsed = collapseWhitespace(stripped).trimmingCharacters(in: .whitespaces)
    let units = Array(collapsed.utf16)
    if units.count <= 48 { return collapsed }
    return String(decoding: units.prefix(48), as: UTF16.self)
  }

  private static func containsWhitespaceOrControl(_ value: String) -> Bool {
    for scalar in value.unicodeScalars {
      if scalar.value <= 0x1f || scalar.value == 0x7f || isWhitespaceScalar(scalar) {
        return true
      }
    }
    return false
  }

  private static func isWhitespaceScalar(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.value {
    case 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20:
      return true
    default:
      return scalar.properties.isWhitespace
    }
  }

  private static func isHexDigit(_ scalar: Unicode.Scalar) -> Bool {
    (scalar.value >= 0x30 && scalar.value <= 0x39)
      || (scalar.value >= 0x41 && scalar.value <= 0x46)
      || (scalar.value >= 0x61 && scalar.value <= 0x66)
  }

  private static func isHiddenLabelChar(_ scalar: Unicode.Scalar) -> Bool {
    let v = scalar.value
    return (v <= 0x1f)
      || (v >= 0x7f && v <= 0x9f)
      || (v >= 0x200b && v <= 0x200f)
      || v == 0x2028 || v == 0x2029
      || (v >= 0x202a && v <= 0x202e)
      || (v >= 0x2066 && v <= 0x2069)
  }

  private static func collapseWhitespace(_ value: String) -> String {
    var out = ""
    var inRun = false
    for scalar in value.unicodeScalars {
      if isWhitespaceScalar(scalar) {
        if !inRun {
          out.append(" ")
          inRun = true
        }
      } else {
        out.unicodeScalars.append(scalar)
        inRun = false
      }
    }
    return out
  }

  private static func isValidScheme(_ scheme: String) -> Bool {
    guard let first = scheme.unicodeScalars.first, first.properties.isAlphabetic else { return false }
    for scalar in scheme.unicodeScalars {
      let v = scalar.value
      let isAlnum = (v >= 0x41 && v <= 0x5a) || (v >= 0x61 && v <= 0x7a) || (v >= 0x30 && v <= 0x39)
      if !(isAlnum || v == 0x2b || v == 0x2d || v == 0x2e) { return false }
    }
    return true
  }

  private static func matches(_ pattern: String, _ input: String) -> Bool {
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return false }
    let range = NSRange(input.startIndex..<input.endIndex, in: input)
    guard let match = regex.firstMatch(in: input, options: [], range: range) else { return false }
    return match.range == range
  }

  private static func require(_ condition: Bool) throws {
    if !condition { throw AccessLinkError.invalid }
  }
}

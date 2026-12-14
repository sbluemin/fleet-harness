import Foundation

struct AccessTarget: Equatable, Sendable {
  let origin: String
  let hostname: String
  let port: Int
  let label: String
  let token: String
  let fingerprint: String

  var authority: String {
    let host = hostname.contains(":") ? "[\(hostname)]" : hostname
    return port == 443 ? host : "\(host):\(port)"
  }

  func withoutCredential() -> ConsoleEndpoint {
    ConsoleEndpoint(
      origin: origin,
      hostname: hostname,
      port: port,
      label: label,
      fingerprint: fingerprint
    )
  }
}

struct ConsoleEndpoint: Equatable, Sendable {
  let origin: String
  let hostname: String
  let port: Int
  let label: String
  let fingerprint: String

  var authority: String {
    let host = hostname.contains(":") ? "[\(hostname)]" : hostname
    return port == 443 ? host : "\(host):\(port)"
  }
}

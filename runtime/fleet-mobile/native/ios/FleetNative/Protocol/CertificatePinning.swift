import CryptoKit
import Darwin
import Foundation
import Security

enum CertificatePinError: Error, Equatable, Sendable {
  case missingLeaf
  case notLeaf
  case expired
  case notYetValid
  case hostnameMismatch
  case pinMismatch
}

enum CertificatePinning {
  static func verifyLeaf(
    _ certificate: SecCertificate,
    expectedHostname: String,
    expectedFingerprint: String,
    now: Date = Date()
  ) throws {
    let der = SecCertificateCopyData(certificate) as Data
    try verifyLeafDER(
      [UInt8](der),
      expectedHostname: expectedHostname,
      expectedFingerprint: expectedFingerprint,
      now: now
    )
  }

  static func verifyLeafDER(
    _ der: [UInt8],
    expectedHostname: String,
    expectedFingerprint: String,
    now: Date = Date()
  ) throws {
    guard let fields = X509CertificateParser.parse(der) else {
      throw CertificatePinError.notLeaf
    }
    guard let notBefore = fields.notBefore, let notAfter = fields.notAfter else {
      throw CertificatePinError.notLeaf
    }
    if now > notAfter { throw CertificatePinError.expired }
    if now < notBefore { throw CertificatePinError.notYetValid }
    if !fields.isLeaf { throw CertificatePinError.notLeaf }
    if !hasExactSubjectAlternativeName(fields, expectedHostname) {
      throw CertificatePinError.hostnameMismatch
    }
    if sha256Hex(der) != expectedFingerprint {
      throw CertificatePinError.pinMismatch
    }
  }

  static func sha256Hex(_ der: [UInt8]) -> String {
    SHA256.hash(data: Data(der)).map { String(format: "%02X", $0) }.joined()
  }

  static func isIpLiteral(_ host: String) -> Bool {
    if host.contains(":") { return true }
    let parts = host.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 4 else { return false }
    return parts.allSatisfy { part in
      guard !part.isEmpty, part.allSatisfy(\.isASCII), part.allSatisfy(\.isNumber) else { return false }
      if part.count > 1 && part.first == "0" { return false }
      guard let value = Int(part) else { return false }
      return value >= 0 && value <= 255
    }
  }

  static func ipAddressBytes(_ host: String) -> [UInt8]? {
    var v4 = in_addr()
    if inet_pton(AF_INET, host, &v4) == 1 {
      return withUnsafeBytes(of: &v4) { Array($0) }
    }
    var v6 = in6_addr()
    if inet_pton(AF_INET6, host, &v6) == 1 {
      return withUnsafeBytes(of: &v6) { Array($0) }
    }
    return nil
  }

  private static func hasExactSubjectAlternativeName(_ fields: X509CertificateFields, _ hostname: String) -> Bool {
    if isIpLiteral(hostname) {
      guard let ip = ipAddressBytes(hostname) else { return false }
      return fields.ipSans.contains(ip)
    }
    return fields.dnsSans.contains { $0.caseInsensitiveCompare(hostname) == .orderedSame }
  }
}

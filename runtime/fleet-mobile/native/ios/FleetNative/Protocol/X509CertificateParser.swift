import Foundation

struct X509CertificateFields: Equatable, Sendable {
  let notBefore: Date?
  let notAfter: Date?
  let isLeaf: Bool
  let ipSans: [[UInt8]]
  let dnsSans: [String]
}

enum X509CertificateParser {
  private static let oidBasicConstraints: [UInt8] = [0x55, 0x1D, 0x13]
  private static let oidSubjectAltName: [UInt8] = [0x55, 0x1D, 0x11]

  private struct TLV {
    let tag: UInt8
    let content: [UInt8]
    let end: Int
  }

  static func parse(_ der: [UInt8]) -> X509CertificateFields? {
    guard let cert = read(der, 0), cert.tag == 0x30 else { return nil }
    guard let tbs = read(cert.content, 0), tbs.tag == 0x30 else { return nil }
    let fields = children(tbs.content)
    var idx = 0
    if idx < fields.count, fields[idx].tag == 0xA0 { idx += 1 }
    guard idx + 5 < fields.count else { return nil }
    idx += 1 // serialNumber
    idx += 1 // signature
    idx += 1 // issuer
    let validity = fields[idx]; idx += 1
    idx += 1 // subject
    idx += 1 // subjectPublicKeyInfo

    let extensionsField = fields[idx...].first { $0.tag == 0xA3 }
    let (notBefore, notAfter) = parseValidity(validity)

    var isLeaf = true
    var ipSans: [[UInt8]] = []
    var dnsSans: [String] = []

    if let extensionsField, let extSeq = read(extensionsField.content, 0), extSeq.tag == 0x30 {
      for ext in children(extSeq.content) where ext.tag == 0x30 {
        let parts = children(ext.content)
        guard let oid = parts.first, oid.tag == 0x06 else { continue }
        guard let octet = parts.last(where: { $0.tag == 0x04 }) else { continue }
        if oid.content == oidBasicConstraints {
          isLeaf = !basicConstraintsIsCA(octet.content)
        } else if oid.content == oidSubjectAltName {
          let (ips, dns) = parseSans(octet.content)
          ipSans.append(contentsOf: ips)
          dnsSans.append(contentsOf: dns)
        }
      }
    }

    return X509CertificateFields(
      notBefore: notBefore,
      notAfter: notAfter,
      isLeaf: isLeaf,
      ipSans: ipSans,
      dnsSans: dnsSans
    )
  }

  private static func read(_ bytes: [UInt8], _ start: Int) -> TLV? {
    guard start >= 0, start + 1 < bytes.count else { return nil }
    let tag = bytes[start]
    var i = start + 1
    let first = bytes[i]; i += 1
    var len = 0
    if first < 0x80 {
      len = Int(first)
    } else {
      let n = Int(first & 0x7f)
      guard n >= 1, n <= 4, i + n <= bytes.count else { return nil }
      for _ in 0..<n {
        len = (len << 8) | Int(bytes[i])
        i += 1
      }
    }
    guard i + len <= bytes.count else { return nil }
    return TLV(tag: tag, content: Array(bytes[i..<(i + len)]), end: i + len)
  }

  private static func children(_ content: [UInt8]) -> [TLV] {
    var result: [TLV] = []
    var offset = 0
    while offset < content.count {
      guard let tlv = read(content, offset) else { break }
      result.append(tlv)
      offset = tlv.end
    }
    return result
  }

  private static func parseValidity(_ validity: TLV) -> (Date?, Date?) {
    guard validity.tag == 0x30 else { return (nil, nil) }
    let times = children(validity.content)
    guard times.count >= 2 else { return (nil, nil) }
    return (parseTime(times[0]), parseTime(times[1]))
  }

  private static func parseTime(_ tlv: TLV) -> Date? {
    guard let text = String(bytes: tlv.content, encoding: .ascii) else { return nil }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = TimeZone(identifier: "UTC")
    switch tlv.tag {
    case 0x17:
      formatter.dateFormat = "yyMMddHHmmss'Z'"
    case 0x18:
      formatter.dateFormat = "yyyyMMddHHmmss'Z'"
    default:
      return nil
    }
    return formatter.date(from: text)
  }

  private static func basicConstraintsIsCA(_ octetContent: [UInt8]) -> Bool {
    guard let seq = read(octetContent, 0), seq.tag == 0x30 else { return false }
    for child in children(seq.content) where child.tag == 0x01 {
      return child.content.first == 0xFF
    }
    return false
  }

  private static func parseSans(_ octetContent: [UInt8]) -> (ip: [[UInt8]], dns: [String]) {
    guard let seq = read(octetContent, 0), seq.tag == 0x30 else { return ([], []) }
    var ips: [[UInt8]] = []
    var dns: [String] = []
    for name in children(seq.content) {
      if name.tag == 0x87 {
        ips.append(name.content)
      } else if name.tag == 0x82, let text = String(bytes: name.content, encoding: .ascii) {
        dns.append(text)
      }
    }
    return (ips, dns)
  }
}

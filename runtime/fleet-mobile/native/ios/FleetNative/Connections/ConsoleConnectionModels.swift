import Foundation

enum ConsoleConnectionState: String, Codable, Equatable, Sendable {
  case ready
  case closed
  case unpaired
}

struct ConsoleEntry: Identifiable, Equatable, Sendable {
  let id: String
  var label: String
  var state: ConsoleConnectionState
  let monogram: String
  let toneIndex: Int
  var accessGrade: ConsoleAccessGrade?

  init(
    id: String,
    label: String,
    state: ConsoleConnectionState,
    monogram: String? = nil,
    toneIndex: Int = 0,
    accessGrade: ConsoleAccessGrade? = nil
  ) {
    self.id = id
    self.label = label
    self.state = state
    self.monogram = monogram ?? ConsoleMonogram.letters(for: label)
    self.toneIndex = toneIndex
    self.accessGrade = accessGrade
  }
}

/// Persisted console record stored in Keychain (`ThisDeviceOnly`).
/// Stores only origin, host/port, leaf certificate pin, display label, opaque IDs,
/// connection state, and the long-lived pairing secret.
/// Never stores one-time pairing tokens or ephemeral session cookies.
struct StoredConsoleRecord: Codable, Equatable, Sendable {
  let id: String
  var accountKey: String
  let origin: String
  let hostname: String
  let port: Int
  let fingerprint: String
  var label: String
  var pairingSecret: String?
  var state: ConsoleConnectionState
  var lastAccessGrade: ConsoleAccessGrade?

  var endpoint: ConsoleEndpoint {
    ConsoleEndpoint(
      origin: origin,
      hostname: hostname,
      port: port,
      label: label,
      fingerprint: fingerprint
    )
  }

  func matchesIdentity(origin: String, port: Int, fingerprint: String) -> Bool {
    self.origin == origin && self.port == port && self.fingerprint == fingerprint
  }

  func toEntry() -> ConsoleEntry {
    ConsoleEntry(
      id: id,
      label: label,
      state: state,
      monogram: ConsoleMonogram.letters(for: label),
      toneIndex: ConsoleMonogram.toneIndex(forOrigin: origin),
      accessGrade: lastAccessGrade
    )
  }
}

extension ConsoleAccessGrade: Codable {}

enum ConsoleLabelSanitizer {
  static let maxUTF16Length = 48

  static func sanitize(_ raw: String) -> String {
    let stripped = String(raw.unicodeScalars.filter { !isHiddenScalar($0) })
    let collapsed = collapseWhitespace(stripped).trimmingCharacters(in: .whitespaces)
    let units = Array(collapsed.utf16)
    if units.count <= maxUTF16Length {
      return collapsed
    }
    return String(decoding: units.prefix(maxUTF16Length), as: UTF16.self)
  }

  private static func isHiddenScalar(_ scalar: Unicode.Scalar) -> Bool {
    let v = scalar.value
    return (v <= 0x1F)
      || (v >= 0x7F && v <= 0x9F)
      || (v >= 0x200B && v <= 0x200F)
      || v == 0x2028 || v == 0x2029
      || (v >= 0x202A && v <= 0x202E)
      || (v >= 0x2066 && v <= 0x2069)
  }

  private static func collapseWhitespace(_ value: String) -> String {
    var out = ""
    var inRun = false
    for scalar in value.unicodeScalars {
      if scalar.properties.isWhitespace {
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
}

enum ConsoleMonogram {
  static let paletteCount = 8

  static func letters(for label: String) -> String {
    let trimmed = label.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return "F" }
    let words = trimmed.split(whereSeparator: { $0.isWhitespace })
    if words.count >= 2,
       let first = words[0].first,
       let second = words[1].first {
      return "\(first)\(second)".uppercased()
    }
    let chars = Array(trimmed)
    if chars.count >= 2, chars[0].isASCII && chars[1].isASCII {
      return String(chars.prefix(2)).uppercased()
    }
    return String(chars[0]).uppercased()
  }

  /// Deterministic FNV-1a 32-bit hash over the origin, mapped into 8 visual tones.
  /// The origin itself is never exposed to UI surfaces that only consume `ConsoleEntry`.
  static func toneIndex(forOrigin origin: String) -> Int {
    var hash: UInt32 = 2_166_136_261
    for byte in origin.utf8 {
      hash ^= UInt32(byte)
      hash &*= 16_777_619
    }
    return Int(hash % UInt32(paletteCount))
  }
}

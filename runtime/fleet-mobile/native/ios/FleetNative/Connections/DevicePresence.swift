import Combine
import Foundation

struct PresenceDevice: Identifiable, Equatable, Sendable {
  enum Kind: String, Sendable { case desktop, browser, ios, android }
  enum State: String, Sendable { case online, away }

  let id: String
  let name: String
  let kind: Kind
  let state: State
}

struct PresenceDeviceList: Equatable, Sendable {
  let rev: Int
  let selfId: String
  let devices: [PresenceDevice]
}

/// Decode on the socket reader. Even a malformed list needs its revision so the
/// socket owner can discard stale frames before reporting a row error.
enum PresenceDevicesFrame: Sendable {
  case ignore
  case reject
  case snapshot(rev: Int, list: PresenceDeviceList?)

  init(_ raw: Any) {
    guard let frame = raw as? [String: Any] else { self = .reject; return }
    guard frame["event"] as? String == "presence:devices" else { self = .ignore; return }
    guard frame.count == 2, let data = frame["data"] as? [String: Any],
          let version = Self.positiveInteger(data["v"]) else { self = .reject; return }
    guard version == 1 else { self = .ignore; return }
    guard Set(data.keys) == ["v", "rev", "selfId", "devices"],
          let rev = Self.positiveInteger(data["rev"]) else { self = .reject; return }
    self = .snapshot(rev: rev, list: Self.list(data, rev: rev))
  }

  private static func positiveInteger(_ raw: Any?) -> Int? {
    // JSONSerialization bridges booleans to NSNumber as well.
    guard let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
          let value = Int(exactly: number.doubleValue), (1...9_007_199_254_740_991).contains(value) else { return nil }
    return value
  }

  private static func validID(_ id: String) -> Bool {
    id.utf8.count <= 128 && id.range(of: #"\A[A-Za-z0-9._:-]+\z"#, options: .regularExpression) != nil
  }

  private static func validName(_ name: String) -> Bool {
    // Match JavaScript String.length and trim(), including the byte order mark.
    (1...48).contains(name.utf16.count)
      && !name.unicodeScalars.contains { $0.value < 32 || (127...159).contains($0.value) }
      && name.unicodeScalars.contains { !$0.properties.isWhitespace && $0.value != 0xFEFF }
  }

  private static func list(_ data: [String: Any], rev: Int) -> PresenceDeviceList? {
    guard let selfId = data["selfId"] as? String, validID(selfId),
          let rows = data["devices"] as? [Any], (1...256).contains(rows.count) else { return nil }
    var seen = Set<String>()
    var devices: [PresenceDevice] = []
    for entry in rows {
      guard let row = entry as? [String: Any], row.count == 4,
            let id = row["id"] as? String, validID(id), seen.insert(id).inserted,
            let name = row["name"] as? String, validName(name),
            let rawKind = row["kind"] as? String, let kind = PresenceDevice.Kind(rawValue: rawKind),
            let rawState = row["state"] as? String, let state = PresenceDevice.State(rawValue: rawState) else { return nil }
      devices.append(PresenceDevice(id: id, name: name, kind: kind, state: state))
    }
    guard seen.contains(selfId) else { return nil }
    return PresenceDeviceList(rev: rev, selfId: selfId, devices: devices)
  }
}

@MainActor
final class PresenceDeviceListTracker: ObservableObject {
  enum Result: String { case apply, ignore, reject }

  @Published private(set) var current: PresenceDeviceList?
  var lastRev: Int { current?.rev ?? 0 }
  var supported: Bool { current != nil }

  @discardableResult
  func applyFrame(_ frame: PresenceDevicesFrame) -> Result {
    switch frame {
    case .ignore: return .ignore
    case .reject: return .reject
    case .snapshot(let rev, let list):
      guard rev > lastRev else { return .ignore }
      guard let list else { return .reject }
      current = list
      return .apply
    }
  }

  func reset() {
    current = nil
  }
}

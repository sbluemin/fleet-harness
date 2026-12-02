import Foundation

// 규격 4.1·4.2절 기기 저장소(`shell.storage` 백엔드).
// - Application Support 디렉터리의 단일 파일 `fleet-mobile-device-storage.json`에 원자적(.atomic) 쓰기.
// - iOS UserDefaults에 넣지 않는다(최대 4 MiB).
// - 키 1~256자(C0·DEL 제어 문자 없음), 값 512 KiB 이하, 전체 4 MiB 이하.
// - 상한을 넘는 쓰기는 버리고 기기 로그에 키 이름만 남긴다(값은 절대 기록하지 않는다).
// - 대상을 잊을 때 `c:<id>:` 접두 키를 모두 지운다.
// - 문서 시작 시 `window.__fleetMobileStorage = {v:1, values:{...}}`로 한 번 주입한다.

public final class DeviceStorage {
  public static let fileName = "fleet-mobile-device-storage.json"
  public static let maxKeyLength = 256
  public static let maxValueBytes = 512 * 1024
  public static let maxTotalBytes = 4 * 1024 * 1024

  private let fileURL: URL
  private let lock = NSLock()
  private var values: [String: String] = [:]
  private var totalBytes: Int = 0

  public static func defaultFileURL() -> URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? FileManager.default.temporaryDirectory
    return base.appendingPathComponent(Self.fileName, isDirectory: false)
  }

  public init(fileURL: URL = DeviceStorage.defaultFileURL()) {
    self.fileURL = fileURL
    loadFromDisk()
  }

  public static func isValidKey(_ key: String) -> Bool {
    guard !key.isEmpty, key.utf16.count <= maxKeyLength else { return false }
    return !key.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F })
  }

  public func get(_ key: String) -> String? {
    lock.lock(); defer { lock.unlock() }
    return values[key]
  }

  public func snapshot() -> [String: String] {
    lock.lock(); defer { lock.unlock() }
    return values
  }

  public func currentTotalBytes() -> Int {
    lock.lock(); defer { lock.unlock() }
    return totalBytes
  }

  /// 키를 쓰거나(`value != nil`) 지운다(`value == nil`). 상한 위반 시 쓰지 않고 false를 돌려준다.
  @discardableResult
  public func set(_ key: String, _ value: String?) -> Bool {
    guard Self.isValidKey(key) else {
      FleetLog.storageLimitExceeded(key: "<invalid-key>")
      return false
    }
    lock.lock(); defer { lock.unlock() }

    if let value {
      let valBytes = value.utf8.count
      if valBytes > Self.maxValueBytes {
        FleetLog.storageLimitExceeded(key: key)
        return false
      }
      let keyBytes = key.utf8.count
      let oldEntryBytes = values[key].map { keyBytes + $0.utf8.count } ?? 0
      let newTotal = totalBytes - oldEntryBytes + keyBytes + valBytes
      if newTotal > Self.maxTotalBytes {
        FleetLog.storageLimitExceeded(key: key)
        return false
      }
      if values[key] == value { return true }
      values[key] = value
      totalBytes = newTotal
      persistLocked()
      return true
    } else {
      guard let removed = values.removeValue(forKey: key) else { return true }
      totalBytes = max(0, totalBytes - (key.utf8.count + removed.utf8.count))
      persistLocked()
      return true
    }
  }

  /// 대상 삭제 시 `c:<id>:` 접두 키를 모두 지운다(규격 4.2절). 삭제한 키 수를 돌려준다.
  @discardableResult
  public func removePrefix(_ prefix: String) -> Int {
    guard !prefix.isEmpty else { return 0 }
    lock.lock(); defer { lock.unlock() }
    let matching = values.keys.filter { $0.hasPrefix(prefix) }
    guard !matching.isEmpty else { return 0 }
    for key in matching {
      if let removed = values.removeValue(forKey: key) {
        totalBytes = max(0, totalBytes - (key.utf8.count + removed.utf8.count))
      }
    }
    persistLocked()
    return matching.count
  }

  /// 문서 시작 때 한 번 주입하는 `window.__fleetMobileStorage` 스크립트(규격 4.2절).
  /// JSON 인코딩 후 JS 문자열로 한 번 더 인용해 코드 삽입을 차단한다.
  public func script(gatewayOrigin: String) -> String {
    let snap = snapshot()
    let payload: [String: Any] = ["v": 1, "values": snap]
    let json = (try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]))
      .flatMap { String(data: $0, encoding: .utf8) } ?? "{\"v\":1,\"values\":{}}"
    let literal = Self.jsQuote(json)
    let origin = Self.jsQuote(gatewayOrigin)
    return "(() => { if (window.top !== window || location.origin !== \(origin)) return; "
      + "const v = JSON.parse(\(literal)); "
      + "if (v.values && typeof v.values === \"object\") Object.freeze(v.values); Object.freeze(v); "
      + "Object.defineProperty(window, \"__fleetMobileStorage\", { value: v, configurable: true, enumerable: false, writable: false }); })();"
  }

  // MARK: - Persistence

  private func loadFromDisk() {
    guard let data = try? Data(contentsOf: fileURL),
          let raw = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
    let dict = (raw["values"] as? [String: Any]) ?? [:]
    var loaded: [String: String] = [:]
    var runningBytes = 0
    for (k, v) in dict.sorted(by: { $0.key < $1.key }) {
      guard Self.isValidKey(k), let str = v as? String else { continue }
      let valBytes = str.utf8.count
      guard valBytes <= Self.maxValueBytes else { continue }
      let entryBytes = k.utf8.count + valBytes
      guard runningBytes + entryBytes <= Self.maxTotalBytes else { continue }
      loaded[k] = str
      runningBytes += entryBytes
    }
    values = loaded
    totalBytes = runningBytes
  }

  private func persistLocked() {
    let payload: [String: Any] = ["v": 1, "values": values]
    guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]) else { return }
    let dir = fileURL.deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    do {
      try data.write(to: fileURL, options: [.atomic])
    } catch {
      FleetLog.failed("device-storage-write", String(describing: error))
    }
  }

  private static func jsQuote(_ value: String) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    return (try? encoder.encode(value)).flatMap { String(data: $0, encoding: .utf8) } ?? "\"\""
  }
}

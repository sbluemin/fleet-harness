import Foundation

// 규격 6절 저장 형식(`targets-v4`)과 옛 앱(`targets-v3`)에서의 이행.
// 저장하는 것은 "어디로 갈지 + 어떤 인증서를 믿을지 + 앱 단일 루프백 포트 + closed 여부"뿐이고
// 크리덴셜(쿠키·토큰)은 절대 여기에 저장하지 않는다.
//
// 이행 규칙(규격 6절):
// 1. 같은 suite(`fleet-mobile-target`)의 `targets-v4`가 없고 `targets-v3`가 있으면 한 번 옮긴다.
//    `id`, `origin`, `hostname`, `port`, `label`, `fingerprint`, `renamed`와 순서를 유지하고
//    `active` origin은 해당 대상의 `id`로 바꿔 `preferred`에 넣는다. 대상별 `localHost`/`localPort`는 버린다.
// 2. 자격(`fleet-mobile-cookies`)은 같은 suite에 있으므로 옮기지 않고 그대로 읽고 쓴다.
//    정리할 때 suite를 비우지 않고 `targets-v3` 키만 지운다.
// 3. `targets-v4` 쓰기가 성공한 뒤에만 `targets-v3` 키를 지운다.
//    읽다가 깨진 대상 하나는 건너뛰고 나머지를 살린다.
// 4. 이행은 멱등이다. 중간에 죽어도 다음 실행에서 같은 결과가 나온다.

// SharedPreferences 대신 쓰는 키-값 저장소 추상화. 테스트는 인메모리, 프로덕션은 UserDefaults.
public protocol KeyValueStore: AnyObject {
  func string(forKey key: String) -> String?
  func set(_ value: String?, forKey key: String)
}

public final class InMemoryKeyValueStore: KeyValueStore {
  private let lock = NSLock()
  private var storage: [String: String] = [:]
  public init() {}
  public func string(forKey key: String) -> String? {
    lock.lock(); defer { lock.unlock() }
    return storage[key]
  }
  public func set(_ value: String?, forKey key: String) {
    lock.lock(); defer { lock.unlock() }
    if let value { storage[key] = value } else { storage.removeValue(forKey: key) }
  }
}

public final class UserDefaultsKeyValueStore: KeyValueStore {
  private let defaults: UserDefaults
  // Android의 SharedPreferences("fleet-mobile-target")에 대응하는 앱 프라이빗 스코프.
  public init(suiteName: String = "fleet-mobile-target") {
    defaults = UserDefaults(suiteName: suiteName) ?? .standard
  }
  public func string(forKey key: String) -> String? { defaults.string(forKey: key) }
  public func set(_ value: String?, forKey key: String) {
    if let value { defaults.set(value, forKey: key) } else { defaults.removeObject(forKey: key) }
  }
}

/// 저장된 대상 하나와 그 대상의 불투명 id. id는 설치마다 무작위 UUID이고 origin·host·port·지문에서
/// 유도하지 않는다 — 문서가 아는 대상 식별자는 이것뿐이다(규격 1절·4.2절).
public struct ConsoleRecord: Equatable, Sendable {
  public let id: String
  public let target: PersistedTarget
  /// 사람이 이 기기에서 이름을 바꿨다. 같은 주소를 다시 추가해도 링크의 이름이 이 이름을 덮지 않는다.
  public let renamed: Bool
  /// 서버 주인이 "연결 끊기"(401 reason=reclaimed)로 끊은 대상. reopen 또는 새 링크 add만 지운다.
  public let closed: Bool

  public init(id: String, target: PersistedTarget, renamed: Bool = false, closed: Bool = false) {
    self.id = id
    self.target = target
    self.renamed = renamed
    self.closed = closed
  }
}

public final class TargetStore {
  public static let v4Key = "targets-v4"
  public static let unreadableV4Key = "targets-v4.unreadable"
  public static let legacyV3Key = "targets-v3"
  public static let appHost = "127.0.0.1"

  private let store: KeyValueStore
  private let newId: () -> String
  private let lock = NSLock()
  private var loggedUnreadableV4: String?
  private var loggedUnreadableV3: String?

  public init(store: KeyValueStore, newId: @escaping () -> String = { UUID().uuidString }) {
    self.store = store
    self.newId = newId
  }

  // MARK: - App loopback origin (targets-v4.app)

  /// 앱 단일 루프백 포트(1..65535). 아직 저장 전이면 0.
  public func appPort() -> Int {
    lock.lock(); defer { lock.unlock() }
    return stateLocked().appPort
  }

  /// 저장된 앱 루프백 출처. 포트가 유효 범위(1..65535)일 때만 반환한다.
  public func appOrigin() -> LoopbackIdentity? {
    let port = appPort()
    guard (1...65535).contains(port) else { return nil }
    return LoopbackIdentity(host: Self.appHost, port: port)
  }

  /// 앱 단일 루프백 포트를 targets-v4에 동기 저장한다.
  @discardableResult
  public func setAppPort(_ port: Int) -> Bool {
    guard (0...65535).contains(port) else { return false }
    lock.lock(); defer { lock.unlock() }
    var current = stateLocked()
    current.appHost = Self.appHost
    current.appPort = port
    return writeLocked(current)
  }

  // MARK: - Preferred & listing

  /// 옛 앱의 active에서 이행된 힌트 id(ConnectionSlot.preferred). 새 앱은 갱신하지 않는다.
  public func preferredId() -> String? {
    lock.lock(); defer { lock.unlock() }
    return stateLocked().preferred
  }

  /// 레거시 호환: preferred에 해당하는 대상을 돌려준다.
  public func active() -> PersistedTarget? {
    lock.lock(); defer { lock.unlock() }
    let current = stateLocked()
    guard let pref = current.preferred else { return nil }
    return current.records.first { $0.id == pref }?.target
  }

  public func list() -> [PersistedTarget] {
    lock.lock(); defer { lock.unlock() }
    return stateLocked().records.map(\.target)
  }

  /// 저장 순서 그대로.
  public func records() -> [ConsoleRecord] {
    lock.lock(); defer { lock.unlock() }
    return stateLocked().records
  }

  public func find(_ origin: String) -> PersistedTarget? {
    lock.lock(); defer { lock.unlock() }
    return stateLocked().records.first { $0.target.origin == origin }?.target
  }

  public func find(id: String) -> ConsoleRecord? {
    lock.lock(); defer { lock.unlock() }
    return stateLocked().records.first { $0.id == id }
  }

  // MARK: - Mutations (동기 커밋)

  /// 대상을 추가하거나 같은 origin의 기존 대상을 제자리 갱신한다.
  /// - 기존 id와 순서를 지킨다.
  /// - 사람이 바꾼 이름(`renamed`)은 유지하고, 바꾸지 않은 경우 새 링크 이름을 쓴다.
  /// - 새 링크로 다시 페어링하면 `closed` 표시를 지운다(규격 5.1절).
  /// - `preferred`는 갱신하지 않는다(규격 6절).
  @discardableResult
  public func upsertRecord(_ target: PersistedTarget) -> ConsoleRecord? {
    guard Self.isValidTarget(target) else { return nil }
    lock.lock(); defer { lock.unlock() }
    var current = stateLocked()
    let normalized = Self.withAppLoopback(target, host: current.appHost, port: current.appPort)
    let saved: ConsoleRecord
    if let index = current.records.firstIndex(where: { $0.target.origin == normalized.origin }) {
      let existing = current.records[index]
      let kept = existing.renamed ? normalized.relabeled(existing.target.label) : normalized
      saved = ConsoleRecord(id: existing.id, target: kept, renamed: existing.renamed, closed: false)
      current.records[index] = saved
    } else {
      let id = freshId(excluding: Set(current.records.map(\.id)))
      saved = ConsoleRecord(id: id, target: normalized, renamed: false, closed: false)
      current.records.append(saved)
    }
    return writeLocked(current) ? saved : nil
  }

  @discardableResult
  public func upsert(_ target: PersistedTarget) -> Bool {
    upsertRecord(target) != nil
  }

  /// 불투명 id로 이름을 바꾼다(규격 4.3절 PUT /app/v1/servers/<id>/label).
  @discardableResult
  public func rename(id: String, to label: String) -> ConsoleRecord? {
    guard let name = Self.cleanLabel(label) else { return nil }
    lock.lock(); defer { lock.unlock() }
    var current = stateLocked()
    guard let index = current.records.firstIndex(where: { $0.id == id }) else { return nil }
    let existing = current.records[index]
    let updated = ConsoleRecord(
      id: existing.id,
      target: existing.target.relabeled(name),
      renamed: true,
      closed: existing.closed
    )
    current.records[index] = updated
    return writeLocked(current) ? updated : nil
  }

  /// origin 기준 이름 변경(레거시 호환).
  @discardableResult
  public func rename(_ origin: String, to label: String) -> PersistedTarget? {
    guard let name = Self.cleanLabel(label) else { return nil }
    lock.lock(); defer { lock.unlock() }
    var current = stateLocked()
    guard let index = current.records.firstIndex(where: { $0.target.origin == origin }) else { return nil }
    let existing = current.records[index]
    let renamed = existing.target.relabeled(name)
    current.records[index] = ConsoleRecord(id: existing.id, target: renamed, renamed: true, closed: existing.closed)
    return writeLocked(current) ? renamed : nil
  }

  /// 저장 가능한 이름이면 다듬은 값을, 아니면 nil.
  public static func cleanLabel(_ label: String) -> String? {
    let name = AccessLink.cleanLabel(label)
    return name.isEmpty || name.utf16.count > 48 ? nil : name
  }

  /// 불투명 id로 대상을 지운다. 제거된 레코드를 돌려준다.
  @discardableResult
  public func remove(id: String) -> ConsoleRecord? {
    lock.lock(); defer { lock.unlock() }
    var current = stateLocked()
    guard let index = current.records.firstIndex(where: { $0.id == id }) else { return nil }
    let removed = current.records.remove(at: index)
    if current.preferred == id { current.preferred = nil }
    return writeLocked(current) ? removed : nil
  }

  /// origin 기준 대상 제거(레거시 호환).
  @discardableResult
  public func remove(_ origin: String) -> Bool {
    lock.lock(); defer { lock.unlock() }
    var current = stateLocked()
    guard let index = current.records.firstIndex(where: { $0.target.origin == origin }) else { return false }
    let removed = current.records.remove(at: index)
    if current.preferred == removed.id { current.preferred = nil }
    return writeLocked(current)
  }

  /// 규격 5.1절: 401 reclaimed 시 `closed = true`, reopen 시 `closed = false`를 동기 저장한다.
  @discardableResult
  public func setClosed(id: String, _ closed: Bool) -> Bool {
    lock.lock(); defer { lock.unlock() }
    var current = stateLocked()
    guard let index = current.records.firstIndex(where: { $0.id == id }) else { return false }
    let existing = current.records[index]
    if existing.closed == closed { return true }
    current.records[index] = ConsoleRecord(id: existing.id, target: existing.target, renamed: existing.renamed, closed: closed)
    return writeLocked(current)
  }

  // MARK: - Legacy loopback helpers (임무 4 삭제 전까지 컴파일 유지)

  public func identityFor(_ candidate: AccessTarget, live: PersistedTarget?, hasLiveGateway: Bool, fresh: () -> LoopbackIdentity) -> LoopbackIdentity {
    let stored = find(candidate.origin)
    let occupied = hasLiveGateway && live != nil && stored != nil && live!.loopback == stored!.loopback
    return Self.selectIdentity(candidate, stored, occupied, fresh)
  }

  public func resumeIdentity(_ stored: PersistedTarget, live: PersistedTarget?, hasLiveGateway: Bool, fresh: () -> LoopbackIdentity) -> LoopbackIdentity {
    if hasLiveGateway, let live, live.loopback == stored.loopback { return fresh() }
    return stored.loopback
  }

  public static func selectIdentity(_ candidate: AccessTarget, _ active: PersistedTarget?, _ hasLiveActive: Bool, _ fresh: () -> LoopbackIdentity) -> LoopbackIdentity {
    let sameTarget = active != nil && active!.origin == candidate.origin && active!.fingerprint == candidate.fingerprint
    return (sameTarget && !hasLiveActive) ? active!.loopback : fresh()
  }

  // MARK: - State & v3 -> v4 Migration

  private struct State {
    var appHost: String
    var appPort: Int
    var preferred: String?
    var records: [ConsoleRecord]
  }

  private func stateLocked() -> State {
    // 1. targets-v4가 이미 있으면 그대로 읽는다(멱등).
    if let rawV4 = store.string(forKey: Self.v4Key) {
      if let parsed = Self.readV4State(rawV4) {
        loggedUnreadableV4 = nil
        let materialized = materializeIds(parsed.entries, preferredOrigin: nil, preferredId: parsed.preferred)
        let result = State(
          appHost: parsed.appHost,
          appPort: parsed.appPort,
          preferred: materialized.preferred,
          records: materialized.records
        )
        if materialized.changed {
          _ = writeLocked(result)
        }
        // 이전 실행이 v4 저장 직후 v3 삭제 전에 죽었다면, 읽히지 않는 항목이 없는 v3 키만 정리한다.
        // 통째로 읽히지 않거나 깨진 항목이 있는 옛 키는 그대로 남긴다(규격 6절).
        if let rawV3 = store.string(forKey: Self.legacyV3Key),
           let parsedV3 = Self.readV3State(rawV3),
           parsedV3.unreadableCount == 0 {
          store.set(nil, forKey: Self.legacyV3Key)
        }
        return result
      }
      // 규격 6절: targets-v4 자체가 읽히지 않을 때도 지우지 않고 빈 상태로 동작하다 다음 쓰기에서 덮어쓴다.
      if loggedUnreadableV4 != rawV4 {
        loggedUnreadableV4 = rawV4
        FleetLog.gwStore("v4_unreadable")
      }
      return State(appHost: Self.appHost, appPort: 0, preferred: nil, records: [])
    }

    // 2. targets-v4가 없고 targets-v3가 있으면 한 번 이행한다.
    if let rawV3 = store.string(forKey: Self.legacyV3Key) {
      if let parsed = Self.readV3State(rawV3) {
        loggedUnreadableV3 = nil
        let materialized = materializeIds(parsed.entries, preferredOrigin: parsed.activeOrigin, preferredId: nil)
        let migrated = State(
          appHost: Self.appHost,
          appPort: 0,
          preferred: materialized.preferred,
          records: materialized.records
        )
        // 규격 6절 끝: 출처가 겹치는 항목은 옮긴 것으로 세고, 못 옮긴 것은 읽히지 않는 항목만 센다.
        let migratedAll = parsed.unreadableCount == 0
        if !migratedAll {
          let movedCount = parsed.totalCount - parsed.unreadableCount
          FleetLog.gwStore("legacy_partial \(movedCount)/\(parsed.totalCount)")
        }
        // 규격 6절: targets-v4 쓰기가 성공하고 옛 키의 모든 항목을 옮겼을 때만 targets-v3 키를 지운다.
        if writeLocked(migrated) && migratedAll {
          store.set(nil, forKey: Self.legacyV3Key)
        }
        return migrated
      }
      // 규격 6절: 통째로 파싱되지 않는 옛 키는 지우지 않고 그대로 둔다.
      // targets-v4는 빈 목록으로 써 두고, 쿠키와 옛 키는 보존한다.
      if loggedUnreadableV3 != rawV3 {
        loggedUnreadableV3 = rawV3
        FleetLog.gwStore("legacy_unreadable")
      }
      let empty = State(appHost: Self.appHost, appPort: 0, preferred: nil, records: [])
      _ = writeLocked(empty)
      return empty
    }

    return State(appHost: Self.appHost, appPort: 0, preferred: nil, records: [])
  }

  private struct ParsedEntry {
    let id: String?
    let target: PersistedTarget
    let renamed: Bool
    let closed: Bool
  }

  private struct ParsedV4 {
    let appHost: String
    let appPort: Int
    let preferred: String?
    let entries: [ParsedEntry]
  }

  private struct ParsedV3 {
    let activeOrigin: String?
    let entries: [ParsedEntry]
    let totalCount: Int
    let unreadableCount: Int
  }

  private struct ParsedTargetArray {
    let entries: [ParsedEntry]
    let unreadableCount: Int
  }

  private func materializeIds(
    _ entries: [ParsedEntry],
    preferredOrigin: String?,
    preferredId: String?
  ) -> (records: [ConsoleRecord], preferred: String?, changed: Bool) {
    var taken = Set(entries.compactMap(\.id))
    var changed = false
    let records = entries.map { entry -> ConsoleRecord in
      if let id = entry.id {
        return ConsoleRecord(id: id, target: entry.target, renamed: entry.renamed, closed: entry.closed)
      }
      let id = freshId(excluding: taken)
      taken.insert(id)
      changed = true
      return ConsoleRecord(id: id, target: entry.target, renamed: entry.renamed, closed: entry.closed)
    }
    let resolvedPreferred: String?
    if let preferredOrigin {
      resolvedPreferred = records.first { $0.target.origin == preferredOrigin }?.id
    } else if let preferredId, records.contains(where: { $0.id == preferredId }) {
      resolvedPreferred = preferredId
    } else {
      resolvedPreferred = nil
    }
    return (records, resolvedPreferred, changed)
  }

  private func freshId(excluding taken: Set<String>) -> String {
    while true {
      let id = newId()
      if Self.isValidId(id) && !taken.contains(id) { return id }
    }
  }

  /// 계약·규격의 id 형식: 1~64자 [A-Za-z0-9-].
  public static func isValidId(_ id: String) -> Bool {
    !id.isEmpty && id.utf8.count <= 64 && id.utf8.allSatisfy {
      ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x41 && $0 <= 0x5A) || ($0 >= 0x61 && $0 <= 0x7A) || $0 == 0x2D
    }
  }

  private static func readV4State(_ raw: String) -> ParsedV4? {
    guard
      let data = raw.data(using: .utf8),
      let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let array = object["targets"] as? [Any]
    else { return nil }

    var appHost = Self.appHost
    var appPort = 0
    if let app = object["app"] as? [String: Any] {
      if let h = app["localHost"] as? String, h == Self.appHost { appHost = h }
      if let p = intOf(app["localPort"]), (0...65535).contains(p) { appPort = p }
    }

    let parsed = parseTargetArray(array, appHost: appHost, appPort: appPort, readClosed: true)
    let preferred = object["preferred"] as? String
    return ParsedV4(appHost: appHost, appPort: appPort, preferred: preferred, entries: parsed.entries)
  }

  private static func readV3State(_ raw: String) -> ParsedV3? {
    guard
      let data = raw.data(using: .utf8),
      let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let array = object["targets"] as? [Any]
    else { return nil }

    // v3의 대상별 localHost/localPort는 버린다(규격 6절).
    let parsed = parseTargetArray(array, appHost: Self.appHost, appPort: 0, readClosed: false)
    let activeOrigin = object["active"] as? String
    return ParsedV3(
      activeOrigin: activeOrigin,
      entries: parsed.entries,
      totalCount: array.count,
      unreadableCount: parsed.unreadableCount
    )
  }

  /// 깨진 대상 항목 하나는 건너뛰고 나머지 유효한 대상을 모두 살린다(규격 6절 규칙 3).
  /// 출처가 겹치는 유효 항목은 옮긴 것으로 세고(unreadableCount에 넣지 않음), 읽히지 않는 항목만 못 옮긴 것으로 센다(규격 6절 끝).
  private static func parseTargetArray(_ array: [Any], appHost: String, appPort: Int, readClosed: Bool) -> ParsedTargetArray {
    var entries: [ParsedEntry] = []
    var seenOrigins = Set<String>()
    var seenIds = Set<String>()
    var unreadableCount = 0
    for rawItem in array {
      guard let item = rawItem as? [String: Any],
            let target = readTargetFields(item, appHost: appHost, appPort: appPort),
            isValidTarget(target) else {
        unreadableCount += 1
        continue
      }
      guard seenOrigins.insert(target.origin).inserted else { continue }
      let storedId = (item["id"] as? String).flatMap { isValidId($0) && seenIds.insert($0).inserted ? $0 : nil }
      let renamed = boolOf(item["renamed"]) ?? false
      let closed = readClosed ? (boolOf(item["closed"]) ?? false) : false
      entries.append(ParsedEntry(id: storedId, target: target, renamed: renamed, closed: closed))
    }
    return ParsedTargetArray(entries: entries, unreadableCount: unreadableCount)
  }

  private static func readTargetFields(_ value: [String: Any], appHost: String, appPort: Int) -> PersistedTarget? {
    guard
      let origin = value["origin"] as? String,
      let hostname = value["hostname"] as? String,
      let port = intOf(value["port"]),
      let label = value["label"] as? String,
      let fingerprint = value["fingerprint"] as? String
    else { return nil }
    return PersistedTarget(
      origin: origin,
      hostname: hostname,
      port: port,
      label: label,
      fingerprint: fingerprint,
      loopback: LoopbackIdentity(host: appHost, port: appPort)
    )
  }

  @discardableResult
  private func writeLocked(_ state: State) -> Bool {
    let targets: [[String: Any]] = state.records.map { record in
      let t = record.target
      var entry: [String: Any] = [
        "id": record.id,
        "origin": t.origin,
        "hostname": t.hostname,
        "port": t.port,
        "label": t.label,
        "fingerprint": t.fingerprint,
      ]
      if record.renamed { entry["renamed"] = true }
      if record.closed { entry["closed"] = true }
      return entry
    }
    let object: [String: Any] = [
      "app": ["localHost": state.appHost, "localPort": state.appPort],
      "preferred": state.preferred.map { $0 as Any } ?? NSNull(),
      "targets": targets,
    ]
    guard
      let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
      let json = String(data: data, encoding: .utf8)
    else { return false }
    // 규격 6절: 읽히지 않는 targets-v4를 처음 덮어쓰기 전에 옆 키 targets-v4.unreadable로 한 번 옮겨 둔다.
    // 옆 키에 이미 값이 있으면 덮어쓰지 않는다.
    if let existingV4 = store.string(forKey: Self.v4Key), Self.readV4State(existingV4) == nil {
      if store.string(forKey: Self.unreadableV4Key) == nil {
        store.set(existingV4, forKey: Self.unreadableV4Key)
      }
    }
    store.set(json, forKey: Self.v4Key)
    // 쓰기가 실제로 저장소에 반영되었는지 확인한다(v3 삭제 전 보장).
    let ok = store.string(forKey: Self.v4Key) == json
    if ok { loggedUnreadableV4 = nil }
    return ok
  }

  private static func withAppLoopback(_ target: PersistedTarget, host: String, port: Int) -> PersistedTarget {
    PersistedTarget(
      origin: target.origin,
      hostname: target.hostname,
      port: target.port,
      label: target.label,
      fingerprint: target.fingerprint,
      loopback: LoopbackIdentity(host: host, port: port)
    )
  }

  /// 대상 메타데이터 유효성 검사(v4에는 대상별 localHost/localPort가 없다).
  public static func isValidTarget(_ target: PersistedTarget) -> Bool {
    guard let uri = LocationUri.parse(target.origin) else { return false }
    let port = uri.port == -1 ? 443 : uri.port
    let pathOk = uri.rawPath.isEmpty || uri.rawPath == "/"
    let hostOk = uri.host?.caseInsensitiveCompare(target.hostname) == .orderedSame
    return uri.scheme == "https" && uri.rawUserInfo == nil && uri.rawQuery == nil && uri.rawFragment == nil
      && pathOk && hostOk && port == target.port && (1...65535).contains(target.port)
      && matchesFull("^[0-9A-F]{64}$", target.fingerprint)
      && !target.label.trimmingCharacters(in: .whitespaces).isEmpty && target.label.utf16.count <= 48
  }

  static func isValid(_ target: PersistedTarget) -> Bool {
    isValidTarget(target)
  }

  private static func intOf(_ value: Any?) -> Int? {
    if let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() { return n.intValue }
    return nil
  }

  private static func boolOf(_ value: Any?) -> Bool? {
    if let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() { return n.boolValue }
    return nil
  }

  private static func matchesFull(_ pattern: String, _ input: String) -> Bool {
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return false }
    let range = NSRange(input.startIndex..<input.endIndex, in: input)
    guard let m = regex.firstMatch(in: input, options: [], range: range) else { return false }
    return m.range == range
  }
}

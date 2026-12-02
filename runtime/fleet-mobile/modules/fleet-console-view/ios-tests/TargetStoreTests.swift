import Foundation
import XCTest
@testable import FleetConsoleCore

// 규격 6절(`targets-v4` 저장 형식과 `targets-v3` -> `targets-v4` 이행) 및 TargetStore 동작 검증.
final class TargetStoreTests: XCTestCase {
  private func makeStore() -> (TargetStore, InMemoryKeyValueStore) {
    let kv = InMemoryKeyValueStore()
    return (TargetStore(store: kv), kv)
  }

  private func target(_ origin: String, _ host: String, _ port: Int, label: String = "Console", fp: Character = "A") -> PersistedTarget {
    PersistedTarget(
      origin: origin, hostname: host, port: port, label: label,
      fingerprint: String(repeating: String(fp), count: 64),
      loopback: LoopbackIdentity(host: "127.0.0.1", port: 40000 + port % 1000))
  }

  func testUpsertKeysByOriginAndPreservesIdOrderAndAppPort() throws {
    let kv = InMemoryKeyValueStore()
    var counter = 0
    let deck = TargetStore(store: kv) { counter += 1; return "id-\(counter)" }
    XCTAssertTrue(deck.setAppPort(43210))
    XCTAssertEqual(deck.appPort(), 43210)
    XCTAssertEqual(deck.appOrigin(), LoopbackIdentity(host: "127.0.0.1", port: 43210))

    XCTAssertEqual(deck.upsertRecord(target("https://one.example:1001", "one.example", 1001, label: "One"))?.id, "id-1")
    XCTAssertEqual(deck.upsertRecord(target("https://two.example:1002", "two.example", 1002, label: "Two"))?.id, "id-2")
    XCTAssertEqual(deck.list().count, 2)
    // 새 앱은 preferred를 갱신하지 않는다(규격 6절).
    XCTAssertNil(deck.preferredId())

    // 같은 origin을 다시 추가해도 id와 순서가 유지되고 지문만 갱신된다.
    XCTAssertEqual(deck.upsertRecord(target("https://one.example:1001", "one.example", 1001, label: "One again", fp: "C"))?.id, "id-1")
    XCTAssertEqual(deck.records().map(\.id), ["id-1", "id-2"])
    XCTAssertEqual(deck.find("https://one.example:1001")?.fingerprint, String(repeating: "C", count: 64))
    XCTAssertEqual(deck.find(id: "id-2")?.target.origin, "https://two.example:1002")

    // targets-v4 스키마에 저장되고 대상별 localHost/localPort는 들어가지 않는다.
    let stored = try XCTUnwrap(kv.string(forKey: TargetStore.v4Key))
    let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(stored.utf8)) as? [String: Any])
    let app = try XCTUnwrap(obj["app"] as? [String: Any])
    XCTAssertEqual(app["localHost"] as? String, "127.0.0.1")
    XCTAssertEqual(app["localPort"] as? Int, 43210)
    XCTAssertTrue(obj["preferred"] is NSNull)
    let targets = try XCTUnwrap(obj["targets"] as? [[String: Any]])
    XCTAssertNil(targets[0]["localHost"])
    XCTAssertNil(targets[0]["localPort"])

    // 지웠다가 다시 붙이면 새 id다.
    XCTAssertNotNil(deck.remove(id: "id-1"))
    XCTAssertEqual(deck.upsertRecord(target("https://one.example:1001", "one.example", 1001, label: "One"))?.id, "id-3")
    XCTAssertEqual(deck.records().map(\.id), ["id-2", "id-3"])
  }

  func testMigratesTargetsV3ToV4PreservingOrderLabelsRenamedIdsPreferredAndCookies() throws {
    let kv = InMemoryKeyValueStore()
    let cookieJson = #"{"https://one.example:1001":{"fleet_console_pairing_1001":"pair-a"},"https://two.example:1002":{"fleet_console_pairing_1002":"pair-b"}}"#
    kv.set(cookieJson, forKey: "fleet-mobile-cookies")

    let v3: [String: Any] = [
      "active": "https://two.example:1002",
      "targets": [
        [
          "id": "existing-id-1",
          "origin": "https://one.example:1001",
          "hostname": "one.example",
          "port": 1001,
          "label": "Desk Mac",
          "fingerprint": String(repeating: "A", count: 64),
          "localHost": "127.0.0.1",
          "localPort": 41001,
          "renamed": true,
        ],
        [
          "id": "existing-id-2",
          "origin": "https://two.example:1002",
          "hostname": "two.example",
          "port": 1002,
          "label": "Studio",
          "fingerprint": String(repeating: "B", count: 64),
          "localHost": "127.0.0.1",
          "localPort": 41002,
        ],
      ],
    ]
    kv.set(String(decoding: try JSONSerialization.data(withJSONObject: v3), as: UTF8.self), forKey: TargetStore.legacyV3Key)

    let store = TargetStore(store: kv)
    let records = store.records()
    XCTAssertEqual(records.map(\.id), ["existing-id-1", "existing-id-2"])
    XCTAssertEqual(records.map(\.target.label), ["Desk Mac", "Studio"])
    XCTAssertEqual(records.map(\.renamed), [true, false])
    XCTAssertEqual(records.map(\.closed), [false, false])
    XCTAssertEqual(store.preferredId(), "existing-id-2")
    XCTAssertEqual(store.active()?.origin, "https://two.example:1002")

    // targets-v4 쓰기 성공 후 targets-v3 키만 삭제, 같은 suite의 쿠키 키는 그대로 보존.
    XCTAssertNotNil(kv.string(forKey: TargetStore.v4Key))
    XCTAssertNil(kv.string(forKey: TargetStore.legacyV3Key))
    XCTAssertEqual(kv.string(forKey: "fleet-mobile-cookies"), cookieJson)

    // 새 대상 추가해도 preferred는 옛 active에서 온 값을 유지한다.
    XCTAssertNotNil(store.upsertRecord(target("https://three.example:1003", "three.example", 1003, label: "Three")))
    XCTAssertEqual(store.preferredId(), "existing-id-2")
    // preferred 대상을 지우면 preferred가 nil이 된다.
    XCTAssertNotNil(store.remove(id: "existing-id-2"))
    XCTAssertNil(store.preferredId())
  }

  func testMigrationMintsMissingOrInvalidIdsBeforeResolvingPreferred() throws {
    let kv = InMemoryKeyValueStore()
    let v3: [String: Any] = [
      "active": "https://two.example:1002",
      "targets": [
        ["origin": "https://one.example:1001", "hostname": "one.example", "port": 1001, "label": "One",
         "fingerprint": String(repeating: "A", count: 64), "localHost": "127.0.0.1", "localPort": 41001],
        ["id": "bad id!", "origin": "https://two.example:1002", "hostname": "two.example", "port": 1002, "label": "Two",
         "fingerprint": String(repeating: "B", count: 64), "localHost": "127.0.0.1", "localPort": 41002],
      ],
    ]
    kv.set(String(decoding: try JSONSerialization.data(withJSONObject: v3), as: UTF8.self), forKey: TargetStore.legacyV3Key)

    let first = TargetStore(store: kv)
    let records = first.records()
    XCTAssertEqual(records.count, 2)
    XCTAssertTrue(records.allSatisfy { TargetStore.isValidId($0.id) && UUID(uuidString: $0.id) != nil })
    XCTAssertNotEqual(records[0].id, records[1].id)
    XCTAssertEqual(first.preferredId(), records[1].id)

    // 재구성해도 같은 id와 preferred가 유지된다(멱등).
    let reopened = TargetStore(store: kv)
    XCTAssertEqual(reopened.records().map(\.id), records.map(\.id))
    XCTAssertEqual(reopened.preferredId(), records[1].id)
  }

  func testMigrationSkipsSingleCorruptedTargetAndPreservesValidSiblingsAndLegacyKey() throws {
    var logs: [String] = []
    let logLock = NSLock()
    FleetLog.setGatewaySink { line in
      logLock.lock(); logs.append(line); logLock.unlock()
    }
    defer { FleetLog.setGatewaySink(nil) }

    // 항목 셋 중 하나가 깨진 targets-v3 -> 유효한 둘만 옮겨지고 옛 키는 남으며, 재시작 뒤에도 남아 있다(규격 6절).
    let kv = InMemoryKeyValueStore()
    let v3: [String: Any] = [
      "active": "https://three.example:1003",
      "targets": [
        ["id": "ok-1", "origin": "https://one.example:1001", "hostname": "one.example", "port": 1001, "label": "One",
         "fingerprint": String(repeating: "A", count: 64)],
        ["id": "bad-fp", "origin": "https://two.example:1002", "hostname": "two.example", "port": 1002, "label": "Broken",
         "fingerprint": "not-hex"],
        ["id": "ok-3", "origin": "https://three.example:1003", "hostname": "three.example", "port": 1003, "label": "Three",
         "fingerprint": String(repeating: "C", count: 64)],
      ],
    ]
    let v3Raw = String(decoding: try JSONSerialization.data(withJSONObject: v3), as: UTF8.self)
    kv.set(v3Raw, forKey: TargetStore.legacyV3Key)

    let store = TargetStore(store: kv)
    XCTAssertEqual(store.records().map(\.id), ["ok-1", "ok-3"])
    XCTAssertEqual(store.preferredId(), "ok-3")
    XCTAssertEqual(kv.string(forKey: TargetStore.legacyV3Key), v3Raw, "일부만 옮긴 옛 키는 지우지 않고 남겨야 한다")
    logLock.lock()
    let partialLogs = logs
    logLock.unlock()
    XCTAssertEqual(partialLogs, ["gw store legacy_partial 2/3"])

    // 재시작 뒤 v4를 읽더라도 일부만 옮겨졌던 옛 키는 정리하지 않고 보존한다.
    let reopened = TargetStore(store: kv)
    XCTAssertEqual(reopened.records().map(\.id), ["ok-1", "ok-3"])
    XCTAssertEqual(kv.string(forKey: TargetStore.legacyV3Key), v3Raw)
  }

  func testMigrationDoesNotDeleteV3IfV4WriteFailsAndIsIdempotentAfterCrash() throws {
    // 1. v4 쓰기가 실패하면 v3를 절대 지우지 않는다.
    let failing = FailingV4WriteStore()
    let v3: [String: Any] = [
      "active": "https://one.example:1001",
      "targets": [
        ["id": "keep-1", "origin": "https://one.example:1001", "hostname": "one.example", "port": 1001, "label": "One",
         "fingerprint": String(repeating: "A", count: 64)],
      ],
    ]
    let v3Raw = String(decoding: try JSONSerialization.data(withJSONObject: v3), as: UTF8.self)
    failing.set(v3Raw, forKey: TargetStore.legacyV3Key)
    failing.failV4Writes = true

    let firstAttempt = TargetStore(store: failing)
    XCTAssertEqual(firstAttempt.records().map(\.id), ["keep-1"])
    XCTAssertEqual(failing.string(forKey: TargetStore.legacyV3Key), v3Raw, "v4 쓰기 실패 시 v3를 유지해야 한다")
    XCTAssertNil(failing.string(forKey: TargetStore.v4Key))

    // 2. 다음 실행에서 v4 쓰기가 성공하면 v4가 저장되고 v3만 지워진다.
    failing.failV4Writes = false
    let secondAttempt = TargetStore(store: failing)
    XCTAssertEqual(secondAttempt.records().map(\.id), ["keep-1"])
    XCTAssertNotNil(failing.string(forKey: TargetStore.v4Key))
    XCTAssertNil(failing.string(forKey: TargetStore.legacyV3Key))

    // 3. v4 저장 직후 v3 삭제 전에 죽은 상황(v4와 v3가 모두 있음)에서도 멱등: v4를 우선하고 v3를 정리한다.
    failing.set(v3Raw, forKey: TargetStore.legacyV3Key)
    XCTAssertTrue(secondAttempt.setClosed(id: "keep-1", true))
    let thirdAttempt = TargetStore(store: failing)
    XCTAssertEqual(thirdAttempt.records().first?.closed, true)
    XCTAssertNil(failing.string(forKey: TargetStore.legacyV3Key))
  }

  func testClosedFlagPersistsAcrossRestartAndClearsOnlyOnReopenOrReAdd() throws {
    let kv = InMemoryKeyValueStore()
    let deck = TargetStore(store: kv)
    let rec = try XCTUnwrap(deck.upsertRecord(target("https://one.example:1001", "one.example", 1001, label: "One")))
    XCTAssertFalse(rec.closed)

    XCTAssertTrue(deck.setClosed(id: rec.id, true))
    XCTAssertEqual(TargetStore(store: kv).find(id: rec.id)?.closed, true)

    // rename은 closed를 지우지 않는다.
    XCTAssertNotNil(deck.rename(id: rec.id, to: "Renamed"))
    XCTAssertEqual(TargetStore(store: kv).find(id: rec.id)?.closed, true)

    // reopen(setClosed false)이 지운다.
    XCTAssertTrue(deck.setClosed(id: rec.id, false))
    XCTAssertEqual(TargetStore(store: kv).find(id: rec.id)?.closed, false)

    // 다시 closed를 세운 뒤 새 링크로 upsert(add)하면 closed가 지워지고 기존 id와 renamed 이름이 유지된다.
    XCTAssertTrue(deck.setClosed(id: rec.id, true))
    let repaired = try XCTUnwrap(deck.upsertRecord(target("https://one.example:1001", "one.example", 1001, label: "FromLink", fp: "D")))
    XCTAssertEqual(repaired.id, rec.id)
    XCTAssertEqual(repaired.target.label, "Renamed")
    XCTAssertFalse(repaired.closed)
    XCTAssertEqual(TargetStore(store: kv).find(id: rec.id)?.closed, false)
  }

  func testRenameKeepsPlaceIdAndSurvivesARestart() throws {
    let kv = InMemoryKeyValueStore()
    var counter = 0
    let deck = TargetStore(store: kv) { counter += 1; return "id-\(counter)" }
    deck.upsert(target("https://one.example:1001", "one.example", 1001, label: "One"))
    deck.upsert(target("https://two.example:1002", "two.example", 1002, label: "Two"))
    let renamed = try XCTUnwrap(deck.rename(id: "id-1", to: "  Desk   Mac \u{200B} "))
    XCTAssertEqual(renamed.target.label, "Desk Mac")
    XCTAssertEqual(deck.records().map(\.id), ["id-1", "id-2"])
    XCTAssertEqual(deck.records().first?.renamed, true)
    XCTAssertEqual(deck.records().last?.renamed, false)
    let reopened = TargetStore(store: kv)
    XCTAssertEqual(reopened.find("https://one.example:1001")?.label, "Desk Mac")
    XCTAssertEqual(reopened.records().first?.renamed, true)
  }

  func testRenameRefusesBlankTooLongAndUnknownConsoles() {
    let (deck, _) = makeStore()
    deck.upsert(target("https://one.example:1001", "one.example", 1001, label: "One"))
    let id = deck.records()[0].id
    XCTAssertNil(deck.rename(id: id, to: "   "))
    XCTAssertNil(deck.rename(id: id, to: String(repeating: "가", count: 49)))
    XCTAssertNil(deck.rename(id: "missing-id", to: "Gone"))
    XCTAssertEqual(deck.find(id: id)?.target.label, "One")
    XCTAssertEqual(deck.rename(id: id, to: String(repeating: "가", count: 48))?.target.label.count, 48)
  }

  func testReAddingTheSameAddressKeepsTheNameThePersonChose() {
    let (deck, _) = makeStore()
    deck.upsert(target("https://one.example:1001", "one.example", 1001, label: "One"))
    deck.upsert(target("https://two.example:1002", "two.example", 1002, label: "Two"))
    deck.rename("https://one.example:1001", to: "Desk")
    XCTAssertTrue(deck.upsert(target("https://one.example:1001", "one.example", 1001, label: "From link", fp: "C")))
    XCTAssertEqual(deck.find("https://one.example:1001")?.label, "Desk")
    XCTAssertEqual(deck.find("https://one.example:1001")?.fingerprint, String(repeating: "C", count: 64))
    deck.upsert(target("https://two.example:1002", "two.example", 1002, label: "Two from link"))
    XCTAssertEqual(deck.find("https://two.example:1002")?.label, "Two from link")
    deck.remove("https://one.example:1001")
    deck.upsert(target("https://one.example:1001", "one.example", 1001, label: "Fresh"))
    XCTAssertEqual(deck.find("https://one.example:1001")?.label, "Fresh")
  }

  func testCorruptEntryInV4IsSkippedWithoutDroppingValidSiblings() throws {
    let kv = InMemoryKeyValueStore()
    let deck = TargetStore(store: kv)
    deck.upsert(target("https://one.example:1001", "one.example", 1001, label: "One"))
    deck.upsert(target("https://two.example:1002", "two.example", 1002, label: "Two"))

    let stored = try XCTUnwrap(kv.string(forKey: TargetStore.v4Key))
    var obj = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(stored.utf8)) as? [String: Any])
    var targets = try XCTUnwrap(obj["targets"] as? [[String: Any]])
    targets[0]["fingerprint"] = "not-hex"
    obj["targets"] = targets
    kv.set(String(decoding: try JSONSerialization.data(withJSONObject: obj), as: UTF8.self), forKey: TargetStore.v4Key)

    let reopened = TargetStore(store: kv)
    XCTAssertEqual(reopened.list().map(\.origin), ["https://two.example:1002"])
  }

  /// 규격 6절 끝(추가 6): 통째로 파싱되지 않는 targets-v3 / targets-v4는 지우지 않고 보존하며
  /// 기기 로그에 내용 없이 한 줄(`gw store legacy_unreadable` / `gw store v4_unreadable`)을 남기고 빈 목록으로 동작한다.
  func testUnreadableLegacyV3AndV4ArePreservedWithGatewayLog() throws {
    var logs: [String] = []
    let logLock = NSLock()
    FleetLog.setGatewaySink { line in
      logLock.lock(); logs.append(line); logLock.unlock()
    }
    defer { FleetLog.setGatewaySink(nil) }

    // 1. 깨진 targets-v3: 키가 남고, 빈 목록으로 뜨며, 이후 쓰기·재시작 뒤에도 깨진 옛 키가 지워지지 않는다.
    let kvLegacy = InMemoryKeyValueStore()
    let corruptV3 = "{not-valid-v3-json"
    kvLegacy.set(corruptV3, forKey: TargetStore.legacyV3Key)
    let legacyStore = TargetStore(store: kvLegacy)
    XCTAssertEqual(legacyStore.records(), [])
    XCTAssertEqual(kvLegacy.string(forKey: TargetStore.legacyV3Key), corruptV3, "읽지 못한 targets-v3 키는 지우지 않는다")
    XCTAssertNotNil(kvLegacy.string(forKey: TargetStore.v4Key), "빈 목록 targets-v4가 기록된다")
    XCTAssertTrue(legacyStore.setAppPort(43210))
    XCTAssertEqual(TargetStore(store: kvLegacy).records(), [])
    XCTAssertEqual(kvLegacy.string(forKey: TargetStore.legacyV3Key), corruptV3, "후속 쓰기·재시작 뒤에도 읽지 못한 targets-v3는 남는다")
    logLock.lock()
    let legacyLogs = logs
    logs.removeAll()
    logLock.unlock()
    XCTAssertEqual(legacyLogs, ["gw store legacy_unreadable"])
    XCTAssertFalse(legacyLogs.joined().contains("not-valid-v3-json"))

    // 2. 깨진 targets-v4: 키를 지우지 않고 빈 목록으로 동작하다 다음 쓰기에서 덮어쓴다.
    let kvV4 = InMemoryKeyValueStore()
    let corruptV4 = "{not-valid-v4-json"
    kvV4.set(corruptV4, forKey: TargetStore.v4Key)
    let v4Store = TargetStore(store: kvV4)
    XCTAssertEqual(v4Store.records(), [])
    XCTAssertEqual(kvV4.string(forKey: TargetStore.v4Key), corruptV4, "읽지 못한 targets-v4는 읽기 시점에 지우지 않는다")
    // 반복 읽기는 빈 상태로 동작하고 로그를 중복 남기지 않는다.
    XCTAssertEqual(v4Store.records(), [])
    logLock.lock()
    let v4Logs = logs
    logLock.unlock()
    XCTAssertEqual(v4Logs, ["gw store v4_unreadable"])
    XCTAssertFalse(v4Logs.joined().contains("not-valid-v4-json"))

    // 다음 쓰기에서 정상 v4 JSON으로 덮어쓰기 전에 옆 키 targets-v4.unreadable로 한 번 옮겨 둔다.
    let added = try XCTUnwrap(v4Store.upsertRecord(target("https://one.example:1001", "one.example", 1001, label: "One")))
    XCTAssertEqual(TargetStore(store: kvV4).records().map(\.id), [added.id])
    XCTAssertEqual(kvV4.string(forKey: TargetStore.unreadableV4Key), corruptV4, "처음 덮어쓰기 전에 옆 키로 백업해야 한다")

    // 옆 키에 이미 값이 있으면 이후 다시 깨진 v4를 덮어써도 옆 키를 덮어쓰지 않는다.
    kvV4.set("{second-corrupt-v4", forKey: TargetStore.v4Key)
    _ = v4Store.upsertRecord(target("https://two.example:1002", "two.example", 1002, label: "Two"))
    XCTAssertEqual(kvV4.string(forKey: TargetStore.unreadableV4Key), corruptV4)
  }

  /// 규격 6절 끝(임무 4 사): targets-v3 안에 같은 출처가 중복돼 있어도 옮긴 것으로 세어 옛 키를 지우고
  /// legacy_partial을 찍지 않는다. 못 옮긴 것은 읽히지 않는 항목만 센다.
  func testMigrationCountsDuplicateOriginsAsMigratedAndDeletesLegacyV3() throws {
    var logs: [String] = []
    let logLock = NSLock()
    FleetLog.setGatewaySink { line in
      logLock.lock(); logs.append(line); logLock.unlock()
    }
    defer { FleetLog.setGatewaySink(nil) }

    // 1. 같은 출처 중복만 있는 v3 -> 중복은 옮긴 것으로 세고 v3 키 삭제, legacy_partial 로그 없음.
    let kvDup = InMemoryKeyValueStore()
    let v3Dup: [String: Any] = [
      "active": "https://one.example:1001",
      "targets": [
        ["id": "dup-1", "origin": "https://one.example:1001", "hostname": "one.example", "port": 1001, "label": "OneFirst",
         "fingerprint": String(repeating: "A", count: 64)],
        ["id": "dup-2", "origin": "https://one.example:1001", "hostname": "one.example", "port": 1001, "label": "OneSecond",
         "fingerprint": String(repeating: "B", count: 64)],
        ["id": "ok-2", "origin": "https://two.example:1002", "hostname": "two.example", "port": 1002, "label": "Two",
         "fingerprint": String(repeating: "C", count: 64)],
      ],
    ]
    let v3DupRaw = String(decoding: try JSONSerialization.data(withJSONObject: v3Dup), as: UTF8.self)
    kvDup.set(v3DupRaw, forKey: TargetStore.legacyV3Key)

    let migratedDup = TargetStore(store: kvDup)
    XCTAssertEqual(migratedDup.records().map(\.id), ["dup-1", "ok-2"])
    XCTAssertEqual(migratedDup.records().first?.target.label, "OneFirst")
    XCTAssertNil(kvDup.string(forKey: TargetStore.legacyV3Key), "출처 중복만 있는 targets-v3는 지워져야 한다")
    logLock.lock()
    let dupLogs = logs
    logs.removeAll()
    logLock.unlock()
    XCTAssertTrue(dupLogs.isEmpty, "출처 중복만 있으면 legacy_partial 로그가 찍히면 안 된다: \(dupLogs)")

    // v4가 이미 있을 때 출처 중복만 있는 잔여 v3도 정리된다.
    kvDup.set(v3DupRaw, forKey: TargetStore.legacyV3Key)
    _ = TargetStore(store: kvDup).records()
    XCTAssertNil(kvDup.string(forKey: TargetStore.legacyV3Key))

    // 2. 중복 항목 + 깨진 항목이 섞인 v3 -> 읽힌 2건(중복 포함)/전체 3건으로 세고 v3 키 보존.
    let kvMixed = InMemoryKeyValueStore()
    let v3Mixed: [String: Any] = [
      "active": "https://one.example:1001",
      "targets": [
        ["id": "mix-1", "origin": "https://one.example:1001", "hostname": "one.example", "port": 1001, "label": "One",
         "fingerprint": String(repeating: "A", count: 64)],
        ["id": "mix-dup", "origin": "https://one.example:1001", "hostname": "one.example", "port": 1001, "label": "OneDup",
         "fingerprint": String(repeating: "B", count: 64)],
        ["id": "mix-bad", "origin": "https://bad.example:1003", "hostname": "bad.example", "port": 1003, "label": "Bad",
         "fingerprint": "not-a-valid-fingerprint"],
      ],
    ]
    let v3MixedRaw = String(decoding: try JSONSerialization.data(withJSONObject: v3Mixed), as: UTF8.self)
    kvMixed.set(v3MixedRaw, forKey: TargetStore.legacyV3Key)

    let migratedMixed = TargetStore(store: kvMixed)
    XCTAssertEqual(migratedMixed.records().map(\.id), ["mix-1"])
    XCTAssertEqual(kvMixed.string(forKey: TargetStore.legacyV3Key), v3MixedRaw, "깨진 항목이 있으면 targets-v3를 보존해야 한다")
    logLock.lock()
    let mixedLogs = logs
    logLock.unlock()
    XCTAssertEqual(mixedLogs, ["gw store legacy_partial 2/3"])
  }

  func testResumeIdentityReusesSavedIdentityUnlessTheLiveGatewayHoldsIt() {
    let kv = InMemoryKeyValueStore()
    let deck = TargetStore(store: kv)
    let stored = target("https://one.example:1001", "one.example", 1001)
    let other = target("https://two.example:1002", "two.example", 1002)
    let fresh = LoopbackIdentity(host: "127.0.0.1", port: 49999)

    XCTAssertEqual(deck.resumeIdentity(stored, live: nil, hasLiveGateway: false) { fresh }, stored.loopback)
    XCTAssertEqual(deck.resumeIdentity(stored, live: other, hasLiveGateway: true) { fresh }, stored.loopback)
    XCTAssertEqual(deck.resumeIdentity(stored, live: stored, hasLiveGateway: true) { fresh }, fresh)
  }

  func testLiveSameTargetGetsFreshIdentityButColdRestartReusesPersistedIdentity() {
    let activeIdentity = LoopbackIdentity(host: "127.0.0.1", port: 43871)
    let active = PersistedTarget(
      origin: "https://fleet.example", hostname: "fleet.example", port: 443, label: "Fleet",
      fingerprint: String(repeating: "A", count: 64), loopback: activeIdentity)
    let candidate = AccessTarget(
      origin: "https://fleet.example", hostname: "fleet.example", port: 443, label: "Fleet",
      token: "token-token-token-1", fingerprint: String(repeating: "A", count: 64))
    let freshIdentity = LoopbackIdentity(host: "127.0.0.1", port: 43872)
    XCTAssertEqual(TargetStore.selectIdentity(candidate, active, false) { freshIdentity }, activeIdentity)
    XCTAssertEqual(TargetStore.selectIdentity(candidate, active, true) { freshIdentity }, freshIdentity)
  }

  func testStableLoopbackOriginsAreHostScopedAndHttps() {
    let restored = LoopbackIdentity(host: "127.0.0.1", port: 43871)
    let candidate = LoopbackIdentity(host: "127.0.0.1", port: 43872)
    XCTAssertEqual(restored.origin, "https://127.0.0.1:43871")
    XCTAssertNotEqual(restored, candidate)
  }
}

private final class FailingV4WriteStore: KeyValueStore {
  private var data: [String: String] = [:]
  var failV4Writes = false
  func string(forKey key: String) -> String? { data[key] }
  func set(_ value: String?, forKey key: String) {
    if failV4Writes && key == TargetStore.v4Key { return }
    if let value { data[key] = value } else { data.removeValue(forKey: key) }
  }
}

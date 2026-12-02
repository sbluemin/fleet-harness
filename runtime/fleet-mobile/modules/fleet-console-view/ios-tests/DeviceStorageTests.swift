import Foundation
import JavaScriptCore
import XCTest
@testable import FleetConsoleCore

final class DeviceStorageTests: XCTestCase {
  private var tempDir: URL!

  override func setUpWithError() throws {
    tempDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("fleet-device-storage-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    FleetLog.setStorageDropSink(nil)
    if let tempDir { try? FileManager.default.removeItem(at: tempDir) }
  }

  private func fileURL() -> URL {
    tempDir.appendingPathComponent(DeviceStorage.fileName)
  }

  func testAtomicPersistenceAndPrefixRemovalOnForget() throws {
    let url = fileURL()
    let storage = DeviceStorage(fileURL: url)
    XCTAssertTrue(storage.set("fleet-console.theme-hint", "dark"))
    XCTAssertTrue(storage.set("c:srv-1:fleet-console.sidebar", "closed"))
    XCTAssertTrue(storage.set("c:srv-1:fleet.draft", "hello"))
    XCTAssertTrue(storage.set("c:srv-2:fleet-console.sidebar", "open"))

    // 디스크에서 새로 읽어도 그대로 남아야 한다.
    let reloaded = DeviceStorage(fileURL: url)
    XCTAssertEqual(reloaded.get("fleet-console.theme-hint"), "dark")
    XCTAssertEqual(reloaded.get("c:srv-1:fleet-console.sidebar"), "closed")
    XCTAssertEqual(reloaded.get("c:srv-2:fleet-console.sidebar"), "open")

    // 대상을 잊을 때 c:<id>: 접두 키만 지우고 기기 키와 다른 대상 키는 보존한다.
    XCTAssertEqual(reloaded.removePrefix("c:srv-1:"), 2)
    XCTAssertNil(reloaded.get("c:srv-1:fleet-console.sidebar"))
    XCTAssertNil(reloaded.get("c:srv-1:fleet.draft"))
    XCTAssertEqual(reloaded.get("fleet-console.theme-hint"), "dark")
    XCTAssertEqual(reloaded.get("c:srv-2:fleet-console.sidebar"), "open")

    let afterPurge = DeviceStorage(fileURL: url)
    XCTAssertNil(afterPurge.get("c:srv-1:fleet-console.sidebar"))
    XCTAssertEqual(afterPurge.get("c:srv-2:fleet-console.sidebar"), "open")

    // null(nil)로 개별 키 삭제.
    XCTAssertTrue(afterPurge.set("c:srv-2:fleet-console.sidebar", nil))
    XCTAssertNil(DeviceStorage(fileURL: url).get("c:srv-2:fleet-console.sidebar"))
  }

  func testEnforcesKeyValueAndTotalLimitsAndLogsKeyNameOnly() throws {
    var droppedKeys: [String] = []
    FleetLog.setStorageDropSink { droppedKeys.append($0) }

    let storage = DeviceStorage(fileURL: fileURL())

    // 잘못된 키(빈 키, 257자, 제어 문자) 거부
    XCTAssertFalse(storage.set("", "x"))
    XCTAssertFalse(storage.set(String(repeating: "k", count: 257), "x"))
    XCTAssertFalse(storage.set("bad\nkey", "x"))
    XCTAssertTrue(storage.set(String(repeating: "k", count: 256), "ok"))

    // 값 상한: 512 KiB 허용, 512 KiB + 1 거부(로그에는 키 이름만)
    let exact512 = String(repeating: "a", count: DeviceStorage.maxValueBytes)
    let over512 = String(repeating: "b", count: DeviceStorage.maxValueBytes + 1)
    XCTAssertTrue(storage.set("key-exact", exact512))
    droppedKeys.removeAll()
    XCTAssertFalse(storage.set("key-too-big", over512))
    XCTAssertNil(storage.get("key-too-big"))
    XCTAssertEqual(droppedKeys, ["key-too-big"])

    // 전체 4 MiB 상한 테스트: 512 KiB * 7개 더 넣으면 8 * 512 KiB = 4 MiB 근처에서 초과
    let fresh = DeviceStorage(fileURL: tempDir.appendingPathComponent("quota.json"))
    let chunk = String(repeating: "z", count: DeviceStorage.maxValueBytes - 16)
    for i in 0..<8 {
      XCTAssertTrue(fresh.set(String(format: "k%02d", i), chunk), "chunk \(i) should fit under 4 MiB")
    }
    droppedKeys.removeAll()
    XCTAssertFalse(fresh.set("k-overflow", String(repeating: "q", count: 2048)))
    XCTAssertNil(fresh.get("k-overflow"))
    XCTAssertEqual(droppedKeys, ["k-overflow"])

    // 기존 키를 같은 크기로 덮어쓰는 것은 4 MiB 이내이므로 허용된다.
    XCTAssertTrue(fresh.set("k00", chunk))
    // 삭제하면 공간이 돌아온다.
    XCTAssertTrue(fresh.set("k00", nil))
    XCTAssertTrue(fresh.set("k-after-free", String(repeating: "q", count: 2048)))
  }

  func testDocumentStartScriptInjectsDoubleQuotedFrozenStorageForExactOriginOnly() throws {
    let storage = DeviceStorage(fileURL: fileURL())
    let nasty = "\"); alert(1); (\"</script>"
    XCTAssertTrue(storage.set("fleet-console.note", nasty))

    let script = storage.script(gatewayOrigin: "https://127.0.0.1:41234")
    XCTAssertFalse(script.contains(nasty))

    // 정확한 앱 출처에서만 주입
    let ctx = JSContext()!
    var jsError: String?
    ctx.exceptionHandler = { _, v in jsError = v?.toString() }
    ctx.evaluateScript("globalThis.window = globalThis; window.top = window; globalThis.location = { origin: 'https://127.0.0.1:41234' };")
    ctx.evaluateScript(script)
    XCTAssertNil(jsError)
    XCTAssertEqual(ctx.evaluateScript("window.__fleetMobileStorage.v")?.toInt32(), 1)
    XCTAssertEqual(ctx.evaluateScript("window.__fleetMobileStorage.values['fleet-console.note']")?.toString(), nasty)
    XCTAssertTrue(ctx.evaluateScript("Object.isFrozen(window.__fleetMobileStorage)")?.toBool() == true)
    XCTAssertTrue(ctx.evaluateScript("Object.isFrozen(window.__fleetMobileStorage.values)")?.toBool() == true)

    // 다른 출처에서는 주입되지 않음
    let foreign = JSContext()!
    foreign.evaluateScript("globalThis.window = globalThis; window.top = window; globalThis.location = { origin: 'https://evil.example' };")
    foreign.evaluateScript(script)
    XCTAssertTrue(foreign.evaluateScript("window.__fleetMobileStorage === undefined")?.toBool() == true)
  }

  func testStorageStartScriptSyncCoalescesBurstsAndReloadSeesLastValue() throws {
    let origin = "https://127.20.30.40:44443"
    let url = fileURL()
    let store = DeviceStorage(fileURL: url)

    final class ScheduledEntry {
      let delayMs: Int
      let task: () -> Void
      var cancelled = false
      init(delayMs: Int, task: @escaping () -> Void) {
        self.delayMs = delayMs
        self.task = task
      }
    }

    var scheduled: [ScheduledEntry] = []
    var installedScripts: [String] = []

    let sync = StorageStartScriptSync(
      store: store,
      schedule: { delayMs, task in
        let entry = ScheduledEntry(delayMs: delayMs, task: task)
        scheduled.append(entry)
        return { entry.cancelled = true }
      },
      onScriptReady: { readyOrigin, script in
        XCTAssertEqual(readyOrigin, origin)
        installedScripts.append(script)
      }
    )

    func evalValues(_ script: String) -> [String: String] {
      let ctx = JSContext()!
      var jsError: String?
      ctx.exceptionHandler = { _, v in jsError = v?.toString() }
      ctx.evaluateScript("globalThis.window = globalThis; window.top = window; globalThis.location = { origin: '\(origin)' };")
      ctx.evaluateScript(script)
      XCTAssertNil(jsError)
      return (ctx.evaluateScript("window.__fleetMobileStorage.values")?.toDictionary() as? [String: String]) ?? [:]
    }

    // 초기 부팅 워밍업은 빈 저장소를 본다.
    let initialScript = sync.scriptForReload(origin: origin)
    XCTAssertTrue(evalValues(initialScript).isEmpty)

    // 연속 쓰기 N=25회 -> 즉시 설치 0건, 300ms(>=250ms) 묶음 타이머 1건만 남아 마지막 값으로 1회 설치.
    for i in 0..<25 {
      XCTAssertTrue(store.set("c:srv-1:draft", "draft-\(i)"))
      sync.markDirty(origin: origin)
    }
    XCTAssertEqual(installedScripts.count, 0)
    XCTAssertTrue(scheduled.allSatisfy { $0.delayMs >= StorageStartScriptSync.minCoalesceMs })
    XCTAssertEqual(scheduled.filter { $0.cancelled }.count, 24)
    XCTAssertEqual(scheduled.filter { !$0.cancelled }.count, 1)

    scheduled.filter { !$0.cancelled }.forEach { $0.task() }
    XCTAssertEqual(installedScripts.count, 1)
    XCTAssertEqual(evalValues(installedScripts[0])["c:srv-1:draft"], "draft-24")

    // 같은 값 재쓰기는 버전을 올리지 않는다.
    let versionBeforeNoop = store.currentVersion()
    XCTAssertTrue(store.set("c:srv-1:draft", "draft-24"))
    XCTAssertEqual(store.currentVersion(), versionBeforeNoop)

    // 연속 쓰기 N=12회 직후 타이머 만료 전에 retry 재적재가 들어온 경우:
    // 비재적재 갱신(cachedOrBuild)은 직전 캐시를 재사용하고, scriptForReload는 마지막 값(reload-11)을 즉시 돌려준다.
    scheduled.removeAll()
    installedScripts.removeAll()
    for i in 0..<12 {
      XCTAssertTrue(store.set("c:srv-1:draft", "reload-\(i)"))
      sync.markDirty(origin: origin)
    }
    XCTAssertEqual(installedScripts.count, 0)
    XCTAssertEqual(evalValues(sync.cachedOrBuild(origin: origin))["c:srv-1:draft"], "draft-24")

    let reloadedScript = sync.scriptForReload(origin: origin)
    XCTAssertEqual(evalValues(reloadedScript)["c:srv-1:draft"], "reload-11")
    XCTAssertTrue(scheduled.allSatisfy { $0.cancelled })

    // 취소된 옛 타이머가 늦게 겹쳐 실행돼도 중복 설치가 일어나면 안 된다.
    scheduled.forEach { $0.task() }
    XCTAssertEqual(installedScripts.count, 0)

    // teardown(close) 뒤에는 타이머/설치가 멈추되, 이미 큐에 남은 저장소 쓰기는 디스크에 정상 보존된다.
    sync.close()
    scheduled.removeAll()
    XCTAssertTrue(store.set("c:srv-1:draft", "persisted-during-teardown"))
    sync.markDirty(origin: origin)
    XCTAssertEqual(scheduled.count, 0)
    XCTAssertEqual(installedScripts.count, 0)
    XCTAssertEqual(DeviceStorage(fileURL: url).get("c:srv-1:draft"), "persisted-during-teardown")
  }
}

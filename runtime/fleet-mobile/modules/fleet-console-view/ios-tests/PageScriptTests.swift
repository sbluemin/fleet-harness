import Foundation
import JavaScriptCore
import XCTest
@testable import FleetConsoleCore

// 셸이 WKWebView에 주입하는 스크립트(규격 4.2·5.1절)를 실제 JavaScriptCore 엔진에서 실행해 검증한다:
// - 주 프레임 + 정확한 앱 출처 가드(서브프레임·타 출처는 무변경·무발행)
// - JSON 이중 인용(라벨·값의 따옴표/스크립트 종료 문자열 이스케이프)
// - Object.freeze 불변성 및 이벤트 전용 스크립트의 window.* 전역 미오염
final class PageScriptTests: XCTestCase {
  private final class Page {
    let context = JSContext()!
    var exceptions: [String] = []

    init(origin: String, isTopFrame: Bool = true) {
      context.exceptionHandler = { [weak self] _, value in self?.exceptions.append(value?.toString() ?? "?") }
      context.evaluateScript("""
      const listeners = {};
      globalThis.window = globalThis;
      window.top = \(isTopFrame ? "window" : "{}");
      globalThis.location = { origin: \(Self.quote(origin)) };
      window.addEventListener = (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); };
      window.removeEventListener = (type, fn) => { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); };
      window.dispatchEvent = (event) => { (listeners[event.type] || []).slice().forEach((fn) => fn(event)); return true; };
      globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };
      globalThis.__events = {};
      for (const name of ['fleet-mobile-appearance', 'fleet-mobile-servers', 'fleet-mobile-call', 'fleet-mobile-lifecycle', 'fleet-mobile-link-result']) {
        __events[name] = [];
        window.addEventListener(name, (e) => __events[name].push(e.detail));
      }
      """)
    }

    func run(_ script: String) { context.evaluateScript(script) }
    func value(_ expression: String) -> JSValue { context.evaluateScript(expression) }

    static func quote(_ value: String) -> String {
      String(data: try! JSONEncoder().encode(value), encoding: .utf8)!
    }
  }

  func testAppearanceStorageAndServersScriptsFreezeGlobalsAndGuardOriginAndFrame() throws {
    let origin = "https://127.0.0.1:41234"
    let dangerousLabel = "\"); alert(1); (\"</script>"

    let appearanceScript = AppearanceBridge.appScript(
      Appearance(colorMode: .dark, fontScale: .large),
      systemDark: true,
      systemFontScale: 1.25,
      appVersion: "1.2.3",
      insets: AppearanceInsets(top: 59, right: 0, bottom: 34, left: 0),
      gatewayOrigin: origin
    )

    let storage = DeviceStorage(fileURL: FileManager.default.temporaryDirectory.appendingPathComponent("page-script-\(UUID().uuidString).json"))
    XCTAssertTrue(storage.set("fleet.theme", dangerousLabel))
    let storageScript = storage.script(gatewayOrigin: origin)

    let kv = InMemoryKeyValueStore()
    let store = TargetStore(store: kv)
    let rec = try XCTUnwrap(store.upsertRecord(PersistedTarget(
      origin: "https://remote.example:7443",
      hostname: "remote.example",
      port: 7443,
      label: dangerousLabel,
      fingerprint: String(repeating: "A", count: 64),
      loopback: LoopbackIdentity(host: "127.0.0.1", port: 0)
    )))
    let serversScript = ServersBridge.script(
      MobileServersSnapshot(preferred: rec.id, servers: [ServerPresentationItem.from(record: rec, state: .ready)]),
      gatewayOrigin: origin
    )

    // 1. 주 프레임 + 정확한 앱 출처에서는 전역 주입·Object.freeze·이벤트 발행이 모두 동작한다.
    let page = Page(origin: origin, isTopFrame: true)
    page.run(appearanceScript)
    page.run(storageScript)
    page.run(serversScript)
    XCTAssertEqual(page.exceptions, [])

    XCTAssertEqual(page.value("window.__fleetMobileAppearance.colorMode").toString(), "dark")
    XCTAssertEqual(page.value("window.__fleetMobileAppearance.systemFontScale").toDouble(), 1.25)
    XCTAssertTrue(page.value("Object.isFrozen(window.__fleetMobileAppearance)").toBool())
    XCTAssertTrue(page.value("Object.isFrozen(window.__fleetMobileAppearance.insets)").toBool())
    XCTAssertEqual(page.value("__events['fleet-mobile-appearance'].length").toInt32(), 1)

    XCTAssertEqual(page.value("window.__fleetMobileStorage.values['fleet.theme']").toString(), dangerousLabel)
    XCTAssertTrue(page.value("Object.isFrozen(window.__fleetMobileStorage)").toBool())
    XCTAssertTrue(page.value("Object.isFrozen(window.__fleetMobileStorage.values)").toBool())

    XCTAssertEqual(page.value("window.__fleetMobileServers.preferred").toString(), rec.id)
    XCTAssertEqual(page.value("window.__fleetMobileServers.servers[0].label").toString(), dangerousLabel)
    XCTAssertTrue(page.value("Object.isFrozen(window.__fleetMobileServers)").toBool())
    XCTAssertTrue(page.value("Object.isFrozen(window.__fleetMobileServers.servers[0])").toBool())
    XCTAssertEqual(page.value("__events['fleet-mobile-servers'].length").toInt32(), 1)

    // 2. 다른 출처 또는 서브프레임에서는 전역도 이벤트도 전혀 실행되지 않는다.
    let foreign = Page(origin: "https://127.0.0.1:41235", isTopFrame: true)
    foreign.run(appearanceScript)
    foreign.run(storageScript)
    foreign.run(serversScript)
    XCTAssertEqual(foreign.exceptions, [])
    XCTAssertTrue(foreign.value("window.__fleetMobileAppearance === undefined").toBool())
    XCTAssertTrue(foreign.value("window.__fleetMobileStorage === undefined").toBool())
    XCTAssertTrue(foreign.value("window.__fleetMobileServers === undefined").toBool())
    XCTAssertEqual(foreign.value("__events['fleet-mobile-servers'].length").toInt32(), 0)

    let iframe = Page(origin: origin, isTopFrame: false)
    iframe.run(appearanceScript)
    iframe.run(storageScript)
    iframe.run(serversScript)
    XCTAssertEqual(iframe.exceptions, [])
    XCTAssertTrue(iframe.value("window.__fleetMobileAppearance === undefined").toBool())
    XCTAssertTrue(iframe.value("window.__fleetMobileStorage === undefined").toBool())
    XCTAssertTrue(iframe.value("window.__fleetMobileServers === undefined").toBool())
  }

  func testEventOnlyScriptsDeliverFrozenDetailsWithoutAddingGlobals() throws {
    let origin = "https://127.0.0.1:41234"
    let callScript = try XCTUnwrap(ServersBridge.callEventScript(requestId: "req-42", gatewayOrigin: origin))
    let lifecycleScript = try XCTUnwrap(ServersBridge.lifecycleEventScript(type: "online", gatewayOrigin: origin))
    let linkOkScript = try XCTUnwrap(ServersBridge.linkResultEventScript(
      OsLinkResultEvent(result: .ok(id: "srv-1"), seq: 1),
      gatewayOrigin: origin
    ))
    let linkFailScript = try XCTUnwrap(ServersBridge.linkResultEventScript(
      OsLinkResultEvent(result: .failed(reason: "too_many_attempts", retryAfterSeconds: 30), seq: 2),
      gatewayOrigin: origin
    ))

    let page = Page(origin: origin, isTopFrame: true)
    page.run(callScript)
    page.run(lifecycleScript)
    page.run(linkOkScript)
    page.run(linkFailScript)
    XCTAssertEqual(page.exceptions, [])

    XCTAssertEqual(page.value("__events['fleet-mobile-call'][0].request").toString(), "req-42")
    XCTAssertTrue(page.value("Object.isFrozen(__events['fleet-mobile-call'][0])").toBool())
    XCTAssertEqual(page.value("__events['fleet-mobile-lifecycle'][0].type").toString(), "online")

    XCTAssertEqual(page.value("__events['fleet-mobile-link-result'].length").toInt32(), 2)
    XCTAssertTrue(page.value("__events['fleet-mobile-link-result'][0].ok").toBool())
    XCTAssertEqual(page.value("__events['fleet-mobile-link-result'][0].id").toString(), "srv-1")
    XCTAssertEqual(page.value("__events['fleet-mobile-link-result'][0].seq").toInt32(), 1)
    XCTAssertFalse(page.value("__events['fleet-mobile-link-result'][1].ok").toBool())
    XCTAssertEqual(page.value("__events['fleet-mobile-link-result'][1].reason").toString(), "too_many_attempts")
    XCTAssertEqual(page.value("__events['fleet-mobile-link-result'][1].retryAfterSeconds").toInt32(), 30)
    XCTAssertEqual(page.value("__events['fleet-mobile-link-result'][1].seq").toInt32(), 2)
    XCTAssertTrue(page.value("Object.isFrozen(__events['fleet-mobile-link-result'][1])").toBool())

    // 이벤트 전용 스크립트는 window.* 전역을 만들지 않는다.
    XCTAssertTrue(page.value("Object.keys(window).filter((k) => k.startsWith('__fleetMobile')).length === 0").toBool())

    // 타 출처에서는 아무 이벤트도 전달되지 않는다.
    let foreign = Page(origin: "https://127.0.0.1:49999", isTopFrame: true)
    foreign.run(callScript)
    foreign.run(lifecycleScript)
    foreign.run(linkOkScript)
    XCTAssertEqual(foreign.value("__events['fleet-mobile-call'].length").toInt32(), 0)
    XCTAssertEqual(foreign.value("__events['fleet-mobile-lifecycle'].length").toInt32(), 0)
    XCTAssertEqual(foreign.value("__events['fleet-mobile-link-result'].length").toInt32(), 0)
  }
}

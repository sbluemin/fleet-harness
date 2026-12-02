import Foundation
import XCTest
@testable import FleetConsoleCore

// AppearanceBridgeTest.kt 이식. 페이지 → 셸 겉모습 통로는 보안 경계다: 커밋된 페이지 자신의
// 메시지만 통과한다.
final class AppearanceBridgeTests: XCTestCase {
  private let set = #"{"v":1,"type":"set","colorMode":"dark","fontScale":"large"}"#

  func testAcceptsOnlyTheCommittedMainFrameOfTheGatewayOrigin() {
    XCTAssertEqual(
      AppearanceBridge.accept(fromCommittedView: true, isMainFrame: true, fromGatewayOrigin: true, body: set),
      .set(Appearance(colorMode: .dark, fontScale: .large)))
    XCTAssertNil(AppearanceBridge.accept(fromCommittedView: false, isMainFrame: true, fromGatewayOrigin: true, body: set))
    XCTAssertNil(AppearanceBridge.accept(fromCommittedView: true, isMainFrame: false, fromGatewayOrigin: true, body: set))
    XCTAssertNil(AppearanceBridge.accept(fromCommittedView: true, isMainFrame: true, fromGatewayOrigin: false, body: set))
  }

  func testDropsEveryBodyOutsideTheWhitelistedShapes() {
    let rejected: [Any?] = [
      #"{"v":1,"type":"set","colorMode":"dark","fontScale":"large","extra":1}"#,
      #"{"v":1,"type":"set","colorMode":"dark"}"#,
      #"{"v":1,"type":"set","colorMode":"sepia","fontScale":"large"}"#,
      #"{"v":2,"type":"set","colorMode":"dark","fontScale":"large"}"#,
      #"{"v":true,"type":"set","colorMode":"dark","fontScale":"large"}"#,
      ##"{"v":1,"type":"chrome","top":"#000000","bottom":"bg"}"##,
      #"{"v":1,"type":"edge","on":true,"extra":1}"#,
      #"{"v":1,"type":"edge"}"#,
      #"{"v":1,"type":"edge","on":1}"#,
      #"{"v":1,"type":"edge","on":"true"}"#,
      #"{"v":1,"type":"consoles","origin":"https://other.example"}"#,
      #"{"v":1,"type":"navigate","url":"https://other.example"}"#,
      #"{"v":1,"type":"set","colorMode":"dark","fontScale":"\#(String(repeating: "x", count: 240))"}"#,
      "not json",
      ["v": 1, "type": "consoles"],
      nil,
    ]
    for body in rejected {
      XCTAssertNil(AppearanceBridge.accept(fromCommittedView: true, isMainFrame: true, fromGatewayOrigin: true, body: body), "\(String(describing: body))")
    }
    XCTAssertEqual(AppearanceBridge.accept(fromCommittedView: true, isMainFrame: true, fromGatewayOrigin: true, body: #"{"v":1,"type":"consoles"}"#), .consoles)
    XCTAssertEqual(AppearanceBridge.accept(fromCommittedView: true, isMainFrame: true, fromGatewayOrigin: true, body: #"{"v":1,"type":"edge","on":true}"#), .edge(on: true))
    XCTAssertEqual(AppearanceBridge.accept(fromCommittedView: true, isMainFrame: true, fromGatewayOrigin: true, body: #"{"v":1,"type":"edge","on":false}"#), .edge(on: false))
    XCTAssertNil(AppearanceBridge.accept(fromCommittedView: false, isMainFrame: true, fromGatewayOrigin: true, body: #"{"v":1,"type":"edge","on":true}"#))
  }

  func testAcceptsV11ShellBridgeMessagesAndRejectsMalformedPayloads() throws {
    let accept = { (body: String) in
      AppearanceBridge.accept(fromCommittedView: true, isMainFrame: true, fromGatewayOrigin: true, body: body)
    }
    // colors
    let colorsBody = ##"{"v":1,"type":"colors","scheme":"dark","background":"#111111","foreground":"#ffffff","bg":"#101010","bgDeep":"#080808","surface":"#202020","scrim":"#00000080"}"##
    XCTAssertEqual(accept(colorsBody), .colors(ShellColors(
      scheme: "dark", background: "#111111", foreground: "#ffffff",
      bg: "#101010", bgDeep: "#080808", surface: "#202020", scrim: "#00000080"
    )))
    XCTAssertNil(accept(##"{"v":1,"type":"colors","scheme":"sepia","background":"#111111","foreground":"#ffffff","bg":"#101010","bgDeep":"#080808","surface":"#202020","scrim":"#000000"}"##))
    XCTAssertNil(accept(##"{"v":1,"type":"colors","scheme":"dark","background":"red","foreground":"#ffffff","bg":"#101010","bgDeep":"#080808","surface":"#202020","scrim":"#000000"}"##))

    // store
    XCTAssertEqual(accept(#"{"v":1,"type":"store","key":"fleet.k","value":"val"}"#), .store(key: "fleet.k", value: "val"))
    XCTAssertEqual(accept(#"{"v":1,"type":"store","key":"fleet.k","value":null}"#), .store(key: "fleet.k", value: nil))
    XCTAssertNil(accept(#"{"v":1,"type":"store","key":"","value":"x"}"#))
    XCTAssertNil(accept(#"{"v":1,"type":"store","key":"bad\nkey","value":"x"}"#))
    XCTAssertNil(accept(#"{"v":1,"type":"store","key":"fleet.k","value":123}"#))

    // store over 512 KiB drops and logs key name only
    var dropped: [String] = []
    FleetLog.setStorageDropSink { dropped.append($0) }
    defer { FleetLog.setStorageDropSink(nil) }
    let bigVal = String(repeating: "a", count: DeviceStorage.maxValueBytes + 1)
    XCTAssertNil(accept(#"{"v":1,"type":"store","key":"big.key","value":"\#(bigVal)"}"#))
    XCTAssertEqual(dropped, ["big.key"])

    // open
    XCTAssertEqual(accept(#"{"v":1,"type":"open","url":"https://example.com/docs"}"#), .open(url: URL(string: "https://example.com/docs")!))
    XCTAssertNil(accept(#"{"v":1,"type":"open","url":"javascript:alert(1)"}"#))
    XCTAssertNil(accept(#"{"v":1,"type":"open","url":"https://user:pass@example.com/"}"#))

    // locale
    XCTAssertEqual(accept(#"{"v":1,"type":"locale","locale":"ko-KR"}"#), .locale("ko-KR"))
    XCTAssertEqual(accept(#"{"v":1,"type":"locale","locale":"en"}"#), .locale("en"))
    XCTAssertNil(accept(#"{"v":1,"type":"locale","locale":"ko_KR"}"#))
    XCTAssertNil(accept(#"{"v":1,"type":"locale","locale":"\#(String(repeating: "a", count: 36))"}"#))

    // ready
    XCTAssertEqual(accept(#"{"v":1,"type":"ready"}"#), .ready)
    XCTAssertNil(accept(#"{"v":1,"type":"ready","extra":1}"#))

    // AppearanceStore locale persistence
    let kv = InMemoryKeyValueStore()
    let store = AppearanceStore(store: kv)
    XCTAssertNil(store.loadLocale())
    store.saveLocale("ko-KR")
    XCTAssertEqual(store.loadLocale(), "ko-KR")
  }

  func testAppScriptIncludesSystemFontScaleAndOmitsLegacyConsoleAndConsoles() throws {
    let script = AppearanceBridge.appScript(
      .standard, systemDark: true, systemFontScale: 1.25, appVersion: "1.2.3",
      insets: AppearanceInsets(top: 59, right: 0, bottom: 34, left: 0),
      gatewayOrigin: "https://127.0.0.1:41234"
    )
    let start = try XCTUnwrap(script.range(of: "JSON.parse("))
    let end = try XCTUnwrap(script.range(of: "); if (v.app)"))
    let literal = String(script[start.upperBound..<end.lowerBound])
    let json = try JSONDecoder().decode(String.self, from: Data(literal.utf8))
    let value = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    XCTAssertEqual(Set(value.keys), ["v", "colorMode", "systemScheme", "fontScale", "systemFontScale", "app", "chrome", "insets"])
    XCTAssertEqual((value["systemFontScale"] as? NSNumber)?.doubleValue, 1.25)
    XCTAssertNil(value["console"])
    XCTAssertNil(value["consoles"])
  }

  func testServersBridgeExportsOnlySafeFieldsToneNamesAndEnforcesSizeCap() throws {
    let kv = InMemoryKeyValueStore()
    let store = TargetStore(store: kv)
    let r1 = try XCTUnwrap(store.upsertRecord(PersistedTarget(
      origin: "https://secret-host-a.example:7443", hostname: "secret-host-a.example", port: 7443,
      label: "Alpha Mac", fingerprint: String(repeating: "A", count: 64),
      loopback: LoopbackIdentity(host: "127.0.0.1", port: 0)
    )))
    let r2 = try XCTUnwrap(store.upsertRecord(PersistedTarget(
      origin: "https://secret-host-b.example:8443", hostname: "secret-host-b.example", port: 8443,
      label: "베타", fingerprint: String(repeating: "B", count: 64),
      loopback: LoopbackIdentity(host: "127.0.0.1", port: 0)
    )))
    let item1 = ServerPresentationItem.from(record: r1, state: .ready)
    let item2 = ServerPresentationItem.from(record: r2, state: .closed)
    XCTAssertEqual(item1.letters, "A")
    XCTAssertEqual(item2.letters, "베")
    let allowedTones: Set<String> = ["crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose"]
    XCTAssertTrue(allowedTones.contains(item1.tone))
    XCTAssertTrue(allowedTones.contains(item2.tone))
    // ConsolePresentation.of와 같은 색·글자 계산 보장
    let legacy = try XCTUnwrap(ConsolePresentation.of(label: "Alpha Mac", origin: "https://secret-host-a.example:7443", hostname: "secret-host-a.example", port: 7443))
    XCTAssertEqual(item1.tone, legacy.tone)
    XCTAssertEqual(item1.letters, legacy.monogram)

    let snap = MobileServersSnapshot(preferred: r1.id, servers: [item1, item2])
    let encoded = snap.encoded()
    let text = String(decoding: encoded, as: UTF8.self)
    for forbidden in ["secret-host-a", "secret-host-b", "7443", "8443", "AAAAAAAA", "BBBBBBBB", "127.0.0.1"] {
      XCTAssertFalse(text.contains(forbidden), "leaked \(forbidden)")
    }
    let parsed = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    XCTAssertEqual(parsed["v"] as? Int, 1)
    XCTAssertEqual(parsed["preferred"] as? String, r1.id)
    let servers = try XCTUnwrap(parsed["servers"] as? [[String: Any]])
    XCTAssertEqual(servers.count, 2)
    XCTAssertEqual(Set(servers[0].keys), ["id", "label", "letters", "tone", "state"])
    XCTAssertEqual(servers[0]["state"] as? String, "ready")
    XCTAssertEqual(servers[1]["state"] as? String, "closed")

    // callEventScript는 request id만 싣고 링크를 싣지 않는다.
    let callScript = try XCTUnwrap(ServersBridge.callEventScript(requestId: "req-123", gatewayOrigin: "https://127.0.0.1:41234"))
    XCTAssertTrue(callScript.contains("fleet-mobile-call"))
    XCTAssertTrue(callScript.contains("req-123"))

    // lifecycleEventScript는 resume/online만 허용하고 정확한 앱 출처와 주 프레임으로 제한한다(규격 5.1절).
    let resumeScript = try XCTUnwrap(ServersBridge.lifecycleEventScript(type: "resume", gatewayOrigin: "https://127.0.0.1:41234"))
    XCTAssertTrue(resumeScript.contains("fleet-mobile-lifecycle"))
    XCTAssertTrue(resumeScript.contains("https://127.0.0.1:41234"))
    XCTAssertTrue(resumeScript.contains("\\\"type\\\":\\\"resume\\\""))
    let onlineScript = try XCTUnwrap(ServersBridge.lifecycleEventScript(type: "online", gatewayOrigin: "https://127.0.0.1:41234"))
    XCTAssertTrue(onlineScript.contains("fleet-mobile-lifecycle"))
    XCTAssertTrue(onlineScript.contains("\\\"type\\\":\\\"online\\\""))
    XCTAssertNil(ServersBridge.lifecycleEventScript(type: "other", gatewayOrigin: "https://127.0.0.1:41234"))
    XCTAssertNil(ServersBridge.lifecycleEventScript(type: "", gatewayOrigin: "https://127.0.0.1:41234"))
  }

  /// 규격 4.2절 `fleet-mobile-link-result`: 모양·seq 단조 증가·ready 전 마지막 1건 보관·분리 시 비움·비밀 비노출.
  func testOsLinkResultEventScriptAndPreReadyBuffer() throws {
    let origin = "https://127.0.0.1:41234"
    let buffer = OsLinkResultBuffer()

    // ready 전 두 건이 끝나면 마지막 1건만 보관하고 seq는 1, 2로 단조 증가한다.
    XCTAssertNil(buffer.submit(.failed(reason: "too_many_attempts", retryAfterSeconds: 30)))
    XCTAssertEqual(buffer.pendingForTesting()?.seq, 1)
    XCTAssertNil(buffer.submit(.ok(id: "srv-abc-123")))
    XCTAssertEqual(buffer.pendingForTesting()?.seq, 2)

    // 커밋(unready)은 차가운 시작 보관분을 지우지 않는다.
    buffer.markDocumentUnready()
    XCTAssertEqual(buffer.pendingForTesting()?.seq, 2)

    // ready 직후 마지막 1건을 한 번 꺼내고 비운다.
    let flushed = try XCTUnwrap(buffer.markDocumentReady())
    XCTAssertEqual(flushed, OsLinkResultEvent(result: .ok(id: "srv-abc-123"), seq: 2))
    XCTAssertNil(buffer.pendingForTesting())

    let okScript = try XCTUnwrap(ServersBridge.linkResultEventScript(flushed, gatewayOrigin: origin))
    XCTAssertTrue(okScript.contains("fleet-mobile-link-result"))
    XCTAssertTrue(okScript.contains(origin))
    XCTAssertTrue(okScript.contains("\\\"id\\\":\\\"srv-abc-123\\\""))
    XCTAssertTrue(okScript.contains("\\\"ok\\\":true"))
    XCTAssertTrue(okScript.contains("\\\"seq\\\":2"))
    XCTAssertTrue(okScript.contains("\\\"v\\\":1"))
    XCTAssertFalse(okScript.contains("__fleetMobile"))

    // ready 이후 실패 결과(같은 사유 반복 포함)는 즉시 반환되고 seq가 증가한다.
    let fail1 = try XCTUnwrap(buffer.submit(.failed(reason: "too_many_attempts", retryAfterSeconds: 45)))
    let fail2 = try XCTUnwrap(buffer.submit(.failed(reason: "pin_mismatch", retryAfterSeconds: nil)))
    XCTAssertEqual(fail1.seq, 3)
    XCTAssertEqual(fail2.seq, 4)

    let fail1Script = try XCTUnwrap(ServersBridge.linkResultEventScript(fail1, gatewayOrigin: origin))
    XCTAssertTrue(fail1Script.contains("\\\"ok\\\":false"))
    XCTAssertTrue(fail1Script.contains("\\\"reason\\\":\\\"too_many_attempts\\\""))
    XCTAssertTrue(fail1Script.contains("\\\"retryAfterSeconds\\\":45"))
    XCTAssertTrue(fail1Script.contains("\\\"seq\\\":3"))

    let fail2Script = try XCTUnwrap(ServersBridge.linkResultEventScript(fail2, gatewayOrigin: origin))
    XCTAssertTrue(fail2Script.contains("\\\"reason\\\":\\\"pin_mismatch\\\""))
    XCTAssertFalse(fail2Script.contains("retryAfterSeconds"))

    // 잘못된 id/빈 reason은 거부한다.
    XCTAssertNil(ServersBridge.linkResultEventScript(OsLinkResultEvent(result: .ok(id: "bad id!"), seq: 5), gatewayOrigin: origin))
    XCTAssertNil(ServersBridge.linkResultEventScript(OsLinkResultEvent(result: .failed(reason: "", retryAfterSeconds: nil), seq: 6), gatewayOrigin: origin))

    // 뷰 분리/종료(clear) 시 보관분을 비우고 이후 발행을 막는다.
    let detachedBuffer = OsLinkResultBuffer()
    XCTAssertNil(detachedBuffer.submit(.ok(id: "srv-1")))
    XCTAssertNotNil(detachedBuffer.pendingForTesting())
    detachedBuffer.clear()
    XCTAssertNil(detachedBuffer.pendingForTesting())
    XCTAssertNil(detachedBuffer.markDocumentReady())
    XCTAssertNil(detachedBuffer.submit(.ok(id: "srv-2")))
  }

  func testAcceptsTheSeamlessShapesKeyForKey() {
    let accept = { (body: String) in AppearanceBridge.accept(fromCommittedView: true, isMainFrame: true, fromGatewayOrigin: true, body: body) }
    let id = "0F8E3A52-1C2B-4C11-9E3F-0123456789AB"
    XCTAssertEqual(accept(#"{"v":1,"type":"roster"}"#), .roster)
    XCTAssertEqual(accept(#"{"v":1,"type":"arrived"}"#), .arrived)
    XCTAssertEqual(accept(#"{"v":1,"type":"switch","console":"\#(id)","commodore":"c1"}"#),
                   .switchConsole(console: id, commodore: "c1", commander: nil, scrollTop: nil))
    let longest = String(repeating: "가", count: 128)
    XCTAssertEqual(accept(#"{"v":1,"type":"switch","console":"\#(id)","commodore":"\#(longest)","commander":"\#(longest)","scrollTop":100000}"#),
                   .switchConsole(console: id, commodore: longest, commander: longest, scrollTop: 100_000))
    let rejected = [
      #"{"v":1,"type":"roster","console":"\#(id)"}"#,
      #"{"v":1,"type":"arrived","commodore":"c1"}"#,
      #"{"v":1,"type":"switch","console":"\#(id)"}"#,
      #"{"v":1,"type":"switch","commodore":"c1"}"#,
      #"{"v":1,"type":"switch","console":"\#(id)","commodore":"c1","origin":"https://other.example"}"#,
      #"{"v":1,"type":"switch","console":"https://other.example","commodore":"c1"}"#,
      #"{"v":1,"type":"switch","console":"\#(String(repeating: "a", count: 65))","commodore":"c1"}"#,
      #"{"v":1,"type":"switch","console":"\#(id)","commodore":""}"#,
      #"{"v":1,"type":"switch","console":"\#(id)","commodore":"c\u0007"}"#,
      #"{"v":1,"type":"switch","console":"\#(id)","commodore":"\#(String(repeating: "c", count: 129))"}"#,
      #"{"v":1,"type":"switch","console":"\#(id)","commodore":"c1","commander":null}"#,
      #"{"v":1,"type":"switch","console":"\#(id)","commodore":"c1","scrollTop":null}"#,
      #"{"v":1,"type":"switch","console":"\#(id)","commodore":"c1","scrollTop":-1}"#,
      #"{"v":1,"type":"switch","console":"\#(id)","commodore":"c1","scrollTop":100001}"#,
      #"{"v":1,"type":"switch","console":"\#(id)","commodore":"c1","scrollTop":true}"#,
      #"{"v":1,"type":"switch","console":"\#(id)","commodore":"c1","scrollTop":"10"}"#,
    ]
    for body in rejected { XCTAssertNil(accept(body), body) }
    XCTAssertNil(AppearanceBridge.accept(fromCommittedView: false, isMainFrame: true, fromGatewayOrigin: true, body: #"{"v":1,"type":"switch","console":"\#(id)","commodore":"c1"}"#))
  }

  /// 구 페이지는 모르는 키와 이벤트를 읽지 않는다 — 새 셸의 문서 시작 값은 v1~v1.5 키를 그대로 두고 능력 표지만 더한다.
  func testTheSeamlessMarkerIsAdditiveToTheExistingDocumentStartValue() throws {
    let value = try parsed(AppearanceBridge.script(.standard, systemDark: false, console: ConsolePresentation.of(label: "Fleet", origin: "https://fleet.example", hostname: "fleet.example", port: 443), appVersion: "1.0.0"))
    XCTAssertEqual(Set(value.keys), ["v", "colorMode", "systemScheme", "fontScale", "console", "app", "chrome", "insets", "consoles"])
    XCTAssertEqual(value["v"] as? Int, 1)
    XCTAssertEqual(Set((value["console"] as? [String: Any])?.keys ?? [:].keys), ["label", "monogram", "tone", "address"])
    let consoles = try XCTUnwrap(value["consoles"] as? [String: Any])
    XCTAssertEqual(Set(consoles.keys), ["roster", "seamless"])
    for key in ["roster", "seamless"] {
      let flag = try XCTUnwrap(consoles[key] as? NSNumber)
      XCTAssertEqual(CFGetTypeID(flag), CFBooleanGetTypeID())
      XCTAssertTrue(flag.boolValue)
    }
  }

  func testQuotesTheConsoleLabelInsteadOfSplicingItIntoCode() throws {
    let label = "\"); alert(1); (\"</script>"
    let script = AppearanceBridge.script(.standard, systemDark: true, console: ConsolePresentation.of(label: label, origin: "https://fleet.example:7443", hostname: "fleet.example", port: 7443), appVersion: "0.3.3", insets: AppearanceInsets(top: 47, right: 0, bottom: 34.5, left: 8))
    XCTAssertFalse(script.contains(label))
    let value = try parsed(script)
    XCTAssertEqual((value["console"] as? [String: Any])?["label"] as? String, label)
    XCTAssertEqual((value["console"] as? [String: Any])?["address"] as? String, "fleet.example:7443")
    XCTAssertEqual(value["systemScheme"] as? String, "dark")
    XCTAssertEqual((value["app"] as? [String: Any])?["version"] as? String, "0.3.3")
    let chrome = try XCTUnwrap(value["chrome"] as? [String: Any])
    XCTAssertEqual((chrome["scrim"] as? NSNumber)?.boolValue, true)
    XCTAssertEqual(CFGetTypeID(try XCTUnwrap(chrome["scrim"] as? NSNumber)), CFBooleanGetTypeID())
    XCTAssertEqual((chrome["edge"] as? NSNumber)?.boolValue, true)
    XCTAssertEqual(CFGetTypeID(try XCTUnwrap(chrome["edge"] as? NSNumber)), CFBooleanGetTypeID())
    let insets = try XCTUnwrap(value["insets"] as? [String: Any])
    XCTAssertEqual((insets["top"] as? NSNumber)?.doubleValue, 47)
    XCTAssertEqual((insets["right"] as? NSNumber)?.doubleValue, 0)
    XCTAssertEqual((insets["bottom"] as? NSNumber)?.doubleValue, 34.5)
    XCTAssertEqual((insets["left"] as? NSNumber)?.doubleValue, 8)
    let clamped = try XCTUnwrap(parsed(AppearanceBridge.script(.standard, systemDark: false, console: nil, insets: AppearanceInsets(top: .nan, right: -1, bottom: .infinity, left: 0)))["insets"] as? [String: Any])
    XCTAssertEqual((clamped["top"] as? NSNumber)?.doubleValue, 0)
    XCTAssertEqual((clamped["right"] as? NSNumber)?.doubleValue, 0)
    XCTAssertEqual((clamped["bottom"] as? NSNumber)?.doubleValue, 0)
    XCTAssertEqual((clamped["left"] as? NSNumber)?.doubleValue, 0)
  }

  private func parsed(_ script: String) throws -> [String: Any] {
    let start = try XCTUnwrap(script.range(of: "JSON.parse("))
    let end = try XCTUnwrap(script.range(of: "); if (v.console)"))
    let literal = String(script[start.upperBound..<end.lowerBound])
    let json = try JSONDecoder().decode(String.self, from: Data(literal.utf8))
    return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
  }
}

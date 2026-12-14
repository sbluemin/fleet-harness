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
      #"{"v":1,"type":"consoles"}"#,
      #"{"v":1,"type":"consoles","origin":"https://other.example"}"#,
      #"{"v":1,"type":"roster"}"#,
      #"{"v":1,"type":"arrived"}"#,
      #"{"v":1,"type":"switch","console":"0F8E3A52-1C2B-4C11-9E3F-0123456789AB","commodore":"c1"}"#,
      #"{"v":1,"type":"navigate","url":"https://other.example"}"#,
      #"{"v":1,"type":"set","colorMode":"dark","fontScale":"\#(String(repeating: "x", count: 240))"}"#,
      "not json",
      ["v": 1, "type": "ready"],
      nil,
    ]
    for body in rejected {
      XCTAssertNil(AppearanceBridge.accept(fromCommittedView: true, isMainFrame: true, fromGatewayOrigin: true, body: body), "\(String(describing: body))")
    }
    XCTAssertEqual(AppearanceBridge.accept(fromCommittedView: true, isMainFrame: true, fromGatewayOrigin: true, body: #"{"v":1,"type":"edge","on":true}"#), .edge(on: true))
    XCTAssertEqual(AppearanceBridge.accept(fromCommittedView: true, isMainFrame: true, fromGatewayOrigin: true, body: #"{"v":1,"type":"edge","on":false}"#), .edge(on: false))
    XCTAssertNil(AppearanceBridge.accept(fromCommittedView: false, isMainFrame: true, fromGatewayOrigin: true, body: #"{"v":1,"type":"edge","on":true}"#))
  }

  func testAcceptsV11ShellBridgeMessagesAndRejectsMalformedPayloads() throws {
    let accept = { (body: String) in
      AppearanceBridge.accept(fromCommittedView: true, isMainFrame: true, fromGatewayOrigin: true, body: body)
    }
    // colors (전체 9키 및 surfaces 생략 부분 5키 모두 허용, 잘못된 hex·여분 키 거절)
    let colorsBody = ##"{"v":1,"type":"colors","scheme":"dark","background":"#111111","foreground":"#ffffff","bg":"#101010","bgDeep":"#080808","surface":"#202020","scrim":"#00000080"}"##
    XCTAssertEqual(accept(colorsBody), .colors(ShellColors(
      scheme: "dark", background: "#111111", foreground: "#ffffff",
      bg: "#101010", bgDeep: "#080808", surface: "#202020", scrim: "#00000080"
    )))
    let partialColorsBody = ##"{"v":1,"type":"colors","scheme":"light","background":"#ffffff","foreground":"#111111"}"##
    XCTAssertEqual(accept(partialColorsBody), .colors(ShellColors(
      scheme: "light", background: "#ffffff", foreground: "#111111"
    )))
    XCTAssertNil(accept(##"{"v":1,"type":"colors","scheme":"sepia","background":"#111111","foreground":"#ffffff","bg":"#101010","bgDeep":"#080808","surface":"#202020","scrim":"#000000"}"##))
    XCTAssertNil(accept(##"{"v":1,"type":"colors","scheme":"dark","background":"red","foreground":"#ffffff","bg":"#101010","bgDeep":"#080808","surface":"#202020","scrim":"#000000"}"##))
    XCTAssertNil(accept(##"{"v":1,"type":"colors","scheme":"dark","background":"#111111","foreground":"#ffffff","scrim":"bad"}"##))
    XCTAssertNil(accept(##"{"v":1,"type":"colors","scheme":"dark","background":"#111111","foreground":"#ffffff","extra":"#000000"}"##))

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
    // 이름 변경 시 글자만 따라 바뀌고 출처 해시 색은 유지된다(규격 4.2절).
    let renamed = try XCTUnwrap(store.rename(id: r1.id, to: "Zeta Mac"))
    let renamedItem = ServerPresentationItem.from(record: renamed, state: .ready)
    XCTAssertEqual(renamedItem.letters, "Z")
    XCTAssertEqual(renamedItem.tone, item1.tone)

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

  /// 규격 4.2절 `fleet-mobile-link-result`: 모양·seq 단조 증가·ready 전 최대 4건 보관(초과 시 가장 오래된 실패부터 버림)·
  /// 재적재 시 보관 유지·분리 시 비움·닫힌 10종 사유 집합 정규화·비밀 비노출.
  func testOsLinkResultEventScriptAndPreReadyBuffer() throws {
    let origin = "https://127.0.0.1:41234"
    let buffer = OsLinkResultBuffer()

    // ready 전 5건이 끝나면(성공·실패 섞임) 가장 오래된 실패(seq=2)를 버리고 나머지 4건을 seq 순으로 보관한다.
    XCTAssertNil(buffer.submit(.ok(id: "srv-1")))
    XCTAssertNil(buffer.submit(.failed(reason: "too_many_attempts", retryAfterSeconds: 30)))
    XCTAssertNil(buffer.submit(.ok(id: "srv-3")))
    XCTAssertNil(buffer.submit(.failed(reason: "pin_mismatch", retryAfterSeconds: nil)))
    XCTAssertNil(buffer.submit(.ok(id: "srv-5")))
    XCTAssertEqual(buffer.pendingForTesting().map(\.seq), [1, 3, 4, 5])

    // 문서 재적재/커밋(unready)은 보관분을 지우지 않고 유지한다.
    buffer.markDocumentUnready()
    XCTAssertEqual(buffer.pendingForTesting().map(\.seq), [1, 3, 4, 5])

    // ready 직후 보관된 4건을 seq 순으로 모두 꺼내고 비운다.
    let flushed = buffer.markDocumentReady()
    XCTAssertEqual(flushed, [
      OsLinkResultEvent(result: .ok(id: "srv-1"), seq: 1),
      OsLinkResultEvent(result: .ok(id: "srv-3"), seq: 3),
      OsLinkResultEvent(result: .failed(reason: "pin_mismatch", retryAfterSeconds: nil), seq: 4),
      OsLinkResultEvent(result: .ok(id: "srv-5"), seq: 5),
    ])
    XCTAssertTrue(buffer.pendingForTesting().isEmpty)

    let okScript = try XCTUnwrap(ServersBridge.linkResultEventScript(flushed[0], gatewayOrigin: origin))
    XCTAssertTrue(okScript.contains("fleet-mobile-link-result"))
    XCTAssertTrue(okScript.contains(origin))
    XCTAssertTrue(okScript.contains("\\\"id\\\":\\\"srv-1\\\""))
    XCTAssertTrue(okScript.contains("\\\"ok\\\":true"))
    XCTAssertTrue(okScript.contains("\\\"seq\\\":1"))
    XCTAssertTrue(okScript.contains("\\\"v\\\":1"))
    XCTAssertFalse(okScript.contains("__fleetMobile"))

    // ready 이후 실패 결과(같은 사유 반복 포함)는 즉시 반환되고 seq가 계속 증가한다.
    let fail1 = try XCTUnwrap(buffer.submit(.failed(reason: "too_many_attempts", retryAfterSeconds: 45)))
    let fail2 = try XCTUnwrap(buffer.submit(.failed(reason: "pin_mismatch", retryAfterSeconds: nil)))
    XCTAssertEqual(fail1.seq, 6)
    XCTAssertEqual(fail2.seq, 7)

    let fail1Script = try XCTUnwrap(ServersBridge.linkResultEventScript(fail1, gatewayOrigin: origin))
    XCTAssertTrue(fail1Script.contains("\\\"ok\\\":false"))
    XCTAssertTrue(fail1Script.contains("\\\"reason\\\":\\\"too_many_attempts\\\""))
    XCTAssertTrue(fail1Script.contains("\\\"retryAfterSeconds\\\":45"))
    XCTAssertTrue(fail1Script.contains("\\\"seq\\\":6"))

    let fail2Script = try XCTUnwrap(ServersBridge.linkResultEventScript(fail2, gatewayOrigin: origin))
    XCTAssertTrue(fail2Script.contains("\\\"reason\\\":\\\"pin_mismatch\\\""))
    XCTAssertFalse(fail2Script.contains("retryAfterSeconds"))

    // 닫힌 10종 표 밖의 내부/서버 코드는 unreachable로 정규화되고 retryAfterSeconds를 싣지 않는다.
    let unknownFailScript = try XCTUnwrap(ServersBridge.linkResultEventScript(
      OsLinkResultEvent(result: .failed(reason: "remote_link_redirect_refused", retryAfterSeconds: 99), seq: 8),
      gatewayOrigin: origin
    ))
    XCTAssertTrue(unknownFailScript.contains("\\\"reason\\\":\\\"unreachable\\\""))
    XCTAssertFalse(unknownFailScript.contains("remote_link_redirect_refused"))
    XCTAssertFalse(unknownFailScript.contains("retryAfterSeconds"))

    // 재적재(웹 콘텐츠 프로세스 복구) 중 도착한 결과는 다시 보관됐다가 다음 ready에서 발행된다.
    buffer.markDocumentUnready()
    XCTAssertNil(buffer.submit(.ok(id: "srv-reload")))
    XCTAssertEqual(buffer.markDocumentReady(), [OsLinkResultEvent(result: .ok(id: "srv-reload"), seq: 8)])

    // 성공 4건이 찬 뒤 실패가 오면 실패를 버려 앞선 성공 4건을 지킨다; 성공 5번째가 오면 가장 오래된 성공을 버린다.
    let okHeavy = OsLinkResultBuffer()
    for i in 1...4 { XCTAssertNil(okHeavy.submit(.ok(id: "s-\(i)"))) }
    XCTAssertNil(okHeavy.submit(.failed(reason: "unreachable", retryAfterSeconds: nil)))
    XCTAssertEqual(okHeavy.pendingForTesting().map(\.seq), [1, 2, 3, 4])
    XCTAssertNil(okHeavy.submit(.ok(id: "s-6")))
    XCTAssertEqual(okHeavy.pendingForTesting().map(\.seq), [2, 3, 4, 6])

    // 잘못된 id/빈 reason은 거부한다.
    XCTAssertNil(ServersBridge.linkResultEventScript(OsLinkResultEvent(result: .ok(id: "bad id!"), seq: 9), gatewayOrigin: origin))
    XCTAssertNil(ServersBridge.linkResultEventScript(OsLinkResultEvent(result: .failed(reason: "", retryAfterSeconds: nil), seq: 10), gatewayOrigin: origin))

    // 뷰 분리/종료(clear) 시에만 보관분을 비우고 이후 발행을 막는다.
    let detachedBuffer = OsLinkResultBuffer()
    XCTAssertNil(detachedBuffer.submit(.ok(id: "srv-1")))
    XCTAssertEqual(detachedBuffer.pendingForTesting().count, 1)
    detachedBuffer.clear()
    XCTAssertTrue(detachedBuffer.pendingForTesting().isEmpty)
    XCTAssertTrue(detachedBuffer.markDocumentReady().isEmpty)
    XCTAssertNil(detachedBuffer.submit(.ok(id: "srv-2")))
  }

  func testAppScriptQuotesValuesAndClampsInvalidInsets() throws {
    let script = AppearanceBridge.appScript(
      .standard,
      systemDark: false,
      systemFontScale: .nan,
      appVersion: "1.0\"); alert(1); (\"</script>",
      insets: AppearanceInsets(top: .nan, right: -1, bottom: .infinity, left: 8),
      gatewayOrigin: "https://127.0.0.1:41234"
    )
    XCTAssertFalse(script.contains("alert(1); (\"</script>"))
    let start = try XCTUnwrap(script.range(of: "JSON.parse("))
    let end = try XCTUnwrap(script.range(of: "); if (v.app)"))
    let literal = String(script[start.upperBound..<end.lowerBound])
    let json = try JSONDecoder().decode(String.self, from: Data(literal.utf8))
    let value = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    XCTAssertEqual((value["systemFontScale"] as? NSNumber)?.doubleValue, 1.0)
    let insets = try XCTUnwrap(value["insets"] as? [String: Any])
    XCTAssertEqual((insets["top"] as? NSNumber)?.doubleValue, 0)
    XCTAssertEqual((insets["right"] as? NSNumber)?.doubleValue, 0)
    XCTAssertEqual((insets["bottom"] as? NSNumber)?.doubleValue, 0)
    XCTAssertEqual((insets["left"] as? NSNumber)?.doubleValue, 8)
    XCTAssertNil(value["foldWindow"])

    // foldWindow는 양수 유한값일 때만 포함되고 freeze되며, 비정상 값은 생략된다.
    let splitScript = AppearanceBridge.appScript(
      .standard,
      systemDark: false,
      foldWindow: FoldWindow(width: 1024, height: 768),
      gatewayOrigin: "https://127.0.0.1:41234"
    )
    XCTAssertTrue(splitScript.contains("if (v.foldWindow) Object.freeze(v.foldWindow);"))
    let splitStart = try XCTUnwrap(splitScript.range(of: "JSON.parse("))
    let splitEnd = try XCTUnwrap(splitScript.range(of: "); if (v.app)"))
    let splitLiteral = String(splitScript[splitStart.upperBound..<splitEnd.lowerBound])
    let splitJson = try JSONDecoder().decode(String.self, from: Data(splitLiteral.utf8))
    let splitValue = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(splitJson.utf8)) as? [String: Any])
    let fw = try XCTUnwrap(splitValue["foldWindow"] as? [String: Any])
    XCTAssertEqual((fw["width"] as? NSNumber)?.doubleValue, 1024)
    XCTAssertEqual((fw["height"] as? NSNumber)?.doubleValue, 768)

    for invalid in [FoldWindow(width: 0, height: 768), FoldWindow(width: .nan, height: 768), FoldWindow(width: 1024, height: -1)] {
      let invalidScript = AppearanceBridge.appScript(
        .standard,
        systemDark: false,
        foldWindow: invalid,
        gatewayOrigin: "https://127.0.0.1:41234"
      )
      XCTAssertFalse(invalidScript.contains("\"foldWindow\""))
    }
  }
}

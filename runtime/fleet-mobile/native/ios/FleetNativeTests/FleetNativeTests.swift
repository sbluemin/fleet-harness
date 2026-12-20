import CryptoKit
import Foundation
import MetalKit
import SwiftUI
import XCTest
@testable import FleetNative

final class FleetNativeTests: XCTestCase {
  func testChatFileRequestStaysWithinSpeakingMemberScope() throws {
    let one = CommodoreTheaterSummary(theaterId: "one", label: "One", status: "available")
    let other = CommodoreTheaterSummary(theaterId: "other", label: "Other", status: "unavailable")
    func owner(_ id: String, _ theaters: [CommodoreTheaterSummary]) -> CommodoreSummary {
      CommodoreSummary(commodoreId: id, alias: nil, label: id, theaters: theaters, active: true,
                       run: .init(phase: "idle", step: nil, reason: nil, nextWakeAt: nil), last: nil)
    }
    let roster = [owner("a", [one]), owner("b", [one, other])]
    let file = try XCTUnwrap(MarkdownFileRef.parse("README:7:1"))
    let absolute = try XCTUnwrap(MarkdownFileRef.parse("C:/src/a.swift"))
    XCTAssertNil(ChatFileScope.speaker("a", access: .monitoring, members: ["a"], roster: roster))
    XCTAssertNil(ChatFileScope.speaker("a", access: .full, members: ["b"], roster: roster))
    let scope = try XCTUnwrap(ChatFileScope.speaker("b", access: .full, members: ["a", "b"], roster: roster))
    XCTAssertNil(scope.body(for: file))
    XCTAssertNil(ChatFileScope.commodore("b", [other]).body(for: absolute))
    XCTAssertEqual(scope.body(for: absolute), ["commodoreId": "b", "path": "C:/src/a.swift"])
    XCTAssertEqual(ChatFileScope.commodore("a", [one]).body(for: file),
                   ["commodoreId": "a", "theaterId": "one", "path": "README"])
    XCTAssertEqual(ChatFileScope.objective("o").body(for: file), ["objectiveId": "o", "path": "README"])
  }

  func testRemoteChatFilePreviewBoundaries() throws {
    func decode(_ json: String, status: Int = 200) -> ChatFilePreview {
      ChatFilePreview.decode(.init(status: status, body: Data(json.utf8)))
    }
    func issue(_ preview: ChatFilePreview) -> ChatFileIssue? {
      if case .issue(let result) = preview { return result }
      return nil
    }
    guard case .text(let source, let lines) = decode(#"{"kind":"text","text":"<svg>\r\n[x](README)"}"#)
    else { return XCTFail("Expected literal source") }
    XCTAssertEqual(source, "<svg>\r\n[x](README)")
    XCTAssertEqual(lines, ["<svg>", "[x](README)"])
    XCTAssertEqual(issue(decode(#"{"kind":"document","canonicalPath":"/private/doc.pdf"}"#)), .localOnly)
    XCTAssertEqual(issue(decode(#"{"kind":"error","reason":"not_found"}"#)), .notFound)
    XCTAssertEqual(issue(decode("", status: 403)), .outsideTheater)
    XCTAssertEqual(issue(decode(#"{"error":"monitoring_read_only"}"#, status: 403)), .readOnly)
    XCTAssertEqual(issue(decode("", status: 500)), .unsupported)
    XCTAssertEqual(issue(decode("invalid")), .failed)
    XCTAssertEqual(issue(decode(#"{"kind":"image","mime":"image/png","base64":"R0lGODlh"}"#)), .unsupported)
    let oversized = Data(repeating: 0, count: 4 * 1024 * 1024 + 1).base64EncodedString()
    XCTAssertEqual(issue(decode(#"{"kind":"image","mime":"image/png","base64":"\#(oversized)"}"#)), .tooLarge)
  }

  func testAccessLinkParserValidAndInvalid() throws {
    let payload: [String: Any] = [
      "v": 1,
      "endpoint": "https://192.168.1.50:44321",
      "token": "AbCdEfGhIjKlMnOpQrStUvWx",
      "fingerprint": String(repeating: "ab", count: 32),
      "label": "  테스트 콘솔  ",
    ]
    let jsonData = try JSONSerialization.data(withJSONObject: payload)
    let code = jsonData.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    let target = try AccessLinkParser.parse("fleet://join?code=\(code)")
    XCTAssertEqual(target.origin, "https://192.168.1.50:44321")
    XCTAssertEqual(target.hostname, "192.168.1.50")
    XCTAssertEqual(target.port, 44321)
    XCTAssertEqual(target.label, "테스트 콘솔")
    XCTAssertEqual(target.fingerprint, String(repeating: "AB", count: 32))

    XCTAssertThrowsError(try AccessLinkParser.parse("https://join?code=\(code)"))
    XCTAssertThrowsError(try AccessLinkParser.parse("fleet://join?code=\(code)&extra=1"))
    XCTAssertThrowsError(try AccessLinkParser.parse("fleet://join?code=not-valid"))

    // Reject CR/LF, whitespace, bad host, bad port in endpoint
    for badEndpoint in [
      "https://evil.com\r\nX-Injected: 1:443",
      "https://evil host:443",
      "https://192.168.1.50:+443",
      "https://192.168.1.50:0443",
      "https://192.168.1.50:70000",
      "https://bad_host!:443",
    ] {
      let badPayload: [String: Any] = [
        "v": 1,
        "endpoint": badEndpoint,
        "token": "AbCdEfGhIjKlMnOpQrStUvWx",
        "fingerprint": String(repeating: "ab", count: 32),
        "label": "테스트",
      ]
      let badJson = try JSONSerialization.data(withJSONObject: badPayload)
      let badCode = badJson.base64EncodedString()
        .replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
      XCTAssertThrowsError(try AccessLinkParser.parse("fleet://join?code=\(badCode)"), "Should reject \(badEndpoint)")
    }
  }

  func testCookieStoreBlocksCrossHostSamePort() throws {
    let store = FleetCookieStore(boundOrigin: "https://192.168.1.10:44321", boundPort: 44321)
    try store.applySetCookieHeaders([
      "fleet_console_session_44321=sess_abc123; Secure; HttpOnly; SameSite=Strict; Path=/",
    ], origin: "https://192.168.1.10:44321", port: 44321)
    XCTAssertNotNil(store.requestHeader(forOrigin: "https://192.168.1.10:44321", port: 44321))
    XCTAssertNil(store.requestHeader(forOrigin: "https://192.168.1.20:44321", port: 44321))
  }

  func testChunkedOverflowAndTruncatedResponsesFailClosed() {
    let overflowChunk = Data("7FFFFFFFFFFFFFFF\r\nabc\r\n0\r\n\r\n".utf8)
    XCTAssertThrowsError(try PinnedHTTPClient.decodeChunkedBody(overflowChunk))

    let truncatedChunk = Data("10\r\nshort".utf8)
    XCTAssertThrowsError(try PinnedHTTPClient.decodeChunkedBody(truncatedChunk))

    let truncatedContentLength = Data("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhello".utf8)
    XCTAssertThrowsError(try PinnedHTTPClient.parseHTTPResponse(truncatedContentLength))
  }

  func testLargeBoardRoutesUseElevatedBoundedResponseLimit() throws {
    XCTAssertEqual(PinnedHTTPClient.maxBodyBytes(for: .objectivesState), PinnedHTTPClient.maxLargeJSONBodyBytes)
    XCTAssertEqual(PinnedHTTPClient.maxBodyBytes(for: .transcript), PinnedHTTPClient.maxLargeJSONBodyBytes)
    XCTAssertEqual(PinnedHTTPClient.maxBodyBytes(for: .commodoreMemory), PinnedHTTPClient.maxLargeJSONBodyBytes)
    XCTAssertEqual(PinnedHTTPClient.maxBodyBytes(forArchivePath: "/api/v1/objectives/finished"), PinnedHTTPClient.maxLargeJSONBodyBytes)
    XCTAssertEqual(PinnedHTTPClient.maxBodyBytes(for: .sessions), PinnedHTTPClient.maxLargeJSONBodyBytes)
    XCTAssertEqual(PinnedHTTPClient.maxBodyBytes(for: .commodoreList), PinnedHTTPClient.maxBodyBytes)
    XCTAssertEqual(PinnedHTTPClient.maxBodyBytes(for: .message), PinnedHTTPClient.maxBodyBytes)
    XCTAssertEqual(PinnedHTTPClient.maxBodyBytes(forArchivePath: "/api/v1/objectives/records/o1/archive"), PinnedHTTPClient.maxBodyBytes)

    let largeBody = Data(repeating: 0x61, count: PinnedHTTPClient.maxBodyBytes + 1024)
    var raw = Data("HTTP/1.1 200 OK\r\nContent-Length: \(largeBody.count)\r\n\r\n".utf8)
    raw.append(largeBody)
    let parsed = try PinnedHTTPClient.parseHTTPResponse(raw, maxBodyBytes: PinnedHTTPClient.maxBodyBytes(for: .objectivesState))
    XCTAssertEqual(parsed.body.count, largeBody.count)
    XCTAssertThrowsError(try PinnedHTTPClient.parseHTTPResponse(raw, maxBodyBytes: PinnedHTTPClient.maxBodyBytes(for: .commodoreList)))
  }

  func testDynamicMemoryBranchesRequestDecodeAndMixedOrder() throws {
    let reqData = try JSONEncoder().encode(CommodoreMemoryRequest(commodoreId: "c1"))
    let reqObj = try XCTUnwrap(JSONSerialization.jsonObject(with: reqData) as? [String: Any])
    XCTAssertEqual(reqObj["commodoreId"] as? String, "c1")
    XCTAssertEqual(reqObj["dynamicBranches"] as? Bool, true)

    let raw = Data("""
    {
      "commodoreId": "c1",
      "entries": [
        {"ref":"zeta/t1/s1","branch":"zeta","topic":"t1","slug":"s1","title":"Zeta note"},
        {"ref":"person/p/s2","branch":"person","topic":"p","slug":"s2","title":"Person note"},
        {"ref":"alpha-1/t2/s3","branch":"alpha-1","topic":"t2","slug":"s3","title":"Alpha note"},
        {"ref":"bad/1","branch":"description","topic":"t","slug":"s","title":"Reserved"}
      ]
    }
    """.utf8)

    let response = try JSONDecoder().decode(CommodoreMemoryResponse.self, from: raw)
    XCTAssertEqual(response.entries.map(\.ref), ["zeta/t1/s1", "person/p/s2", "alpha-1/t2/s3"])

    let groups = MemoryProjection.groupBranches(entries: response.entries, query: "", statusFilter: nil, nowMs: 0)
    XCTAssertEqual(groups.map(\.branch.rawValue), ["person", "alpha-1", "zeta"])

    let graph = CommodoreMapGraphBuilder.build(.init(
      alias: "Bori",
      descriptionText: "Role",
      descriptionUpdatedAt: 0,
      entries: response.entries,
      nowMs: 0,
      descriptionLabel: "Description",
      branchLabel: { $0.rawValue }
    ))
    XCTAssertEqual(graph.memoryBranches.map(\.rawValue), ["person", "theater", "lessons", "crew", "alpha-1", "zeta"])
    let points = CommodoreMapOrbit.place(graph)
    XCTAssertTrue(graph.nodes.allSatisfy { points[$0.id] != nil })
    XCTAssertThrowsError(try JSONDecoder().decode(CommodoreMemoryResponse.self, from: Data(#"{"commodoreId":"c1"}"#.utf8)))
  }

  func testCertificatePinningRejectsPinMismatchAndAcceptsMatchingLeaf() throws {
    let der = Self.makeSelfSignedLeafDER(ipBytes: [127, 0, 0, 1], isCA: false)
    let actualPin = CertificatePinning.sha256Hex(der)
    let wrongPin = String(repeating: "0", count: 64)

    XCTAssertNoThrow(
      try CertificatePinning.verifyLeafDER(der, expectedHostname: "127.0.0.1", expectedFingerprint: actualPin)
    )

    XCTAssertThrowsError(
      try CertificatePinning.verifyLeafDER(der, expectedHostname: "127.0.0.1", expectedFingerprint: wrongPin)
    ) { error in
      XCTAssertEqual(error as? CertificatePinError, .pinMismatch)
    }

    XCTAssertThrowsError(
      try CertificatePinning.verifyLeafDER(der, expectedHostname: "192.168.0.1", expectedFingerprint: actualPin)
    ) { error in
      XCTAssertEqual(error as? CertificatePinError, .hostnameMismatch)
    }

    let caDer = Self.makeSelfSignedLeafDER(ipBytes: [127, 0, 0, 1], isCA: true)
    let caPin = CertificatePinning.sha256Hex(caDer)
    XCTAssertThrowsError(
      try CertificatePinning.verifyLeafDER(caDer, expectedHostname: "127.0.0.1", expectedFingerprint: caPin)
    ) { error in
      XCTAssertEqual(error as? CertificatePinError, .notLeaf)
    }
  }

  func testFleetCookieStorePortScopeAndAttributes() throws {
    let store = FleetCookieStore()
    try store.applySetCookieHeaders([
      "fleet_console_session_44321=sess_abc123; Secure; HttpOnly; SameSite=Strict; Path=/",
      "fleet_console_pairing_44321=pair_xyz789; Max-Age=31536000; Secure; HttpOnly; SameSite=Strict; Path=/",
    ], port: 44321)

    XCTAssertEqual(
      store.requestHeader(forPort: 44321),
      "fleet_console_session_44321=sess_abc123; fleet_console_pairing_44321=pair_xyz789"
    )
    XCTAssertNil(store.requestHeader(forPort: 9999))

    // Reject wrong port
    XCTAssertThrowsError(
      try store.applySetCookieHeaders([
        "fleet_console_session_9999=sess_abc123; Secure; HttpOnly; SameSite=Strict; Path=/",
      ], port: 44321)
    )

    // Reject Max-Age on session cookie
    XCTAssertThrowsError(
      try store.applySetCookieHeaders([
        "fleet_console_session_44321=sess_abc123; Max-Age=3600; Secure; HttpOnly; SameSite=Strict; Path=/",
      ], port: 44321)
    )

    // Reject missing HttpOnly
    XCTAssertThrowsError(
      try store.applySetCookieHeaders([
        "fleet_console_session_44321=sess_abc123; Secure; SameSite=Strict; Path=/",
      ], port: 44321)
    )
  }

  func testCommodoreLabelAndOrderPriority() throws {
    let json = """
    {
      "commodores": [
        {
          "commodoreId": "c1",
          "alias": "별칭1",
          "label": "라벨1",
          "theaters": [],
          "active": true,
          "run": { "phase": "idle" }
        },
        {
          "commodoreId": "c2",
          "label": "라벨2",
          "theaters": [{ "theaterId": "t1", "label": "T1", "status": "available" }],
          "active": true,
          "run": { "phase": "turn" }
        }
      ],
      "order": ["c2", "c1"]
    }
    """
    let decoded = try JSONDecoder().decode(CommodoreListResponse.self, from: Data(json.utf8))
    let ordered = decoded.orderedCommodores
    XCTAssertEqual(ordered.map(\.commodoreId), ["c2", "c1"])
    XCTAssertEqual(ordered[0].displayName, "라벨2")
    XCTAssertEqual(ordered[0].statusDisplay.tone, .working)
    XCTAssertEqual(ordered[1].displayName, "라벨1")
    XCTAssertEqual(ordered[1].statusDisplay.tone, .active)
  }

  // MARK: - Minimal DER builder for unit tests

  private static func makeSelfSignedLeafDER(ipBytes: [UInt8], isCA: Bool) -> [UInt8] {
    func length(_ n: Int) -> [UInt8] {
      if n < 0x80 { return [UInt8(n)] }
      var out: [UInt8] = []
      var v = n
      while v > 0 { out.insert(UInt8(v & 0xff), at: 0); v >>= 8 }
      return [0x80 | UInt8(out.count)] + out
    }
    func tlv(_ tag: UInt8, _ content: [UInt8]) -> [UInt8] { [tag] + length(content.count) + content }
    func seq(_ content: [UInt8]) -> [UInt8] { tlv(0x30, content) }
    func utc(_ date: Date) -> [UInt8] {
      let f = DateFormatter()
      f.locale = Locale(identifier: "en_US_POSIX")
      f.timeZone = TimeZone(identifier: "UTC")
      f.dateFormat = "yyMMddHHmmss'Z'"
      return tlv(0x17, Array(f.string(from: date).utf8))
    }

    let now = Date()
    let version = tlv(0xA0, tlv(0x02, [0x02]))
    let serial = tlv(0x02, [0x01])
    let sigAlg = seq([0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02])
    let name = seq(tlv(0x31, seq([0x06, 0x03, 0x55, 0x04, 0x03] + tlv(0x0C, Array("127.0.0.1".utf8)))))
    let validity = seq(utc(now.addingTimeInterval(-3600)) + utc(now.addingTimeInterval(3600)))
    let spki = seq(seq([0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01]) + tlv(0x03, [0x00, 0x04]))

    let bcVal = seq(isCA ? tlv(0x01, [0xFF]) : [])
    let bcExt = seq([0x06, 0x03, 0x55, 0x1D, 0x13] + tlv(0x04, bcVal))
    let sanVal = seq([0x87] + length(ipBytes.count) + ipBytes)
    let sanExt = seq([0x06, 0x03, 0x55, 0x1D, 0x11] + tlv(0x04, sanVal))
    let extensions = tlv(0xA3, seq(bcExt + sanExt))

    let tbs = seq(version + serial + sigAlg + name + validity + name + spki + extensions)
    return seq(tbs + sigAlg + tlv(0x03, [0x00, 0x00]))
  }

  func testMongleSpecAndUniformsContract() throws {
    // Verify Swift Uniforms binary layout matches Resources/Mongle/mongle.msl buffer(0)
    XCTAssertEqual(MemoryLayout<MongleUniforms>.stride, 96)
    XCTAssertEqual(MemoryLayout<MongleUniforms>.alignment, 16)
    XCTAssertEqual(MemoryLayout<MongleUniforms>.offset(of: \.uBaseCol), 64)
    XCTAssertEqual(MemoryLayout<MongleUniforms>.offset(of: \.uFragOffset), 80)
    XCTAssertEqual(MemoryLayout<MongleUniforms>.offset(of: \.uLoopZero), 88)
    XCTAssertEqual(MemoryLayout<MongleUniforms>.offset(of: \.uTransBlend), 92)

    let spec = try XCTUnwrap(MongleSpec.loadFromBundle(Bundle(for: FleetNativeTests.self)) ?? MongleSpec.shared)
    XCTAssertEqual(spec.plainCount, 15)
    XCTAssertEqual(spec.presets.count, 18)

    // Verify UTF-16 FNV-1a fallback matches avatars.ts fallbackMongleBase
    let key = MongleSpec.commodoreAvatarKey("comm-alpha")
    let fallback = spec.fallbackBase(forKey: key)
    XCTAssertTrue((1...spec.plainCount).contains(fallback))
    XCTAssertEqual(spec.resolveLook(forCommodoreId: "comm-alpha", in: [:]).base, fallback)

    // Verify promoted quaker forces tone = nil and supports activity
    let book: [String: MongleLook] = [
      key: MongleLook(base: 16, tone: "crimson"),
    ]
    let resolved = spec.resolveLook(forCommodoreId: "comm-alpha", in: book)
    XCTAssertEqual(resolved.base, 16)
    XCTAssertNil(resolved.tone)
    XCTAssertEqual(spec.stateName(for: "turn"), "running")
    XCTAssertEqual(spec.stateName(for: "error"), "error")
    XCTAssertEqual(spec.stateName(for: "retrying"), "error")
    XCTAssertEqual(spec.stateName(for: "idle"), "idle")
    XCTAssertEqual(spec.activityName(for: CommodoreRunStatus(phase: "turn", step: "think", reason: nil, nextWakeAt: nil), isQuaker: true), "think")
    XCTAssertEqual(spec.activityName(for: CommodoreRunStatus(phase: "turn", step: "think", reason: nil, nextWakeAt: nil), isQuaker: false), "think")

    // Verify avatar book JSON parser skips malformed/overflow entries without trapping
    let json = Data(#"{"avatars":{"theater:commodore:a":{"base":2,"tone":"teal"},"badBool":{"base":true},"badHuge":{"base":1e40}}}"#.utf8)
    let parsed = try PinnedHTTPClient.parseAvatarBook(json)
    XCTAssertEqual(parsed.count, 1)
    XCTAssertEqual(parsed["theater:commodore:a"], MongleLook(base: 2, tone: "teal"))
  }
}

@MainActor
final class MonglePreparationTests: XCTestCase {
  // Use real Metal compilation, with a tiny shader to isolate library and variant failures.
  private func prepare(missingQuaker: Bool) async throws -> MongleMetalEngine {
    guard MTLCreateSystemDefaultDevice() != nil else { throw XCTSkip("Metal device unavailable") }
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".bundle")
    let libraries = root.appendingPathComponent("MongleShaders")
    try FileManager.default.createDirectory(at: libraries, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let source = """
      #include <metal_stdlib>
      using namespace metal;
      vertex float4 vertexMain(uint i [[vertex_id]]) { return float4(0, 0, 0, 1); }
      #if !IS_QUAKER || \(missingQuaker ? 0 : 1)
      fragment float4 fragmentMain() { return float4(1); }
      #endif
      """
    try source.write(to: root.appendingPathComponent("mongle.msl"), atomically: true, encoding: .utf8)
    try Data("not a Metal library".utf8).write(to: libraries.appendingPathComponent("variant0.metallib"))
    let bundle = try XCTUnwrap(Bundle(url: root))
    XCTAssertNotNil(bundle.url(forResource: "variant0", withExtension: "metallib", subdirectory: "MongleShaders"))
    let engine = MongleMetalEngine(bundle: bundle)
    engine.ensureCompiled()
    engine.ensureCompiled()
    let timeout = ContinuousClock.now + .seconds(20)
    while case .compiling = engine.state {
      guard ContinuousClock.now < timeout else {
        XCTFail("Metal pipeline preparation did not finish")
        break
      }
      try await Task.sleep(for: .milliseconds(10))
    }
    return engine
  }

  func testAvatarPausesWhenInactiveAndResumesWhenActive() async throws {
    guard MongleMetalEngine.shared.device != nil else { throw XCTSkip("Metal device unavailable") }
    let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    let input = MongleAvatarInput(baseId: 1, tone: nil, role: "commodore", state: "idle", activity: nil, size: 44)
    try XCTSkipIf(UIAccessibility.isReduceMotionEnabled, "Reduced motion keeps the renderer paused even when active")
    func avatar(_ phase: ScenePhase) -> some View {
      MongleAvatarView(input: input).environment(\.scenePhase, phase)
    }
    func surface(in view: UIView) -> MTKView? {
      if let metalView = view as? MTKView { return metalView }
      for child in view.subviews {
        if let found = surface(in: child) { return found }
      }
      return nil
    }
    let host = UIHostingController(rootView: avatar(.active))
    window.windowLevel = .normal - 1
    window.rootViewController = host
    window.isHidden = false
    defer {
      window.isHidden = true
      window.rootViewController = nil
    }
    for phase in [ScenePhase.active, .inactive, .active] {
      host.rootView = avatar(phase)
      let deadline = ContinuousClock.now + .seconds(20)
      while surface(in: host.view)?.isPaused != (phase != .active) {
        guard ContinuousClock.now < deadline else { return XCTFail("Unexpected render state in \(phase)") }
        try await Task.sleep(for: .milliseconds(20))
      }
    }
  }

  func testCorruptAndMissingLibrariesUseSourceAndReuseBothPipelines() async throws {
    let engine = try await prepare(missingQuaker: false)
    let normal = try XCTUnwrap(engine.pipeline(isQuaker: false))
    let quaker = try XCTUnwrap(engine.pipeline(isQuaker: true))
    engine.ensureCompiled()
    XCTAssertTrue(normal === engine.pipeline(isQuaker: false))
    XCTAssertTrue(quaker === engine.pipeline(isQuaker: true))
  }

  func testOneMissingFragmentKeepsBothAvatarsOnFallback() async throws {
    let engine = try await prepare(missingQuaker: true)
    engine.ensureCompiled()
    guard case .failed = engine.state else { return XCTFail("Expected a terminal fallback") }
    XCTAssertNil(engine.pipeline(isQuaker: false))
    XCTAssertNil(engine.pipeline(isQuaker: true))
  }
}

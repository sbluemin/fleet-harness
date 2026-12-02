import Foundation
import XCTest
@testable import FleetConsoleCore

final class SingleLoopbackGatewayTests: XCTestCase {
  func testRouterEnforcesConsoleManifestAndApiV1PrefixOnly() {
    let known: Set<String> = ["/console/index.html", "/console/app.js", "/console/app.css"]

    XCTAssertEqual(SingleGatewayRouter.route("/console", knownStaticPaths: known), .screenEntry)
    XCTAssertEqual(SingleGatewayRouter.route("/console/", knownStaticPaths: known), .screenEntry)
    XCTAssertEqual(SingleGatewayRouter.route("/console/objectives", knownStaticPaths: known), .screenEntry)
    XCTAssertEqual(SingleGatewayRouter.route("/console/app.js", knownStaticPaths: known), .staticAsset(path: "/console/app.js"))
    // 없는 해시 자산은 HTML이 아니라 404
    XCTAssertEqual(SingleGatewayRouter.route("/console/assets/missing-deadbeef.js", knownStaticPaths: known), .notFound)
    XCTAssertEqual(SingleGatewayRouter.route("/console/nonexistent.css", knownStaticPaths: known), .notFound)

    // /s/<id>/api/v1/... 만 중계 허용
    let id = "669EAEB9-C37C-4DC5-A2CA-FC5C9C10A49B"
    XCTAssertEqual(
      SingleGatewayRouter.route("/s/\(id)/api/v1/status?foo=1", knownStaticPaths: known),
      .relay(targetId: id, upstreamTarget: "/api/v1/status?foo=1"))
    XCTAssertEqual(
      SingleGatewayRouter.route("/s/\(id)/api/v1/terminal/ws?ticket=abc", knownStaticPaths: known),
      .relay(targetId: id, upstreamTarget: "/api/v1/terminal/ws?ticket=abc"))

    // /api/v1/ 밖 경로는 중계 거부
    XCTAssertEqual(SingleGatewayRouter.route("/s/\(id)/console/", knownStaticPaths: known), .invalidNonApiRelay(targetId: id))
    XCTAssertEqual(SingleGatewayRouter.route("/s/\(id)/api/v1", knownStaticPaths: known), .invalidNonApiRelay(targetId: id))
    XCTAssertEqual(SingleGatewayRouter.route("/s/\(id)/api/v2/status", knownStaticPaths: known), .invalidNonApiRelay(targetId: id))
    // 경로 탈출 거부
    XCTAssertEqual(SingleGatewayRouter.route("/s/\(id)/api/v1/../../console/", knownStaticPaths: known), .notFound)
    XCTAssertEqual(SingleGatewayRouter.route("/s/\(id)/%2e%2e/api/v1/status", knownStaticPaths: known), .notFound)
    XCTAssertEqual(SingleGatewayRouter.route("/unknown", knownStaticPaths: known), .notFound)
  }

  func testPersistedAppPortReusesSavedPortAndFallsBackWhenOccupied() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("fleet-spike-test-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    try Data("<html>ok</html>".utf8).write(to: dir.appendingPathComponent("index.html"))
    let manifest = StaticAssetManifest(
      version: 1, commit: "test", entry: "/console/index.html",
      files: [StaticAssetEntry(path: "/console/index.html", file: "index.html", mime: "text/html; charset=utf-8", size: 15, sha256: nil)])
    try JSONEncoder().encode(manifest).write(to: dir.appendingPathComponent("manifest.json"))
    let bundle = try StaticAssetBundle.load(from: dir)

    let store = InMemoryKeyValueStore()
    let cookies = FleetCookieJar(store: store)
    let remote = RemoteConnection(cookies: cookies)

    // 1차 기동: 새 포트 예약·저장
    let gw1 = try SingleLoopbackGateway(store: store, remote: remote, cookies: cookies, assets: bundle)
    try gw1.start()
    let port1 = gw1.port
    XCTAssertFalse(gw1.portFallbackOccurred)
    XCTAssertEqual(store.string(forKey: SingleLoopbackGateway.appPortKey), String(port1))
    gw1.close()

    // 2차 기동: 저장된 포트 재사용
    let gw2 = try SingleLoopbackGateway(store: store, remote: remote, cookies: cookies, assets: bundle)
    try gw2.start()
    XCTAssertEqual(gw2.port, port1)
    XCTAssertFalse(gw2.portFallbackOccurred)

    // 3차 기동(gw2가 포트를 점유한 상태): 새 포트로 폴백
    let gw3 = try SingleLoopbackGateway(store: store, remote: remote, cookies: cookies, assets: bundle)
    try gw3.start()
    XCTAssertNotEqual(gw3.port, port1)
    XCTAssertTrue(gw3.portFallbackOccurred)
    XCTAssertEqual(store.string(forKey: SingleLoopbackGateway.appPortKey), String(gw3.port))

    gw2.close()
    gw3.close()
  }
}

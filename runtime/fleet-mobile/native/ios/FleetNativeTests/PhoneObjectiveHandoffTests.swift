import Foundation
import XCTest
@testable import FleetNative

@MainActor
final class PhoneObjectiveHandoffTests: XCTestCase {
  private let target = ObjectiveTargetKey(commodoreId: "owner-b", objectiveId: "target:2")

  private func decode(_ changes: [String: Any] = [:]) throws -> PhoneObjectiveHandoffFrame {
    var data: [String: Any] = [
      "v": 1, "handoffId": "send_1.test", "commodoreId": target.commodoreId,
      "objectiveId": target.objectiveId, "commodoreName": "Beta", "objectiveTitle": "Shared title",
      "sentAt": 1_800_000_000_000,
    ]
    data.merge(changes) { _, replacement in replacement }
    let bytes = try JSONSerialization.data(withJSONObject: ["event": "objectives:phone-handoff", "data": data])
    var delivery: PhoneObjectiveHandoffFrame?
    let events = try CommodoreEnvelope.decodeEvents(bytes, handoff: { delivery = $0 })
    XCTAssertTrue(events.isEmpty)
    return try XCTUnwrap(delivery)
  }

  func testStrictWireContract() throws {
    XCTAssertEqual(try decode(), .apply(PhoneObjectiveHandoff(
      handoffId: "send_1.test", target: target, commodoreName: "Beta",
      objectiveTitle: "Shared title", sentAt: 1_800_000_000_000
    )))
    XCTAssertEqual(try decode(["v": 2, "future": true]), .ignore)
    let invalid: [[String: Any]] = [
      ["v": 0], ["v": true], ["v": 1.5], ["sentAt": 9_007_199_254_740_992],
      ["extra": 1], ["handoffId": ""], ["objectiveId": "bad/id"],
      ["commodoreId": String(repeating: "a", count: 129)],
      ["commodoreName": " \u{feff} "], ["commodoreName": String(repeating: "🙂", count: 41)],
      ["objectiveTitle": "A\nB"], ["objectiveTitle": "A\u{0085}B"],
      ["objectiveTitle": String(repeating: "a", count: 201)],
    ]
    for fields in invalid { XCTAssertEqual(try decode(fields), .reject) }
  }

  func testOnlyOpenFetchesAndPresentsValidatedPair() async throws {
    var requests = 0
    let session = makeSession { route, body in
      requests += 1
      XCTAssertEqual(route, .objectiveGet)
      XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: body), ["objectiveId": "target:2"])
      return Self.response(archived: requests == 2)
    }
    let store = session.conversationEvents.handoffs
    for archived in [false, true] {
      let before = requests
      store.receive(try decode())
      let banner = try XCTUnwrap(store.banner)
      XCTAssertEqual(banner.state, .pending)
      XCTAssertEqual(requests, before)
      var opened: ObjectiveItem?
      await store.open(banner.id, activeSession: { session }) { opened = $0; return true }
      XCTAssertEqual(requests, before + 1)
      XCTAssertEqual(opened?.targetKey, target)
      XCTAssertEqual(opened?.isArchived, archived)
      XCTAssertNil(store.banner)
    }
  }

  func testHandoffSuppressesComputerBannerWithoutRestartingItsSixSeconds() throws {
    let session = makeSession { _, _ in XCTFail("Unexpected request"); return Self.response() }
    let store = session.conversationEvents.handoffs
    let request = AttentionRequest(id: "request", ownerId: "owner-b",
      payload: .computer(objectiveId: "obj", tools: ["click"], requestedBy: ["obj"], expiresAt: 50_000))
    var banner = AttentionBannerState()
    banner.update([], viewing: nil, now: 0)
    banner.update([request], viewing: nil, now: 1_000)
    store.receive(try decode())
    XCTAssertNil(banner.visibleRequest(handoffVisible: store.banner != nil, now: 2_000))
    store.dismiss()
    XCTAssertEqual(banner.visibleRequest(handoffVisible: store.banner != nil, now: 4_000), request)
    XCTAssertNil(banner.visibleRequest(handoffVisible: false, now: 7_000))
  }

  func testFailedLookupKeepsBannerAndDoesNotNavigate() async throws {
    let failures: [ConsoleJSONResponse?] = [
      Self.response(owner: "owner-a"), Self.response(id: "other"), Self.response(removed: true),
      ConsoleJSONResponse(status: 404, body: Data()), nil,
    ]
    for failure in failures {
      let session = makeSession { _, _ in
        guard let failure else { throw ConsoleClientError.unreachable }
        return failure
      }
      let store = session.conversationEvents.handoffs
      store.receive(try decode())
      let id = try XCTUnwrap(store.banner?.id)
      await store.open(id, activeSession: { session }) { _ in XCTFail("Unverified navigation"); return true }
      XCTAssertEqual(store.banner?.id, id)
      XCTAssertEqual(store.banner?.state, .failed)
      store.dismiss()
      XCTAssertNil(store.banner)
    }
  }

  func testChangedSessionOrReplacedBannerRevokesTap() async throws {
    let monitor = makeSession(.monitoring) { _, _ in XCTFail("Monitoring request"); return Self.response() }
    let frame = try decode()
    monitor.conversationEvents.handoffs.receive(frame)
    XCTAssertNil(monitor.conversationEvents.handoffs.banner)

    var active: ConsoleSessionHandle?
    let session = makeSession { _, _ in
      active = monitor
      return Self.response()
    }
    active = session
    let store = session.conversationEvents.handoffs
    store.receive(frame)
    let id = try XCTUnwrap(store.banner?.id)
    await store.open(id, activeSession: { active }) { _ in XCTFail("Stale session"); return true }
    XCTAssertNil(store.banner)

    let next = makeSession { _, _ in
      active?.conversationEvents.handoffs.receive(frame)
      return Self.response()
    }
    active = next
    let pending = next.conversationEvents.handoffs
    pending.receive(frame)
    let original = try XCTUnwrap(pending.banner?.id)
    await pending.open(original, activeSession: { active }) { _ in XCTFail("Stale tap"); return true }
    XCTAssertNotEqual(pending.banner?.id, original)
    XCTAssertEqual(pending.banner?.state, .pending)
  }

  private static func response(owner: String = "owner-b", id: String = "target:2", archived: Bool = false,
                               removed: Bool = false) -> ConsoleJSONResponse {
    let marker = removed ? #"{"at":42}"# : "null"
    let json = """
    {"objective":{"id":"\(id)","commodoreId":"\(owner)","title":"Shared title","archived":\(archived),"removed":\(marker)}}
    """
    return ConsoleJSONResponse(status: 200, body: Data(json.utf8))
  }

  private func makeSession(_ grade: ConsoleAccessGrade = .full,
                           post: @escaping @MainActor @Sendable (ConsoleRoute, Data) throws -> ConsoleJSONResponse)
    -> ConsoleSessionHandle {
    ConsoleSessionHandle(
      activeConsoleId: "test", accountKey: "account", sessionKey: "login", accessGrade: grade,
      endpoint: ConsoleEndpoint(origin: "https://test.invalid", hostname: "test.invalid", port: 443,
                                label: "test", fingerprint: ""),
      client: HandoffTestTransport(post), onUnauthorized: { _ in XCTFail("Unexpected logout") }
    )
  }
}

private final class HandoffTestTransport: ConsoleTransportClient {
  let pairingSecret: String? = nil
  let respond: @MainActor @Sendable (ConsoleRoute, Data) throws -> ConsoleJSONResponse

  init(_ respond: @escaping @MainActor @Sendable (ConsoleRoute, Data) throws -> ConsoleJSONResponse) {
    self.respond = respond
  }

  func post(endpoint: ConsoleEndpoint, route: ConsoleRoute, body: Data, clientSendId: UUID?,
            request: RequestLifetime) async throws -> ConsoleJSONResponse {
    try await respond(route, body)
  }

  func restorePairing(_ secret: String) throws { throw ConsoleClientError.invalidRequest }
  func join(target: AccessTarget, deviceName: String) async throws -> ConsoleAccessGrade? { nil }
  func resume(endpoint: ConsoleEndpoint, deviceName: String) async throws -> ConsoleAccessGrade? { nil }
  func fetchCommodores(endpoint: ConsoleEndpoint) async throws -> CommodoreListResponse {
    throw ConsoleClientError.invalidRequest
  }
  func fetchRoster(endpoint: ConsoleEndpoint) async throws -> [CommodoreSummary] { [] }
  func fetchAvatars(endpoint: ConsoleEndpoint) async throws -> [String: MongleLook] { [:] }
  func resetSession() {}
}

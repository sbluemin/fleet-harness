import Foundation
import XCTest
@testable import FleetNative

/// The detail screen's name·look editor: nothing is written on cancel, the name goes first, and a failed
/// look write after a saved name is reported as a partial save instead of a silent success.
@MainActor
final class CommodoreDetailTests: XCTestCase {
  private struct LookWriteFailed: Error {}

  func testLookSaveOrderAndPartialFailure() async {
    let stored = MongleLook(base: 3, tone: "amber", origin: 3)
    var aliasWrites: [String?] = []
    var lookWrites: [Int] = []
    var books: [[String: MongleLook]] = []
    let savedBook = ["theater:commodore:c1": MongleLook(base: 16, tone: nil, origin: 3)]

    func run(_ draft: CommodoreLookDraft, aliasOK: Bool = true, lookOK: Bool = true) async -> CommodoreLookSaveResult {
      await CommodoreLookSaver.save(
        draft,
        saveAlias: { aliasWrites.append($0); return aliasOK },
        saveLook: { base, _ in
          lookWrites.append(base)
          if !lookOK { throw LookWriteFailed() }
          return savedBook
        },
        onBook: { books.append($0) },
        describe: { _ in "boom" }
      )
    }

    // Untouched draft (what Cancel discards) writes nothing.
    var draft = CommodoreLookDraft(alias: "Alpha", look: stored)
    XCTAssertFalse(draft.isDirty)
    let untouched = await run(draft)
    XCTAssertEqual(untouched, .unchanged)
    XCTAssertTrue(aliasWrites.isEmpty && lookWrites.isEmpty)

    // A promoted base drops the tone; an emptied name clears the alias.
    draft.name = "   "
    draft.selectBase(16, promoted: true)
    XCTAssertNil(draft.tone)
    XCTAssertNil(draft.savedAlias)

    // A failed name write stops before the look.
    var result = await run(draft, aliasOK: false)
    XCTAssertEqual(result.failure, .name)
    XCTAssertEqual(aliasWrites, [nil])
    XCTAssertTrue(lookWrites.isEmpty)

    // A failed look after a saved name is partial; a retry then only resends the look.
    result = await run(draft, lookOK: false)
    XCTAssertTrue(result.nameSaved)
    XCTAssertFalse(result.lookSaved)
    XCTAssertEqual(result.failure, .look("boom"))
    XCTAssertTrue(books.isEmpty)
    draft.markNameSaved()
    XCTAssertFalse(draft.nameChanged)

    aliasWrites.removeAll()
    result = await run(draft)
    XCTAssertNil(result.failure)
    XCTAssertTrue(result.lookSaved)
    XCTAssertTrue(aliasWrites.isEmpty)
    XCTAssertEqual(lookWrites.last, 16)
    XCTAssertEqual(books, [savedBook])
  }

  func testDeletionIsOnlyConfirmedByTheCommodoresName() throws {
    // The server's name is composed; an iOS keyboard or a pasted macOS name may be decomposed.
    let body = Data(#"{"commodore":{"theaters":[]},"confirmationAlias":"해솔 Café"}"#.utf8)
    let preview = try ProfileJSONParser.parseDeletePreview(from: body)
    XCTAssertTrue(preview.isConfirmed(by: " \("해솔 Café".decomposedStringWithCanonicalMapping)\n"))
    for typed in ["", "해솔", "해솔 cafe", "해솔  Café"] { XCTAssertFalse(preview.isConfirmed(by: typed), typed) }
    let unnamed = try ProfileJSONParser.parseDeletePreview(from: Data(#"{"confirmationAlias":" "}"#.utf8))
    XCTAssertFalse(unnamed.isConfirmed(by: ""))
  }

  func testAvatarWriteTargetsOnlyThisCommodoreKey() throws {
    let body = try PinnedHTTPClient.commodoreAvatarSetBody(commodoreId: "c1", base: 16, tone: nil)
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
    XCTAssertEqual(json["mode"] as? String, "set")
    XCTAssertEqual(json["key"] as? String, "theater:commodore:c1")
    XCTAssertEqual(json["base"] as? Int, 16)
    XCTAssertTrue(json["tone"] is NSNull)
    XCTAssertThrowsError(try PinnedHTTPClient.commodoreAvatarSetBody(commodoreId: "", base: 1, tone: nil))
    XCTAssertThrowsError(try PinnedHTTPClient.commodoreAvatarSetBody(commodoreId: "c1", base: 16, tone: "teal"))

    // A 2xx only counts as saved when the returned book holds exactly the requested look for this key.
    let stored = Data(#"{"avatars":{"theater:commodore:c1":{"base":2,"tone":"teal","origin":5}}}"#.utf8)
    XCTAssertEqual(
      try PinnedHTTPClient.verifiedAvatarBook(stored, commodoreId: "c1", base: 2, tone: "teal")["theater:commodore:c1"]?.origin, 5
    )
    XCTAssertThrowsError(try PinnedHTTPClient.verifiedAvatarBook(stored, commodoreId: "c1", base: 2, tone: nil))
    XCTAssertThrowsError(try PinnedHTTPClient.verifiedAvatarBook(stored, commodoreId: "c2", base: 2, tone: "teal"))
  }

  func testDescriptionRetainsDraftAcrossSectionsConflictFailureAndRetry() async throws {
    let client = DescriptionTransport()
    let session = client.session()
    let store = CommodoreProfileStore(session: session, commodoreId: "c1")
    await store.reload()
    XCTAssertEqual(store.descriptionDraft, "initial")
    client.state = ("latest", 2)
    await store.refreshState()
    XCTAssertEqual(store.descriptionDraft, "latest")
    store.beginDescription()
    store.descriptionDraft = String(repeating: "가", count: 8001)
    XCTAssertEqual(store.descriptionDraft.count, 8000)
    store.descriptionDraft = "mine"
    store.closeDescription()
    client.state = ("latest", 3)
    await store.refreshState()
    store.beginDescription()
    XCTAssertEqual(store.descriptionDraft, "mine")
    XCTAssertTrue(store.descriptionState.conflict)
    store.loadLatestDescription()
    XCTAssertEqual(store.descriptionDraft, "latest")
    XCTAssertFalse(store.descriptionState.conflict)
    await store.saveDescription()
    XCTAssertTrue(client.writes.isEmpty)

    store.descriptionDraft = "retry"
    client.state = ("another", 4)
    await store.refreshState()
    XCTAssertTrue(store.descriptionState.conflict)
    client.reject = true
    await store.saveDescription()
    XCTAssertNotNil(store.descriptionError)
    XCTAssertTrue(store.editingDescription)
    XCTAssertEqual(store.descriptionDraft, "retry")
    client.reject = false
    await store.saveDescription()
    XCTAssertEqual(client.writes, ["retry", "retry"])
    XCTAssertNil(store.descriptionError)
    XCTAssertFalse(store.editingDescription || store.isDescriptionDirty || store.descriptionState.conflict)
    XCTAssertEqual(store.view?.state.descriptionRev, 5)
    XCTAssertEqual(store.view?.state.descriptionUpdatedAt, 500)
    XCTAssertEqual(store.descriptionDraft, "retry")

    store.beginDescription()
    store.descriptionDraft = "do not send"
    session.invalidate()
    await store.saveDescription()
    XCTAssertFalse(store.canEdit)
    XCTAssertEqual(client.writes.count, 2)
    let monitor = CommodoreProfileStore(session: client.session(.monitoring), commodoreId: "c1")
    monitor.beginDescription()
    XCTAssertFalse(monitor.canEdit || monitor.editingDescription)
  }

  func testSourceWithOnlyOneCitationStillOpensAsObjectiveDetail() throws {
    let source = MemorySource(objectiveId: "o1", title: "Source")
    let entry = MemoryEntry(ref: "person/a/b", branch: .person, topic: "a", slug: "b", title: "Entry",
                            description: "", why: "", how: "", sources: [source], links: [],
                            created: 1, updated: 2, verified: 2)
    let graph = CommodoreMapGraphBuilder.build(.init(alias: "A", descriptionText: "", descriptionUpdatedAt: nil,
      entries: [entry], nowMs: 3, descriptionLabel: "Description", branchLabel: { $0.rawValue }))
    let node = try XCTUnwrap(CommodoreMapGraphBuilder.resolveDetailNode(graph, id: "obj:o1", entries: [entry]))
    XCTAssertEqual(node.objectiveId, source.objectiveId)
    XCTAssertEqual(node.label, source.title)
    XCTAssertEqual(MemoryProjection.entriesForSource(objectiveId: source.objectiveId, in: [entry]), [entry])
  }
}

private final class DescriptionTransport: ConsoleTransportClient {
  let pairingSecret: String? = nil
  @MainActor var state = ("initial", 1)
  @MainActor var writes = [String]()
  @MainActor var reject = false

  @MainActor
  func session(_ grade: ConsoleAccessGrade = .full) -> ConsoleSessionHandle {
    ConsoleSessionHandle(activeConsoleId: "test", accountKey: "account", sessionKey: "login", accessGrade: grade,
      endpoint: ConsoleEndpoint(origin: "https://test.invalid", hostname: "test.invalid", port: 443,
                                label: "test", fingerprint: ""),
      client: self, onUnauthorized: { _ in XCTFail("Unexpected logout") })
  }

  func post(endpoint: ConsoleEndpoint, route: ConsoleRoute, body: Data, clientSendId: UUID?,
            request: RequestLifetime) async throws -> ConsoleJSONResponse {
    try await MainActor.run {
      if route == .commodoreDescription {
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(payload["commodoreId"], "c1")
        let text = try XCTUnwrap(payload["text"])
        writes.append(text)
        if reject { return ConsoleJSONResponse(status: 409, body: Data()) }
        state = (text, state.1 + 1)
      } else if route != .commodoreState {
        throw ConsoleClientError.invalidRequest
      }
      let description: [String: Any] = ["text": state.0, "rev": state.1, "updatedAt": state.1 * 100]
      let data = try JSONSerialization.data(withJSONObject: ["commodoreId": "c1", "state": ["description": description]])
      return ConsoleJSONResponse(status: 200, body: data)
    }
  }

  func restorePairing(_ secret: String) throws { throw ConsoleClientError.invalidRequest }
  func join(target: AccessTarget, deviceName: String) async throws -> ConsoleAccessGrade? { nil }
  func resume(endpoint: ConsoleEndpoint, deviceName: String) async throws -> ConsoleAccessGrade? { nil }
  func fetchCommodores(endpoint: ConsoleEndpoint) async throws -> CommodoreListResponse { throw ConsoleClientError.invalidRequest }
  func fetchRoster(endpoint: ConsoleEndpoint) async throws -> [CommodoreSummary] { [] }
  func fetchAvatars(endpoint: ConsoleEndpoint) async throws -> [String: MongleLook] { [:] }
  func resetSession() {}
}

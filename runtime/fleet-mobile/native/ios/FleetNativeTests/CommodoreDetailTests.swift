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
}

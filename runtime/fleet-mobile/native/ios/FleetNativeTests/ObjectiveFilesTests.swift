import XCTest
@testable import FleetNative

final class ObjectiveFilesTests: XCTestCase {
  func testRoutesValidateIdentifiersAndRejectPathTraversal() {
    XCTAssertEqual(
      ObjectiveFileRoute.resultFile(objectiveId: "obj-1", resultId: "res-1", evidenceId: "ev-1").validatedPathAndQuery,
      "/api/v1/objectives/result/file?objectiveId=obj-1&resultId=res-1&v=ev-1"
    )
    XCTAssertEqual(
      ObjectiveFileRoute.sharedFile(objectiveId: "obj-1", relativePath: "docs/my report.md", download: true).validatedPathAndQuery,
      "/api/v1/objectives/shared/file?objectiveId=obj-1&path=docs%2Fmy%20report.md&download=1"
    )
    XCTAssertEqual(
      ObjectiveFileRoute.sharedChunk(objectiveId: "obj-1", relativePath: "logs/trace.log", offset: 786432, version: "abc123").validatedPathAndQuery,
      "/api/v1/objectives/shared/chunk?objectiveId=obj-1&path=logs%2Ftrace.log&offset=786432&version=abc123"
    )
    XCTAssertEqual(
      ObjectiveFileRoute.attachmentFile(objectiveId: "obj-1", attachmentId: "att-1").validatedPathAndQuery,
      "/api/v1/objectives/attachment/file?objectiveId=obj-1&attachmentId=att-1"
    )
    XCTAssertEqual(
      ObjectiveFileRoute.attachmentAddPath(objectiveId: "obj-1", name: "screen shot.png"),
      "/api/v1/objectives/attachment/add?objectiveId=obj-1&name=screen%20shot.png"
    )

    let badPaths = ["", "/etc/passwd", "../secret", "a/../b", "a\\b", "a//b", "a/b/", "a\u{0000}b"]
    for bad in badPaths {
      XCTAssertFalse(ObjectiveFilesContract.isSafeSharedPath(bad), "Expected unsafe path to be rejected: \(bad)")
      XCTAssertNil(ObjectiveFileRoute.sharedFile(objectiveId: "obj-1", relativePath: bad, download: false).validatedPathAndQuery)
    }

    let badIds = ["", ".", "..", "a/b", "obj id", "a?b=c"]
    for bad in badIds {
      XCTAssertFalse(ObjectiveFilesContract.isValidIdentifier(bad), "Expected invalid id to be rejected: \(bad)")
      XCTAssertNil(ObjectiveFileRoute.sharedList(objectiveId: bad).validatedPathAndQuery)
      XCTAssertNil(ObjectiveFileRoute.attachmentFile(objectiveId: bad, attachmentId: "att-1").validatedPathAndQuery)
      XCTAssertNil(ObjectiveFileRoute.attachmentFile(objectiveId: "obj-1", attachmentId: bad).validatedPathAndQuery)
      XCTAssertNil(ObjectiveFileRoute.attachmentAddPath(objectiveId: bad, name: "a.png"))
    }
  }

  func testSafeExternalResultURLEnforcesSchemeCredentialsAndPairedOrigin() {
    let paired = "https://192.168.0.41:56793"
    XCTAssertEqual(
      ObjectiveFilesContract.safeExternalResultURL("https://github.com/sbluemin/fleet-harness/pull/3410", pairedConsoleOrigin: paired)?.absoluteString,
      "https://github.com/sbluemin/fleet-harness/pull/3410"
    )
    XCTAssertEqual(
      ObjectiveFilesContract.safeExternalResultURL("  https://claude.ai/artifact/demo-123  ", pairedConsoleOrigin: paired)?.absoluteString,
      "https://claude.ai/artifact/demo-123"
    )
    XCTAssertNil(ObjectiveFilesContract.safeExternalResultURL("https://192.168.0.41:56793/api/v1/status", pairedConsoleOrigin: paired))
    XCTAssertNil(ObjectiveFilesContract.safeExternalResultURL("javascript:alert(1)", pairedConsoleOrigin: paired))
    XCTAssertNil(ObjectiveFilesContract.safeExternalResultURL("file:///etc/passwd", pairedConsoleOrigin: paired))
    XCTAssertNil(ObjectiveFilesContract.safeExternalResultURL("https://user:pass@github.com/a/b/pull/1", pairedConsoleOrigin: paired))
    XCTAssertNil(ObjectiveFilesContract.safeExternalResultURL("/api/v1/objectives/shared/list", pairedConsoleOrigin: paired))
  }

  func testParseSharedListFiltersUnsafePathsAndGroupsConsistently() throws {
    let json = Data("""
      {
        "entries": [
          {"path": "captures/screen.png", "bytes": 2048, "modifiedAt": 1000, "kind": "image"},
          {"path": "docs/report.md", "bytes": 512, "modifiedAt": 3000, "kind": "text"},
          {"path": "docs/older.txt", "bytes": 100, "modifiedAt": 2000, "kind": "text"},
          {"path": "../escape.txt", "bytes": 10, "modifiedAt": 9999, "kind": "text"},
          {"path": "bundle/app.zip", "bytes": 4096, "modifiedAt": 1500, "kind": "file"},
          {"path": "src/main.ts", "bytes": 300, "modifiedAt": 2500, "kind": "text"}
        ],
        "truncated": true
      }
      """.utf8)

    let list = try ObjectiveFilesContract.parseSharedList(json)
    XCTAssertTrue(list.truncated)
    XCTAssertEqual(list.entries.count, 5)
    XCTAssertFalse(list.entries.contains { $0.path.contains("..") })

    let groups = ObjectiveFilesContract.groupSharedFolderEntries(list.entries)
    XCTAssertEqual(groups.map(\.id), [.image, .doc, .code, .other])
    let docGroup = try XCTUnwrap(groups.first { $0.id == .doc })
    XCTAssertEqual(docGroup.entries.map(\.path), ["docs/report.md", "docs/older.txt"])

    let zipEntry = try XCTUnwrap(list.entries.first { $0.path == "bundle/app.zip" })
    let imgEntry = try XCTUnwrap(list.entries.first { $0.path == "captures/screen.png" })
    XCTAssertFalse(ObjectiveFilesContract.isPreviewable(zipEntry))
    XCTAssertTrue(ObjectiveFilesContract.isPreviewable(imgEntry))
  }

  func testParseSharedChunkDecodesBase64AndRejectsMalformedPayloads() throws {
    let payload = Data("안녕하세요 fleet chunk\n".utf8)
    let b64 = payload.base64EncodedString()
    let json = Data("""
      {
        "offset": 0,
        "next": 786432,
        "size": 900000,
        "version": "v1-sha",
        "type": "text/plain",
        "data": "\(b64)"
      }
      """.utf8)

    let chunk = try ObjectiveFilesContract.parseSharedChunk(json)
    XCTAssertEqual(chunk.offset, 0)
    XCTAssertEqual(chunk.next, 786432)
    XCTAssertEqual(chunk.size, 900000)
    XCTAssertEqual(chunk.version, "v1-sha")
    XCTAssertEqual(String(decoding: chunk.data, as: UTF8.self), "안녕하세요 fleet chunk\n")

    let invalid = Data("""
      {"offset":0,"size":10,"version":"v1","data":"!!!not-base64!!!"}
      """.utf8)
    XCTAssertThrowsError(try ObjectiveFilesContract.parseSharedChunk(invalid))
  }
}

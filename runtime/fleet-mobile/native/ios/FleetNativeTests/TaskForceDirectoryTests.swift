import Foundation
import XCTest
@testable import FleetNative

final class TaskForceDirectoryTests: XCTestCase {
  @MainActor
  func testSelectionIsBoundToAnAccessibleRoomAndTheOriginalLogin() async throws {
    let first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    let second = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    let response = Data("""
    {"taskforces":[
      {"id":"\(first)","name":"Crew","topic":"A","members":[],"createdAt":1,"lastSeq":0,"judging":[]},
      {"id":"\(second)","name":"Crew","topic":"B","members":[],"createdAt":2,"lastSeq":0,"judging":[]}
    ]}
    """.utf8)
    let api = TaskForceWire { route, _, _ in
      guard case .list = route else { XCTFail("Opening a destination must not post"); throw TaskForceFailure.invalid }
      return (200, response)
    }
    var authorized = true
    let directory = TaskForceDirectory(api: api) { authorized }
    await directory.load()
    let source = directory.snapshot.generation
    let selected = try XCTUnwrap(directory.snapshot.rows.last)
    XCTAssertTrue(directory.onOpenTaskForce(second, from: source))
    let visit = try XCTUnwrap(directory.snapshot.visit)
    XCTAssertEqual(visit.id, second)
    directory.hide(reconnecting: true)
    XCTAssertTrue(directory.snapshot.rows.isEmpty)
    await directory.load()
    XCTAssertFalse(directory.isCurrent(visit))
    XCTAssertFalse(directory.onOpenTaskForce(first, from: source))
    XCTAssertEqual(directory.snapshot.visit?.id, second)
    directory.receive(.removed(id: second))
    directory.receive(.state(selected))
    let current = directory.snapshot.generation
    XCTAssertFalse(directory.onOpenTaskForce(second, from: current))
    XCTAssertNil(directory.snapshot.visit)
    XCTAssertTrue(directory.snapshot.unavailable)
    authorized = false
    XCTAssertFalse(directory.onOpenTaskForce(first, from: current))
    XCTAssertTrue(directory.snapshot.rows.isEmpty)
  }
}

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

  @MainActor
  func testReplyChainsStatusesAndPersistentReadProgress() throws {
    let id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    let a = "11111111-1111-4111-8111-111111111111"
    let b = "22222222-2222-4222-8222-222222222222"
    let c = "33333333-3333-4333-8333-333333333333"
    let d = "44444444-4444-4444-8444-444444444444"
    func row(_ seq: Int, _ kind: String, _ speaker: String? = nil, reply: Int? = nil,
             responding: Int? = nil, replaces: Int? = nil, text: String = "body") -> TaskForceEntry {
      TaskForceEntry(seq: seq, at: seq, kind: kind, commodoreId: speaker, code: nil, text: text,
                     mentions: [], actions: [], replyTo: reply, respondingTo: responding, supersedes: replaces)
    }
    let entries = [
      row(1, "person"), row(2, "commodore", a, reply: 1), row(3, "person", replaces: 1),
      row(4, "commodore", b, responding: 2), row(5, "commodore", a, reply: 1, text: " "),
      row(6, "admiral", reply: 1), row(7, "commodore", b, reply: 8), row(8, "commodore", b, reply: 7)
    ]
    let folds = analyzeTaskforceSupersedes(entries)
    XCTAssertEqual(folds.foldedEntryToTarget, [2: 1, 4: 1])
    XCTAssertEqual(folds.anchorBeforeSeq[3], 1)
    let collapsed = TaskForceTimelineRow.rows(entries: entries, folds: folds, expanded: [], boundary: 2)
    XCTAssertEqual(Array(collapsed.map(\.id).prefix(4)), ["entry-1", "unread", "fold-1", "entry-3"])
    XCTAssertEqual(extractTaskforceExcerpt("\n## **첫**  _문장_입니다\n끝", maxChars: 4), "첫 문…")
    let members = [a,b,c,d]
    let status = TaskForceJudging(judging: [a,b,c], reviewing: [a,d], outcomes: [
      b: .init(outcome: .failed, at: 7), c: .init(outcome: .failed, at: 6), d: .init(outcome: .silent, at: 6)
    ], at: 9)
    XCTAssertEqual(computeTaskforceMemberStatuses(members: members, entries: entries, status: status, chainPaused: false),
                   [.reviewing: [a], .waiting: [b], .failed: [c], .silent: [d]])
    XCTAssertEqual(computeTaskforceMemberStatuses(members: members, entries: entries, status: status, chainPaused: true),
                   [.failed: [c], .silent: [d]])
    XCTAssertEqual(TaskForceJudging(judging: [a,b], at: 8).reviewing, [a,b])

    let suite = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let store = TaskForceRoomStore(consoleId: "console", defaults: defaults)
    var summary = TaskForceSummary(id: id, name: "Room", topic: "", members: members, createdAt: 1,
                                   lastSeq: 1, judging: [], counts: TaskForceCounts(person: 1, commodore: 0))
    store.seedReadCursorIfAbsent(summary)
    for item in entries.dropFirst() { summary.append(item) }
    store.seedReadCursorIfAbsent(summary)
    XCTAssertEqual(computeTaskforceUnreadCount(summary, cursor: store.cursors[id]), 4)
    let count = computeReadCommodoreCountAtSeq(entries, total: 4, seq: 4)
    store.markTaskforceRead(id, seq: 4, count: count)
    store.markTaskforceRead(id, seq: 2, count: 1)
    let restored = TaskForceRoomStore(consoleId: "console", defaults: defaults)
    XCTAssertEqual(restored.cursors[id], TaskforceReadCursor(seq: 4, readCommodoreCount: 2))
    XCTAssertEqual(computeTaskforceUnreadCount(summary, cursor: restored.cursors[id]), 2)
    XCTAssertNil(TaskForceRoomStore(consoleId: "other", defaults: defaults).cursors[id])
    restored.receive(.removed(id: id))
    XCTAssertNil(TaskForceRoomStore(consoleId: "console", defaults: defaults).cursors[id])
  }
}

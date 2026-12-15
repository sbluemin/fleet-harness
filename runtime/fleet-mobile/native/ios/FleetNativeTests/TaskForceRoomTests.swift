import Foundation
import XCTest
@testable import FleetNative

@MainActor
final class TaskForceRoomTests: XCTestCase {
  nonisolated private static let roomA = "aaaa1111-1111-4111-8111-aaaaaaaa1111"
  nonisolated private static let roomB = "bbbb2222-2222-4222-8222-bbbbbbbb2222"
  nonisolated private static let cmA = "11111111-1111-4111-8111-111111111111"
  nonisolated private static let cmB = "22222222-2222-4222-8222-222222222222"

  private final class Gate<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var cont: CheckedContinuation<T, Error>?
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async throws -> T {
      try await withCheckedThrowingContinuation { c in
        let toWake: [CheckedContinuation<Void, Never>] = lock.withLock {
          cont = c
          let w = waiters; waiters = []; return w
        }
        for w in toWake { w.resume() }
      }
    }

    func waitUntilEntered() async {
      await withCheckedContinuation { c in
        let ready: Bool = lock.withLock {
          if cont != nil { return true }
          waiters.append(c)
          return false
        }
        if ready { c.resume() }
      }
    }

    func resume(returning value: T) {
      let c = lock.withLock { let old = cont; cont = nil; return old }
      c?.resume(returning: value)
    }

    func resume(throwing error: Error) {
      let c = lock.withLock { let old = cont; cont = nil; return old }
      c?.resume(throwing: error)
    }
  }

  private final class Box<T>: @unchecked Sendable { var value: T? }

  private final class FakeAPI: TaskForceAPI, @unchecked Sendable {
    struct PostCall: Equatable, Sendable {
      let id: String; let text: String; let mentions: [String]; let clientSendId: UUID
    }

    private let lock = NSLock()
    private var _reads: [(String, Int?)] = []
    private var _posts: [PostCall] = []
    var onRead: (@Sendable (String, Int?) async throws -> TaskForcePage)?
    var onPost: (@Sendable (String, String, [String], UUID) async throws -> TaskForceReceipt)?

    var reads: [(String, Int?)] { lock.withLock { _reads } }
    var posts: [PostCall] { lock.withLock { _posts } }

    func list() async throws -> [TaskForceSummary] { [] }

    func read(id: String, before: Int?) async throws -> TaskForcePage {
      lock.withLock { _reads.append((id, before)) }
      guard let onRead else { throw TaskForceFailure.failed }
      return try await onRead(id, before)
    }

    func post(id: String, text: String, mentions: [String], clientSendId: UUID) async throws -> TaskForceReceipt {
      lock.withLock { _posts.append(PostCall(id: id, text: text, mentions: mentions, clientSendId: clientSendId)) }
      guard let onPost else { throw TaskForceFailure.failed }
      return try await onPost(id, text, mentions, clientSendId)
    }
  }

  nonisolated private static func summary(
    id: String = roomA, name: String = "Synth TF", topic: String = "Topic",
    members: [String] = [cmA, cmB], createdAt: Int = 1_765_700_000_000,
    lastSeq: Int = 2, judging: [String] = [], preview: TaskForcePreview? = nil
  ) -> TaskForceSummary {
    TaskForceSummary(
      id: id, name: name, topic: topic, members: members,
      createdAt: createdAt, lastSeq: lastSeq, judging: judging, preview: preview
    )
  }

  nonisolated private static func entry(
    seq: Int, at: Int = 1_765_700_001_000, kind: String = "person",
    commodoreId: String? = nil, code: String? = nil, text: String = "hello",
    mentions: [String] = [], actions: [TaskForceAction] = [], imageNames: [String] = []
  ) -> TaskForceEntry {
    TaskForceEntry(
      seq: seq, at: at, kind: kind, commodoreId: commodoreId, code: code,
      text: text, mentions: mentions, actions: actions, imageNames: imageNames
    )
  }

  private func makeLoadedVM(
    id: String = roomA, members: [String] = [cmA, cmB], lastSeq: Int = 2,
    api: FakeAPI, isCurrent: @escaping @MainActor () -> Bool = { true }
  ) async -> TaskForceRoomViewModel {
    api.onRead = { rid, _ in
      TaskForcePage(room: Self.summary(id: rid, members: members, lastSeq: lastSeq), entries: [], hasMore: false, judgingAt: 10)
    }
    let vm = TaskForceRoomViewModel(roomId: id, api: api, isCurrent: isCurrent)
    await vm.load()
    return vm
  }

  func testSendRequiresInitialLoadAndDelayedReadPreservesSameSeqState() async {
    let api = FakeAPI()
    let readGate = Gate<TaskForcePage>()
    api.onRead = { _, _ in try await readGate.wait() }

    let vm = TaskForceRoomViewModel(roomId: Self.roomA, initialSummary: Self.summary(), api: api, isCurrent: { true })
    vm.draftText = "before load"
    XCTAssertFalse(vm.canSubmitDraft)
    await vm.send()
    XCTAssertEqual(api.posts.count, 0)

    let loadTask = Task { await vm.load() }
    await readGate.waitUntilEntered()

    // Same-seq state update removes cmB while initial read is in flight
    vm.receive(.state(Self.summary(members: [Self.cmA], lastSeq: 3)))
    vm.receive(.judging(id: Self.roomA, members: [Self.cmA], at: 200))

    readGate.resume(returning: TaskForcePage(
      room: Self.summary(members: [Self.cmA, Self.cmB], lastSeq: 3, judging: [Self.cmB]),
      entries: [Self.entry(seq: 3, kind: "commodore", commodoreId: Self.cmA, text: "r")],
      hasMore: false, judgingAt: 100
    ))
    await loadTask.value

    XCTAssertTrue(vm.isLoaded)
    XCTAssertEqual(vm.room?.members, [Self.cmA])
    XCTAssertEqual(vm.judging, [Self.cmA])
    XCTAssertTrue(vm.canSubmitDraft)
  }

  func testSendAckAndEchoOrderPreservesLaterFailureAndClearsRestoredDraft() async throws {
    let api = FakeAPI()
    let vm = await makeLoadedVM(api: api)

    let gateA = Gate<TaskForceReceipt>()
    let callNum = Box<Int>()
    callNum.value = 0
    api.onPost = { _, _, _, _ in
      let next = (callNum.value ?? 0) + 1
      callNum.value = next
      if next == 1 { return try await gateA.wait() }
      throw TaskForceFailure.failed
    }

    // Send A: echo arrives first -> send B fails -> late ack for A must NOT clear B's error
    vm.draftText = "msg A"
    let taskA = Task { await vm.send() }
    await gateA.waitUntilEntered()
    let idA = try XCTUnwrap(api.posts.first?.clientSendId)
    vm.receive(.ledger(id: Self.roomA, entry: Self.entry(seq: 10, text: "msg A"), clientSendId: idA))
    XCTAssertNil(vm.pendingSend)

    vm.draftText = "msg B"
    await vm.send()
    XCTAssertEqual(vm.sendError, .uncertain)
    XCTAssertEqual(vm.draftText, "msg B")

    gateA.resume(returning: TaskForceReceipt(room: Self.summary(lastSeq: 10), entry: Self.entry(seq: 10, text: "msg A")))
    await taskA.value
    XCTAssertEqual(vm.sendError, .uncertain)
    XCTAssertEqual(vm.draftText, "msg B")

    // Late echo for failed B clears untouched restored draft so user won't resend duplicate
    let idB = try XCTUnwrap(api.posts.last?.clientSendId)
    vm.receive(.ledger(id: Self.roomA, entry: Self.entry(seq: 11, text: "msg B"), clientSendId: idB))
    XCTAssertEqual(vm.draftText, "")
    XCTAssertNil(vm.sendError)
    XCTAssertEqual(vm.entries.map(\.seq), [10, 11])
  }

  func testDuplicateLabelsUseIDsAndStaleMentionBlocksInsteadOfAll() async {
    let api = FakeAPI()
    let vm = await makeLoadedVM(api: api)
    api.onPost = { id, text, mentions, _ in
      TaskForceReceipt(room: Self.summary(id: id, lastSeq: 5), entry: Self.entry(seq: 5, text: text, mentions: mentions))
    }

    let dir = [Self.cmA: "Alpha", Self.cmB: "Alpha"]
    let members = [Self.cmA, Self.cmB]
    XCTAssertNotEqual(
      TaskForceStrings.disambiguatedLabel(for: Self.cmA, memberIds: members, directory: dir, fallback: "Commodore"),
      TaskForceStrings.disambiguatedLabel(for: Self.cmB, memberIds: members, directory: dir, fallback: "Commodore")
    )

    vm.draftText = "Hello Alpha"
    await vm.send()
    XCTAssertEqual(api.posts[0].mentions, [])

    vm.toggleMention(id: Self.cmB)
    vm.draftText = "Directed"
    await vm.send()
    XCTAssertEqual(api.posts[1].mentions, [Self.cmB])

    vm.toggleMention(id: Self.cmB)
    vm.draftText = "After leave"
    vm.receive(.state(Self.summary(id: Self.roomA, members: [Self.cmA], lastSeq: 6)))
    XCTAssertEqual(vm.staleMentionIds, [Self.cmB])
    XCTAssertFalse(vm.canSubmitDraft)

    await vm.send()
    XCTAssertEqual(api.posts.count, 2)
    XCTAssertEqual(vm.sendError, .staleRecipients([Self.cmB]))

    vm.removeMention(id: Self.cmB)
    XCTAssertTrue(vm.canSubmitDraft)
  }

  func testRemovalUnavailableAndNonCurrentClearDraftAndBlock() async {
    var current = true
    let api = FakeAPI()
    let vm = await makeLoadedVM(api: api, isCurrent: { current })
    vm.draftText = "sensitive draft"
    vm.toggleMention(id: Self.cmB)

    vm.receive(.ledger(id: Self.roomB, entry: Self.entry(seq: 99, text: "foreign"), clientSendId: nil))
    vm.receive(.removed(id: Self.roomB))
    XCTAssertTrue(vm.isVisible)
    XCTAssertTrue(vm.entries.isEmpty)

    vm.receive(.removed(id: Self.roomA))
    XCTAssertTrue(vm.isUnavailable)
    XCTAssertFalse(vm.isVisible)
    XCTAssertEqual(vm.draftText, "")
    XCTAssertTrue(vm.selectedMentionIds.isEmpty)
    XCTAssertNil(vm.room)

    await vm.send()
    XCTAssertEqual(api.posts.count, 0)

    let api2 = FakeAPI()
    let vm2 = await makeLoadedVM(id: Self.roomB, api: api2, isCurrent: { current })
    vm2.draftText = "draft before switch"
    current = false
    vm2.refreshVisibility()
    XCTAssertFalse(vm2.isVisible)
    XCTAssertEqual(vm2.draftText, "")
    XCTAssertNil(vm2.room)
  }

  func testHomeMixedAndRecentOrdering() {
    let c1 = CommodoreSummary(
      commodoreId: Self.cmA, alias: nil, label: "One", theaters: [], active: true,
      run: CommodoreRunStatus(phase: "idle", step: nil, reason: nil, nextWakeAt: nil),
      last: CommodoreLastMessage(at: 2000, text: "hi", from: "commodore")
    )
    let tf1 = Self.summary(id: Self.roomA, createdAt: 1000, preview: TaskForcePreview(at: 3000, text: "p"))
    let tf2 = Self.summary(id: Self.roomB, createdAt: 1500, preview: nil)

    XCTAssertEqual(
      TaskForceHomeOrdering.mixedList(commodores: [c1], taskForces: [tf1, tf2], order: [Self.roomB, Self.cmA]).map(\.rawId),
      [Self.roomB, Self.cmA, Self.roomA]
    )
    XCTAssertEqual(
      TaskForceHomeOrdering.recentMixed(commodores: [c1], taskForces: [tf1, tf2], limit: 2).map(\.rawId),
      [Self.roomA, Self.cmA]
    )
  }

  /// F11: TaskForce inline draft images are validated, preserved on send failure for retry,
  /// and cleared when the room becomes non-current or unavailable (room/console isolation).
  func testDraftImagesPreservedOnFailureAndClearedOnIsolation() async {
    var current = true
    let api = FakeAPI()
    let vm = await makeLoadedVM(api: api, isCurrent: { current })

    // Minimal valid 1x1 PNG bytes
    let pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQcGj4DwADRAHgMqq/hAAAAABJRU5ErkJggg=="
    let pngData = Data(base64Encoded: pngBase64)!

    vm.addDraftImages([(data: pngData, fileName: "shot.png")])
    XCTAssertEqual(vm.draftImages.count, 1)
    vm.draftText = "check image"

    // First send fails: draft text + image are restored for retry.
    await vm.send()
    XCTAssertEqual(vm.draftImages.count, 1)
    XCTAssertEqual(vm.draftText, "check image")

    // Leaving room clears draft images (isolation).
    current = false
    vm.refreshVisibility()
    XCTAssertTrue(vm.draftImages.isEmpty)
    XCTAssertTrue(vm.draftText.isEmpty)
  }
}

import Foundation
import SwiftUI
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

    func post(id: String, text: String, mentions: [String], images: [TaskForcePostImage], supersedes: Int?, clientSendId: UUID) async throws -> TaskForceReceipt {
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
    vm.document = ComposerDocument("before load")
    XCTAssertFalse(vm.canSubmitDraft)
    await vm.send()
    XCTAssertEqual(api.posts.count, 0)

    let loadTask = Task { await vm.load() }
    await readGate.waitUntilEntered()

    // Same-seq state update removes cmB while initial read is in flight
    vm.receive(.state(Self.summary(members: [Self.cmA], lastSeq: 3)))
    vm.receive(.judging(id: Self.roomA, status: .init(judging: [Self.cmA], at: 200)))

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
    vm.document = ComposerDocument("msg A")
    let taskA = Task { await vm.send() }
    await gateA.waitUntilEntered()
    let idA = try XCTUnwrap(api.posts.first?.clientSendId)
    vm.receive(.ledger(id: Self.roomA, entry: Self.entry(seq: 10, text: "msg A"), clientSendId: idA))
    XCTAssertNil(vm.pendingSend)

    vm.document = ComposerDocument("msg B")
    await vm.send()
    XCTAssertEqual(vm.sendError, .uncertain)
    XCTAssertEqual(vm.document.text, "msg B")

    gateA.resume(returning: TaskForceReceipt(room: Self.summary(lastSeq: 10), entry: Self.entry(seq: 10, text: "msg A")))
    await taskA.value
    XCTAssertEqual(vm.sendError, .uncertain)
    XCTAssertEqual(vm.document.text, "msg B")

    // Late echo for failed B clears untouched restored draft so user won't resend duplicate
    let idB = try XCTUnwrap(api.posts.last?.clientSendId)
    vm.receive(.ledger(id: Self.roomA, entry: Self.entry(seq: 11, text: "msg B"), clientSendId: idB))
    XCTAssertEqual(vm.document.text, "")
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

    vm.document = ComposerDocument("Hello Alpha")
    await vm.send()
    XCTAssertEqual(api.posts[0].mentions, [])

    let alpha = ComposerCandidate(id: Self.cmB, name: "Alpha", label: "Alpha (222222)")
    vm.document = .message("@Alpha Directed", references: [alpha])
    await vm.send()
    XCTAssertEqual(api.posts[1].mentions, [Self.cmB])

    let other = ComposerCandidate(id: Self.cmA, name: "One", label: "One")
    vm.document = .message("@One @Alpha After leave", references: [other, alpha])
    vm.receive(.state(Self.summary(id: Self.roomA, members: [Self.cmA], lastSeq: 6)))
    XCTAssertEqual(vm.staleMentionIds, [Self.cmB])
    XCTAssertFalse(vm.canSubmitDraft)

    await vm.send()
    XCTAssertEqual(api.posts.count, 2)
    XCTAssertEqual(vm.sendError, .staleRecipients([Self.cmB]))

    guard let deletion = vm.document.chipDeletion(before: 4) else { return XCTFail("Missing chip") }
    vm.document.replace(deletion, with: "")
    XCTAssertEqual(vm.document.serialized(names: [:]), "@One After leave")
    XCTAssertEqual(vm.document.ids, [Self.cmA])
    XCTAssertTrue(vm.canSubmitDraft)
  }

  func testRemovalUnavailableAndNonCurrentClearDraftAndBlock() async {
    var current = true
    let api = FakeAPI()
    let vm = await makeLoadedVM(api: api, isCurrent: { current })
    vm.document = .message("@Two sensitive draft", references: [.init(id: Self.cmB, name: "Two", label: "Two")])

    vm.receive(.ledger(id: Self.roomB, entry: Self.entry(seq: 99, text: "foreign"), clientSendId: nil))
    vm.receive(.removed(id: Self.roomB))
    XCTAssertTrue(vm.isVisible)
    XCTAssertTrue(vm.entries.isEmpty)

    vm.receive(.removed(id: Self.roomA))
    XCTAssertTrue(vm.isUnavailable)
    XCTAssertFalse(vm.isVisible)
    XCTAssertEqual(vm.document.text, "")
    XCTAssertTrue(vm.document.ids.isEmpty)
    XCTAssertNil(vm.room)

    await vm.send()
    XCTAssertEqual(api.posts.count, 0)

    let api2 = FakeAPI()
    let vm2 = await makeLoadedVM(id: Self.roomB, api: api2, isCurrent: { current })
    vm2.document = ComposerDocument("draft before switch")
    current = false
    vm2.refreshVisibility()
    XCTAssertFalse(vm2.isVisible)
    XCTAssertEqual(vm2.document.text, "")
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
    let store = TaskForceRoomStore()
    let vm = TaskForceRoomViewModel(roomId: Self.roomA, initialSummary: Self.summary(), api: api,
                                    store: store, isCurrent: { current })
    api.onRead = { _, _ in TaskForcePage(room: Self.summary(), entries: [], hasMore: false, judgingAt: 1) }
    await vm.load()

    // Minimal valid 1x1 PNG bytes
    let pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQcGj4DwADRAHgMqq/hAAAAABJRU5ErkJggg=="
    let pngData = Data(base64Encoded: pngBase64)!

    vm.addDraftImages([(data: pngData, fileName: "shot.png")])
    XCTAssertEqual(vm.draftImages.count, 1)

    vm.supersedesSeq = 1
    vm.document = .message("@A check image", references: [.init(id: Self.cmA, name: "A", label: "A")])
    vm.quotes.attach(ConversationQuote(kind: "question", excerpt: "진행", sourceLabel: "A", note: "일정은?"))
    let original = vm.document
    // First send fails: the complete draft remains available to retry.
    await vm.send()
    XCTAssertEqual(vm.draftImages.count, 1)
    XCTAssertEqual(vm.document, original)
    XCTAssertEqual(vm.supersedesSeq, 1)
    XCTAssertEqual(vm.failedSend?.content.document, original)
    XCTAssertEqual(vm.failedSend?.content.images, vm.draftImages)
    XCTAssertEqual(ConversationQuoteCodec.split(api.posts.last?.text ?? "").quotes.first?.note, "일정은?")

    // A stale visit cannot access the retained draft.
    current = false
    vm.refreshVisibility()
    XCTAssertTrue(vm.draftImages.isEmpty)
    XCTAssertTrue(vm.document.text.isEmpty)

    XCTAssertTrue(store.draft(for: Self.roomB).content.images.isEmpty)
    let reopened = TaskForceRoomViewModel(roomId: Self.roomA, initialSummary: Self.summary(), api: api,
                                          store: store, isCurrent: { true })
    await reopened.load()
    XCTAssertEqual(reopened.draftImages.count, 1)
    XCTAssertEqual(reopened.quotes.first?.kind, "question")
    XCTAssertEqual(reopened.quotes.first?.note, "일정은?")
    XCTAssertEqual(reopened.document, original)
    XCTAssertEqual(reopened.supersedesSeq, 1)
    XCTAssertNotNil(reopened.failedSend)
    store.receive(.removed(id: Self.roomA))
    XCTAssertTrue(store.draft(for: Self.roomA).content.images.isEmpty)
    XCTAssertTrue(reopened.document.ids.isEmpty)
  }

  func testInlineChipAndInFlightEditsSurviveReceiptAndEcho() async throws {
    let api = FakeAPI()
    let vm = await makeLoadedVM(api: api)
    let member = ComposerCandidate(id: Self.cmA, name: "민수", label: "민수")
    var doc = ComposerDocument("🟢 한글 @민")
    let token = try XCTUnwrap(doc.token(at: NSRange(location: doc.text.utf16.count, length: 0)))
    XCTAssertEqual(token.query, "민")
    let caret = doc.insert(member, replacing: token)
    var deleted = doc
    deleted.replace(try XCTUnwrap(doc.chipDeletion(before: caret)), with: "")
    XCTAssertEqual(deleted.text, "🟢 한글 ")
    XCTAssertTrue(deleted.ids.isEmpty)
    doc.replace(NSRange(location: caret, length: 0), with: "이어쓰기")
    vm.document = doc
    vm.supersedesSeq = 1
    let gate = Gate<TaskForceReceipt>()
    api.onPost = { _, _, _, _ in try await gate.wait() }
    let task = Task { await vm.send(names: [Self.cmA: "민수님"]) }
    await gate.waitUntilEntered()
    let post = try XCTUnwrap(api.posts.last)
    XCTAssertEqual(post.text, "🟢 한글 @민수님 이어쓰기")
    XCTAssertEqual(post.mentions, [Self.cmA])
    vm.document = .message("@민수 다음", references: [member])
    vm.supersedesSeq = nil
    let entry = Self.entry(seq: 3, text: post.text, mentions: post.mentions)
    vm.receive(.ledger(id: Self.roomA, entry: entry, clientSendId: post.clientSendId))
    gate.resume(returning: TaskForceReceipt(room: Self.summary(lastSeq: 3), entry: entry))
    await task.value
    XCTAssertEqual(vm.document.serialized(names: [:]), "@민수 다음")
    XCTAssertEqual(vm.document.ids, [Self.cmA])
    XCTAssertNil(vm.supersedesSeq)
  }

  func testWireAdmiralReferencesAndPostOmissions() async throws {
    let room = Self.roomA, id = Self.cmA
    let summary = """
    {"id":"\(room)","name":"Room","topic":"new","members":["\(id)"],"createdAt":1,"lastSeq":4,
     "chain":{"paused":true,"count":15,"limit":15,"pause":{"seq":4,"targets":["\(id)"]}},
     "counts":{"person":2,"commodore":1},"preview":{"at":4,"seq":4,"text":"ok","speaker":{"kind":"admiral"}}}
    """
    let status = """
    "taskforceId":"\(room)","judging":["\(id)"],"reviewing":["\(Self.cmB)"],"at":6,"outcomes":{"\(id)":{"outcome":"failed","at":5}}
    """
    let page = Data("""
    {"taskforce":\(summary),"judging":{\(status)},"hasMore":false,"entries":[
      {"seq":1,"at":1,"speaker":{"kind":"person"},"text":"first"},
      {"seq":2,"at":2,"speaker":{"kind":"system","code":"topic-changed"},"text":"new","previousTopic":"old"},
      {"seq":3,"at":3,"speaker":{"kind":"person"},"text":"next","supersedes":1},
      {"seq":4,"at":4,"speaker":{"kind":"admiral"},"text":"ok","replyTo":3,"respondingTo":1,"deferred":true,"admiralDelegationId":"a"}
    ]}
    """.utf8)
    let mismatch = UUID()
    let wire = TaskForceWire { route, body, sendID in
      if case .read = route { return (200, page) }
      let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
      let directed = json["text"] as? String == "@민수 확인"
      if directed {
        XCTAssertEqual(json["mentions"] as? [String], [id])
        XCTAssertEqual(json["supersedes"] as? Int, sendID == mismatch ? 2 : 1)
      } else {
        XCTAssertNil(json["mentions"])
        XCTAssertNil(json["supersedes"])
      }
      let extra = directed ? ",\"mentions\":[\"\(id)\"],\"supersedes\":1" : ""
      return (200, Data("""
      {"taskforce":\(summary),"entry":{"seq":4,"at":4,"speaker":{"kind":"person"},"text":"\(directed ? "@민수 확인" : "all")"\(extra)}}
      """.utf8))
    }
    let loaded = try await wire.read(id: room, before: nil)
    XCTAssertEqual(loaded.entries.last?.kind, "admiral")
    XCTAssertEqual(loaded.entries.last?.admiralDelegationId, "a")
    XCTAssertEqual(loaded.entries.last?.deferred, true)
    XCTAssertEqual(loaded.entries[1].previousTopic, "old")
    XCTAssertEqual(loaded.entries[2].supersedes, 1)
    XCTAssertEqual(replySourceSeq(loaded.entries[3]), 3)
    XCTAssertTrue(loaded.room.chainPaused)
    XCTAssertEqual(loaded.room.chain?.pause?.targets, [id])
    XCTAssertEqual(loaded.room.preview?.speaker?.kind, "admiral")
    XCTAssertEqual(loaded.room.counts.commodore, 1)
    let event = try JSONDecoder().decode(TaskForceEvent.self, from: Data("{\"op\":\"taskforce-judging\",\(status)}".utf8))
    guard case .judging(_, let snapshot) = event else { return XCTFail("Missing status") }
    XCTAssertEqual(snapshot.reviewing, [])
    XCTAssertEqual(snapshot.outcomes[id]?.outcome, .failed)
    _ = try await wire.post(id: room, text: " all ", mentions: [], images: [], supersedes: nil, clientSendId: UUID())
    _ = try await wire.post(id: room, text: "@민수 확인", mentions: [id], images: [], supersedes: 1, clientSendId: UUID())
    do {
      _ = try await wire.post(id: room, text: "@민수 확인", mentions: [id], images: [], supersedes: 2, clientSendId: mismatch)
      XCTFail("Mismatched replacement was accepted")
    } catch TaskForceFailure.invalid {}
  }

  func testKoreanMarkedQueryBecomesOneEditableReference() throws {
    let editor = ReferenceEditorState()
    let candidate = ComposerCandidate(id: Self.cmA, name: "민수", label: "민수")
    var document = ComposerDocument()
    let binding = Binding(get: { document }, set: { document = $0 })
    let host = UIHostingController(rootView: ReferenceTextView(
      document: binding, state: editor, candidates: [candidate], avatar: { _ in AnyView(EmptyView()) }))
    let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.rootViewController = host
    window.isHidden = false
    defer {
      window.isHidden = true
      window.rootViewController = nil
    }
    host.view.setNeedsLayout()
    host.view.layoutIfNeeded()
    let input = try XCTUnwrap(editor.view)
    input.becomeFirstResponder()
    input.insertText("@")
    input.setMarkedText("민", selectedRange: NSRange(location: 1, length: 0))
    XCTAssertNotNil(input.markedTextRange)
    XCTAssertEqual(editor.token?.query, "민")
    editor.select(candidate)
    XCTAssertEqual(document.ids, [Self.cmA])
    input.setMarkedText("한", selectedRange: NSRange(location: 1, length: 0))
    XCTAssertNotNil(input.markedTextRange)
    input.unmarkText()
    XCTAssertEqual(editor.finalizeForSend()?.serialized(names: [:]), "@민수 한")
    input.deleteBackward()
    input.deleteBackward()
    XCTAssertEqual(editor.finalizeForSend(), ComposerDocument())
  }
}

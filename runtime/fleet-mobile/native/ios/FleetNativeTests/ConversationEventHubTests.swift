import Combine
import Foundation
import UIKit
import XCTest
@testable import FleetNative

@MainActor
final class ConversationEventHubTests: XCTestCase {
  /// Save even expired callbacks so a late open can be delivered deliberately.
  @MainActor private final class Driver {
    var reports: [String] = []
    var callbacks: [CommodoreEventHub.Emit] = []
    var presenceCallbacks: [CommodoreEventHub.EmitPresence] = []
    var sources: [AsyncStream<Void>.Continuation] = []
    var openCount = 0
    var reads = 0
    func beginRead() { reads += 1 }
    var peak = 0
    let grade: ConsoleAccessGrade
    init(_ grade: ConsoleAccessGrade = .full) { self.grade = grade }

    lazy var session = ConsoleSessionHandle(
      activeConsoleId: "test", accountKey: "account", sessionKey: "login", accessGrade: grade,
      endpoint: ConsoleEndpoint(origin: "https://test.invalid", hostname: "test.invalid", port: 443,
                                label: "test", fingerprint: ""), client: PinnedHTTPClient(),
      onRosterEvent: { [weak self] kind, id in self?.reports.append("\(kind):\(id ?? "-")") },
      onUnauthorized: { _ in XCTFail("No network in this test") }
    )
    lazy var hub = CommodoreEventHub(session: session, connect: { [weak self] handle, emit, presence in
      guard let self else { throw CancellationError() }
      XCTAssertTrue(handle === self.session)
      self.openCount += 1
      self.peak = max(self.peak, self.openCount)
      defer { self.openCount -= 1 }
      let source = AsyncStream<Void>.makeStream()
      self.sources.append(source.continuation)
      self.callbacks.append(emit)
      self.presenceCallbacks.append(presence)
      for await _ in source.stream {}
    }, retry: { _ in await Task.yield() })

    func send(_ json: String, channel: String = "commodore") throws {
      let envelope = Data(#"{"event":"\#(channel)","data":\#(json)}"#.utf8)
      let wire = try JSONDecoder().decode(CommodoreEnvelope.self, from: envelope)
      if let event = wire.event { try XCTUnwrap(callbacks.last)(event) }
    }

    func model(_ id: String = "a", store: ConversationMemoryStore? = nil,
               sender: ConversationMessageSender? = nil,
               fetch: @escaping ConversationTranscriptFetcher) -> CommodoreConversationViewModel {
      CommodoreConversationViewModel(
        scopeKey: .init(consoleKey: "test", accountKey: "account", commodoreId: id),
        sessionKey: session.sessionKey, commodoreName: id, canSend: true, isActive: false,
        transcript: fetch,
        sendMessage: sender ?? { _, _ in
          Data(#"{"commodoreId":"a","entry":{"kind":"message","at":1,"seq":6,"text":"sent"}}"#.utf8)
        }, eventHub: hub,
        access: ConversationAccess(valid: { [session] in session.isValid },
                                   observeInvalidation: { [session] in session.onInvalidate($0) }),
        store: store ?? ConversationMemoryStore()
      )
    }
  }

  private func waitFor(_ condition: () -> Bool) async throws {
    let clock = ContinuousClock()
    let deadline = clock.now + .seconds(2)
    while !condition() {
      if clock.now >= deadline { throw WaitTimeout.expired }
      try await Task.sleep(for: .milliseconds(1))
    }
  }

  private enum WaitTimeout: Error { case expired }

  @MainActor private final class Outbox {
    var ids = [UUID]()
    var texts = [String]()
    var pending: CheckedContinuation<Data, Error>?

    func send(_ text: String, _ id: UUID) async throws -> Data {
      try await withCheckedThrowingContinuation { continuation in
        precondition(pending == nil)
        ids.append(id); texts.append(text); pending = continuation
      }
    }

    func finish(_ seq: Int? = nil, error: Error = URLError(.timedOut)) {
      let saved = pending
      pending = nil
      if let seq {
        saved?.resume(returning: Data(#"{"commodoreId":"a","entry":{"kind":"message","seq":\#(seq),"at":1,"text":"sent"}}"#.utf8))
      } else {
        saved?.resume(throwing: error)
      }
    }
  }

  private func sendingModel(_ driver: Driver, _ outbox: Outbox, _ memory: ConversationMemoryStore) async throws -> CommodoreConversationViewModel {
    try await waitFor { driver.callbacks.count == 1 }
    driver.callbacks[0](.opened)
    let vm = driver.model(store: memory, sender: { try await outbox.send($0, $1) }) { _, _ in
      Data(#"{"commodoreId":"a","entries":[],"clearedThrough":0,"hasMore":false}"#.utf8)
    }
    vm.setActive(true)
    try await waitFor { !vm.isInitialLoading }
    return vm
  }

  private func echo(_ driver: Driver, _ id: UUID, owner: String = "a", kind: String = "message") throws {
    try driver.send(#"{"op":"transcript","commodoreId":"\#(owner)","clientSendId":"\#(id.uuidString)","entry":{"seq":1,"at":1,"kind":"\#(kind)","text":"sent"}}"#)
  }

  func testReceiptAndEchoMustNotEraseRetypedIdenticalText() async throws {
    for echoFirst in [true, false] {
      let d = Driver(), box = Outbox(), store = ConversationMemoryStore()
      let release = d.hub.acquireForeground(); defer { release() }
      let vm = try await sendingModel(d, box, store)
      vm.draftText = "sent"; vm.sendCurrentDraft()
      try await waitFor { box.pending != nil }
      vm.draftText = ""; vm.draftText = "sent"
      if echoFirst { try echo(d, box.ids[0]) }
      box.finish(1)
      try await waitFor { !vm.isSending }
      try echo(d, box.ids[0])
      XCTAssertEqual(vm.draftText, "sent")
      XCTAssertEqual(store.draft(for: vm.scopeKey), "sent")
      XCTAssertEqual(vm.rows.map(\.seq), [1])
      XCTAssertNil(vm.sendError)
    }
  }

  private struct StubTransport: AttachmentTransport {
    func uploadAttachment(data: Data, mimeType: String) async throws -> String { "image-\(data.count)" }
    func discardAttachment(id: String) async throws {}
    func fetchAttachmentPreview(_ target: AttachmentPreviewTarget) async throws -> AttachmentPreviewData { throw URLError(.badURL) }
  }

  func testFlattenedCoverReplacesUploadedImageAndCanRestoreOriginal() async throws {
    let store = AttachmentComposerStore(transport: StubTransport())
    let image = AttachmentMark.renderer(CGSize(width: 64, height: 64)).image { _ in }
    let original = try XCTUnwrap(image.pngData())
    let item = try XCTUnwrap(store.addRawImages([(original, "original.png")]).first)
    _ = try await store.prepareAttachmentIdsForSend()
    let cover = AttachmentMark(tool: .solid, color: .black, width: 4,
                               points: [.zero, CGPoint(x: 64, y: 64)])
    let edit = try XCTUnwrap(AttachmentMark.flattened(image, marks: [cover]).pngData())
    try store.replace(id: item.id, edit: edit)
    let edited = try XCTUnwrap(store.items.first)
    let ids = try await store.prepareAttachmentIdsForSend()
    XCTAssertEqual(ids, ["image-\(edit.count)"])
    let pixels = try XCTUnwrap(UIImage(data: edited.data)?.cgImage)
    let context = try XCTUnwrap(CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                          space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(pixels, in: CGRect(x: 0, y: 0, width: 1, height: 1))
    XCTAssertEqual(context.data?.load(fromByteOffset: 3, as: UInt8.self), 255)
    try store.replace(id: edited.id, edit: nil)
    XCTAssertEqual(store.items.first?.data, original)
    XCTAssertEqual(store.items.first?.fileName, "original.png")
    XCTAssertNil(store.items.first?.original)
  }

  func testWholeDraftSurvivesLeavingAndReceiptSettlesOnlyWhatItCarried() async throws {
    let d = Driver(), box = Outbox(), store = ConversationMemoryStore()
    let release = d.hub.acquireForeground(); defer { release() }
    try await waitFor { d.callbacks.count == 1 }
    d.callbacks[0](.opened)
    let scope = ConversationScopeKey(consoleKey: "test", accountKey: "account", commodoreId: "a")
    let attachments = store.attachments(for: scope, sessionKey: "login", transport: StubTransport())
    let png = try XCTUnwrap(Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="))
    var sent: (text: String, references: [ComposerReference], attachments: [String])?
    func open() async throws -> CommodoreConversationViewModel {
      let vm = CommodoreConversationViewModel(
        scopeKey: scope, sessionKey: "login", commodoreName: "a", canSend: true, isActive: false,
        transcript: { _, _ in Data(#"{"commodoreId":"a","entries":[],"clearedThrough":0,"hasMore":false}"#.utf8) },
        sendMessage: { _, _ in throw URLError(.badURL) },
        sendRichMessage: { @MainActor text, references, ids, id in
          sent = (text, references, ids)
          return try await box.send(text, id)
        },
        attachments: attachments, eventHub: d.hub,
        access: ConversationAccess(valid: { true }, observeInvalidation: { _ in {} }), store: store)
      vm.setActive(true)
      try await waitFor { !vm.isInitialLoading }
      return vm
    }

    let first = try await open()
    var draft = ComposerDocument("@ 확인 부탁")
    let peer = ComposerReference.peerObjective(id: "o1", commodoreId: "b")
    _ = draft.insert(ComposerCandidate(id: peer.key, name: "점검", label: "점검", reference: peer),
                     replacing: .init(range: NSRange(location: 0, length: 1), query: ""))
    first.document = draft
    first.addQuote(ConversationQuote(excerpt: "인용", sourceLabel: "a"))
    let note = String(repeating: "🙂", count: 150)
    first.editQuote(id: try XCTUnwrap(first.quotes.first?.id), kind: "question", note: note + "overflow")
    store.setSelection(NSRange(location: 3, length: 2), for: scope)
    attachments.addRawImages([(png, nil)])
    try await waitFor { !attachments.uploadedIds.isEmpty }
    first.setActive(false)

    let second = try await open()
    XCTAssertEqual(second.document, draft)
    XCTAssertEqual(second.quotes.map(\.excerpt), ["인용"])
    XCTAssertEqual(second.quotes.first?.kind, "question")
    XCTAssertEqual(second.quotes.first?.note, note)
    XCTAssertEqual(store.selection(for: scope), NSRange(location: 3, length: 2))
    XCTAssertTrue(store.attachments(for: scope, sessionKey: "login", transport: StubTransport()) === attachments)
    XCTAssertEqual(attachments.count, 1)

    second.sendCurrentDraft()
    try await waitFor { box.pending != nil }
    XCTAssertEqual(sent?.text.filter { $0 == "\u{fffc}" }.count, 1)
    let quote = try XCTUnwrap(ConversationQuoteCodec.split(try XCTUnwrap(sent?.text)).quotes.first)
    XCTAssertEqual(quote.kind, "question")
    XCTAssertEqual(quote.note, note)
    XCTAssertEqual(sent?.references, [peer])
    XCTAssertEqual(sent?.attachments, ["image-\(png.count)"])
    second.addQuote(ConversationQuote(excerpt: "나중 인용", sourceLabel: "a"))
    second.setActive(false)
    box.finish(3)
    try await waitFor { d.hub.outbox.pending(scope) == nil }
    XCTAssertEqual(store.document(for: scope), ComposerDocument())
    XCTAssertEqual(store.quotes(for: scope).map(\.excerpt), ["나중 인용"])
    XCTAssertTrue(attachments.isEmpty)
  }

  /// The server refuses the whole message for one mark too many, so no draft may produce it.
  func testReferencesNeverExceedWhatTheServerAccepts() {
    var draft = ComposerDocument()
    func append(_ reference: ComposerReference) {
      let end = NSRange(location: draft.text.utf16.count, length: 0)
      draft.replace(end, with: "\u{fffc}", chip: ComposerCandidate(reference, title: reference.key))
    }
    append(.objective("1")); append(.objective("1"))
    append(.commodore("2")); append(.peerObjective(id: "3", commodoreId: "2")); append(.commodore("4"))
    append(.plugin("p@m"))
    draft.replace(NSRange(location: draft.text.utf16.count, length: 0), with: " 붙여넣은 \u{fffc}글")
    XCTAssertFalse(draft.canInsert(.commodore("5")))
    XCTAssertTrue(draft.canInsert(.plugin("q@m")))

    let outgoing = draft.outgoing()
    XCTAssertEqual(outgoing.references, [.objective("1"), .commodore("2"), .peerObjective(id: "3", commodoreId: "2"), .plugin("p@m")])
    XCTAssertEqual(outgoing.text.filter { $0 == "\u{fffc}" }.count, outgoing.references.count)
    XCTAssertTrue(outgoing.text.contains("@commodore:4"))
    XCTAssertTrue(outgoing.text.hasSuffix("붙여넣은 글"))
  }

  func testOpenUIReplyUsesOutboxButLeavesDraftAndQuotes() async throws {
    let d = Driver(), box = Outbox(), store = ConversationMemoryStore()
    let release = d.hub.acquireForeground(); defer { release() }
    let vm = try await sendingModel(d, box, store)
    vm.draftText = "작성 중"
    vm.addQuote(ConversationQuote(excerpt: "인용", sourceLabel: "a"))

    vm.sendOpenUIReply("승인")
    try await waitFor { box.pending != nil }
    // One submission at a time: a second button and the composer wait for this one.
    XCTAssertTrue(vm.isSending)
    XCTAssertFalse(vm.canSendOpenUIReply)
    vm.sendOpenUIReply("다시")
    vm.sendCurrentDraft()
    XCTAssertEqual(box.texts, ["승인"])
    box.finish(7)
    try await waitFor { !vm.isSending }
    XCTAssertEqual(vm.draftText, "작성 중")
    XCTAssertEqual(store.draft(for: vm.scopeKey), "작성 중")
    XCTAssertEqual(vm.quotes.count, 1)
    XCTAssertNil(vm.sendError)

    // A failed reply surfaces as a separate original; discarding it keeps the draft.
    vm.sendOpenUIReply("거절")
    try await waitFor { box.pending != nil }
    box.finish()
    try await waitFor { !vm.isSending }
    let failed = try XCTUnwrap(vm.failedOriginal)
    XCTAssertTrue(failed.detached)
    XCTAssertEqual(failed.original, "거절")
    XCTAssertFalse(vm.canSendOpenUIReply)
    vm.discardFailedOriginal(failed.id)
    XCTAssertNil(vm.failedOriginal)
    XCTAssertEqual(vm.draftText, "작성 중")
    XCTAssertEqual(vm.quotes.count, 1)

    // Draft replaces the composer text without sending.
    vm.fillOpenUIDraft("이 초안으로")
    XCTAssertEqual(vm.draftText, "이 초안으로")
    XCTAssertEqual(box.texts, ["승인", "거절"])
  }

  func testOpenUIReplyIsInertWithoutSendRights() async throws {
    let d = Driver(), box = Outbox(), store = ConversationMemoryStore()
    let release = d.hub.acquireForeground(); defer { release() }
    let vm = try await sendingModel(d, box, store)
    XCTAssertTrue(vm.canSendOpenUIReply)
    // Losing send rights (read-only grade) revokes the screen's actions without a load error.
    vm.updateHostState(commodoreName: "a", canSend: false, isActive: true, language: .ko)
    XCTAssertFalse(vm.canSendOpenUIReply)
    XCTAssertFalse(vm.canFillOpenUIDraft)
    XCTAssertNil(vm.loadError)
    XCTAssertFalse(vm.isInitialLoading)
    vm.sendOpenUIReply("승인")
    vm.fillOpenUIDraft("초안")
    XCTAssertTrue(box.texts.isEmpty)
    XCTAssertEqual(vm.draftText, "")

    // Opening directly in read-only monitoring mode does not fetch or show a load error.
    var monitoringReads = 0
    let monitoring = CommodoreConversationViewModel(
      scopeKey: ConversationScopeKey(consoleKey: "c", accountKey: "u", commodoreId: "a"),
      sessionKey: "s-ro", commodoreName: "a", canSend: false, isActive: false, language: .ko,
      transcript: { _, _ in monitoringReads += 1; return Data() },
      sendMessage: { _, _ in Data() },
      eventHub: d.hub,
      access: ConversationAccess(valid: { false }, observeInvalidation: { _ in {} }),
      store: store
    )
    monitoring.setActive(true)
    XCTAssertEqual(monitoringReads, 0)
    XCTAssertNil(monitoring.loadError)
    XCTAssertFalse(monitoring.isInitialLoading)
    XCTAssertFalse(monitoring.canSend)
    monitoring.retryInitialLoad()
    XCTAssertEqual(monitoringReads, 0)
    XCTAssertNil(monitoring.loadError)
  }

  func testOpenUITargetsFollowTheWebPorts() {
    let objective = "0f8fad5b-d9cb-469f-a165-70867728950e"
    let commodore = "7c9e6679-7425-40de-944b-e07fc1f90ae7"
    XCTAssertEqual(ConversationOpenUITarget.parse("objective:\(objective)"), .objective(objective))
    XCTAssertEqual(ConversationOpenUITarget.parse("commodore:\(commodore)"), .commodore(commodore))
    XCTAssertEqual(ConversationOpenUITarget.parse("mission:12"), .mission(12))
    for invalid in ["objective:\(objective.uppercased())", "objective:\(objective) ", "mission:0", "mission:1000",
                    "mission:01", "mission:-1", "board:\(objective)", "https://example.com"] {
      XCTAssertNil(ConversationOpenUITarget.parse(invalid), invalid)
    }

    // Commodore conversation: own listed objectives and openable commodores, never missions.
    let accepts = { (raw: String) in
      ConversationOpenUIRouting.commodoreAccepts(
        raw, ownerObjectiveIds: [objective], canOpenObjective: true, canOpenCommodore: { $0 == commodore })
    }
    XCTAssertTrue(accepts("objective:\(objective)"))
    XCTAssertFalse(accepts("objective:\(commodore)"))
    XCTAssertTrue(accepts("commodore:\(commodore)"))
    XCTAssertFalse(accepts("commodore:\(objective)"))
    XCTAssertFalse(accepts("mission:1"))
    XCTAssertFalse(ConversationOpenUIRouting.commodoreAccepts(
      "objective:\(objective)", ownerObjectiveIds: [objective], canOpenObjective: false, canOpenCommodore: { _ in true }))

    // Commander conversation: this objective's missions and itself; other objectives have no route.
    XCTAssertTrue(ConversationOpenUIRouting.commanderAccepts("mission:2", objectiveId: objective, missionCount: 2))
    XCTAssertFalse(ConversationOpenUIRouting.commanderAccepts("mission:3", objectiveId: objective, missionCount: 2))
    XCTAssertTrue(ConversationOpenUIRouting.commanderAccepts("objective:\(objective)", objectiveId: objective, missionCount: 0))
    XCTAssertFalse(ConversationOpenUIRouting.commanderAccepts("objective:\(commodore)", objectiveId: objective, missionCount: 0))
    XCTAssertFalse(ConversationOpenUIRouting.commanderAccepts("commodore:\(commodore)", objectiveId: objective, missionCount: 0))
  }

  func testFailedRawDraftRetryAndWrongKindEcho() async throws {
    let d = Driver(), box = Outbox(), store = ConversationMemoryStore()
    let release = d.hub.acquireForeground(); defer { release() }
    let vm = try await sendingModel(d, box, store)
    let original = "  sent\n"
    vm.draftText = original; vm.sendCurrentDraft()
    try await waitFor { box.pending != nil }
    try echo(d, box.ids[0], owner: "b")
    try echo(d, box.ids[0], kind: "text")
    box.finish()
    try await waitFor { !vm.isSending }
    XCTAssertEqual(box.texts, ["sent"])
    XCTAssertEqual(vm.draftText, original)
    XCTAssertNotNil(vm.sendError)
    guard vm.draftText == original else { return }
    vm.sendCurrentDraft()
    let prompt = try XCTUnwrap(vm.retryPrompt)
    vm.sendCurrentDraft()
    XCTAssertEqual(vm.retryPrompt, prompt)
    XCTAssertEqual(box.ids.count, 1)
    vm.confirmRetry(prompt)
    vm.confirmRetry(prompt)
    try await waitFor { box.pending != nil }
    XCTAssertEqual(box.ids.count, 2)
    box.finish(); try await waitFor { !vm.isSending }
    XCTAssertEqual(box.ids[0], box.ids[1])
    XCTAssertEqual(vm.draftText, original)
    try echo(d, box.ids[0])
    XCTAssertEqual(vm.draftText, "")
    XCTAssertNil(vm.sendError)
  }

  func testRetryCancelEditAndLateConfirmationInvalidateOnlyTheDisplayedPrompt() async throws {
    for action in ["edit", "echo", "clear", "leave", "logout", "afterConfirm"] {
      let d = Driver(), box = Outbox(), store = ConversationMemoryStore()
      let release = d.hub.acquireForeground(); defer { release() }
      let vm = try await sendingModel(d, box, store)
      let raw = "  sent\n"
      vm.draftText = raw; vm.sendCurrentDraft()
      XCTAssertNil(vm.retryPrompt)
      try await waitFor { box.pending != nil }
      box.finish(); try await waitFor { !vm.isSending }
      XCTAssertNil(vm.retryPrompt)
      XCTAssertEqual(vm.sendError, vm.strings.unconfirmedSend)
      vm.sendCurrentDraft()
      let cancelled = try XCTUnwrap(vm.retryPrompt)
      vm.cancelRetry(cancelled)
      vm.confirmRetry(cancelled)
      XCTAssertEqual(vm.draftText, raw)
      XCTAssertEqual(box.ids.count, 1)
      vm.sendCurrentDraft()
      let current = try XCTUnwrap(vm.retryPrompt)
      XCTAssertNotEqual(current, cancelled)
      vm.confirmRetry(cancelled)
      try echo(d, box.ids[0], owner: "b")
      XCTAssertEqual(current, vm.retryPrompt)
      switch action {
      case "edit": vm.draftText = "다음"; vm.draftText = raw
      case "echo": try echo(d, box.ids[0])
      case "clear": try d.send(#"{"op":"state","change":"clear","commodoreId":"a","state":{"transcriptClearedThrough":5}}"#)
      case "leave": vm.setActive(false); vm.setActive(true, window: UUID())
      case "logout": d.session.invalidate(); try await waitFor { vm.retryPrompt == nil }
      default:
        // The matching echo reaches Main after confirmation but before the queued POST.
        vm.confirmRetry(current)
        try echo(d, box.ids[0])
      }
      XCTAssertNil(vm.retryPrompt)
      vm.confirmRetry(current)
      await Task.yield()
      XCTAssertFalse(vm.isSending)
      XCTAssertEqual(box.ids.count, 1)
      XCTAssertEqual(vm.draftText, ["echo", "afterConfirm"].contains(action) ? "" : raw)
      if action == "edit" { XCTAssertEqual(vm.failedOriginal?.original, raw) }
    }
  }

  func testOnlyDefiniteRejectionSkipsPromptAndDoesNotResolveAnEarlierTimeout() async throws {
    for (status, code, rejected) in [(400, "invalid_request", true), (409, "commodore_inactive", true),
                                      (409, "commodore_disabled", true), (409, "other", false), (500, "invalid_request", false)] {
      let response = ConsoleJSONResponse(status: status, body: Data(#"{"error":"\#(code)"}"#.utf8))
      XCTAssertThrowsError(try response.checkedMessageBody()) { XCTAssertEqual($0 is ConversationSendRejected, rejected) }
    }
    let d = Driver(), box = Outbox(), store = ConversationMemoryStore()
    let release = d.hub.acquireForeground(); defer { release() }
    let vm = try await sendingModel(d, box, store)
    vm.draftText = "sent"; vm.sendCurrentDraft()
    try await waitFor { box.pending != nil }
    box.finish(error: ConversationSendRejected()); try await waitFor { !vm.isSending }
    vm.sendCurrentDraft()
    XCTAssertNil(vm.retryPrompt)
    try await waitFor { box.pending != nil }
    box.finish(); try await waitFor { !vm.isSending }
    vm.sendCurrentDraft()
    vm.confirmRetry(try XCTUnwrap(vm.retryPrompt))
    try await waitFor { box.pending != nil }
    box.finish(error: ConversationSendRejected()); try await waitFor { !vm.isSending }
    vm.sendCurrentDraft()
    XCTAssertNotNil(vm.retryPrompt)
    XCTAssertEqual(box.ids.count, 3)
    XCTAssertEqual(Set(box.ids).count, 1)
  }

  func testUnconfirmedOriginalSurvivesReplacementAndBlocksAnotherSendUntilDiscard() async throws {
    for next in ["한글 선입력", "", "  sent\n"] {
      let d = Driver(), box = Outbox(), store = ConversationMemoryStore()
      let release = d.hub.acquireForeground(); defer { release() }
      let vm = try await sendingModel(d, box, store)
      vm.draftText = "  sent\n"; vm.sendCurrentDraft()
      try await waitFor { box.pending != nil }
      vm.draftText = "intermediate"; vm.draftText = next
      box.finish(); try await waitFor { !vm.isSending }
      XCTAssertEqual(vm.failedOriginal?.original, "  sent\n")
      XCTAssertFalse(vm.canSubmit)
      vm.sendCurrentDraft()
      XCTAssertFalse(vm.isSending)
      vm.setActive(false)
      XCTAssertNil(vm.failedOriginal)
      let replacement = try await sendingModel(d, box, store)
      XCTAssertEqual(replacement.draftText, next)
      XCTAssertEqual(replacement.failedOriginal?.original, "  sent\n")
      let old = box.ids[0]
      replacement.discardFailedOriginal(UUID())
      XCTAssertFalse(replacement.canSubmit)
      if next.isEmpty {
        // Nothing to send instead: the original stays until it is discarded on purpose.
        replacement.discardFailedOriginalAndSend(old)
        XCTAssertNotNil(replacement.failedOriginal)
        replacement.discardFailedOriginal(old)
        XCTAssertTrue(replacement.canSubmit)
        XCTAssertNil(replacement.failedOriginal)
        XCTAssertEqual(box.ids.count, 1)
        replacement.draftText = "new"
        replacement.sendCurrentDraft()
      } else {
        replacement.discardFailedOriginalAndSend(old)
      }
      try await waitFor { box.pending != nil }
      XCTAssertNotEqual(box.ids.last, old)
      try echo(d, old)
      XCTAssertTrue(replacement.isSending)
      XCTAssertEqual(box.texts.last, next.isEmpty ? "new" : next.trimmingCharacters(in: .whitespacesAndNewlines))
      box.finish(); try await waitFor { !replacement.isSending }
      XCTAssertNotNil(replacement.sendError)
      XCTAssertNil(replacement.failedOriginal)
    }
  }

  func testLateReceiptAfterConversationSwitchRespectsNewEditorAndLogin() async throws {
    let d = Driver(), box = Outbox(), store = ConversationMemoryStore()
    let release = d.hub.acquireForeground(); defer { release() }
    let original = try await sendingModel(d, box, store)
    original.draftText = "sent"; original.sendCurrentDraft()
    try await waitFor { box.pending != nil }
    original.setActive(false)
    let replacement = try await sendingModel(d, box, store)
    replacement.draftText = "next"; replacement.draftText = "sent"
    XCTAssertTrue(replacement.isSending)
    box.finish(); try await waitFor { !replacement.isSending }
    XCTAssertEqual(replacement.failedOriginal?.original, "sent")
    let other = Driver()
    let stop = other.hub.acquireForeground(); defer { stop() }
    let newLogin = try await sendingModel(other, box, store)
    XCTAssertNil(newLogin.failedOriginal)
    XCTAssertNil(newLogin.sendError)
    XCTAssertEqual(newLogin.draftText, "sent")
    try echo(d, box.ids[0])
    XCTAssertNil(replacement.failedOriginal)
    XCTAssertEqual(replacement.draftText, "sent")
    XCTAssertEqual(newLogin.draftText, "sent")
    XCTAssertEqual(store.draft(for: replacement.scopeKey), "sent")
    XCTAssertEqual(box.texts.count, 1)
  }

  func testClearWhileSendingRejectsLateFailureAndDoesNotResurrectOriginal() async throws {
    let d = Driver(), box = Outbox(), store = ConversationMemoryStore()
    let release = d.hub.acquireForeground(); defer { release() }
    let vm = try await sendingModel(d, box, store)
    vm.draftText = "sent"; vm.sendCurrentDraft()
    try await waitFor { box.pending != nil }
    vm.draftText = "다음"
    try d.send(#"{"op":"state","change":"clear","commodoreId":"a","state":{"transcriptClearedThrough":4}}"#)
    XCTAssertFalse(vm.isSending)
    box.finish()
    vm.sendCurrentDraft()
    try await waitFor { box.pending != nil }
    try echo(d, box.ids[0])
    XCTAssertTrue(vm.isSending)
    XCTAssertEqual(vm.draftText, "다음")
    box.finish(); try await waitFor { !vm.isSending }
    XCTAssertEqual(d.hub.outbox.pending(vm.scopeKey)?.original, "다음")
    XCTAssertNil(vm.failedOriginal)
  }

  func testOnlyMatchingLateConfirmationCanRetireAnOriginalWhileOffscreen() async throws {
    let d = Driver(), box = Outbox(), store = ConversationMemoryStore()
    let release = d.hub.acquireForeground(); defer { release() }
    let vm = try await sendingModel(d, box, store)
    vm.draftText = "sent"; vm.sendCurrentDraft()
    try await waitFor { box.pending != nil }
    vm.draftText = "한"; box.finish()
    try await waitFor { !vm.isSending }
    vm.setActive(false)
    try echo(d, box.ids[0], owner: "b")
    try echo(d, UUID())
    XCTAssertEqual(d.hub.outbox.pending(vm.scopeKey)?.original, "sent")
    try echo(d, box.ids[0])
    XCTAssertNil(d.hub.outbox.pending(vm.scopeKey))
    let next = try await sendingModel(d, box, store)
    XCTAssertEqual(next.draftText, "한")
    XCTAssertNil(next.failedOriginal)
    XCTAssertNil(next.sendError)
    XCTAssertEqual(box.ids.count, 1)
  }

  func testOriginalHiddenDuringRevalidationAndRemovedOnClearDenialOrLogout() async throws {
    for end in ["clear", "denial", "invalidate"] {
      let d = Driver(), box = Outbox(), store = ConversationMemoryStore()
      let release = d.hub.acquireForeground(); defer { release() }
      let vm = try await sendingModel(d, box, store)
      vm.draftText = "sent"; vm.sendCurrentDraft()
      try await waitFor { box.pending != nil }
      vm.draftText = "다음"; box.finish(); try await waitFor { !vm.isSending }
      XCTAssertNotNil(vm.failedOriginal)
      vm.setActive(false); vm.setActive(true, window: UUID())
      XCTAssertNil(vm.failedOriginal)
      try await waitFor { vm.failedOriginal != nil }
      vm.setActive(false)
      switch end {
      case "clear": try d.send(#"{"op":"state","change":"clear","commodoreId":"a","state":{"transcriptClearedThrough":9}}"#)
      case "denial": d.hub.denied(403, for: "a")
      default: d.session.invalidate()
      }
      try await waitFor { d.hub.outbox.pending(vm.scopeKey) == nil }
      XCTAssertEqual(store.draft(for: vm.scopeKey), "다음")
      XCTAssertEqual(box.ids.count, 1)
    }
  }

  func testHomeOnlyAndTargetFilteringAreOrdered() async throws {
    let d = Driver()
    let release = d.hub.acquireForeground()
    defer { release() }
    try await waitFor { d.callbacks.count == 1 }
    d.callbacks[0](.opened)
    d.callbacks[0](.opened)
    try d.send(#"{"op":"state","change":"clear","commodoreId":"b","state":{"transcriptClearedThrough":4}}"#)
    try d.send(#"{"op":"removing","commodoreId":"b"}"#)
    try d.send(#"{"op":"removed","commodoreId":"b"}"#)
    try d.send(#"{"op":"live","commodoreId":"a","live":{"kind":"text-delta","text":"old"}}"#)
    try d.send(#"{"op":"taskforce-state","taskforceId":"ignored"}"#)
    XCTAssertEqual(d.reports, ["gap:-", "ready:-", "cleared:b", "notFound:b", "removed:b"])
    var received: [String] = []
    let stop = d.hub.subscribe("a") { event in
      if case .data(let value) = event { received.append(value.op + ":" + (d.reports.last ?? "")) }
      if case .objective(_, let id, let hidden, _) = event { received.append("\(id):\(hidden)") }
    }
    let channel = "objectives:objective"
    try d.send(#"{"op":"remove","commodoreId":"b","objectiveId":"other"}"#, channel: channel)
    try d.send(#"{"op":"upsert","commodoreId":"a","objectiveId":"one","objective":{"id":"one","commodoreId":"a"}}"#, channel: channel)
    try d.send(#"{"op":"upsert","commodoreId":"a","objectiveId":"one","objective":{"id":"one","commodoreId":"a","removed":{}}}"#, channel: channel)
    try d.send(#"{"op":"remove","commodoreId":"a","objectiveId":"two"}"#, channel: channel)
    XCTAssertEqual(received, ["one:false", "one:true", "two:true"])
    received.removeAll()
    try d.send(#"{"op":"state","change":"alias","commodoreId":"c"}"#)
    try d.send(#"{"op":"transcript","commodoreId":"a","entry":{"seq":3,"at":1,"kind":"text","text":"new"}}"#)
    try d.send(#"{"op":"live","commodoreId":"a","live":{"kind":"text-delta","text":"active"}}"#)
    try d.send(#"{"op":"state","change":"run","commodoreId":"a","state":{"transcriptClearedThrough":4}}"#)
    try d.send(#"{"op":"state","change":"clear","commodoreId":"a","state":{"transcriptClearedThrough":4}}"#)
    stop()
    try d.send(#"{"op":"run","commodoreId":"a","run":{"phase":"idle"}}"#)
    XCTAssertEqual(received, ["transcript:changed:a", "live:changed:a", "state:cleared:a", "state:cleared:a"])
    XCTAssertEqual(d.reports.suffix(4), ["changed:c", "changed:a", "cleared:a", "changed:a"])
    XCTAssertEqual(d.reports.count, 9)
  }

  func testPresenceAndHandoffTicketNegotiation() {
    func request(_ route: ConsoleRoute, method: String = "POST") -> String {
      let endpoint = ConsoleEndpoint(origin: "https://test.invalid", hostname: "test.invalid", port: 443,
                                     label: "test", fingerprint: "")
      let bytes = PinnedHTTPClient.encodeRequest(
        endpoint: endpoint, method: method, path: route.rawValue, includeOrigin: true,
        body: Data("{}".utf8), contentType: "application/json", accept: "application/json",
        cookieStore: FleetCookieStore(), clientSendId: nil
      )
      return String(decoding: bytes, as: UTF8.self)
    }
    let ticket = request(.eventsTicket)
    XCTAssertTrue(ticket.hasPrefix("POST /api/v1/events/ticket HTTP/1.1\r\n"))
    XCTAssertTrue(ticket.contains("\r\nX-Fleet-Presence: 1/ios\r\n"))
    XCTAssertTrue(ticket.contains("\r\nX-Fleet-Objective-Handoff: 1\r\n"))
    XCTAssertFalse(request(.eventsTicket, method: "GET").contains("X-Fleet-Objective-Handoff"))
    XCTAssertFalse(request(.objectiveGet).contains("X-Fleet-Objective-Handoff"))
    XCTAssertTrue(ticket.hasSuffix("\r\n\r\n{}"))
    XCTAssertFalse(request(.commodoreList).contains("X-Fleet-Presence"))
  }

  func testDevicePresenceContractAcrossSockets() throws {
    let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "mobile-presence", withExtension: "json"))
    let samples = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
    XCTAssertEqual(samples.count, 12)
    let tracker = PresenceDeviceListTracker()
    var socket = 0
    var applied: [Int: [Int]] = [:]
    for sample in samples {
      let name = try XCTUnwrap(sample["case"] as? String)
      let next = try XCTUnwrap(sample["socket"] as? Int)
      if socket != next {
        socket = next
        tracker.reset()
        XCTAssertNil(tracker.current)
        XCTAssertFalse(tracker.supported)
        XCTAssertEqual(tracker.lastRev, 0)
      }
      let previous = tracker.current
      let bytes = try JSONSerialization.data(withJSONObject: XCTUnwrap(sample["frame"]))
      var frame: PresenceDevicesFrame?
      let events = try CommodoreEnvelope.decodeEvents(bytes, presence: { frame = $0 })
      XCTAssertTrue(events.isEmpty)
      let result = tracker.applyFrame(try XCTUnwrap(frame))
      XCTAssertEqual(result.rawValue, sample["expect"] as? String, name)
      if result == .apply {
        applied[socket, default: []].append(tracker.lastRev)
        XCTAssertTrue(tracker.supported)
      } else {
        XCTAssertEqual(tracker.current, previous, name)
      }
    }
    XCTAssertEqual(applied, [1: [1, 2, 3, 4, 5], 2: [1, 2]])
    XCTAssertEqual(tracker.current?.devices.map(\.id), ["m1"])
  }

  func testPresenceIsHiddenUntilValidOnEachLiveSocket() async throws {
    let d = Driver()
    let release = d.hub.acquireForeground()
    defer { release() }
    let tracker = d.hub.presence
    try await waitFor { d.callbacks.count == 1 }
    d.callbacks[0](.opened)
    let row = ["id": "me", "name": "Phone", "kind": "ios", "state": "online"]
    func frame(_ version: Any, _ rev: Int) -> PresenceDevicesFrame {
      let data: [String: Any] = ["v": version, "rev": rev, "selfId": "me", "devices": [row]]
      return PresenceDevicesFrame(["event": "presence:devices", "data": data])
    }
    var malformed: PresenceDevicesFrame?
    let missingData = Data(#"{"event":"presence:devices"}"#.utf8)
    _ = try CommodoreEnvelope.decodeEvents(missingData, presence: { malformed = $0 })
    XCTAssertEqual(tracker.applyFrame(try XCTUnwrap(malformed)), .reject)
    d.presenceCallbacks[0](frame(true, 1))
    d.presenceCallbacks[0](frame(2, 1))
    XCTAssertNil(tracker.current)
    d.presenceCallbacks[0](frame(1, 5))
    XCTAssertEqual(tracker.lastRev, 5)
    d.sources[0].finish()
    try await waitFor { d.callbacks.count == 2 }
    d.callbacks[1](.opened)
    d.presenceCallbacks[0](frame(1, 6))
    XCTAssertFalse(tracker.supported)
    d.presenceCallbacks[1](frame(1, 1))
    XCTAssertEqual(tracker.lastRev, 1)
    d.session.invalidate()
    try await waitFor { !tracker.supported }
    XCTAssertEqual(tracker.lastRev, 0)
  }

  func testSingleSocketGapReactivationAndDiscardedCallbacks() async throws {
    let d = Driver()
    XCTAssertTrue(d.session.conversationEvents === d.session.conversationEvents)
    let first = d.hub.acquireForeground(), otherWindow = d.hub.acquireForeground()
    try await waitFor { d.callbacks.count == 1 }
    first(); first()
    XCTAssertEqual(d.reports, ["gap:-"])
    otherWindow()
    d.callbacks[0](.opened)
    let middle = d.hub.acquireForeground()
    middle()
    let last = d.hub.acquireForeground()
    try await waitFor { d.callbacks.count == 2 }
    d.callbacks[0](.opened)
    XCTAssertFalse(d.reports.contains("ready:-"))
    d.callbacks[1](.opened)
    d.sources[1].finish()
    try await waitFor { d.callbacks.count == 3 }
    d.callbacks[1](.opened)
    XCTAssertEqual(d.reports.suffix(2), ["ready:-", "gap:-"])
    d.callbacks[2](.opened)
    last()
    try await waitFor { d.openCount == 0 }
    XCTAssertEqual(d.peak, 1)
    XCTAssertEqual(d.reports.filter { $0 == "ready:-" }.count, 2)
    XCTAssertEqual(d.reports.last, "gap:-")
  }

  func testMonitoringAndReplacedLoginCannotPublish() async throws {
    let monitor = Driver(.monitoring)
    let ignored = monitor.hub.acquireForeground()
    let old = Driver(), current = Driver()
    let stop = old.hub.acquireForeground()
    try await waitFor { old.callbacks.count == 1 }
    old.session.invalidate()
    let release = current.hub.acquireForeground()
    defer { ignored(); stop(); release() }
    try await waitFor { current.callbacks.count == 1 && old.openCount == 0 }
    old.callbacks[0](.opened)
    try old.send(#"{"op":"removed","commodoreId":"a"}"#)
    current.callbacks[0](.opened)
    XCTAssertTrue(monitor.callbacks.isEmpty && monitor.reports.isEmpty)
    XCTAssertEqual(old.reports, ["gap:-"])
    XCTAssertEqual(current.reports, ["gap:-", "ready:-"])
  }

  func testFreshReadOnJoinAndReconnectPreservesDraftButNotHistory() async throws {
    let d = Driver()
    let release = d.hub.acquireForeground()
    defer { release() }
    try await waitFor { d.callbacks.count == 1 }
    d.callbacks[0](.opened)
    let vm = d.model { _, _ in
      Data(#"{"commodoreId":"a","entries":[{"seq":5,"at":1,"kind":"text","text":"reply"}],"hasMore":false,"clearedThrough":4}"#.utf8)
    }
    vm.setActive(true)
    try await waitFor { vm.rows.map(\.id) == ["c5"] }
    vm.draftText = "sent"
    vm.sendCurrentDraft()
    try await waitFor { !vm.isSending }
    try d.send(#"{"op":"transcript","commodoreId":"a","entry":{"seq":6,"at":1,"kind":"message","text":"sent"}}"#)
    XCTAssertEqual(vm.rows.map(\.id), ["c5", "c6"])
    XCTAssertEqual(d.reports, ["gap:-", "ready:-", "cleared:a", "changed:a"])
    vm.draftText = "한"
    d.sources[0].finish()
    try await waitFor { d.callbacks.count == 2 }
    XCTAssertTrue(vm.rows.isEmpty)
    XCTAssertEqual(vm.draftText, "한")
    d.callbacks[1](.opened)
    try await waitFor { vm.rows.map(\.id) == ["c5"] }
    try d.send(#"{"op":"state","change":"alias","commodoreId":"a","state":{"transcriptClearedThrough":8}}"#)
    XCTAssertTrue(vm.rows.isEmpty)
    XCTAssertEqual(d.reports.last, "cleared:a")
    vm.setActive(false)
    try d.send(#"{"op":"removed","commodoreId":"a"}"#)
    XCTAssertTrue(vm.canSend) // inactive controller did not receive the removal
    XCTAssertEqual(d.reports.last, "removed:a")
  }

  func testClearDuringFirstReadNeverShowsStalePageOrSpins() async throws {
    let d = Driver()
    let release = d.hub.acquireForeground()
    defer { release() }
    try await waitFor { d.callbacks.count == 1 }
    let responses = AsyncStream<Data>.makeStream()
    let vm = d.model { _, _ in
      await d.beginRead()
      var iterator = responses.stream.makeAsyncIterator()
      guard let page = await iterator.next() else { throw CancellationError() }
      return page
    }
    vm.setActive(true)
    try await waitFor { d.reads == 1 }
    d.callbacks[0](.opened)
    try d.send(#"{"op":"state","change":"clear","commodoreId":"a","state":{"transcriptClearedThrough":5}}"#)
    let stale = Data(#"{"commodoreId":"a","entries":[{"kind":"message","seq":1,"at":1,"text":"stale"}],"hasMore":false,"clearedThrough":0}"#.utf8)
    responses.continuation.yield(stale)
    try await waitFor { d.reads == 2 }
    XCTAssertTrue(vm.rows.isEmpty)
    responses.continuation.yield(stale)
    try await waitFor { vm.loadError != nil }
    XCTAssertTrue(vm.rows.isEmpty)
    vm.setActive(false)
    // A different screen joining the same login still knows the deletion floor.
    let replacement = d.model { _, _ in stale }
    replacement.setActive(true)
    try await waitFor { replacement.loadError != nil }
    XCTAssertTrue(replacement.rows.isEmpty)
    replacement.setActive(false)
    XCTAssertEqual(d.reads, 2)
    responses.continuation.finish()
  }

  func testWindowBarrierCapturesLeaseFloorAndRejectsStaleFrameAfterFastExit() throws {
    let d = Driver(), replacement = Driver()
    let window = ConversationWindow()
    var live = RosterValidation(epoch: 0, phase: .verified)
    let initial = live
    var released = 0
    func resume() {
      window.resume(d.session, acquire: {
        live = RosterValidation(epoch: 8, phase: .gap)
        return { released += 1 }
      }, current: { (d.session, live) })
    }
    func check(_ turn: UUID?, _ rendered: RosterValidation, matching: Bool = true) -> RosterValidationPhase? {
      window.phase(for: turn, session: d.session, rendered: rendered, current: d.session,
                   validation: live, rowsMatch: matching)
    }
    resume()
    let first = try XCTUnwrap(window.activation)
    XCTAssertEqual(check(first, live), .gap)
    live = initial
    XCTAssertNil(check(first, initial))
    live = RosterValidation(epoch: 9, phase: .verifying)
    XCTAssertEqual(check(first, live), .verifying)
    live = RosterValidation(epoch: 9, phase: .failed)
    XCTAssertEqual(check(first, live), .failed)
    live = RosterValidation(epoch: 10, phase: .verified)
    let drawn = live
    XCTAssertEqual(check(first, drawn), .verified)
    XCTAssertNil(check(first, drawn, matching: false))
    XCTAssertNil(window.phase(for: first, session: d.session, rendered: drawn, current: replacement.session,
                              validation: drawn, rowsMatch: true))
    live = RosterValidation(epoch: 11, phase: .verified)
    XCTAssertNil(check(first, drawn))
    XCTAssertEqual(check(first, live), .verified)
    XCTAssertEqual(window.activation, first)
    window.pause(); window.pause()
    XCTAssertEqual(released, 1)
    // Rejoin another scene's continuously verified lease. A callback queued for
    // the previous activation cannot reveal even precisely the same rows.
    window.resume(d.session, acquire: { { released += 1 } }, current: { (d.session, live) })
    XCTAssertNil(check(first, live))
    XCTAssertEqual(check(window.activation, live), .verified)
    d.session.invalidate()
    XCTAssertNil(check(window.activation, live))
    window.pause()
    XCTAssertEqual(released, 2)
    let readOnly = Driver(.monitoring)
    window.resume(readOnly.session, acquire: { XCTFail("Unexpected lease"); return {} },
                  current: { (readOnly.session, live) })
    XCTAssertNil(window.activation)
  }

  func testNewWindowActivationRequiresItsOwnValidHistoryEvenIfInactiveWasSkipped() async throws {
    let d = Driver()
    let release = d.hub.acquireForeground()
    defer { release() }
    try await waitFor { d.callbacks.count == 1 }
    d.callbacks[0](.opened)
    let responses = AsyncStream<Data>.makeStream()
    defer { responses.continuation.finish() }
    let vm = d.model { _, _ in
      await d.beginRead()
      var iterator = responses.stream.makeAsyncIterator()
      guard let page = await iterator.next() else { throw CancellationError() }
      return page
    }
    let first = UUID(), next = UUID()
    vm.setActive(true, window: first)
    responses.continuation.yield(Data(#"{"commodoreId":"a","entries":[{"kind":"text","at":1,"seq":2,"text":"old"}],"hasMore":false,"clearedThrough":0}"#.utf8))
    try await waitFor { vm.canPresentHistory(in: first) }
    vm.draftText = "한"
    XCTAssertFalse(vm.canPresentHistory(in: next))
    XCTAssertFalse(vm.canPresentHistory(in: nil))
    vm.setActive(true, window: next)
    try await waitFor { d.reads == 2 }
    XCTAssertFalse(vm.canPresentHistory(in: first))
    XCTAssertFalse(vm.canPresentHistory(in: next))
    XCTAssertTrue(vm.rows.isEmpty)
    XCTAssertEqual(vm.draftText, "한")
    responses.continuation.yield(Data(#"{"commodoreId":"b","entries":[],"hasMore":false,"clearedThrough":0}"#.utf8))
    try await waitFor { vm.loadError != nil }
    XCTAssertFalse(vm.canPresentHistory(in: next))
    vm.retryInitialLoad()
    responses.continuation.yield(Data(#"{"commodoreId":"a","entries":[],"hasMore":false,"clearedThrough":3}"#.utf8))
    try await waitFor { vm.canPresentHistory(in: next) }
    XCTAssertTrue(vm.rows.isEmpty)
    XCTAssertEqual(vm.draftText, "한")
    XCTAssertEqual(d.reads, 3)
    d.session.invalidate()
    XCTAssertFalse(vm.canPresentHistory(in: next))
    vm.setActive(false)
  }

  private func loaded(_ driver: Driver, store: ConversationMemoryStore, empty: Bool = false) async throws -> CommodoreConversationViewModel {
    let page = empty ? #"{"commodoreId":"a","entries":[],"hasMore":false,"clearedThrough":0}"# :
      #"{"commodoreId":"a","entries":[{"seq":1,"at":1,"kind":"text","text":"one"},{"seq":2,"at":2,"kind":"message","text":"two"}],"hasMore":false,"clearedThrough":0}"#
    let vm = driver.model(store: store) { _, _ in Data(page.utf8) }
    vm.setActive(true)
    try await waitFor { !vm.isInitialLoading && (empty || vm.scrollTarget != nil) }
    return vm
  }

  private func middle(_ vm: CommodoreConversationViewModel) {
    vm.recordViewportPosition(topItemId: "c1", topSeq: 1, topOffsetPt: -13.5, isAtBottom: false)
  }

  private func bottom(_ vm: CommodoreConversationViewModel) {
    vm.recordViewportPosition(topItemId: nil, topSeq: nil, topOffsetPt: 0, isAtBottom: true)
  }

  func testInitialBottomIgnoresIntermediatePositionsUntilRealArrival() async throws {
    let d = Driver(), store = ConversationMemoryStore()
    let vm = try await loaded(d, store: store)
    defer { vm.setActive(false) }
    var publications: [Bool] = []
    let observation = vm.$isFollowingBottom.dropFirst().sink { publications.append($0) }
    defer { observation.cancel() }
    let initial = try XCTUnwrap(vm.scrollTarget)
    XCTAssertTrue(vm.beginInitialBottom(initial))
    for _ in 0..<7 { middle(vm) }
    XCTAssertNil(store.readingAnchor(for: vm.scopeKey))
    bottom(vm)
    XCTAssertTrue(publications.isEmpty)
    XCTAssertEqual(store.readingAnchor(for: vm.scopeKey), .bottom)
    XCTAssertFalse(vm.beginInitialBottom(initial))
    middle(vm)
    XCTAssertEqual(publications, [false])
    XCTAssertEqual(store.readingAnchor(for: vm.scopeKey)?.offsetPt, -13.5)
    bottom(vm)
    XCTAssertEqual(publications, [false, true])
    vm.jumpToBottom()
    XCTAssertFalse(try XCTUnwrap(vm.scrollTarget).isInitialBottom)
    middle(vm)
    XCTAssertFalse(vm.isFollowingBottom)
  }

  func testMissingGeometryDoesNotSuppressFutureScrollingAndEmptyHasNoTarget() async throws {
    let d = Driver(), store = ConversationMemoryStore()
    let empty = try await loaded(d, store: store, empty: true)
    XCTAssertNil(empty.scrollTarget)
    empty.setActive(false)
    let short = try await loaded(d, store: store)
    XCTAssertTrue(short.beginInitialBottom(try XCTUnwrap(short.scrollTarget)))
    bottom(short) // A short page can be wholly visible in the first layout.
    middle(short)
    XCTAssertFalse(short.isFollowingBottom)
    short.setActive(false)

    let vm = try await loaded(d, store: ConversationMemoryStore())
    defer { vm.setActive(false) }
    XCTAssertTrue(vm.beginInitialBottom(try XCTUnwrap(vm.scrollTarget)))
    // No geometry, no timer. Drain the queued end-of-update fallback.
    await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
    middle(vm)
    XCTAssertFalse(vm.isFollowingBottom)
  }

  func testFirstDragWinsOverQueuedRestoreAndLiveReply() async throws {
    let d = Driver(), store = ConversationMemoryStore()
    let release = d.hub.acquireForeground()
    defer { release() }
    try await waitFor { d.callbacks.count == 1 }
    d.callbacks[0](.opened)
    for started in [false, true] {
      let vm = try await loaded(d, store: store)
      let initial = try XCTUnwrap(vm.scrollTarget)
      if started { XCTAssertTrue(vm.beginInitialBottom(initial)) }
      vm.interruptInitialBottom()
      XCTAssertFalse(vm.beginInitialBottom(initial))
      XCTAssertFalse(vm.isFollowingBottom)
      try d.send(#"{"op":"live","commodoreId":"a","live":{"kind":"text-delta","text":"draft reply"}}"#)
      try d.send(#"{"op":"transcript","commodoreId":"a","entry":{"seq":3,"at":3,"kind":"text","text":"new"}}"#)
      XCTAssertEqual(vm.scrollTarget, initial)
      XCTAssertFalse(vm.isFollowingBottom)
      middle(vm)
      XCTAssertEqual(store.readingAnchor(for: vm.scopeKey)?.anchorSeq, 1)
      XCTAssertEqual(store.readingAnchor(for: vm.scopeKey)?.offsetPt, -13.5)
      vm.setActive(false)
      store.setReadingAnchor(.bottom, for: vm.scopeKey)
    }
  }

  func testReplyDuringAlignmentFollowsOnceWithoutExtendingSuppression() async throws {
    let d = Driver(), store = ConversationMemoryStore()
    let release = d.hub.acquireForeground()
    defer { release() }
    try await waitFor { d.callbacks.count == 1 }
    d.callbacks[0](.opened)
    let vm = try await loaded(d, store: store)
    defer { vm.setActive(false) }
    let initial = try XCTUnwrap(vm.scrollTarget)
    XCTAssertTrue(vm.beginInitialBottom(initial))
    middle(vm)
    try d.send(#"{"op":"transcript","commodoreId":"a","entry":{"seq":3,"at":3,"kind":"text","text":"new"}}"#)
    let follow = try XCTUnwrap(vm.scrollTarget)
    XCTAssertEqual(follow.nonce, initial.nonce + 1)
    XCTAssertEqual(follow.kind, .bottom(animated: true))
    XCTAssertEqual(vm.rows.map(\.id), ["c1", "c2", "c3"])
    XCTAssertFalse(vm.beginInitialBottom(follow))
    XCTAssertFalse(vm.beginInitialBottom(initial))
    XCTAssertTrue(vm.isFollowingBottom)
    middle(vm)
    XCTAssertFalse(vm.isFollowingBottom)
    XCTAssertEqual(store.readingAnchor(for: vm.scopeKey)?.offsetPt, -13.5)
    try d.send(#"{"op":"transcript","commodoreId":"a","entry":{"seq":4,"at":4,"kind":"text","text":"next"}}"#)
    XCTAssertEqual(vm.scrollTarget, follow)
    XCTAssertEqual(vm.unreadCountBelow, 1)
  }

  func testGapAndSceneRotationRejectDeferredInitialScroll() async throws {
    let d = Driver(), store = ConversationMemoryStore()
    let release = d.hub.acquireForeground()
    defer { release() }
    try await waitFor { d.callbacks.count == 1 }
    d.callbacks[0](.opened)
    let vm = try await loaded(d, store: store)
    defer { vm.setActive(false) }
    let first = try XCTUnwrap(vm.scrollTarget)
    XCTAssertTrue(vm.beginInitialBottom(first))
    middle(vm)
    d.callbacks[0](.gap)
    XCTAssertFalse(vm.beginInitialBottom(first))
    XCTAssertNil(vm.scrollTarget)
    XCTAssertTrue(vm.rows.isEmpty)
    middle(vm)
    XCTAssertNil(store.readingAnchor(for: vm.scopeKey))
    let next = UUID()
    vm.setActive(true, window: next)
    try await waitFor { vm.canPresentHistory(in: next) && vm.scrollTarget != nil }
    let reactivated = try XCTUnwrap(vm.scrollTarget)
    XCTAssertFalse(vm.beginInitialBottom(first))
    XCTAssertTrue(vm.beginInitialBottom(reactivated))
    vm.setActive(true, window: UUID())
    XCTAssertFalse(vm.beginInitialBottom(reactivated))
    XCTAssertFalse(vm.canPresentHistory(in: next))
    XCTAssertNil(store.readingAnchor(for: vm.scopeKey))
  }

  func testSavedMiddleAnchorBypassesBottomBarrierAndExitResetsIt() async throws {
    let d = Driver(), store = ConversationMemoryStore()
    let vm = try await loaded(d, store: store)
    let initial = try XCTUnwrap(vm.scrollTarget)
    vm.draftText = "한"
    XCTAssertTrue(vm.beginInitialBottom(initial))
    middle(vm)
    vm.setActive(false)
    XCTAssertFalse(vm.beginInitialBottom(initial))
    XCTAssertNil(store.readingAnchor(for: vm.scopeKey))
    store.setReadingAnchor(.init(anchorItemId: "c1", anchorSeq: 1, offsetPt: -13.5, isAtBottom: false), for: vm.scopeKey)
    let next = try await loaded(d, store: store)
    defer { next.setActive(false) }
    let target = try XCTUnwrap(next.scrollTarget)
    XCTAssertEqual(target.kind, .item(id: "c1", offsetPt: -13.5, animated: false))
    XCTAssertFalse(next.beginInitialBottom(target))
    XCTAssertFalse(next.isFollowingBottom)
    XCTAssertEqual(next.draftText, "한")
    next.recordViewportPosition(topItemId: "c2", topSeq: 2, topOffsetPt: 5, isAtBottom: false)
    XCTAssertEqual(store.readingAnchor(for: vm.scopeKey)?.offsetPt, 5)
  }

  func testOnlyIndividualDenialsInvalidateRosterRows() async throws {
    let d = Driver()
    for code in [403, 404, 401] {
      let vm = d.model(String(code)) { _, _ in throw ConsoleClientError.httpStatus(code) }
      vm.setActive(true)
      try await waitFor { !vm.canSend }
      XCTAssertTrue(vm.rows.isEmpty)
    }
    XCTAssertEqual(d.reports, ["forbidden:403", "notFound:404"])
  }

  /// F7: When a realtime SSE entry (seq 101) arrives before the initial 100-entry page
  /// response (`hasMore=true`), the first verified page must still retain `hasMore=true`,
  /// allow loading older pages, and respect subsequent clear/revalidation.
  func testRealtimeEntryBeforeFirstPagePreservesHasMoreAndOlderPaging() async throws {
    let d = Driver()
    let release = d.hub.acquireForeground()
    defer { release() }
    try await waitFor { d.callbacks.count == 1 }
    d.callbacks[0](.opened)

    let firstPageGate = AsyncGate()
    var requestedBefore: [Int?] = []
    let vm = d.model("a") { before, _ in
      requestedBefore.append(before)
      if before == nil {
        await firstPageGate.wait()
        let items = (2...101).map { seq in
          #"{"seq":\#(seq),"at":\#(seq),"kind":"text","text":"m\#(seq)"}"#
        }.joined(separator: ",")
        return Data(#"{"commodoreId":"a","entries":[\#(items)],"hasMore":true,"clearedThrough":0}"#.utf8)
      } else {
        return Data(#"{"commodoreId":"a","entries":[{"seq":1,"at":1,"kind":"text","text":"older1"}],"hasMore":false,"clearedThrough":0}"#.utf8)
      }
    }
    vm.setActive(true)
    defer { vm.setActive(false) }

    // Wait until the first page request is in flight, then deliver SSE seq=102 before it resolves.
    try await waitFor { !requestedBefore.isEmpty }
    try d.send(#"{"op":"transcript","commodoreId":"a","entry":{"seq":102,"at":102,"kind":"text","text":"live102"}}"#)

    // Release the delayed first page (2...101, hasMore=true).
    await firstPageGate.open()
    try await waitFor { vm.rows.count == 101 }
    XCTAssertTrue(vm.hasMore, "First verified page must keep hasMore=true even after SSE seq=102 arrived first")
    XCTAssertEqual(vm.rows.first?.seq, 2)
    XCTAssertEqual(vm.rows.last?.seq, 102)

    // Record a live reading anchor before tapping loadOlder, and verify older page preserves anchor & offsetPt.
    let topRow = try XCTUnwrap(vm.rows.first)
    vm.recordViewportPosition(topItemId: topRow.id, topSeq: topRow.seq, topOffsetPt: 26.5, isAtBottom: false)
    vm.loadOlder()
    try await waitFor { vm.rows.count == 102 }
    XCTAssertFalse(vm.hasMore)
    XCTAssertEqual(requestedBefore.last ?? nil, 2)
    XCTAssertEqual(vm.rows.first?.seq, 1)
    if case .item(let targetId, let offsetPt, _) = vm.scrollTarget?.kind {
      XCTAssertEqual(targetId, topRow.id)
      XCTAssertEqual(offsetPt, 26.5, accuracy: 0.01)
    } else {
      XCTFail("Expected loadOlder to emit item scroll target preserving live reading anchor offset")
    }
  }
}

private actor AsyncGate {
  private var opened = false
  private var waiters: [CheckedContinuation<Void, Never>] = []

  func wait() async {
    if opened { return }
    await withCheckedContinuation { cont in
      waiters.append(cont)
    }
  }

  func open() {
    opened = true
    let pending = waiters
    waiters.removeAll()
    for cont in pending { cont.resume() }
  }
}

final class ConversationObjectiveReferenceTests: XCTestCase {
  private let strings = ConversationStrings(language: .ko)
  private let objId1 = "11111111-1111-4111-8111-111111111111"
  private let objId2 = "22222222-2222-4222-8222-222222222222"
  private let objId3 = "33333333-3333-4333-8333-333333333333"
  private let peerId = "44444444-4444-4444-8444-444444444444"

  private func decodeEntry(_ json: String) throws -> ConversationTranscriptEntry {
    try JSONDecoder().decode(ConversationTranscriptEntry.self, from: Data(json.utf8))
  }

  /// Lines from the board or another agent join the log without disturbing its order.
  func testExchangesQuestionsMediaAndConsultsJoinTheTimeline() throws {
    let page = try JSONDecoder().decode(ConversationTranscriptPage.self, from: Data(#"""
    {"commodoreId":"a","clearedThrough":0,"hasMore":false,"entries":[
      {"seq":1,"at":1000,"kind":"session","event":"opened","reason":"fallback:model_off:Opus"},
      {"seq":2,"at":2000,"kind":"sent","messageId":"m1","to":{"id":"b","alias":"나래"},"text":"확인","ok":false,"error":"commodore_unavailable","attachments":[{"id":"i1"}]},
      {"seq":3,"at":3000,"kind":"received","messageId":"m2","from":{"id":"b","alias":"나래"},"text":"답","attachments":[{"id":"i2"}]},
      {"seq":4,"at":4000,"kind":"read-media","id":"r1"},
      {"seq":5,"at":5000,"kind":"read-media","id":"r2","recording":true},
      {"seq":6,"at":6000,"kind":"ask","askId":"q1","reason":"범위","questions":[{"text":"넣을까요?","options":["예","아니요"],"multiSelect":false}]},
      {"seq":7,"at":7000,"kind":"ask","askId":"q2","reason":"","questions":[]},
      {"seq":8,"at":8000,"kind":"ask-answered","askId":"q1","answers":[{"question":"넣을까요?","selected":["예"],"text":"지금"}]},
      {"seq":9,"at":9000,"kind":"message","text":"실패할 말"},
      {"seq":10,"at":9100,"kind":"undelivered","seqs":[9]},
      {"seq":11,"at":9200,"kind":"error","code":"agent_cli_unavailable"}]}
    """#.utf8))
    let consult = ConversationConsult(objectiveId: "o", objectiveTitle: "점검", id: "c", at: 3500, question: "기준은?",
                                      repliedAt: 3600, reply: nil)
    func rows(hasMore: Bool = false, clearedAt: Double? = nil) -> [ConversationItem] {
      ConversationProjector.project(
        entries: page.entries, strings: ConversationStrings(language: .ko), ownerId: "a",
        context: .init(consults: [consult], askStates: ["q2": "open"], clearedAt: clearedAt), hasMore: hasMore
      ).map(\.item)
    }
    let items = rows()
    XCTAssertEqual(items.map(\.id), ["c1", "c2", "c3", "consult:o:c:ask", "consult:o:c:reply", "c4", "c6", "c7", "c9"])
    guard case .relay(_, _, _, let sent) = items[1], case .relay(_, _, _, let received) = items[2],
          case .media(_, _, _, let media) = items[5], case .question(_, _, _, let answered) = items[6],
          case .question(_, _, _, let open) = items[7],
          case .humanMessage(_, _, _, _, _, _, let state, _, _, _, _) = items[8] else { return XCTFail("\(items)") }
    XCTAssertTrue(sent.failed)
    XCTAssertEqual(sent.attachments, [.commodore(commodoreId: "b", messageId: "m1", attachmentId: "i1")])
    XCTAssertEqual(received.attachments, [.commodore(commodoreId: "a", messageId: "m2", attachmentId: "i2")])
    XCTAssertEqual(media.map(\.recording), [false, true])
    XCTAssertEqual(answered.answers.first?.summary, "예, 지금")
    XCTAssertEqual(answered.state, "answered")
    XCTAssertEqual(open.state, "open")
    XCTAssertEqual(state, .cliBlocked)
    XCTAssertEqual(ConversationProjector.cliFailure(entries: page.entries), .missing)
    XCTAssertNil(ConversationProjector.cliFailure(entries: Array(page.entries.dropLast(2))))
    // A cleared conversation does not get old consultations back.
    XCTAssertFalse(rows(clearedAt: 5000).contains { $0.id.hasPrefix("consult") })
  }

  func testLeadObjectiveAndMixedInlineReferencesPreserveKindOrderAndText() throws {
    let entry = try decodeEntry("""
    {
      "seq": 10,
      "at": 1700000000000,
      "kind": "message",
      "text": "Check \u{FFFC}, ask \u{FFFC}, use \u{FFFC}, read \u{FFFC}, and \u{FFFC}.",
      "objective": { "id": "\(objId1)", "title": "Lead Goal" },
      "references": [
        { "id": "\(objId2)", "title": "Goal Two" },
        { "id": "\(peerId)", "title": "Peer Commodore", "kind": "commodore" },
        { "id": "plugin:demo", "title": "Demo Plugin", "kind": "plugin" },
        { "id": "README.md", "title": "README.md", "kind": "file", "path": "README.md" },
        { "id": "\(objId3)", "title": "Unknown Kind", "kind": "custom" }
      ]
    }
    """)

    let rows = ConversationProjector.project(entries: [entry], strings: strings)
    guard rows.count == 1,
          case .humanMessage(_, _, _, let text, _, let refs, _, _, _, _, _) = rows[0].item else {
      return XCTFail("Expected single humanMessage row")
    }

    // Leading message.objective does not shift inline U+FFFC replacements.
    XCTAssertEqual(text, "Check @Goal Two, ask @Peer Commodore, use @Demo Plugin, read @README.md, and @Unknown Kind.")
    XCTAssertEqual(refs.count, 6)

    XCTAssertTrue(refs[0].isLeadObjective)
    XCTAssertEqual(refs[0].kind, .objective)
    XCTAssertEqual(refs[0].openableObjectiveId, objId1)

    XCTAssertFalse(refs[1].isLeadObjective)
    XCTAssertEqual(refs[1].kind, .objective)
    XCTAssertEqual(refs[1].openableObjectiveId, objId2)

    XCTAssertEqual(refs[2].kind, .commodore)
    XCTAssertNil(refs[2].openableObjectiveId)

    XCTAssertEqual(refs[3].kind, .plugin)
    XCTAssertNil(refs[3].openableObjectiveId)

    XCTAssertEqual(refs[4].kind, .file)
    XCTAssertNil(refs[4].openableObjectiveId)

    XCTAssertEqual(refs[5].kind, .unknown("custom"))
    XCTAssertNil(refs[5].openableObjectiveId)
  }

  func testSameTitleDifferentIdsAndConsecutiveObjectivesStayDistinct() throws {
    let entry = try decodeEntry("""
    {
      "seq": 11,
      "at": 1700000001000,
      "kind": "message",
      "text": "\u{FFFC} \u{FFFC}",
      "references": [
        { "id": "\(objId1)", "title": "Same Title" },
        { "id": "\(objId2)", "title": "Same Title" }
      ]
    }
    """)

    let rows = ConversationProjector.project(entries: [entry], strings: strings)
    guard case .humanMessage(_, _, _, let text, _, let refs, _, _, _, _, _) = rows.first?.item else {
      return XCTFail("Expected humanMessage")
    }

    XCTAssertEqual(text, "@Same Title @Same Title")
    XCTAssertEqual(refs.map(\.openableObjectiveId), [objId1, objId2])
    XCTAssertNotEqual(refs[0].slotId, refs[1].slotId)
  }

  func testMalformedIdsEmptyTitlesAndMarkMismatchDisableLinkingAndPreserveText() throws {
    // 1. Mark count mismatch disables inline linking while preserving raw text.
    let mismatch = try decodeEntry("""
    {
      "seq": 12,
      "at": 1700000002000,
      "kind": "message",
      "text": "Only one \u{FFFC} mark here",
      "references": [
        { "id": "\(objId1)", "title": "A" },
        { "id": "\(objId2)", "title": "B" }
      ]
    }
    """)
    let mismatchRows = ConversationProjector.project(entries: [mismatch], strings: strings)
    guard case .humanMessage(_, _, _, let mismatchText, _, let mismatchRefs, _, _, _, _, _) = mismatchRows.first?.item else {
      return XCTFail("Expected humanMessage")
    }
    XCTAssertEqual(mismatchText, "Only one  mark here")
    XCTAssertTrue(mismatchRefs.isEmpty)

    // 2. Invalid UUID, empty id, empty title are non-openable.
    let malformed = try decodeEntry("""
    {
      "seq": 13,
      "at": 1700000003000,
      "kind": "message",
      "text": "\u{FFFC} \u{FFFC} \u{FFFC}",
      "objective": { "id": "not-a-uuid", "title": "Bad Lead" },
      "references": [
        { "id": "", "title": "Empty ID" },
        { "id": "\(objId1)", "title": "   " },
        { "id": " \(objId2) ", "title": "Padded UUID" }
      ]
    }
    """)
    let malformedRows = ConversationProjector.project(entries: [malformed], strings: strings)
    guard case .humanMessage(_, _, _, _, _, let malformedRefs, _, _, _, _, _) = malformedRows.first?.item else {
      return XCTFail("Expected humanMessage")
    }
    XCTAssertTrue(malformedRefs.allSatisfy { $0.openableObjectiveId == nil })
  }

  func testReportActionsPreserveIdentityOrderAndLocalizedMeaning() throws {
    let actions = [
      ("added", "추가됨", "Added"), ("planning", "구상 시작", "Plan started"), ("started", "시작됨", "Started"),
      ("steer", "스티어링", "Steered"), ("stop", "중단", "Stopped"), ("compact", "문맥 정리", "Compacted"),
      ("extend", "확장", "Extended"), ("hand_off", "검토로 인계", "Handed to review"),
      ("criteria_approve", "기준 승인", "Criteria approved"), ("criteria_reject", "기준 거절", "Criteria rejected"),
      ("complete", "완료", "Completed"), ("reopen", "완료 되돌림", "Reopened"),
      ("hand_to_person", "사람에게 넘김", "Handed to you"), ("followup_retry", "후속 재시도", "Follow-up retried"),
      ("followup_abandon", "후속 포기", "Follow-up abandoned"), ("followup_discard", "후속 버림", "Follow-up discarded"),
      ("consult_answer", "자문 답변", "Consultation answered"), ("decision_update", "결정 기록", "Decision recorded"),
      ("edit", "보드 편집", "Edited"), ("archive", "보관됨", "Archived"), ("restore", "복원됨", "Restored"),
      ("merge", "합침", "Merged")
    ]
    let english = ConversationStrings(language: .en)
    let ids = actions.indices.map { $0.isMultiple(of: 2) ? objId2 : objId1 }
    let goals = actions.indices.map { i in
      #"{"id":"\#(ids[i])","title":"Same","state":"\#(actions[i].0)"}"#
    }.joined(separator: ",")
    let entry = try decodeEntry("""
      {"seq":1,"at":1,"kind":"text","text":"done","report":{"blockId":"r","objectives":[\(goals)]}}
      """)
    let rows = ConversationProjector.project(entries: [entry], strings: strings)
    guard case .commodoreMessage(_, _, _, _, let report?, false) = rows.first?.item else {
      return XCTFail("Missing confirmed report")
    }
    XCTAssertEqual(report.objectives.map(\.openableObjectiveId), ids)
    XCTAssertEqual(report.objectives.map(\.state), actions.map { $0.0 })
    XCTAssertEqual(report.objectives.map(strings.reportObjectiveText), actions.map { "Same · \($0.1)" })
    XCTAssertEqual(report.objectives.map(english.reportObjectiveText), actions.map { "Same · \($0.2)" })
  }

  func testMentionsUnknownActionsAndMalformedStatesKeepTheTitleAndTarget() throws {
    for field in ["", ",\"state\":null", ",\"state\":42", ",\"state\":{}", ",\"state\":\"archived\"",
                  ",\"state\":\"future\"", ",\"state\":\"edit_title\"", ",\"state\":\" archive \""] {
      let entry = try decodeEntry("""
        {"seq":1,"at":1,"kind":"text","text":"reply","report":{"blockId":"r","objectives":[
          {"id":"\(objId1)","title":"Only"\(field)}]}}
        """)
      let goal = try XCTUnwrap(entry.report?.objectives.first)
      XCTAssertEqual(goal.openableObjectiveId, objId1)
      XCTAssertEqual(strings.reportObjectiveText(goal), "Only")
      XCTAssertEqual(ConversationStrings(language: .en).reportObjectiveText(goal), "Only")
    }
  }

  func testLegacyArchiveMergesOnlyUnstatedGoalsAndPreservesLaterActions() throws {
    let tool = try decodeEntry("""
      {"seq":1,"at":1,"kind":"tool","action":"remove","deletedCount":0,"archived":[
        {"id":"\(objId1)","title":"Old"},{"id":"\(objId3)","title":"Old"},
        {"id":"\(objId2)","title":"Old"},{"id":"\(peerId)","title":"Append"},
        {"id":"\(peerId)","title":"Duplicate"},{"id":"bad","title":"Invalid"}]}
      """)
    let reply = try decodeEntry("""
      {"seq":2,"at":2,"kind":"text","text":"reply","report":{"blockId":"kept","objectives":[
        {"id":"\(objId2)","title":"New","state":"restore"},{"id":"\(objId1)","title":"New"},
        {"id":"\(objId3)","title":"Future","state":"future"}]}}
      """)
    let rows = ConversationProjector.project(entries: [tool, reply], strings: strings)
    XCTAssertEqual(rows.count, 1)
    guard case .commodoreMessage(_, _, _, _, let report?, false) = rows.first?.item else {
      return XCTFail("Missing report")
    }
    XCTAssertEqual(report.blockId, "kept")
    XCTAssertEqual(report.objectives.map(\.openableObjectiveId), [objId2, objId1, objId3, peerId])
    XCTAssertEqual(report.objectives.map(strings.reportObjectiveText), ["New · 복원됨", "New · 보관됨", "Future", "Append · 보관됨"])
    XCTAssertNil(reply.report?.objectives[1].state)
  }

  func testLegacyArchiveNeverCrossesTurnsOrInfersSuccessFromAnActionName() throws {
    func tool(_ fields: String) throws -> ConversationTranscriptEntry {
      try decodeEntry("""
        {"seq":1,"at":1,"kind":"tool",\(fields),"archived":[{"id":"\(objId1)","title":"A"}]}
        """)
    }
    let reply = try decodeEntry(#"{"seq":3,"at":3,"kind":"text","text":"next"}"#)
    let middle = try decodeEntry(#"{"seq":2,"at":2,"kind":"thinking"}"#)
    for fields in [#""action":"archive","ok":false"#, #""action":"remove","deletedCount":1"#,
                   #""action":"archive","ok":"yes""#, #""action":"remove","deletedCount":{}"#, #""action":"edit""#] {
      let rows = ConversationProjector.project(entries: [try tool(fields), middle, reply], strings: strings)
      XCTAssertEqual(rows.count, 1)
      guard case .commodoreMessage(_, _, _, _, nil, false) = rows.first?.item else { return XCTFail(fields) }
    }
    let archive = try tool(#""action":"archive","ok":true"#)
    let gap = ConversationProjector.project(entries: [archive, reply], strings: strings)
    guard case .commodoreMessage(_, _, _, _, nil, false) = gap.first?.item else { return XCTFail("Gap") }
    let sameTurn = ConversationProjector.project(entries: [archive, middle, reply], strings: strings)
    guard case .commodoreMessage(_, _, _, _, let fallback?, false) = sameTurn.first?.item else { return XCTFail() }
    XCTAssertEqual(fallback.blockId, "archive:c3")
    for kind in ["session", "wake", "result", "error"] {
      let close = try decodeEntry(#"{"seq":2,"at":2,"kind":"\#(kind)"}"#)
      let rows = ConversationProjector.project(entries: [archive, close, reply], strings: strings)
      guard case .commodoreMessage(_, 1, _, "", let report?, false) = rows.first?.item,
            case .commodoreMessage(_, 3, _, "next", nil, false) = rows.last?.item else { return XCTFail(kind) }
      XCTAssertEqual(report.objectives.first?.state, "archive")
      XCTAssertEqual(report.objectives.first?.openableObjectiveId, objId1)
    }
  }

  func testConfirmedReportObjectivesOpenableAndLiveStreamingReportNonOpenable() throws {
    let confirmed = try decodeEntry("""
    {
      "seq": 20,
      "at": 1700000010000,
      "kind": "text",
      "text": "Updated two goals.",
      "report": {
        "blockId": "blk-1",
        "objectives": [
          { "id": "\(objId1)", "title": "Duplicate", "state": "added" },
          { "id": "\(objId2)", "title": "Duplicate", "state": "started" },
          { "id": "bad-id", "title": "Invalid", "state": "planning" },
          { "id": "\(objId3)", "title": "", "state": "added" }
        ]
      }
    }
    """)

    let live = ConversationLiveEvent(
      kind: "text-delta",
      text: "Streaming...",
      name: nil,
      turnId: "t1",
      source: nil,
      threadObjectiveId: nil,
      report: ConversationReportBlock(
        blockId: "blk-live",
        objectives: [ConversationReportObjective(id: objId3, title: "Unconfirmed", state: "planning")]
      )
    )

    let rows = ConversationProjector.project(entries: [confirmed], live: [live], strings: strings)
    XCTAssertEqual(rows.count, 2)

    guard case .commodoreMessage(_, _, _, _, let confirmedReport, let confirmedStreaming) = rows[0].item else {
      return XCTFail("Expected confirmed commodoreMessage")
    }
    XCTAssertFalse(confirmedStreaming)
    let objs = confirmedReport?.objectives ?? []
    XCTAssertEqual(objs.count, 4)
    XCTAssertEqual(objs[0].openableObjectiveId, objId1)
    XCTAssertEqual(objs[1].openableObjectiveId, objId2)
    XCTAssertNil(objs[2].openableObjectiveId)
    XCTAssertNil(objs[3].openableObjectiveId)

    guard case .commodoreMessage(_, _, _, _, let liveReport, let liveStreaming) = rows[1].item else {
      return XCTFail("Expected live commodoreMessage")
    }
    // View disables interaction whenever isStreaming == true.
    XCTAssertTrue(liveStreaming)
    XCTAssertEqual(liveReport?.objectives.first?.id, objId3)
    XCTAssertEqual(liveReport?.objectives.map(strings.reportObjectiveText), ["Unconfirmed · 구상 시작"])
  }
}

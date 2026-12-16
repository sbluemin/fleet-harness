import Foundation
import XCTest
@testable import FleetNative

@MainActor
final class CommanderChatTests: XCTestCase {

  // MARK: - Fake Session Harness

  private final class FakeCommanderChatSession: CommanderChatSession, @unchecked Sendable {
    let activeConsoleId: String
    let accountKey: String
    let sessionKey: String
    let accessGrade: ConsoleAccessGrade

    @MainActor private var valid = true
    @MainActor var isValid: Bool { valid }
    @MainActor private var invalidationCallbacks: [UUID: @Sendable () -> Void] = [:]

    @MainActor var sessions: [CommanderChatAgentSessionInfo] = []
    @MainActor var sessionsError: Error?
    @MainActor var historyResponses: [String: CommanderChatHistoryResponse] = [:]
    @MainActor var historyContinuations: [String: CheckedContinuation<CommanderChatHistoryResponse, Error>] = [:]
    @MainActor var holdHistoryFor: Set<String> = []

    @MainActor var getSessionsCalls = 0
    @MainActor var historyCalls: [String] = []
    @MainActor var receiveChatCalls: [String] = []
    @MainActor var sendCalls: [(route: CommanderChatSendRoute, clientSendId: UUID?)] = []
    @MainActor var holdSend = false
    @MainActor var sendContinuations: [CheckedContinuation<CommanderChatSendResponse, Error>] = []
    @MainActor var nextSendResult: Result<CommanderChatSendResponse, Error> = .success(CommanderChatSendResponse(targets: []))

    @MainActor private var activeStreams: [String: (
      emit: @Sendable (CommanderChatSocketFrame) async -> Void,
      finish: CheckedContinuation<Void, Error>
    )] = [:]
    @MainActor var streamHistory: [String: [@Sendable (CommanderChatSocketFrame) async -> Void]] = [:]
    @MainActor var holdGetSessions = false
    @MainActor var getSessionsContinuations: [CheckedContinuation<[CommanderChatAgentSessionInfo], Error>] = []

    init(
      activeConsoleId: String = "console-1",
      accountKey: String = "account-1",
      sessionKey: String = "session-1",
      accessGrade: ConsoleAccessGrade = .full
    ) {
      self.activeConsoleId = activeConsoleId
      self.accountKey = accountKey
      self.sessionKey = sessionKey
      self.accessGrade = accessGrade
    }

    @MainActor
    func onInvalidate(_ cancel: @escaping @Sendable () -> Void) -> @Sendable () -> Void {
      let token = UUID()
      if !valid {
        cancel()
        return {}
      }
      invalidationCallbacks[token] = cancel
      return { [weak self] in
        Task { @MainActor [weak self] in
          self?.invalidationCallbacks[token] = nil
        }
      }
    }

    @MainActor
    func invalidate() {
      guard valid else { return }
      valid = false
      let callbacks = Array(invalidationCallbacks.values)
      invalidationCallbacks.removeAll()
      for callback in callbacks { callback() }
    }

    func getSessions() async throws -> [CommanderChatAgentSessionInfo] {
      let shouldHold = await MainActor.run { () -> Bool in
        getSessionsCalls += 1
        return holdGetSessions
      }
      if shouldHold {
        return try await withCheckedThrowingContinuation { continuation in
          Task { @MainActor in
            self.getSessionsContinuations.append(continuation)
          }
        }
      }
      return try await MainActor.run {
        if let sessionsError { throw sessionsError }
        return sessions
      }
    }

    @MainActor
    func resolveGetSessions(at index: Int, _ result: Result<[CommanderChatAgentSessionInfo], Error>) {
      guard getSessionsContinuations.indices.contains(index) else { return }
      getSessionsContinuations[index].resume(with: result)
    }

    func history(sessionId: String) async throws -> CommanderChatHistoryResponse {
      let shouldHold = await MainActor.run { () -> Bool in
        historyCalls.append(sessionId)
        return holdHistoryFor.contains(sessionId)
      }
      if shouldHold {
        return try await withCheckedThrowingContinuation { continuation in
          Task { @MainActor in
            self.historyContinuations[sessionId] = continuation
          }
        }
      }
      return await MainActor.run {
        historyResponses[sessionId] ?? CommanderChatHistoryResponse(entries: [], truncated: false)
      }
    }

    func receiveChat(
      sessionId: String,
      onFrame: @escaping @Sendable (CommanderChatSocketFrame) async -> Void
    ) async throws {
      try await withTaskCancellationHandler {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
          Task { @MainActor in
            self.receiveChatCalls.append(sessionId)
            self.activeStreams[sessionId] = (onFrame, continuation)
            self.streamHistory[sessionId, default: []].append(onFrame)
          }
        }
      } onCancel: {
        Task { @MainActor in
          if let stream = self.activeStreams.removeValue(forKey: sessionId) {
            stream.finish.resume(throwing: CancellationError())
          }
        }
      }
    }

    func send(_ route: CommanderChatSendRoute, clientSendId: UUID?) async throws -> CommanderChatSendResponse {
      let shouldHold = await MainActor.run { () -> Bool in
        sendCalls.append((route, clientSendId))
        return holdSend
      }
      if shouldHold {
        return try await withCheckedThrowingContinuation { continuation in
          Task { @MainActor in
            self.sendContinuations.append(continuation)
          }
        }
      }
      return try await MainActor.run {
        try nextSendResult.get()
      }
    }

    @MainActor
    func resolveNextSend(_ result: Result<CommanderChatSendResponse, Error>) {
      guard !sendContinuations.isEmpty else { return }
      let continuation = sendContinuations.removeFirst()
      continuation.resume(with: result)
    }

    @MainActor
    func emit(_ frame: CommanderChatSocketFrame, to sessionId: String) async {
      guard let stream = activeStreams[sessionId] else { return }
      await stream.emit(frame)
    }

    @MainActor
    func resolveHeldHistory(for sessionId: String, response: CommanderChatHistoryResponse) {
      historyContinuations.removeValue(forKey: sessionId)?.resume(returning: response)
    }
  }

  // A yield does not guarantee that the fake session has registered a socket or continuation.
  private func waitForRegistration(_ condition: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
    let deadline = ContinuousClock.now + .seconds(3)
    while !condition(), ContinuousClock.now < deadline {
      try await Task.sleep(for: .milliseconds(5))
    }
    _ = try XCTUnwrap(condition() ? true : nil, "Timed out waiting for the fake session", file: file, line: line)
  }

  private func settleTasks() async {
    for _ in 0..<8 {
      await Task.yield()
    }
  }

  private func makeObjective(
    id: String,
    commodoreId: String = "cmd-1",
    title: String = "동명 목표",
    hasSession: Bool? = true,
    commanderStarted: Bool = true,
    commanderOutcome: String? = nil,
    done: ObjectiveCompletion? = nil,
    criteriaProposals: [ObjectiveCriterionProposal] = [],
    personHolds: [ObjectivePersonHold] = [],
    members: [ObjectiveMember] = [],
    missions: [ObjectiveMission] = [],
    actions: [CommanderChatBoardActionRecord] = [],
    memberHistory: [CommanderChatMemberHistoryRecord] = [],
    consultations: [CommanderChatConsultationRecord] = [],
    addedBy: CommanderChatActor? = nil
  ) -> ObjectiveItem {
    ObjectiveItem(
      id: id,
      commodoreId: commodoreId,
      title: title,
      createdAt: 1_000,
      hasSession: hasSession,
      commenced: true,
      commander: ObjectiveCommanderInfo(started: commanderStarted, outcome: commanderOutcome),
      done: done,
      criteriaProposals: criteriaProposals,
      members: members,
      missions: missions,
      personHolds: personHolds,
      actions: actions,
      memberHistory: memberHistory,
      consultations: consultations,
      addedBy: addedBy
    )
  }

  // MARK: - 1. J1 Representative Contract

  func testJ1SameSeqPreservesSourcesDormantHistoryNoWakeupAndDraftIsolation() async {
    let memberA = ObjectiveMember(id: "mem-a", role: "가", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let memberB = ObjectiveMember(id: "mem-b", role: "나", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)

    let objG = makeObjective(
      id: "obj-g",
      title: "동명 목표",
      members: [memberA, memberB],
      actions: [
        CommanderChatBoardActionRecord(
          id: "act-1",
          at: 1_500,
          by: .commodore(commodoreId: "cmd-1", why: "기준 승인"),
          kind: "criteria-approved",
          text: "기준 승인"
        ),
      ],
      addedBy: .commodore(commodoreId: "cmd-1", why: "목표 생성")
    )
    let objH = makeObjective(id: "obj-h", title: "동명 목표")

    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-g", status: "registered", turnState: "ended", chatActive: true, generation: "gen-g1"),
      CommanderChatAgentSessionInfo(sessionId: "mem-a", status: "registered", turnState: "ended", chatActive: true, generation: "gen-a1"),
      CommanderChatAgentSessionInfo(sessionId: "mem-b", status: "dormant", turnState: "ended", chatActive: nil, generation: nil),
    ]
    session.historyResponses["mem-b"] = CommanderChatHistoryResponse(
      entries: [
        CommanderChatJournalEnvelope(seq: 7, at: 3_000, event: .text(text: "나 휴면 기록 7")),
      ],
      truncated: true
    )

    let store = CommanderChatMemoryStore()
    let model = CommanderChatModel(objective: objG, session: session, persistence: store)
    model.activate()
    await settleTasks()

    // Dormant member B must ONLY read chat-history, NEVER open receiveChat (0 forced wakeups).
    XCTAssertEqual(session.historyCalls, ["mem-b"])
    XCTAssertFalse(session.receiveChatCalls.contains("mem-b"))
    XCTAssertTrue(session.receiveChatCalls.contains("obj-g"))
    XCTAssertTrue(session.receiveChatCalls.contains("mem-a"))

    // Open live sockets and replay seq 7 on both commander and member A.
    // Opening chat and receiving replay rows before snapshot-end must NOT commit live rows yet.
    await session.emit(.opened, to: "obj-g")
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 7, at: 2_000, event: .replayStart)), to: "obj-g")
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 7, at: 2_000, event: .text(text: "지휘관 기록 7"))), to: "obj-g")
    await session.emit(.opened, to: "mem-a")
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 7, at: 2_500, event: .text(text: "가 기록 7"))), to: "mem-a")

    XCTAssertTrue(model.isLoading)
    XCTAssertFalse(model.groupEntries.contains(where: { $0.id == "message:obj-g:7" }))
    XCTAssertFalse(model.groupEntries.contains(where: { $0.id == "message:mem-a:7" }))

    // Commit at snapshot-end (.5 fractional seq).
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 7.5, at: 2_001, event: .snapshotEnd(turns: 1))), to: "obj-g")
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 7.5, at: 2_501, event: .snapshotEnd(turns: 1))), to: "mem-a")

    XCTAssertFalse(model.isLoading)
    XCTAssertTrue(model.isTruncated)

    // All three seq=7 lines + board actions are preserved with distinct sources.
    let ids = Set(model.groupEntries.map(\.id))
    XCTAssertTrue(ids.contains("message:obj-g:7"))
    XCTAssertTrue(ids.contains("message:mem-a:7"))
    XCTAssertTrue(ids.contains("message:mem-b:7"))
    XCTAssertTrue(ids.contains("board:obj-g:act-1"))
    XCTAssertTrue(ids.contains("board:obj-g:added"))

    // G -> A ledger -> group -> H -> G: drafts and reading anchors stay strictly isolated.
    model.updateDraft("G 루트 초안")
    model.saveReadingAnchor(CommanderChatReadingAnchor(anchorItemId: "message:obj-g:7", offsetPt: -24, isAtBottom: false))

    model.selectScope(.participant(objectiveId: "mem-a"))
    XCTAssertEqual(model.draftText, "")
    XCTAssertEqual(model.ledgerEntries.map(\.id), ["message:mem-a:7"])
    model.updateDraft("가 개별 초안")

    model.selectScope(.group)
    XCTAssertEqual(model.draftText, "G 루트 초안")
    XCTAssertEqual(model.readingAnchor()?.anchorItemId, "message:obj-g:7")

    model.updateObjective(objH)
    XCTAssertEqual(model.draftText, "")
    XCTAssertFalse(model.groupEntries.contains(where: { $0.id == "message:obj-g:7" }))

    model.updateObjective(objG)
    XCTAssertEqual(model.draftText, "G 루트 초안")
    XCTAssertEqual(model.readingAnchor()?.anchorItemId, "message:obj-g:7")
  }

  func testLoginReplacementAndRemovedLedgerCannotReuseBroadcast() async {
    let member = ObjectiveMember(id: "member", role: "Reviewer", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let board = makeObjective(id: "root", members: [member])
    let ledger = CommanderChatLedgerScope.participant(objectiveId: member.id)
    let store = CommanderChatMemoryStore()
    let first = FakeCommanderChatSession()
    first.sessions = [board.id, member.id].map {
      CommanderChatAgentSessionInfo(sessionId: $0, status: "registered", turnState: "ended", chatActive: true, generation: "live")
    }
    let old = CommanderChatModel(objective: board, session: first, persistence: store)
    old.selectRecipient(.all)
    old.updateDraft("group")
    old.selectScope(ledger)
    old.selectRecipient(.all)
    old.updateDraft("private draft")
    let restored = CommanderChatModel(objective: board, session: first, persistence: store)
    restored.selectScope(ledger)
    XCTAssertEqual(restored.selectedRecipient, .all)
    XCTAssertEqual(restored.draftText, "private draft")
    first.invalidate()

    let next = FakeCommanderChatSession(sessionKey: "next")
    next.sessions = first.sessions
    let model = CommanderChatModel(objective: board, session: next, persistence: store)
    XCTAssertEqual(model.selectedRecipient, .commander)
    XCTAssertTrue(model.draftText.isEmpty)
    model.selectScope(ledger)
    model.activate()
    await settleTasks()
    XCTAssertEqual(model.selectedRecipient, .member(id: member.id, role: member.role))
    XCTAssertTrue(model.draftText.isEmpty)
    XCTAssertEqual(model.currentSendAvailability, .available)
    await model.sendDraft()
    XCTAssertTrue(next.sendCalls.isEmpty)

    model.selectRecipient(.all)
    model.updateDraft("must not be broadcast")
    model.updateObjective(makeObjective(id: board.id))
    await model.sendDraft()
    XCTAssertEqual(model.currentSendAvailability, .unavailable(.targetRemoved))
    model.selectScope(.group)
    model.selectRecipient(.all)
    model.selectScope(ledger)
    XCTAssertNotEqual(model.selectedRecipient, .all)
    XCTAssertEqual(model.draftText, "must not be broadcast")
    await model.sendDraft()
    XCTAssertTrue(next.sendCalls.isEmpty)
    model.deactivate()
  }

  // MARK: - 2. Human / Assistant / Delegation / Board Distinction & Copy Deduplication

  func testHumanAssistantDelegationDistinctionAndCopyDeduplication() throws {
    let memberA = ObjectiveMember(id: "mem-a", role: "가", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let obj = makeObjective(id: "obj-1", members: [memberA])
    let participants = [
      CommanderChatParticipant(
        id: "obj-1",
        speaker: CommanderChatSpeaker(kind: .commander, objectiveId: "obj-1", name: "Commander"),
        activity: .idle, isDormant: false, isChatActive: true, isFailed: false, isAvailable: true, isLoading: false,
        openTurnId: nil, step: nil, stepDetail: nil
      ),
      CommanderChatParticipant(
        id: "mem-a",
        speaker: CommanderChatSpeaker(kind: .member, objectiveId: "mem-a", name: "가", markNumber: 1, toneIndex: 0),
        activity: .idle, isDormant: false, isChatActive: true, isFailed: false, isAvailable: true, isLoading: false,
        openTurnId: nil, step: nil, stepDetail: nil
      ),
    ]

    let humanId = "11111111-1111-1111-1111-111111111111"
    var cmdJournal = CommanderChatParticipantJournal.empty
    // Commander receives a copy of the human's message to member A, plus a delegation tool call.
    cmdJournal = CommanderChatReducer.reduce(
      journal: cmdJournal,
      row: CommanderChatJournalEnvelope(
        seq: 1,
        at: 1_000,
        event: .dispatch(
          text: "사본 텍스트",
          queueId: nil,
          format: nil,
          attachments: [],
          at: 1_000,
          by: .plugin(pluginId: "objectives", humanInput: CommanderChatHumanInput(id: humanId, targetObjectiveId: "mem-a", copy: true))
        )
      ),
      objectiveId: "obj-1"
    )
    cmdJournal = CommanderChatReducer.reduce(
      journal: cmdJournal,
      row: CommanderChatJournalEnvelope(
        seq: 2,
        at: 1_100,
        event: .tool(
          id: "tool-1",
          name: "mcp__fleet-objectives__message",
          detail: "→ 가",
          toolDetail: CommanderChatToolDetail(sections: [CommanderChatToolSection(kind: "message", text: "→ 가\n임무 시작해 주세요")])
        )
      ),
      objectiveId: "obj-1"
    )
    cmdJournal = CommanderChatReducer.reduce(
      journal: cmdJournal,
      row: CommanderChatJournalEnvelope(
        seq: 3,
        at: 1_200,
        event: .toolResult(id: "tool-1", ok: true, summary: "delivered", toolDetail: nil, recipientObjectiveId: "mem-a")
      ),
      objectiveId: "obj-1"
    )

    var memJournal = CommanderChatParticipantJournal.empty
    // Member A receives the original human message (copy: false) + streams assistant reply.
    memJournal = CommanderChatReducer.reduce(
      journal: memJournal,
      row: CommanderChatJournalEnvelope(
        seq: 1,
        at: 1_005,
        event: .dispatch(
          text: "원본 텍스트",
          queueId: nil,
          format: nil,
          attachments: [],
          at: 1_005,
          by: .plugin(pluginId: "objectives", humanInput: CommanderChatHumanInput(id: humanId, targetObjectiveId: "mem-a", copy: false))
        )
      ),
      objectiveId: "mem-a"
    )
    memJournal = CommanderChatReducer.reduce(
      journal: memJournal,
      row: CommanderChatJournalEnvelope(seq: 2, at: 1_300, event: .textDelta(text: "진행 ")),
      objectiveId: "mem-a"
    )
    memJournal = CommanderChatReducer.reduce(
      journal: memJournal,
      row: CommanderChatJournalEnvelope(seq: 3, at: 1_350, event: .text(text: "진행 완료")),
      objectiveId: "mem-a"
    )

    let composed = CommanderChatReducer.composeGroupTimeline(
      objective: obj,
      participants: participants,
      journals: ["obj-1": cmdJournal, "mem-a": memJournal],
      commodoreLabel: "Commodore"
    )

    // Original human message wins over commander copy on shared `human:<id>`.
    let humanEntry = try XCTUnwrap(composed.entries.first(where: { $0.id == "human:\(humanId)" }))
    if case let .message(msg) = humanEntry.kind {
      XCTAssertEqual(msg.text, "원본 텍스트")
      XCTAssertFalse(msg.isCopied)
      XCTAssertEqual(msg.speaker.kind, .human)
      XCTAssertEqual(msg.recipient?.objectiveId, "mem-a")
    } else {
      XCTFail("Expected message entry")
    }

    // Delegation resolved recipient to roster member 가.
    let delEntry = try XCTUnwrap(composed.entries.first(where: { $0.id == "delegation:obj-1:tool-1" }))
    if case let .delegation(del) = delEntry.kind {
      XCTAssertEqual(del.sender.kind, .commander)
      XCTAssertEqual(del.recipients.map(\.objectiveId), ["mem-a"])
      XCTAssertEqual(del.ok, true)
    } else {
      XCTFail("Expected delegation entry")
    }

    // Assistant delta promoted in-place by final text without duplicate bubbles.
    let assistantMessages = composed.entries.filter {
      if case let .message(msg) = $0.kind { return msg.speaker.objectiveId == "mem-a" }
      return false
    }
    XCTAssertEqual(assistantMessages.count, 1)

    // Actor decoding compatibility: string "human", object commodore, and legacy addedBy without `kind`.
    let decodedHuman = try JSONDecoder().decode(CommanderChatActor.self, from: Data("\"human\"".utf8))
    XCTAssertEqual(decodedHuman, .human)
    let decodedAddedBy = try JSONDecoder().decode(
      CommanderChatActor.self,
      from: Data("{\"objectiveId\":\"parent-1\",\"title\":\"Parent\"}".utf8)
    )
    XCTAssertEqual(decodedAddedBy, .objectiveRecord(objectiveId: "parent-1", title: "Parent"))
  }

  // MARK: - 3. Cancellation, Generation Isolation & Duplicate Subscription Prevention

  func testCancellationGenerationIsolationAndDuplicateSubscriptionPrevention() async {
    let memberB = ObjectiveMember(id: "mem-b", role: "나", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let objG = makeObjective(id: "obj-g", members: [memberB])
    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-g", status: "registered", turnState: "ended", chatActive: true, generation: "gen-1"),
      CommanderChatAgentSessionInfo(sessionId: "mem-b", status: "dormant", turnState: "ended", chatActive: nil, generation: nil),
    ]
    session.holdHistoryFor.insert("mem-b")

    let model = CommanderChatModel(objective: objG, session: session, persistence: CommanderChatMemoryStore())
    model.activate()
    model.activate() // Duplicate activate must NOT open duplicate sockets or history fetches.
    await settleTasks()

    XCTAssertEqual(session.receiveChatCalls, ["obj-g"])
    XCTAssertEqual(session.historyCalls, ["mem-b"])

    // Refresh with same generation must keep the single subscription.
    await model.refreshSessions()
    await settleTasks()
    XCTAssertEqual(session.receiveChatCalls, ["obj-g"])

    // Refresh with a NEW sessions.generation replaces the active socket once.
    session.sessions[0] = CommanderChatAgentSessionInfo(
      sessionId: "obj-g", status: "registered", turnState: "ended", chatActive: true, generation: "gen-2"
    )
    await model.refreshSessions()
    await settleTasks()
    XCTAssertEqual(session.receiveChatCalls, ["obj-g", "obj-g"])

    // Invalidate session (logout / login switch) while replay and dormant history are in flight.
    await session.emit(.opened, to: "obj-g")
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 1, at: 1_000, event: .text(text: "이전 로그인 메시지"))), to: "obj-g")
    session.invalidate()
    await settleTasks()

    // Delayed snapshot-end and delayed dormant history arrive AFTER invalidation -> 0 entries displayed.
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 1.5, at: 1_001, event: .snapshotEnd(turns: 1))), to: "obj-g")
    session.resolveHeldHistory(
      for: "mem-b",
      response: CommanderChatHistoryResponse(
        entries: [CommanderChatJournalEnvelope(seq: 1, at: 900, event: .text(text: "지연 휴면 이력"))],
        truncated: false
      )
    )
    await settleTasks()

    XCTAssertTrue(model.isSessionUnavailable)
    XCTAssertTrue(model.groupEntries.isEmpty)
  }

  // MARK: - 4. J2 6-Node Mission Graph State Transitions Without New Chat Messages

  func testJ2SixNodeMissionGraphTransitionsWithoutNewChatMessages() async {
    let memberA = ObjectiveMember(id: "mem-a", role: "가", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let memberFail = ObjectiveMember(id: "mem-fail", role: "실패담당", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: "failed")

    func makeMissions(m2Done: Bool) -> [ObjectiveMission] {
      [
        ObjectiveMission(id: "M1", title: "M1", text: "완료 임무", done: true, prerequisites: [], member: "mem-a"),
        ObjectiveMission(id: "M2", title: "M2", text: "가 첫 준비", done: m2Done, prerequisites: ["M1"], member: "mem-a"),
        ObjectiveMission(id: "M3", title: "M3", text: "가 둘째 준비", done: false, prerequisites: ["M1"], member: "mem-a"),
        ObjectiveMission(id: "M4", title: "M4", text: "M2 의존", done: false, prerequisites: ["M2"], member: "mem-a"),
        ObjectiveMission(id: "M5", title: "M5", text: "미배치", done: false, prerequisites: [], member: nil, unplaced: true),
        ObjectiveMission(id: "M6", title: "M6", text: "실패 담당 준비", done: false, prerequisites: [], member: "mem-fail"),
      ]
    }

    let objInitial = makeObjective(id: "obj-j2", members: [memberA, memberFail], missions: makeMissions(m2Done: false))
    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(
        sessionId: "mem-a",
        status: "registered",
        turnState: "running",
        modelActivity: "working",
        chatActive: true,
        generation: "gen-a"
      ),
    ]

    let model = CommanderChatModel(objective: objInitial, session: session, persistence: CommanderChatMemoryStore())
    model.activate()
    await settleTasks()

    let statesBefore = Dictionary(uniqueKeysWithValues: model.missionNodes.map { ($0.id, $0.state) })
    XCTAssertEqual(statesBefore["M1"], .done)
    XCTAssertEqual(statesBefore["M2"], .running)
    XCTAssertEqual(statesBefore["M3"], .ready)
    XCTAssertEqual(statesBefore["M4"], .blocked)
    XCTAssertEqual(statesBefore["M5"], .unplaced)
    XCTAssertEqual(statesBefore["M6"], .error)

    // Without adding any chat message, mark M2 done while 가 remains running -> M3 becomes running, M4 becomes ready.
    let objUpdated = makeObjective(id: "obj-j2", members: [memberA, memberFail], missions: makeMissions(m2Done: true))
    model.updateObjective(objUpdated)

    let statesAfter = Dictionary(uniqueKeysWithValues: model.missionNodes.map { ($0.id, $0.state) })
    XCTAssertEqual(statesAfter["M1"], .done)
    XCTAssertEqual(statesAfter["M2"], .done)
    XCTAssertEqual(statesAfter["M3"], .running)
    XCTAssertEqual(statesAfter["M4"], .ready)
    XCTAssertEqual(statesAfter["M5"], .unplaced)
    XCTAssertEqual(statesAfter["M6"], .error)
    XCTAssertTrue(model.groupEntries.isEmpty)
  }

  // MARK: - 5. J3 Pre-Input, Recipient Change & Ledger Switch Settlement

  func testJ3PreInputRecipientChangeAndLedgerSwitchSettlement() async {
    let memberA = ObjectiveMember(id: "mem-a", role: "가", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let objG = makeObjective(id: "obj-g", members: [memberA])
    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-g", status: "registered", turnState: "ended", chatActive: true, generation: "gen-g"),
      CommanderChatAgentSessionInfo(sessionId: "mem-a", status: "registered", turnState: "ended", chatActive: true, generation: "gen-a"),
    ]
    session.holdSend = true

    let store = CommanderChatMemoryStore()
    let model = CommanderChatModel(objective: objG, session: session, persistence: store)
    model.activate()
    await settleTasks()

    // Send A to member 가, then pre-type B and switch recipient while in-flight.
    model.selectRecipient(.member(id: "mem-a", role: "가"))
    model.updateDraft("A")
    let sendTask = Task { await model.sendDraft() }
    await settleTasks()

    XCTAssertTrue(model.isSending)
    XCTAssertEqual(session.sendCalls.count, 1)
    XCTAssertEqual(session.sendCalls[0].route, .commanderMessage(objectiveId: "obj-g", memberId: "mem-a", text: "A", attachmentIds: []))

    model.updateDraft("B")
    model.selectRecipient(.commander)

    // Settle original send for 가 with commanderNotified == false (member received, commander notice failed).
    session.resolveNextSend(.success(CommanderChatSendResponse(
      targets: [CommanderChatTargetResult(targetId: "mem-a", outcome: .sent)],
      humanId: "human-a-1",
      commanderNotified: false
    )))
    await sendTask.value

    XCTAssertFalse(model.isSending)
    XCTAssertEqual(model.lastSendResult?.recipient, .member(id: "mem-a", role: "가"))
    XCTAssertEqual(model.lastSendResult?.humanId, "human-a-1")
    XCTAssertEqual(model.lastSendResult?.commanderNotified, false)
    XCTAssertEqual(model.draftText, "B")
    XCTAssertEqual(model.selectedRecipient, .commander)

    // Unedited send in .group while user moves to member ledger: .group draft clears, ledger draft untouched.
    model.updateDraft("C")
    let ledgerMoveSend = Task { await model.sendDraft() }
    await settleTasks()
    model.selectScope(.participant(objectiveId: "mem-a"))
    model.updateDraft("개별 원장 입력")

    session.resolveNextSend(.success(CommanderChatSendResponse(
      targets: [CommanderChatTargetResult(targetId: "obj-g", outcome: .sent)],
      humanId: "human-c-1",
      commanderNotified: nil
    )))
    await ledgerMoveSend.value

    XCTAssertEqual(model.draftText, "개별 원장 입력")
    // Recipient change inside participant ledger survives switching away and back.
    model.selectRecipient(.commander)
    model.selectScope(.group)
    XCTAssertEqual(model.draftText, "")
    XCTAssertEqual(model.selectedRecipient, .commander)
    model.selectScope(.participant(objectiveId: "mem-a"))
    XCTAssertEqual(model.selectedRecipient, .commander)
    model.selectScope(.group)
  }

  // MARK: - OpenUI reply and draft ports (web group RootConversation)

  func testOpenUIReplyGoesToSpeakerWithoutTouchingDraftAndOnlyInGroup() async {
    let memberA = ObjectiveMember(id: "mem-a", role: "가", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let objG = makeObjective(id: "obj-g", commodoreId: "cmd-1", members: [memberA])
    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-g", status: "registered", turnState: "ended", chatActive: true, generation: "gen-g"),
      CommanderChatAgentSessionInfo(sessionId: "mem-a", status: "registered", turnState: "ended", chatActive: true, generation: "gen-a"),
    ]
    session.holdSend = true
    let model = CommanderChatModel(objective: objG, session: session, persistence: CommanderChatMemoryStore())
    model.activate()
    await settleTasks()

    XCTAssertFalse(model.canSendOpenUIReply(to: .member))
    XCTAssertFalse(model.canSendOpenUIReply(to: .human))
    model.updateDraft("작성 중")
    let reply = Task { await model.sendOpenUIReply("승인", speakerKind: .commander) }
    await settleTasks()
    XCTAssertEqual(session.sendCalls.map(\.route), [.commanderMessage(objectiveId: "obj-g", memberId: nil, text: "승인", attachmentIds: [])])
    // The send in flight blocks a second reply and the composer, like the composer's own send.
    XCTAssertFalse(model.canSendOpenUIReply(to: .commander))
    let blocked = await model.sendOpenUIReply("다시", speakerKind: .commander)
    XCTAssertFalse(blocked)
    session.resolveNextSend(.success(CommanderChatSendResponse(
      targets: [CommanderChatTargetResult(targetId: "obj-g", outcome: .sent)], humanId: "h-1", commanderNotified: nil
    )))
    let sent = await reply.value
    XCTAssertTrue(sent)
    XCTAssertEqual(model.draftText, "작성 중")
    XCTAssertEqual(session.sendCalls.count, 1)

    // A commodore's words are answered to the owner.
    let toOwner = Task { await model.sendOpenUIReply("네", speakerKind: .commodore) }
    await settleTasks()
    XCTAssertEqual(session.sendCalls.last?.route, .commodoreMessage(commodoreId: "cmd-1", objectiveId: "obj-g", text: "네", attachmentIds: []))
    session.resolveNextSend(.success(CommanderChatSendResponse(
      targets: [CommanderChatTargetResult(targetId: "cmd-1", outcome: .sent)], humanId: "h-2", commanderNotified: nil
    )))
    _ = await toOwner.value
    XCTAssertEqual(model.draftText, "작성 중")

    // Draft replaces the composer text and does not send.
    model.fillOpenUIDraft("이 초안으로")
    XCTAssertEqual(model.draftText, "이 초안으로")
    XCTAssertEqual(session.sendCalls.count, 2)

    // A participant ledger has no OpenUI send or draft.
    model.selectScope(.participant(objectiveId: "mem-a"))
    XCTAssertFalse(model.canSendOpenUIReply(to: .commander))
    XCTAssertFalse(model.canFillOpenUIDraft)
    model.selectScope(.group)
  }

  // MARK: - 6. J3 Broadcast Partial Success, Total Failure & Explicit Commodore Route

  func testJ3BroadcastPartialSuccessTotalFailureAndExplicitCommodoreRoute() async {
    let memberA = ObjectiveMember(id: "mem-a", role: "가", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let memberB = ObjectiveMember(id: "mem-b", role: "나", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let objG = makeObjective(id: "obj-g", commodoreId: "cmd-1", members: [memberA, memberB])
    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-g", status: "registered", turnState: "ended", chatActive: true, generation: "gen-g"),
      CommanderChatAgentSessionInfo(sessionId: "mem-a", status: "registered", turnState: "ended", chatActive: true, generation: "gen-a"),
      CommanderChatAgentSessionInfo(sessionId: "mem-b", status: "dormant", turnState: "ended", chatActive: nil, generation: nil),
    ]

    let model = CommanderChatModel(objective: objG, session: session, persistence: CommanderChatMemoryStore())
    model.activate()
    await settleTasks()

    // Broadcast partial success: commander sent, 가 failed, 나 skipped. No auto-resend; draft clears.
    session.nextSendResult = .success(CommanderChatSendResponse(targets: [
      CommanderChatTargetResult(targetId: "obj-g", outcome: .sent),
      CommanderChatTargetResult(targetId: "mem-a", outcome: .failed, reason: "session_busy"),
      CommanderChatTargetResult(targetId: "mem-b", outcome: .skipped, reason: "dormant"),
    ]))
    model.selectRecipient(.all)
    model.updateDraft("전체 공지")
    await model.sendDraft()

    XCTAssertEqual(session.sendCalls.count, 1)
    XCTAssertEqual(session.sendCalls[0].route, .conversationBroadcast(objectiveId: "obj-g", text: "전체 공지"))
    XCTAssertEqual(model.lastSendResult?.targets.map(\.outcome), [.sent, .failed, .skipped])
    XCTAssertEqual(model.draftText, "")

    // Total failure preserves draft.
    session.nextSendResult = .success(CommanderChatSendResponse(targets: [
      CommanderChatTargetResult(targetId: "obj-g", outcome: .failed, reason: "offline"),
    ]))
    model.updateDraft("실패 보존 초안")
    await model.sendDraft()
    XCTAssertEqual(model.lastSendResult?.allFailed, true)
    XCTAssertEqual(model.draftText, "실패 보존 초안")

    // Explicit owning Commodore uses /commodore/message; foreign Commodore makes 0 requests.
    session.nextSendResult = .success(CommanderChatSendResponse(targets: [
      CommanderChatTargetResult(targetId: "commodore:cmd-1", outcome: .sent),
    ]))
    model.selectRecipient(.commodore(id: "cmd-other", name: "Other"))
    await model.sendDraft()
    XCTAssertEqual(session.sendCalls.count, 2)

    model.selectRecipient(.commodore(id: "cmd-1", name: "Commodore"))
    await model.sendDraft()
    XCTAssertEqual(session.sendCalls.count, 3)
    XCTAssertEqual(
      session.sendCalls[2].route,
      .commodoreMessage(commodoreId: "cmd-1", objectiveId: "obj-g", text: "실패 보존 초안", attachmentIds: [])
    )
  }

  // MARK: - 7. J3 Forbidden Requests = 0 & Rapid Stop Suppression

  func testJ3ForbiddenRequestsZeroAndRapidStopSuppression() async {
    let memberA = ObjectiveMember(id: "mem-a", role: "가", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let memberB = ObjectiveMember(id: "mem-b", role: "나", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let memberUnverified = ObjectiveMember(id: "mem-u", role: "미확인", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let objG = makeObjective(id: "obj-g", members: [memberA, memberB, memberUnverified])

    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-g", status: "registered", turnState: "ended", chatActive: true, generation: "gen-g"),
      CommanderChatAgentSessionInfo(sessionId: "mem-a", status: "registered", turnState: "ended", chatActive: true, generation: "gen-a"),
      CommanderChatAgentSessionInfo(sessionId: "mem-b", status: "dormant", turnState: "ended", chatActive: nil, generation: nil),
    ]

    let model = CommanderChatModel(objective: objG, session: session, persistence: CommanderChatMemoryStore())

    // 1) Background (not activated) -> 0 requests
    model.updateDraft("배경 차단")
    await model.sendDraft()
    await model.stopAll()
    XCTAssertEqual(session.sendCalls.count, 0)

    model.activate()
    await settleTasks()

    // 2) Broadcast with attachments -> 0 requests
    model.selectRecipient(.all)
    await model.sendDraft(attachmentIds: ["att-1"])
    XCTAssertEqual(session.sendCalls.count, 0)

    // 3) Dormant member, unverified member, unknown member -> 0 requests
    model.selectRecipient(.member(id: "mem-b", role: "나"))
    await model.sendDraft()
    model.selectRecipient(.member(id: "mem-u", role: "미확인"))
    await model.sendDraft()
    model.selectRecipient(.member(id: "stranger", role: "외부"))
    await model.sendDraft()
    XCTAssertEqual(session.sendCalls.count, 0)

    // 4) Awaiting approval (live person hold) -> 0 requests
    let heldObj = makeObjective(
      id: "obj-g",
      criteriaProposals: [ObjectiveCriterionProposal(id: "p1", kind: "add", target: nil, text: "기준", reason: nil)],
      personHolds: [ObjectivePersonHold(target: "criteria", requestId: nil, reason: "승인 대기", at: 2_000, settled: nil)],
      members: [memberA]
    )
    model.updateObjective(heldObj)
    model.selectRecipient(.commander)
    await model.sendDraft()
    XCTAssertEqual(session.sendCalls.count, 0)

    // 5) Pre-session -> 0 requests
    let freshObj = makeObjective(id: "obj-fresh", hasSession: false, commanderStarted: false)
    model.updateObjective(freshObj)
    model.updateDraft("세션 전 차단")
    await model.sendDraft()
    await model.stopAll()
    XCTAssertEqual(session.sendCalls.count, 0)

    // 6) Read-only access -> 0 getSessions and 0 send/stop requests
    let readOnlySession = FakeCommanderChatSession(accessGrade: .monitoring)
    readOnlySession.sessions = session.sessions
    let roModel = CommanderChatModel(objective: objG, session: readOnlySession, persistence: CommanderChatMemoryStore())
    roModel.activate()
    await settleTasks()
    roModel.updateDraft("읽기 전용 차단")
    await roModel.sendDraft()
    await roModel.stopAll()
    XCTAssertEqual(readOnlySession.getSessionsCalls, 0)
    XCTAssertEqual(readOnlySession.sendCalls.count, 0)
    XCTAssertTrue(roModel.isSessionUnavailable)
    XCTAssertTrue(roModel.groupEntries.isEmpty)

    // 7) Session list failure / unverified -> 0 requests even for .commander
    let offlineSession = FakeCommanderChatSession()
    offlineSession.sessionsError = NSError(domain: "offline", code: -1009)
    let offlineModel = CommanderChatModel(objective: objG, session: offlineSession, persistence: CommanderChatMemoryStore())
    offlineModel.activate()
    await settleTasks()
    offlineModel.selectRecipient(.commander)
    offlineModel.updateDraft("오프라인 차단")
    await offlineModel.sendDraft()
    XCTAssertEqual(offlineSession.sendCalls.count, 0)

    // 8) Rapid stopAll double-tap -> only 1 stop request while in-flight
    model.updateObjective(objG)
    await settleTasks()
    session.holdSend = true
    let stop1 = Task { await model.stopAll() }
    let stop2 = Task { await model.stopAll() }
    await settleTasks()
    XCTAssertEqual(session.sendCalls.count, 1)
    XCTAssertEqual(session.sendCalls[0].route, .stopAll(objectiveId: "obj-g"))
    session.resolveNextSend(.success(CommanderChatSendResponse(targets: [
      CommanderChatTargetResult(targetId: "obj-g", outcome: .stopped),
      CommanderChatTargetResult(targetId: "mem-b", outcome: .skipped, reason: "dormant"),
    ])))
    await stop1.value
    await stop2.value
    XCTAssertFalse(model.isStopping)
    XCTAssertEqual(model.lastStopResult?.targets.map(\.outcome), [.stopped, .skipped])
  }

  // MARK: - 8. J3 Stale isSending Reset & Delayed Settlement Dropped on Lifecycle Transitions

  func testJ3StaleIsSendingResetAndDelayedSettlementDropped() async {
    let objG = makeObjective(
      id: "obj-g",
      actions: [
        CommanderChatBoardActionRecord(
          id: "act-stale",
          at: 1_000,
          by: .commodore(commodoreId: "cmd-1", why: "보드 행"),
          kind: "steer",
          text: "보드 행"
        ),
      ]
    )
    let objH = makeObjective(
      id: "obj-h",
      actions: [
        CommanderChatBoardActionRecord(
          id: "act-h",
          at: 1_200,
          by: .commodore(commodoreId: "cmd-1", why: "H 보드 행"),
          kind: "steer",
          text: "H 보드 행"
        ),
      ]
    )
    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-g", status: "registered", turnState: "ended", chatActive: true, generation: "gen-g"),
    ]
    session.holdSend = true

    let model = CommanderChatModel(objective: objG, session: session, persistence: CommanderChatMemoryStore())
    model.activate()
    await settleTasks()

    // Foreground exit (deactivate) resets isSending immediately and drops delayed settlement.
    model.updateDraft("전경 이탈 중 전송")
    let task1 = Task { await model.sendDraft() }
    await settleTasks()
    XCTAssertTrue(model.isSending)

    model.deactivate()
    XCTAssertFalse(model.isSending)
    session.resolveNextSend(.success(CommanderChatSendResponse(
      targets: [CommanderChatTargetResult(targetId: "obj-g", outcome: .sent)],
      humanId: "stale-1"
    )))
    await task1.value
    XCTAssertNil(model.lastSendResult)
    XCTAssertEqual(model.draftText, "전경 이탈 중 전송")

    // Objective switch & session invalidation reset isSending and drop delayed settlement.
    model.activate()
    await settleTasks()
    let task2 = Task { await model.sendDraft() }
    await settleTasks()
    XCTAssertTrue(model.isSending)

    model.updateObjective(objH)
    XCTAssertFalse(model.isSending)
    session.resolveNextSend(.success(CommanderChatSendResponse(
      targets: [CommanderChatTargetResult(targetId: "obj-g", outcome: .sent)],
      humanId: "stale-2"
    )))
    await task2.value
    XCTAssertNil(model.lastSendResult)

    session.invalidate()
    XCTAssertTrue(model.isSessionUnavailable)
    XCTAssertFalse(model.isSending)
    XCTAssertTrue(model.groupEntries.isEmpty)
    XCTAssertTrue(model.ledgerEntries.isEmpty)
  }

  // MARK: - 9. Real Wire .rawText Decoding & Fractional seq .5 snapshot-end

  func testRawTextSocketDecodingAndFractionalSnapshotEnd() async throws {
    let objG = makeObjective(id: "obj-g")
    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-g", status: "registered", turnState: "ended", chatActive: true, generation: "gen-raw"),
    ]

    let model = CommanderChatModel(objective: objG, session: session, persistence: CommanderChatMemoryStore())
    model.activate()
    await settleTasks()

    await session.emit(.opened, to: "obj-g")
    await session.emit(.rawText(Data(#"{"seq":7,"at":2000,"event":{"kind":"replay-start"}}"#.utf8)), to: "obj-g")
    await session.emit(.rawText(Data(#"{"seq":7,"at":2000,"event":{"kind":"text","text":"원본 와이어 본문"}}"#.utf8)), to: "obj-g")
    await session.emit(.rawText(Data(#"{"seq":8,"at":2100,"event":{"kind":"turn-end","ok":false,"stopped":false,"failure":{"error":"rate_limit","api_error":"usage_limit_reached","error_details":"429"}}}"#.utf8)), to: "obj-g")

    XCTAssertTrue(model.isLoading)
    XCTAssertTrue(model.groupEntries.isEmpty)

    await session.emit(.rawText(Data(#"{"seq":8.5,"event":{"kind":"snapshot-end","turns":1}}"#.utf8)), to: "obj-g")

    XCTAssertFalse(model.isLoading)
    XCTAssertTrue(model.isTruncated)
    XCTAssertTrue(model.groupEntries.contains(where: { $0.id == "message:obj-g:7" }))
    XCTAssertTrue(model.groupEntries.contains(where: {
      if case .sessionError = $0.kind { return true }
      return false
    }))
  }

  // MARK: - 10. Per-Task Token Isolation, Duplicate Session IDs & Overlapping getSessions

  func testTaskTokenIsolationAcrossReactivationAndOverlappingSessions() async throws {
    let memberA = ObjectiveMember(id: "mem-a", role: "가", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let objG = makeObjective(id: "obj-g", members: [memberA])
    let session = FakeCommanderChatSession()
    // Includes duplicate sessionId and an unrelated sessionId to verify safe filtering without crashing.
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "other-obj", status: "registered", turnState: "ended", chatActive: true, generation: "gen-x"),
      CommanderChatAgentSessionInfo(sessionId: "mem-a", status: "registered", turnState: "ended", chatActive: true, generation: nil),
      CommanderChatAgentSessionInfo(sessionId: "mem-a", status: "registered", turnState: "ended", chatActive: true, generation: nil),
    ]
    session.holdHistoryFor.insert("mem-a")

    let model = CommanderChatModel(objective: objG, session: session, persistence: CommanderChatMemoryStore())
    model.activate()
    try await waitForRegistration { session.streamHistory["mem-a"]?.count == 1 }
    XCTAssertEqual(session.receiveChatCalls, ["mem-a"])
    let oldSocketEmit = session.streamHistory["mem-a"]?.first

    // Active -> Dormant (triggers held history) -> Active (same nil generation!).
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "mem-a", status: "dormant", turnState: "ended", chatActive: nil, generation: nil),
    ]
    await model.refreshSessions()
    try await waitForRegistration { session.historyContinuations["mem-a"] != nil }
    XCTAssertEqual(session.historyCalls, ["mem-a"])

    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "mem-a", status: "registered", turnState: "ended", chatActive: true, generation: nil),
    ]
    await model.refreshSessions()
    try await waitForRegistration { session.streamHistory["mem-a"]?.count == 2 }
    XCTAssertEqual(session.receiveChatCalls, ["mem-a", "mem-a"])

    // Open new socket and commit its snapshot.
    await session.emit(.opened, to: "mem-a")
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 1, at: 5_000, event: .text(text: "새 활성 소켓"))), to: "mem-a")
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 1.5, at: 5_001, event: .snapshotEnd(turns: 1))), to: "mem-a")

    // Delayed frame from OLD socket (same nil generation) and delayed dormant history MUST be ignored.
    await oldSocketEmit?(.event(CommanderChatJournalEnvelope(seq: 99, at: 1_000, event: .text(text: "옛 소켓 지연 프레임"))))
    session.resolveHeldHistory(
      for: "mem-a",
      response: CommanderChatHistoryResponse(
        entries: [CommanderChatJournalEnvelope(seq: 88, at: 900, event: .text(text: "옛 휴면 지연 이력"))],
        truncated: false
      )
    )
    await settleTasks()

    XCTAssertTrue(model.groupEntries.contains(where: { $0.id == "message:mem-a:1" }))
    XCTAssertFalse(model.groupEntries.contains(where: { $0.id == "message:mem-a:99" }))
    XCTAssertFalse(model.groupEntries.contains(where: { $0.id == "message:mem-a:88" }))

    // Overlapping getSessions: older request failing after newer request succeeds must not flip sessionsLoaded or state.
    session.holdGetSessions = true
    let req1 = Task { await model.refreshSessions() }
    try await waitForRegistration { session.getSessionsContinuations.count == 1 }
    let req2 = Task { await model.refreshSessions() }
    try await waitForRegistration { session.getSessionsContinuations.count == 2 }
    session.resolveGetSessions(at: 1, .success([
      CommanderChatAgentSessionInfo(sessionId: "obj-g", status: "registered", turnState: "ended", chatActive: true, generation: "g-live"),
      CommanderChatAgentSessionInfo(sessionId: "mem-a", status: "registered", turnState: "ended", chatActive: true, generation: nil),
    ]))
    await req2.value
    session.resolveGetSessions(at: 0, .failure(NSError(domain: "stale", code: -1)))
    await req1.value

    model.selectRecipient(.commander)
    model.updateDraft("중첩 응답 후 정상 전송")
    await model.sendDraft()
    XCTAssertEqual(session.sendCalls.count, 1)
  }

  // MARK: - 11. Inactive vs Dormant vs Removed Send Availability & Guards

  func testSendAvailabilitySeparatesInactiveDormantRemovedAndGuards() async {
    let memberActive = ObjectiveMember(id: "mem-a", role: "가", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let memberDormant = ObjectiveMember(id: "mem-b", role: "나", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let memberInactive = ObjectiveMember(id: "mem-u", role: "비활성", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let objG = makeObjective(id: "obj-g", members: [memberActive, memberDormant, memberInactive])

    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-g", status: "registered", turnState: "ended", chatActive: true, generation: "gen-g"),
      CommanderChatAgentSessionInfo(sessionId: "mem-a", status: "registered", turnState: "ended", chatActive: true, generation: "gen-a"),
      CommanderChatAgentSessionInfo(sessionId: "mem-b", status: "dormant", turnState: "ended", chatActive: nil, generation: nil),
    ]

    let model = CommanderChatModel(objective: objG, session: session, persistence: CommanderChatMemoryStore())
    XCTAssertEqual(model.currentSendAvailability, .unavailable(.background))

    model.activate()
    await settleTasks()

    let pDormant = model.participants.first(where: { $0.id == "mem-b" })
    let pInactive = model.participants.first(where: { $0.id == "mem-u" })
    XCTAssertEqual(pDormant?.isDormant, true)
    XCTAssertEqual(pDormant?.isInactive, false)
    XCTAssertEqual(pInactive?.isDormant, false)
    XCTAssertEqual(pInactive?.isInactive, true)

    XCTAssertEqual(model.sendAvailability(for: .member(id: "mem-a", role: "가")), .available)
    XCTAssertEqual(model.sendAvailability(for: .member(id: "mem-b", role: "나")), .unavailable(.targetDormant))
    XCTAssertEqual(model.sendAvailability(for: .member(id: "mem-u", role: "비활성")), .unavailable(.targetInactive))
    XCTAssertEqual(model.sendAvailability(for: .all, hasAttachments: true), .unavailable(.broadcastAttachmentsNotAllowed))
    XCTAssertEqual(model.sendAvailability(for: .commodore(id: "cmd-other", name: "Other")), .unavailable(.wrongCommodoreOwner))

    // Explicitly selected member inactive / removed: never silently substitutes another target, preserves draft, reports blockReason.
    model.selectRecipient(.member(id: "mem-u", role: "비활성"))
    model.updateDraft("보존할 초안")
    await model.sendDraft()
    XCTAssertEqual(session.sendCalls.count, 0)
    XCTAssertEqual(model.selectedRecipient, .member(id: "mem-u", role: "비활성"))
    XCTAssertEqual(model.draftText, "보존할 초안")
    XCTAssertEqual(model.lastSendResult?.blockReason, .targetInactive)

    model.selectRecipient(.member(id: "mem-a", role: "가"))
    let objWithoutA = makeObjective(id: "obj-g", members: [memberDormant, memberInactive])
    model.updateObjective(objWithoutA)
    XCTAssertEqual(model.selectedRecipient, .member(id: "mem-a", role: "가"))
    XCTAssertEqual(model.currentSendAvailability, .unavailable(.targetRemoved))
    await model.sendDraft()
    XCTAssertEqual(session.sendCalls.count, 0)
    XCTAssertEqual(model.draftText, "보존할 초안")
    XCTAssertEqual(model.lastSendResult?.blockReason, .targetRemoved)

    // Objective done & read-only guards reflected in sendAvailability.
    let objDone = makeObjective(id: "obj-g", done: ObjectiveCompletion(at: 9_000), members: [memberDormant])
    model.updateObjective(objDone)
    XCTAssertEqual(model.sendAvailability(for: .commander), .unavailable(.objectiveDone))

    let roSession = FakeCommanderChatSession(accessGrade: .monitoring)
    let roModel = CommanderChatModel(objective: objG, session: roSession, persistence: CommanderChatMemoryStore())
    roModel.activate()
    XCTAssertEqual(roModel.sendAvailability(for: .commander), .unavailable(.readOnly))
  }

  // MARK: - 12. Empty Plugin Notice Omitted While Valid Notice & Attachments Preserved

  func testEmptyPluginNoticeOmittedWhileValidNoticeAndAttachmentsPreserved() {
    var journal = CommanderChatParticipantJournal.empty
    // Blank / whitespace plugin notice must be omitted (no empty icon-only row).
    journal = CommanderChatReducer.reduce(
      journal: journal,
      row: CommanderChatJournalEnvelope(
        seq: 1,
        at: 1_000,
        event: .dispatch(
          text: "   \n  ",
          queueId: nil,
          format: nil,
          attachments: [],
          at: 1_000,
          by: .plugin(pluginId: "objectives", humanInput: nil)
        )
      ),
      objectiveId: "obj-1"
    )
    // Valid plugin notice must be kept.
    journal = CommanderChatReducer.reduce(
      journal: journal,
      row: CommanderChatJournalEnvelope(
        seq: 2,
        at: 1_100,
        event: .dispatch(
          text: "유효한 안내 본문",
          queueId: nil,
          format: nil,
          attachments: [],
          at: 1_100,
          by: .plugin(pluginId: "objectives", humanInput: nil)
        )
      ),
      objectiveId: "obj-1"
    )
    // Attachment-only human message (empty text + image attachment) must be preserved.
    journal = CommanderChatReducer.reduce(
      journal: journal,
      row: CommanderChatJournalEnvelope(
        seq: 3,
        at: 1_200,
        event: .dispatch(
          text: "",
          queueId: nil,
          format: nil,
          attachments: [.image(id: "att-1")],
          at: 1_200,
          by: nil
        )
      ),
      objectiveId: "obj-1"
    )
    // Blank assistant text without active draft must be omitted.
    journal = CommanderChatReducer.reduce(
      journal: journal,
      row: CommanderChatJournalEnvelope(seq: 4, at: 1_300, event: .text(text: "   ")),
      objectiveId: "obj-1"
    )

    XCTAssertEqual(journal.entries.count, 2)
    XCTAssertEqual(journal.entries.map(\.id), ["plugin-notice:obj-1:2", "message:obj-1:3"])
  }

  // MARK: - 13. Broadcast & Commander Copy Preserved Per Participant Ledger

  func testBroadcastAndCommanderCopyPreservedPerParticipantLedger() async throws {
    let memberReview = ObjectiveMember(id: "mem-review", role: "검토", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let memberA = ObjectiveMember(id: "mem-a", role: "가", brief: nil, sessionName: nil, model: nil, effort: nil, outcome: nil)
    let objG = makeObjective(id: "obj-g", members: [memberA, memberReview])

    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-g", status: "registered", turnState: "ended", chatActive: true, generation: "g1"),
      CommanderChatAgentSessionInfo(sessionId: "mem-a", status: "registered", turnState: "ended", chatActive: true, generation: "a1"),
      CommanderChatAgentSessionInfo(sessionId: "mem-review", status: "registered", turnState: "ended", chatActive: true, generation: "r1"),
    ]

    let model = CommanderChatModel(objective: objG, session: session, persistence: CommanderChatMemoryStore())
    model.activate()
    try await waitForRegistration { ["obj-g", "mem-a", "mem-review"].allSatisfy { session.streamHistory[$0] != nil } }

    let broadcastId = "22222222-2222-2222-2222-222222222222"
    let directId = "33333333-3333-3333-3333-333333333333"

    // Commander receives broadcast B802F + commander copy of direct message to member A.
    await session.emit(.opened, to: "obj-g")
    await session.emit(.event(CommanderChatJournalEnvelope(
      seq: 1, at: 1_000,
      event: .dispatch(
        text: "B802F", queueId: nil, format: nil, attachments: [], at: 1_000,
        by: .plugin(pluginId: "objectives", humanInput: CommanderChatHumanInput(id: broadcastId, copy: false))
      )
    )), to: "obj-g")
    await session.emit(.event(CommanderChatJournalEnvelope(
      seq: 2, at: 2_000,
      event: .dispatch(
        text: "가에게 직송 사본", queueId: nil, format: nil, attachments: [], at: 2_000,
        by: .plugin(pluginId: "objectives", humanInput: CommanderChatHumanInput(id: directId, targetObjectiveId: "mem-a", copy: true))
      )
    )), to: "obj-g")
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 2.5, at: 2_001, event: .snapshotEnd(turns: 2))), to: "obj-g")

    // Member A receives direct original.
    await session.emit(.opened, to: "mem-a")
    await session.emit(.event(CommanderChatJournalEnvelope(
      seq: 1, at: 2_005,
      event: .dispatch(
        text: "가에게 직송 원문", queueId: nil, format: nil, attachments: [], at: 2_005,
        by: .plugin(pluginId: "objectives", humanInput: CommanderChatHumanInput(id: directId, targetObjectiveId: "mem-a", copy: false))
      )
    )), to: "mem-a")
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 1.5, at: 2_006, event: .snapshotEnd(turns: 1))), to: "mem-a")

    // Review member receives broadcast B802F and replies right after.
    await session.emit(.opened, to: "mem-review")
    await session.emit(.event(CommanderChatJournalEnvelope(
      seq: 1, at: 1_010,
      event: .dispatch(
        text: "B802F", queueId: nil, format: nil, attachments: [], at: 1_010,
        by: .plugin(pluginId: "objectives", humanInput: CommanderChatHumanInput(id: broadcastId, copy: false))
      )
    )), to: "mem-review")
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 2, at: 1_100, event: .text(text: "검토 답장"))), to: "mem-review")
    await session.emit(.event(CommanderChatJournalEnvelope(seq: 2.5, at: 1_101, event: .snapshotEnd(turns: 1))), to: "mem-review")

    // 1) Group timeline deduplicates broadcast B802F to 1 entry and direct message to 1 original entry.
    XCTAssertEqual(model.groupEntries.filter { $0.id == "human:\(broadcastId)" }.count, 1)
    let groupDirect = try XCTUnwrap(model.groupEntries.first(where: { $0.id == "human:\(directId)" }))
    if case let .message(msg) = groupDirect.kind {
      XCTAssertFalse(msg.isCopied)
      XCTAssertEqual(msg.text, "가에게 직송 원문")
    } else {
      XCTFail("Expected message")
    }

    // 2) Review member ledger preserves B802F right before its reply and never shows A's direct message.
    model.selectScope(.participant(objectiveId: "mem-review"))
    XCTAssertEqual(model.ledgerEntries.map(\.id), ["human:\(broadcastId)", "message:mem-review:2"])

    // 3) Commander ledger preserves B802F and keeps direct notification marked as `isCopied == true` (not direct).
    model.selectScope(.participant(objectiveId: "obj-g"))
    XCTAssertTrue(model.ledgerEntries.contains(where: { $0.id == "human:\(broadcastId)" }))
    let cmdCopy = try XCTUnwrap(model.ledgerEntries.first(where: { $0.id == "human:\(directId)" }))
    if case let .message(msg) = cmdCopy.kind {
      XCTAssertTrue(msg.isCopied)
      XCTAssertEqual(msg.recipient?.objectiveId, "mem-a")
    } else {
      XCTFail("Expected message")
    }

    // 4) Member A ledger preserves its direct original (`isCopied == false`).
    model.selectScope(.participant(objectiveId: "mem-a"))
    let aOrig = try XCTUnwrap(model.ledgerEntries.first(where: { $0.id == "human:\(directId)" }))
    if case let .message(msg) = aOrig.kind {
      XCTAssertFalse(msg.isCopied)
      XCTAssertEqual(msg.text, "가에게 직송 원문")
    } else {
      XCTFail("Expected message")
    }
  }

  // MARK: - 14. Structured Objectives Plugin System Notice Classification

  func testObjectiveDecisionAndConsultationLabelsPreserveJournalAndAuthoredText() throws {
    let ko = CommanderChatStrings(isKorean: true), en = CommanderChatStrings(isKorean: false)
    let decision = "Read updated decisions in objective_read."
    let prefix = "Consultation \(UUID().uuidString.lowercased()): "
    let cases = [
      (decision, "목표의 결정 사항이 변경됐습니다.", "The objective’s decisions have been updated."),
      (prefix + "No additional advice.", "자문에 대한 추가 의견은 없습니다.", "No additional advice on this consultation."),
      (prefix + "No additional advice. " + decision, "추가 의견은 없습니다. 목표의 결정 사항이 변경됐습니다.", "No additional advice. The objective’s decisions have been updated."),
      (prefix + "Read the reply, sources, and any updated decisions in objective_read.", "자문 답변과 출처, 결정 변경 여부를 확인해 주세요.", "Check the consultation reply, its sources, and any decision updates.")
    ]
    func row(_ text: String, by: CommanderChatOrigin?) throws -> CommanderChatTimelineEntry {
      let event = CommanderChatJournalEnvelope(seq: 1, at: 100, event: .dispatch(
        text: text, queueId: nil, format: "markdown", attachments: [], at: 100, by: by
      ))
      return try XCTUnwrap(CommanderChatReducer.reduce(journal: .empty, row: event, objectiveId: "root").entries.first)
    }
    let host = CommanderChatOrigin.plugin(pluginId: "objectives", humanInput: nil)
    let authored = CommanderChatOrigin.plugin(pluginId: "objectives", humanInput: .init(id: "human", copy: true))
    for (raw, korean, english) in cases {
      guard case let .pluginNotice(notice) = try row(raw, by: host).kind else { return XCTFail("Expected a notice") }
      XCTAssertEqual(ko.pluginNotice(notice), korean)
      XCTAssertEqual(en.pluginNotice(notice), english)
      XCTAssertEqual(notice.text, raw)
      for origin in [nil, authored] {
        guard case let .message(message) = try row(raw, by: origin).kind else { return XCTFail("Expected authored text") }
        XCTAssertEqual(message.text, raw)
      }
      guard case let .pluginNotice(other) = try row(raw, by: .plugin(pluginId: "other", humanInput: nil)).kind else { return XCTFail("Expected another plugin") }
      XCTAssertEqual(ko.pluginNotice(other), raw)
      XCTAssertEqual(en.pluginNotice(other), raw)
    }
    for raw in ["Consultation unknown: No additional advice.", prefix + "Future response.", decision + "\n<error-data>raw_code</error-data>", "> " + decision] {
      guard case let .pluginNotice(item) = try row(raw, by: host).kind else { return XCTFail("Expected original notice") }
      XCTAssertEqual(ko.pluginNotice(item), raw)
      XCTAssertEqual(en.pluginNotice(item), raw)
    }
  }

  func testObjectivesPluginSystemNoticesStructuredWithoutTouchingHumanInput() throws {
    var journal = CommanderChatParticipantJournal.empty
    let failureNoticeEn = """
    The last turn of member "Reviewer" (mem-123) in objective obj-999 ended in failure. Consecutive failures: 2.
    Reason: usage_limit_reached
    <error-data>
    --- error ---
    rate_limit
    </error-data>
    """
    let unreportedNoticeKo = """
    목표 obj-999 구성원 「기록 담당」(mem-456)의 직전 턴은 실패 없이 닫혔지만, 그 턴에서 전달된 메시지가 없습니다.
    사유: quota_exhausted
    <reason-data>raw</reason-data>
    """

    journal = CommanderChatReducer.reduce(
      journal: journal,
      row: CommanderChatJournalEnvelope(
        seq: 1, at: 1_000,
        event: .dispatch(
          text: failureNoticeEn, queueId: nil, format: nil, attachments: [], at: 1_000,
          by: .plugin(pluginId: "objectives", humanInput: nil)
        )
      ),
      objectiveId: "obj-999"
    )
    journal = CommanderChatReducer.reduce(
      journal: journal,
      row: CommanderChatJournalEnvelope(
        seq: 2, at: 1_100,
        event: .dispatch(
          text: unreportedNoticeKo, queueId: nil, format: nil, attachments: [], at: 1_100,
          by: .plugin(pluginId: "objectives", humanInput: nil)
        )
      ),
      objectiveId: "obj-999"
    )
    // Direct human message containing similar wording must remain untouched as `.message`.
    journal = CommanderChatReducer.reduce(
      journal: journal,
      row: CommanderChatJournalEnvelope(
        seq: 3, at: 1_200,
        event: .dispatch(
          text: failureNoticeEn, queueId: nil, format: nil, attachments: [], at: 1_200,
          by: nil
        )
      ),
      objectiveId: "obj-999"
    )

    let first = try XCTUnwrap(journal.entries.first(where: { $0.id == "plugin-notice:obj-999:1" }))
    if case let .pluginNotice(item) = first.kind {
      XCTAssertEqual(item.noticeKind, .memberTurnFailed(memberRole: "Reviewer", consecutiveFailures: 2))
    } else {
      XCTFail("Expected pluginNotice")
    }

    let second = try XCTUnwrap(journal.entries.first(where: { $0.id == "plugin-notice:obj-999:2" }))
    if case let .pluginNotice(item) = second.kind {
      XCTAssertEqual(item.noticeKind, .memberTurnUnreported(memberRole: "기록 담당"))
    } else {
      XCTFail("Expected pluginNotice")
    }

    let third = try XCTUnwrap(journal.entries.first(where: { $0.id == "message:obj-999:3" }))
    if case let .message(msg) = third.kind {
      XCTAssertEqual(msg.speaker.kind, .human)
      XCTAssertEqual(msg.text, failureNoticeEn)
    } else {
      XCTFail("Expected untouched human message")
    }
  }

  /// F11: `sendDraft(attachmentIds:)` returns `true` only when the just-sent request has
  /// `hasAnySuccess`, returning `false` on skipped/failed/broadcast-blocked sends so
  /// attachments are never dropped; `clearSentItems(ids:)` removes only the sent IDs.
  func testSendDraftReturnsSuccessOnlyForJustSentRequestAndPreservesUnrelatedAttachments() async {
    let obj = makeObjective(id: "obj-att")
    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-att", status: "registered", turnState: "ended", chatActive: true, generation: "gen-1"),
    ]
    let model = CommanderChatModel(objective: obj, session: session, persistence: CommanderChatMemoryStore())
    model.activate()
    await settleTasks()

    // 1. All-skipped response (hasAnySuccess == false) must return false and keep draft.
    session.nextSendResult = .success(CommanderChatSendResponse(
      targets: [CommanderChatTargetResult(targetId: "obj-att", outcome: .skipped, reason: "dormant")],
      humanId: nil
    ))
    model.updateDraft("keep on skip")
    let skippedOk = await model.sendDraft(attachmentIds: ["att-1"])
    XCTAssertFalse(skippedOk)
    XCTAssertEqual(model.draftText, "keep on skip")

    // 2. Successful response (hasAnySuccess == true) returns true and clears draft.
    session.nextSendResult = .success(CommanderChatSendResponse(
      targets: [CommanderChatTargetResult(targetId: "obj-att", outcome: .sent)],
      humanId: "h-1"
    ))
    let sentOk = await model.sendDraft(attachmentIds: ["att-1"])
    XCTAssertTrue(sentOk)
    XCTAssertEqual(model.draftText, "")

    // 3. After a past success, a blocked broadcast with attachments must still return false.
    model.selectRecipient(.all)
    model.updateDraft("blocked broadcast")
    let blockedOk = await model.sendDraft(attachmentIds: ["att-2"])
    XCTAssertFalse(blockedOk)
    XCTAssertEqual(model.lastSendResult?.blockReason, .broadcastAttachmentsNotAllowed)

    // 4. `clearSentItems(ids:)` removes only the submitted draft item, keeping newer items.
    let pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQcGj4DwADRAHgMqq/hAAAAABJRU5ErkJggg=="
    let pngData = Data(base64Encoded: pngBase64)!
    let store = AttachmentComposerStore()
    let first = store.addRawImages([(data: pngData, fileName: "first.png")])
    let second = store.addRawImages([(data: pngData, fileName: "second.png")])
    XCTAssertEqual(store.items.count, 2)
    store.clearSentItems(ids: Set(first.map(\.id)))
    XCTAssertEqual(store.items.map(\.id), second.map(\.id))
  }

  private final class FakeAttachmentTransport: AttachmentTransport, @unchecked Sendable {
    @MainActor var holdUpload = false
    @MainActor var uploadCalls = 0
    @MainActor var uploadContinuations: [CheckedContinuation<String, Error>] = []
    @MainActor var nextUploadResult: Result<String, Error> = .success("att-uploaded-1")

    func uploadAttachment(data: Data, mimeType: String) async throws -> String {
      let (shouldHold, immediate) = await MainActor.run { () -> (Bool, Result<String, Error>) in
        uploadCalls += 1
        return (holdUpload, nextUploadResult)
      }
      if shouldHold {
        return try await withCheckedThrowingContinuation { continuation in
          Task { @MainActor in
            self.uploadContinuations.append(continuation)
          }
        }
      }
      return try immediate.get()
    }

    func discardAttachment(id: String) async throws {}

    func fetchAttachmentPreview(_ target: AttachmentPreviewTarget) async throws -> AttachmentPreviewData {
      throw AttachmentValidationError.transportUnavailable
    }

    @MainActor
    func resolveNextUpload(_ result: Result<String, Error>) {
      guard !uploadContinuations.isEmpty else { return }
      uploadContinuations.removeFirst().resume(with: result)
    }

    @MainActor
    func cancelAllPendingUploads() {
      let pending = uploadContinuations
      uploadContinuations.removeAll()
      for cont in pending { cont.resume(throwing: CancellationError()) }
    }
  }

  private struct DeterministicWaitTimeout: Error {}

  private func waitUntil(
    timeoutSeconds: TimeInterval = 2.0,
    file: StaticString = #filePath,
    line: UInt = #line,
    _ condition: @MainActor () -> Bool
  ) async throws {
    let deadline = Date().addingTimeInterval(timeoutSeconds)
    while Date() < deadline {
      if condition() { return }
      try? await Task.sleep(nanoseconds: 10_000_000)
    }
    XCTFail("Timed out after \(timeoutSeconds)s", file: file, line: line)
    throw DeterministicWaitTimeout()
  }

  func testPreparedSendCancelsOnReuploadEditABAAndBroadcastBlocksBeforeUpload() async throws {
    let pngData = try XCTUnwrap(Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQcGj4DwADRAHgMqq/hAAAAABJRU5ErkJggg=="))
    let obj = makeObjective(id: "obj-race-1")
    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-race-1", status: "registered", turnState: "ended", chatActive: true, generation: "gen-1"),
    ]
    let model = CommanderChatModel(objective: obj, session: session, persistence: CommanderChatMemoryStore())
    model.activate()
    await settleTasks()
    XCTAssertTrue(model.canWrite)
    XCTAssertEqual(model.sendAvailability(for: .commander, hasAttachments: true), .available)

    let transport = FakeAttachmentTransport()
    defer { transport.cancelAllPendingUploads() }
    let store = AttachmentComposerStore()
    store.setTransport(transport)

    // Initial auto-upload fails immediately so subsequent re-upload is started solely by performPreparedSend.
    transport.nextUploadResult = .failure(AttachmentValidationError.uploadFailed)
    let itemA = try XCTUnwrap(store.addRawImages([(data: pngData, fileName: "a.png")]).first)
    try await waitUntil { !store.isUploading && store.hasFailedUploads }

    // 1A: Hold re-upload started by performPreparedSend, edit draft text, then resolve upload -> must cancel send.
    transport.holdUpload = true
    let snapEdit = try XCTUnwrap(
      CommanderChatComposerView.captureSendSnapshot(finalized: "원본 문구", model: model, attachmentStore: store)
    )
    let editTask = Task {
      await CommanderChatComposerView.performPreparedSend(snapshot: snapEdit, model: model, attachmentStore: store)
    }
    try await waitUntil { transport.uploadContinuations.count == 1 }
    model.updateDraft("누른 뒤 바꾼 문구")
    transport.resolveNextUpload(.success("srv-att-a"))
    let editSent = await editTask.value
    XCTAssertFalse(editSent)
    XCTAssertTrue(session.sendCalls.isEmpty)
    XCTAssertEqual(model.draftText, "누른 뒤 바꾼 문구")
    XCTAssertEqual(store.items.map(\.id), [itemA.id])

    // 1B: Fail auto-upload of item B, hold re-upload from performPreparedSend, ABA recipient (.commander -> .all -> .commander) -> must cancel send.
    transport.holdUpload = false
    transport.nextUploadResult = .failure(AttachmentValidationError.uploadFailed)
    let itemB = try XCTUnwrap(store.addRawImages([(data: pngData, fileName: "b.png")]).first)
    try await waitUntil { !store.isUploading && store.hasFailedUploads }

    transport.holdUpload = true
    let snapABA = try XCTUnwrap(
      CommanderChatComposerView.captureSendSnapshot(finalized: "ABA 확인", model: model, attachmentStore: store)
    )
    let abaTask = Task {
      await CommanderChatComposerView.performPreparedSend(snapshot: snapABA, model: model, attachmentStore: store)
    }
    try await waitUntil { transport.uploadContinuations.count == 1 }
    model.selectRecipient(.all)
    model.selectRecipient(.commander)
    transport.resolveNextUpload(.success("srv-att-b"))
    let abaSent = await abaTask.value
    XCTAssertFalse(abaSent)
    XCTAssertTrue(session.sendCalls.isEmpty)

    // 1C: Broadcast with attachments must block before starting any upload (covers hardware-keyboard Enter).
    transport.holdUpload = false
    transport.nextUploadResult = .failure(AttachmentValidationError.uploadFailed)
    let itemC = try XCTUnwrap(store.addRawImages([(data: pngData, fileName: "c.png")]).first)
    try await waitUntil { !store.isUploading && store.hasFailedUploads }
    let callsBeforeBroadcast = transport.uploadCalls
    model.selectRecipient(.all)
    let snapBroadcast = try XCTUnwrap(
      CommanderChatComposerView.captureSendSnapshot(finalized: "전체 차단", model: model, attachmentStore: store)
    )
    let broadcastSent = await CommanderChatComposerView.performPreparedSend(
      snapshot: snapBroadcast, model: model, attachmentStore: store
    )
    XCTAssertFalse(broadcastSent)
    XCTAssertEqual(transport.uploadCalls, callsBeforeBroadcast)
    XCTAssertTrue(session.sendCalls.isEmpty)
    XCTAssertEqual(store.items.map(\.id), [itemA.id, itemB.id, itemC.id])
  }

  func testInFlightSendClearsOnlySubmittedAttachmentsWhenRecipientChangesAndNewAttachmentAdded() async throws {
    let pngData = try XCTUnwrap(Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQcGj4DwADRAHgMqq/hAAAAABJRU5ErkJggg=="))
    let obj = makeObjective(id: "obj-race-2")
    let session = FakeCommanderChatSession()
    session.sessions = [
      CommanderChatAgentSessionInfo(sessionId: "obj-race-2", status: "registered", turnState: "ended", chatActive: true, generation: "gen-1"),
    ]
    let model = CommanderChatModel(objective: obj, session: session, persistence: CommanderChatMemoryStore())
    model.activate()
    await settleTasks()
    XCTAssertTrue(model.canWrite)
    XCTAssertEqual(model.sendAvailability(for: .commander, hasAttachments: true), .available)

    let transport = FakeAttachmentTransport()
    transport.nextUploadResult = .success("srv-att-1")
    let store = AttachmentComposerStore()
    store.setTransport(transport)
    let itemA = try XCTUnwrap(store.addRawImages([(data: pngData, fileName: "sent.png")]).first)
    try await waitUntil { store.items.first?.uploadedId == "srv-att-1" }

    session.holdSend = true
    defer {
      while !session.sendContinuations.isEmpty {
        session.resolveNextSend(.failure(CancellationError()))
      }
    }
    let snapshot = try XCTUnwrap(
      CommanderChatComposerView.captureSendSnapshot(finalized: "지휘관 전송", model: model, attachmentStore: store)
    )
    let sendTask = Task {
      await CommanderChatComposerView.performPreparedSend(snapshot: snapshot, model: model, attachmentStore: store)
    }
    try await waitUntil { session.sendContinuations.count == 1 }

    // Mid-send: change recipient and attach new item B.
    model.selectRecipient(.all)
    transport.nextUploadResult = .success("srv-att-2")
    let itemB = try XCTUnwrap(store.addRawImages([(data: pngData, fileName: "new.png")]).first)

    session.resolveNextSend(.success(CommanderChatSendResponse(
      targets: [CommanderChatTargetResult(targetId: "obj-race-2", outcome: .sent)],
      humanId: "h-race-2"
    )))
    let didSucceed = await sendTask.value
    XCTAssertTrue(didSucceed)
    XCTAssertEqual(session.sendCalls.count, 1)
    let sentCall = try XCTUnwrap(session.sendCalls.first)
    XCTAssertEqual(
      sentCall.route,
      .commanderMessage(objectiveId: "obj-race-2", memberId: nil, text: "지휘관 전송", attachmentIds: ["srv-att-1"])
    )
    XCTAssertEqual(store.items.map(\.id), [itemB.id])
    XCTAssertNotEqual(itemA.id, itemB.id)
  }
}

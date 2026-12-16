import Combine
import Foundation

@MainActor
final class CommanderChatModel: ObservableObject {
  private enum HistoryState: Equatable {
    case idle
    case loading
    case done
    case failed
  }

  private struct ParticipantState {
    var sessionGeneration: String?
    var journal: CommanderChatParticipantJournal = .empty
    var staging: CommanderChatParticipantJournal = .empty
    var isLoading = false
    var isSocketOpen = false
    var historyState: HistoryState = .idle
    var socketToken: UUID?
    var historyToken: UUID?
    var socketTask: Task<Void, Never>?
    var historyTask: Task<Void, Never>?
  }

  // MARK: - Published UI State

  @Published private(set) var objective: ObjectiveItem
  @Published private(set) var scope: CommanderChatLedgerScope = .group
  @Published private(set) var groupEntries: [CommanderChatTimelineEntry] = []
  @Published private(set) var ledgerEntries: [CommanderChatTimelineEntry] = []
  @Published private(set) var participants: [CommanderChatParticipant] = []
  @Published private(set) var workingSpeakers: [CommanderChatSpeaker] = []
  @Published private(set) var missionNodes: [CommanderChatMissionNode] = []
  @Published private(set) var isLoading = false
  @Published private(set) var isTruncated = false
  @Published private(set) var unavailableObjectiveIds: [String] = []
  @Published private(set) var cliFailure: CommanderChatCliFailure?
  @Published private(set) var cliFailurePrompt: String?
  @Published private var unavailableFlag = false
  var isSessionUnavailable: Bool {
    unavailableFlag || !session.isValid || session.accessGrade != .full || !objective.isActiveListed
  }
  struct ActiveSendContext: Equatable {
    let objectiveId: String
    let sessionKey: String
    let lifetimeGeneration: UInt64
  }

  @Published private(set) var availableRecipients: [CommanderChatRecipient] = []
  @Published private(set) var selectedRecipient: CommanderChatRecipient = .commander {
    didSet {
      if oldValue != selectedRecipient {
        recipientGeneration &+= 1
      }
    }
  }
  private(set) var recipientGeneration: UInt64 = 0
  @Published private(set) var draftText = ""
  @Published private(set) var draftGeneration: UInt64 = 0
  @Published private(set) var isSending = false
  @Published private(set) var isStopping = false
  @Published private(set) var lastSendResult: CommanderChatSendResult?
  @Published private(set) var lastStopResult: CommanderChatStopResult?
  @Published private(set) var boardRevision: UInt64 = 0

  private let session: any CommanderChatSession
  private let persistence: CommanderChatMemoryStore
  private let commanderLabel: String
  private var commodoreLabel: String

  private var isActive = false
  @Published private var sessionsLoaded = false

  var canWrite: Bool {
    isActive && sessionsLoaded && !isSessionUnavailable && !objective.hasLivePersonHold
      && !objective.isDone && objective.stoppedAt == nil
      && (objective.hasSession == true || objective.commander.started)
  }

  var attachmentTransport: (any AttachmentTransport)? {
    session as? any AttachmentTransport
  }
  var activeSendContext: ActiveSendContext? {
    guard isActive, !isSessionUnavailable else { return nil }
    return ActiveSendContext(
      objectiveId: objective.id,
      sessionKey: session.sessionKey,
      lifetimeGeneration: lifetimeGeneration
    )
  }
  private var lifetimeGeneration: UInt64 = 0
  private var sessionsRequestToken: UUID?
  private var activeSendToken: UUID?
  private var activeStopToken: UUID?
  private var sessionsTask: Task<Void, Never>?
  private var sessionInfos: [String: CommanderChatAgentSessionInfo] = [:]
  private var participantStates: [String: ParticipantState] = [:]
  private var detachInvalidation: (@Sendable () -> Void)?

  init(
    objective: ObjectiveItem,
    session: any CommanderChatSession,
    persistence: CommanderChatMemoryStore? = nil,
    commanderLabel: String = "Commander",
    commodoreLabel: String = "Commodore"
  ) {
    self.objective = objective
    self.session = session
    self.persistence = persistence ?? .shared
    self.commanderLabel = commanderLabel
    self.commodoreLabel = commodoreLabel
    self.unavailableFlag = !session.isValid || session.accessGrade != .full || !objective.isActiveListed

    detachInvalidation = session.onInvalidate { [weak self] in
      if Thread.isMainThread {
        MainActor.assumeIsolated {
          self?.handleSessionInvalidated()
        }
      } else {
        Task { @MainActor [weak self] in
          self?.handleSessionInvalidated()
        }
      }
    }

    restoreScopeDraftAndRecipient(for: .group)
    recomputeAll()
  }

  deinit {
    detachInvalidation?()
    sessionsTask?.cancel()
    for state in participantStates.values {
      state.socketTask?.cancel()
      state.historyTask?.cancel()
    }
  }

  // MARK: - Foreground Lifecycle & Session Refresh

  func activate() {
    guard session.isValid, session.accessGrade == .full, objective.isActiveListed else {
      unavailableFlag = true
      recomputeAll()
      return
    }
    unavailableFlag = false
    guard !isActive else { return }
    isActive = true
    lifetimeGeneration &+= 1
    let gen = lifetimeGeneration
    let rootId = objective.id
    let sessionKey = session.sessionKey
    sessionsTask?.cancel()
    sessionsTask = Task { [weak self] in
      await self?.fetchAndReconcileSessions(generation: gen, expectedRootId: rootId, expectedSessionKey: sessionKey)
    }
  }

  func deactivate() {
    guard isActive || sessionsTask != nil || !participantStates.isEmpty || isSending || isStopping else { return }
    isActive = false
    sessionsLoaded = false
    lifetimeGeneration &+= 1
    resetInFlightWrites()
    cancelAllTasks()
    recomputeAll()
  }

  func refreshSessions() async {
    guard isActive, session.isValid, session.accessGrade == .full, objective.isActiveListed else {
      if !session.isValid || session.accessGrade != .full || !objective.isActiveListed {
        unavailableFlag = true
        recomputeAll()
      }
      return
    }
    let gen = lifetimeGeneration
    let rootId = objective.id
    let sessionKey = session.sessionKey
    await fetchAndReconcileSessions(generation: gen, expectedRootId: rootId, expectedSessionKey: sessionKey)
  }

  // MARK: - Objective & Scope Updates

  func updateObjective(_ newObjective: ObjectiveItem, commodoreAlias: String? = nil) {
    if let alias = commodoreAlias?.trimmingCharacters(in: .whitespacesAndNewlines), !alias.isEmpty {
      commodoreLabel = alias
    }

    let sameTarget = newObjective.id == objective.id && newObjective.commodoreId == objective.commodoreId
    if sameTarget {
      objective = newObjective
      boardRevision &+= 1
      if !newObjective.isActiveListed || !session.isValid || session.accessGrade != .full {
        unavailableFlag = true
        lifetimeGeneration &+= 1
        resetInFlightWrites()
        cancelAllTasks()
        recomputeAll()
        return
      }
      if newObjective.isDone || newObjective.hasLivePersonHold {
        resetInFlightWrites()
      }
      unavailableFlag = false
      if isActive {
        reconcileParticipants(
          generation: lifetimeGeneration,
          expectedRootId: objective.id,
          expectedSessionKey: session.sessionKey
        )
      }
      recomputeAll()
      return
    }

    persistCurrentScopeDraft()
    lifetimeGeneration &+= 1
    sessionsLoaded = false
    resetInFlightWrites()
    cancelAllTasks()
    participantStates.removeAll()
    sessionInfos.removeAll()
    lastSendResult = nil
    lastStopResult = nil

    objective = newObjective
    scope = .group
    boardRevision &+= 1
    unavailableFlag = !session.isValid || session.accessGrade != .full || !newObjective.isActiveListed
    restoreScopeDraftAndRecipient(for: .group)
    recomputeAll()

    if isActive && !isSessionUnavailable {
      let gen = lifetimeGeneration
      let rootId = objective.id
      let sessionKey = session.sessionKey
      sessionsTask = Task { [weak self] in
        await self?.fetchAndReconcileSessions(generation: gen, expectedRootId: rootId, expectedSessionKey: sessionKey)
      }
    }
  }

  func selectScope(_ newScope: CommanderChatLedgerScope) {
    guard newScope != scope else { return }
    persistCurrentScopeDraft()
    scope = newScope
    restoreScopeDraftAndRecipient(for: newScope)
    recomputeAll()
  }

  // MARK: - Draft, Recipient & Reading Anchor Persistence

  func updateDraft(_ text: String) {
    guard draftText != text else { return }
    draftText = text
    draftGeneration &+= 1
    persistence.setDraft(text, for: persistenceScope(for: scope))
  }

  func selectRecipient(_ recipient: CommanderChatRecipient) {
    guard selectedRecipient != recipient else { return }
    selectedRecipient = recipient
    persistence.setRecipient(recipient, for: persistenceScope(for: scope))
  }

  func saveReadingAnchor(_ anchor: CommanderChatReadingAnchor) {
    persistence.setReadingAnchor(anchor, for: persistenceScope(for: scope))
  }

  func readingAnchor() -> CommanderChatReadingAnchor? {
    persistence.readingAnchor(for: persistenceScope(for: scope))
  }

  func clearSendFeedback() {
    lastSendResult = nil
    lastStopResult = nil
  }

  var currentSendAvailability: CommanderChatSendAvailability {
    sendAvailability(for: selectedRecipient)
  }

  func canSend(to recipient: CommanderChatRecipient, hasAttachments: Bool = false) -> Bool {
    sendAvailability(for: recipient, hasAttachments: hasAttachments).isAvailable
  }

  func sendAvailability(
    for recipient: CommanderChatRecipient,
    hasAttachments: Bool = false
  ) -> CommanderChatSendAvailability {
    if isSending { return .unavailable(.sending) }
    if isStopping { return .unavailable(.stopping) }
    if session.accessGrade != .full { return .unavailable(.readOnly) }
    if !session.isValid || unavailableFlag { return .unavailable(.sessionInvalid) }
    if !isActive { return .unavailable(.background) }
    if !objective.isActiveListed { return .unavailable(.objectiveInactive) }
    if objective.isDone { return .unavailable(.objectiveDone) }
    if objective.stoppedAt != nil { return .unavailable(.objectiveStopped) }
    if objective.hasLivePersonHold { return .unavailable(.awaitingApproval) }
    if objective.hasSession != true && !objective.commander.started { return .unavailable(.preSession) }
    if case .all = recipient, hasAttachments { return .unavailable(.broadcastAttachmentsNotAllowed) }
    if !sessionsLoaded { return .unavailable(.sessionsNotLoaded) }
    // A stale ledger cannot authorize a previously selected broadcast or another recipient.
    if case let .participant(id) = scope, id != objective.id,
       !objective.members.contains(where: { $0.id == id }) {
      return .unavailable(.targetRemoved)
    }

    switch recipient {
    case .commander:
      guard let info = sessionInfos[objective.id] else { return .unavailable(.targetInactive) }
      if info.isDormant { return .unavailable(.targetDormant) }
      return info.isChatActive ? .available : .unavailable(.targetInactive)

    case let .member(memberId, _):
      guard objective.members.contains(where: { $0.id == memberId }) else {
        return .unavailable(.targetRemoved)
      }
      guard let info = sessionInfos[memberId] else { return .unavailable(.targetInactive) }
      if info.isDormant { return .unavailable(.targetDormant) }
      return info.isChatActive ? .available : .unavailable(.targetInactive)

    case .all:
      return participantIds().contains(where: { sessionInfos[$0]?.isChatActive == true })
        ? .available
        : .unavailable(.noActiveBroadcastTargets)

    case let .commodore(commodoreId, _):
      return commodoreId == objective.commodoreId ? .available : .unavailable(.wrongCommodoreOwner)
    }
  }

  @discardableResult
  func sendDraft(attachmentIds: [String] = []) async -> Bool {
    let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty || !attachmentIds.isEmpty else { return false }
    return await send(trimmed, to: selectedRecipient, attachmentIds: attachmentIds, clearsDraft: true)
  }

  // MARK: - OpenUI ports (web group install.tsx RootConversation sendOpenUI / draftOpenUI)

  /// The recipient a reply to this speaker goes to: a commodore's words go back to the
  /// owner, every other AI speaker's to the commander. Members never render OpenUI.
  func openUIReplyRecipient(for speakerKind: CommanderChatSpeakerKind) -> CommanderChatRecipient {
    speakerKind == .commodore ? .commodore(id: objective.commodoreId, name: commodoreLabel) : .commander
  }

  /// OpenUI buttons act only in the group conversation (a participant ledger has no send
  /// on the web) and only while that recipient could be sent to from the composer.
  func canSendOpenUIReply(to speakerKind: CommanderChatSpeakerKind) -> Bool {
    guard case .group = scope, speakerKind == .commander || speakerKind == .commodore else { return false }
    return canSend(to: openUIReplyRecipient(for: speakerKind))
  }

  var canFillOpenUIDraft: Bool {
    guard case .group = scope else { return false }
    // canWrite already excludes a read-only, expired or unlisted session.
    return canWrite
  }

  /// Sends the button's text to the speaker through the composer's send path, guards and
  /// failure feedback. The draft and the composer's attachments stay untouched.
  @discardableResult
  func sendOpenUIReply(_ text: String, speakerKind: CommanderChatSpeakerKind) async -> Bool {
    guard canSendOpenUIReply(to: speakerKind) else { return false }
    let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !message.isEmpty else { return false }
    return await send(message, to: openUIReplyRecipient(for: speakerKind), attachmentIds: [], clearsDraft: false)
  }

  /// Fills the composer like the web draft button: the text replaces the draft and is not sent.
  func fillOpenUIDraft(_ text: String) {
    guard canFillOpenUIDraft, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    updateDraft(text)
  }

  private func send(
    _ trimmed: String,
    to recipientSnapshot: CommanderChatRecipient,
    attachmentIds: [String],
    clearsDraft: Bool
  ) async -> Bool {
    let availability = sendAvailability(for: recipientSnapshot, hasAttachments: !attachmentIds.isEmpty)
    if case let .unavailable(reason) = availability {
      if reason == .sessionInvalid {
        unavailableFlag = true
        recomputeAll()
      }
      guard reason != .sending && reason != .stopping else { return false }
      var skippedTargets: [CommanderChatTargetResult] = []
      if reason == .targetDormant || reason == .targetInactive || reason == .targetRemoved {
        switch recipientSnapshot {
        case .commander:
          skippedTargets = [CommanderChatTargetResult(targetId: objective.id, outcome: .skipped, reason: reason.rawValue)]
        case let .member(memberId, _):
          skippedTargets = [CommanderChatTargetResult(targetId: memberId, outcome: .skipped, reason: reason.rawValue)]
        case .all, .commodore:
          break
        }
      }
      lastSendResult = CommanderChatSendResult(
        clientSendId: UUID(),
        recipient: recipientSnapshot,
        targets: skippedTargets,
        humanId: nil,
        commanderNotified: nil,
        errorMessage: reason.rawValue,
        blockReason: reason
      )
      return false
    }

    let route: CommanderChatSendRoute
    switch recipientSnapshot {
    case .commander:
      route = .commanderMessage(objectiveId: objective.id, memberId: nil, text: trimmed, attachmentIds: attachmentIds)
    case let .member(memberId, _):
      route = .commanderMessage(objectiveId: objective.id, memberId: memberId, text: trimmed, attachmentIds: attachmentIds)
    case .all:
      route = .conversationBroadcast(objectiveId: objective.id, text: trimmed)
    case let .commodore(commodoreId, _):
      route = .commodoreMessage(
        commodoreId: commodoreId,
        objectiveId: objective.id,
        text: trimmed,
        attachmentIds: attachmentIds
      )
    }

    let clientSendId = UUID()
    let sendToken = UUID()
    let sendScope = persistenceScope(for: scope)
    let sendDraftGeneration = draftGeneration
    let sendScopeGeneration = persistence.draftGeneration(for: sendScope)
    let sendLifetime = lifetimeGeneration
    let expectedSessionKey = session.sessionKey

    activeSendToken = sendToken
    isSending = true

    do {
      let response = try await session.send(route, clientSendId: clientSendId)
      guard activeSendToken == sendToken,
            isActive,
            isCurrent(generation: sendLifetime, expectedRootId: objective.id, expectedSessionKey: expectedSessionKey),
            !objective.isDone,
            !objective.hasLivePersonHold else {
        return false
      }
      activeSendToken = nil
      isSending = false

      let result = CommanderChatSendResult(
        clientSendId: clientSendId,
        recipient: recipientSnapshot,
        targets: response.targets,
        humanId: response.humanId,
        commanderNotified: response.commanderNotified,
        errorMessage: nil
      )
      lastSendResult = result
      if result.hasAnySuccess {
        guard clearsDraft else { return true }
        if persistenceScope(for: scope) == sendScope {
          if draftGeneration == sendDraftGeneration {
            draftText = ""
            persistence.setDraft("", for: sendScope)
          }
        } else if persistence.draftGeneration(for: sendScope) == sendScopeGeneration {
          persistence.setDraft("", for: sendScope)
        }
        return true
      }
      return false
    } catch {
      guard activeSendToken == sendToken,
            isActive,
            isCurrent(generation: sendLifetime, expectedRootId: objective.id, expectedSessionKey: expectedSessionKey),
            !objective.isDone,
            !objective.hasLivePersonHold else {
        return false
      }
      activeSendToken = nil
      isSending = false
      lastSendResult = CommanderChatSendResult(
        clientSendId: clientSendId,
        recipient: recipientSnapshot,
        targets: [],
        humanId: nil,
        commanderNotified: nil,
        errorMessage: error.localizedDescription
      )
      return false
    }
  }

  func stopAll() async {
    guard canWrite, !isSending, !isStopping else { return }
    let stopToken = UUID()
    let sendLifetime = lifetimeGeneration
    let expectedSessionKey = session.sessionKey
    activeStopToken = stopToken
    isStopping = true
    do {
      let response = try await session.send(.stopAll(objectiveId: objective.id), clientSendId: nil)
      guard activeStopToken == stopToken,
            isActive,
            isCurrent(generation: sendLifetime, expectedRootId: objective.id, expectedSessionKey: expectedSessionKey) else {
        return
      }
      activeStopToken = nil
      isStopping = false
      lastStopResult = CommanderChatStopResult(targets: response.targets, errorMessage: nil)
    } catch {
      guard activeStopToken == stopToken,
            isActive,
            isCurrent(generation: sendLifetime, expectedRootId: objective.id, expectedSessionKey: expectedSessionKey) else {
        return
      }
      activeStopToken = nil
      isStopping = false
      lastStopResult = CommanderChatStopResult(targets: [], errorMessage: error.localizedDescription)
    }
  }

  private func resetInFlightWrites() {
    activeSendToken = nil
    isSending = false
    activeStopToken = nil
    isStopping = false
  }

  private func handleSessionInvalidated() {
    isActive = false
    sessionsLoaded = false
    unavailableFlag = true
    lifetimeGeneration &+= 1
    resetInFlightWrites()
    cancelAllTasks()
    participantStates.removeAll()
    sessionInfos.removeAll()
    recomputeAll()
  }

  private func cancelAllTasks() {
    sessionsRequestToken = nil
    sessionsTask?.cancel()
    sessionsTask = nil
    for id in participantStates.keys {
      participantStates[id]?.socketToken = nil
      participantStates[id]?.historyToken = nil
      participantStates[id]?.socketTask?.cancel()
      participantStates[id]?.socketTask = nil
      participantStates[id]?.historyTask?.cancel()
      participantStates[id]?.historyTask = nil
      participantStates[id]?.isSocketOpen = false
      participantStates[id]?.isLoading = false
      participantStates[id]?.staging = .empty
      if participantStates[id]?.historyState == .loading {
        participantStates[id]?.historyState = .idle
      }
    }
  }

  private func isCurrent(generation: UInt64, expectedRootId: String, expectedSessionKey: String) -> Bool {
    generation == lifetimeGeneration
      && session.isValid
      && session.accessGrade == .full
      && session.sessionKey == expectedSessionKey
      && objective.id == expectedRootId
      && objective.isActiveListed
  }

  private func participantIds() -> [String] {
    var ids = [objective.id]
    for member in objective.members where member.id != objective.id {
      ids.append(member.id)
    }
    return ids
  }

  private func fetchAndReconcileSessions(
    generation: UInt64,
    expectedRootId: String,
    expectedSessionKey: String
  ) async {
    let requestToken = UUID()
    sessionsRequestToken = requestToken
    do {
      let list = try await session.getSessions()
      guard !Task.isCancelled,
            sessionsRequestToken == requestToken,
            isActive,
            isCurrent(generation: generation, expectedRootId: expectedRootId, expectedSessionKey: expectedSessionKey) else {
        return
      }
      let allowedIds = Set(participantIds())
      var filtered: [String: CommanderChatAgentSessionInfo] = [:]
      for info in list where allowedIds.contains(info.sessionId) {
        filtered[info.sessionId] = info
      }
      sessionInfos = filtered
      sessionsLoaded = true
      reconcileParticipants(
        generation: generation,
        expectedRootId: expectedRootId,
        expectedSessionKey: expectedSessionKey
      )
      recomputeAll()
    } catch {
      guard !Task.isCancelled,
            sessionsRequestToken == requestToken,
            isActive,
            isCurrent(generation: generation, expectedRootId: expectedRootId, expectedSessionKey: expectedSessionKey) else {
        return
      }
      sessionsLoaded = false
      recomputeAll()
    }
  }

  private func reconcileParticipants(
    generation: UInt64,
    expectedRootId: String,
    expectedSessionKey: String
  ) {
    let activeIds = Set(participantIds())

    // Dispose tasks for participants no longer on the roster.
    for id in Array(participantStates.keys) where !activeIds.contains(id) {
      participantStates[id]?.socketToken = nil
      participantStates[id]?.historyToken = nil
      participantStates[id]?.socketTask?.cancel()
      participantStates[id]?.historyTask?.cancel()
      participantStates[id]?.socketTask = nil
      participantStates[id]?.historyTask = nil
      participantStates[id]?.isSocketOpen = false
      participantStates[id]?.isLoading = false
    }

    for id in participantIds() {
      let info = sessionInfos[id]
      var state = participantStates[id] ?? ParticipantState()

      // If an active chat participant's generation changed, dispose old socket and carry loaded history until new snapshot-end.
      if let info, info.isChatActive, state.sessionGeneration != info.generation {
        state.socketToken = nil
        state.historyToken = nil
        state.socketTask?.cancel()
        state.socketTask = nil
        state.historyTask?.cancel()
        state.historyTask = nil
        state.isSocketOpen = false
        state.staging = .empty
        if state.historyState != .done {
          state.journal = .empty
        }
        state.historyState = .idle
        state.sessionGeneration = info.generation
      }

      if let info, info.isChatActive {
        // Active chat participant: at most one live receiveChat task.
        state.historyToken = nil
        state.historyTask?.cancel()
        state.historyTask = nil
        if state.historyState == .loading {
          state.historyState = .idle
        }
        if state.socketTask == nil {
          let socketToken = UUID()
          state.socketToken = socketToken
          state.isLoading = true
          state.staging = .empty
          state.socketTask = Task { [weak self] in
            await self?.runLiveChat(
              participantId: id,
              generation: generation,
              expectedRootId: expectedRootId,
              expectedSessionKey: expectedSessionKey,
              expectedSessionGeneration: info.generation,
              socketToken: socketToken
            )
          }
        }
      } else if let info, info.isDormant {
        // Dormant participant: NEVER open receiveChat; read chat-history once read-only.
        state.socketToken = nil
        state.socketTask?.cancel()
        state.socketTask = nil
        state.isSocketOpen = false
        state.staging = .empty
        if state.historyState == .idle && state.journal.entries.isEmpty {
          let historyToken = UUID()
          state.historyToken = historyToken
          state.historyState = .loading
          state.isLoading = true
          state.historyTask = Task { [weak self] in
            await self?.loadDormantHistory(
              participantId: id,
              generation: generation,
              expectedRootId: expectedRootId,
              expectedSessionKey: expectedSessionKey,
              historyToken: historyToken
            )
          }
        }
      } else {
        // Unknown / unstarted participant: neither open socket nor wake.
        state.socketToken = nil
        state.historyToken = nil
        state.socketTask?.cancel()
        state.socketTask = nil
        state.historyTask?.cancel()
        state.historyTask = nil
        state.isSocketOpen = false
        state.isLoading = false
      }

      participantStates[id] = state
    }
  }

  private func runLiveChat(
    participantId: String,
    generation: UInt64,
    expectedRootId: String,
    expectedSessionKey: String,
    expectedSessionGeneration: String?,
    socketToken: UUID
  ) async {
    do {
      try await session.receiveChat(sessionId: participantId) { [weak self] frame in
        await self?.consumeChatFrame(
          frame,
          participantId: participantId,
          generation: generation,
          expectedRootId: expectedRootId,
          expectedSessionKey: expectedSessionKey,
          expectedSessionGeneration: expectedSessionGeneration,
          socketToken: socketToken
        )
      }
    } catch {
      // Socket closed or cancelled; mark unavailable if still the current task token.
    }
    guard isCurrent(generation: generation, expectedRootId: expectedRootId, expectedSessionKey: expectedSessionKey),
          participantStates[participantId]?.socketToken == socketToken,
          participantStates[participantId]?.sessionGeneration == expectedSessionGeneration else {
      return
    }
    participantStates[participantId]?.isSocketOpen = false
    participantStates[participantId]?.isLoading = false
    participantStates[participantId]?.socketTask = nil
    participantStates[participantId]?.socketToken = nil
    recomputeAll()
  }

  private func consumeChatFrame(
    _ frame: CommanderChatSocketFrame,
    participantId: String,
    generation: UInt64,
    expectedRootId: String,
    expectedSessionKey: String,
    expectedSessionGeneration: String?,
    socketToken: UUID
  ) {
    guard isActive,
          isCurrent(generation: generation, expectedRootId: expectedRootId, expectedSessionKey: expectedSessionKey),
          var state = participantStates[participantId],
          state.socketToken == socketToken,
          state.sessionGeneration == expectedSessionGeneration else {
      return
    }

    switch frame {
    case .opened:
      // Socket open is NOT replay completion; stage fresh replay until snapshot-end.
      state.isSocketOpen = true
      state.staging = .empty
      state.isLoading = true
      participantStates[participantId] = state
      recomputeAll()

    case let .event(envelope):
      let shouldRecompute = applyLiveEnvelope(envelope, participantId: participantId, state: &state)
      participantStates[participantId] = state
      if shouldRecompute { recomputeAll() }

    case let .rawText(data):
      guard let envelope = try? JSONDecoder().decode(CommanderChatJournalEnvelope.self, from: data) else {
        return
      }
      let shouldRecompute = applyLiveEnvelope(envelope, participantId: participantId, state: &state)
      participantStates[participantId] = state
      if shouldRecompute { recomputeAll() }
    }
  }

  private func applyLiveEnvelope(
    _ envelope: CommanderChatJournalEnvelope,
    participantId: String,
    state: inout ParticipantState
  ) -> Bool {
    if case .snapshotEnd = envelope.event {
      state.journal = state.staging
      state.isLoading = false
      return true
    }
    state.staging = CommanderChatReducer.reduce(
      journal: state.staging,
      row: envelope,
      objectiveId: participantId
    )
    if case .cleared = envelope.event {
      state.journal = state.staging
      return true
    }
    if !state.isLoading {
      state.journal = state.staging
      return true
    }
    return false
  }

  private func loadDormantHistory(
    participantId: String,
    generation: UInt64,
    expectedRootId: String,
    expectedSessionKey: String,
    historyToken: UUID
  ) async {
    do {
      let response = try await session.history(sessionId: participantId)
      guard !Task.isCancelled,
            isActive,
            isCurrent(generation: generation, expectedRootId: expectedRootId, expectedSessionKey: expectedSessionKey),
            var state = participantStates[participantId],
            state.historyToken == historyToken,
            state.socketTask == nil,
            state.historyState == .loading else {
        return
      }
      var journal = CommanderChatParticipantJournal.empty
      for envelope in response.entries {
        journal = CommanderChatReducer.reduce(journal: journal, row: envelope, objectiveId: participantId)
      }
      if response.truncated {
        journal.truncated = true
      }
      state.journal = journal
      state.historyState = .done
      state.historyTask = nil
      state.historyToken = nil
      state.isLoading = false
      participantStates[participantId] = state
      recomputeAll()
    } catch {
      guard !Task.isCancelled,
            isCurrent(generation: generation, expectedRootId: expectedRootId, expectedSessionKey: expectedSessionKey),
            var state = participantStates[participantId],
            state.historyToken == historyToken,
            state.historyState == .loading else {
        return
      }
      state.historyState = .failed
      state.historyTask = nil
      state.historyToken = nil
      state.isLoading = false
      participantStates[participantId] = state
      recomputeAll()
    }
  }

  // MARK: - Projection & Persistence Helpers

  private func persistenceScope(for ledgerScope: CommanderChatLedgerScope) -> CommanderChatPersistenceScope {
    switch ledgerScope {
    case .group:
      return CommanderChatPersistenceScope(
        consoleKey: session.activeConsoleId,
        accountKey: session.accountKey,
        sessionKey: session.sessionKey,
        screenKind: .group,
        rootObjectiveId: objective.id,
        targetId: nil
      )
    case let .participant(targetId):
      return CommanderChatPersistenceScope(
        consoleKey: session.activeConsoleId,
        accountKey: session.accountKey,
        sessionKey: session.sessionKey,
        screenKind: .ledger,
        rootObjectiveId: objective.id,
        targetId: targetId
      )
    }
  }

  private func persistCurrentScopeDraft() {
    let key = persistenceScope(for: scope)
    persistence.setDraft(draftText, for: key)
    persistence.setRecipient(selectedRecipient, for: key)
  }

  private func restoreScopeDraftAndRecipient(for ledgerScope: CommanderChatLedgerScope) {
    let key = persistenceScope(for: ledgerScope)
    draftText = persistence.draft(for: key)
    draftGeneration &+= 1
    let saved = persistence.recipient(for: key)
    if case let .participant(id) = ledgerScope, id != objective.id {
      guard let member = objective.members.first(where: { $0.id == id }) else {
        // Keep the removed target blocked, never inherit the previous ledger's recipient.
        selectedRecipient = .member(id: id, role: "—")
        return
      }
      selectedRecipient = saved ?? .member(id: id, role: member.role)
    } else {
      selectedRecipient = saved ?? .commander
    }
  }

  private func recomputeAll() {
    if isSessionUnavailable {
      participants = []
      workingSpeakers = []
      groupEntries = []
      ledgerEntries = []
      missionNodes = []
      isTruncated = false
      isLoading = false
      unavailableObjectiveIds = []
      cliFailure = nil
      cliFailurePrompt = nil
      availableRecipients = []
      return
    }
    var builtParticipants: [CommanderChatParticipant] = []
    var unavailable: [String] = []
    var anyLoading = false

    // 1. Commander (root objective)
    let rootInfo = sessionInfos[objective.id]
    let rootState = participantStates[objective.id]
    let rootReadable = (rootState?.isSocketOpen == true)
      || (rootState?.historyState == .done && rootInfo?.isDormant == true)
    let rootLoading = rootState?.isLoading == true
    anyLoading = anyLoading || rootLoading
    if !rootReadable { unavailable.append(objective.id) }
    builtParticipants.append(CommanderChatParticipant(
      id: objective.id,
      speaker: CommanderChatSpeaker(kind: .commander, objectiveId: objective.id, name: commanderLabel),
      activity: rootInfo?.derivedActivity ?? .unknown,
      isDormant: rootInfo?.isDormant ?? false,
      isChatActive: rootInfo?.isChatActive ?? false,
      isFailed: objective.commander.outcome == "failed",
      isAvailable: rootReadable,
      isLoading: rootLoading,
      openTurnId: rootState?.journal.openTurnId,
      step: rootInfo?.step,
      stepDetail: rootInfo?.stepDetail
    ))

    // 2. Roster members
    for (index, member) in objective.members.enumerated() {
      let info = sessionInfos[member.id]
      let state = participantStates[member.id]
      let readable = (state?.isSocketOpen == true)
        || (state?.historyState == .done && info?.isDormant == true)
      let loading = state?.isLoading == true
      anyLoading = anyLoading || loading
      if !readable { unavailable.append(member.id) }
      builtParticipants.append(CommanderChatParticipant(
        id: member.id,
        speaker: CommanderChatSpeaker(
          kind: .member,
          objectiveId: member.id,
          name: member.role,
          markNumber: index + 1,
          toneIndex: index % ConsoleMonogram.paletteCount
        ),
        activity: info?.derivedActivity ?? .unknown,
        isDormant: info?.isDormant ?? false,
        isChatActive: info?.isChatActive ?? false,
        isFailed: member.outcome == "failed",
        isAvailable: readable,
        isLoading: loading,
        openTurnId: state?.journal.openTurnId,
        step: info?.step,
        stepDetail: info?.stepDetail
      ))
    }

    var journals: [String: CommanderChatParticipantJournal] = [:]
    for (id, state) in participantStates {
      journals[id] = state.journal
    }

    let composed = CommanderChatReducer.composeGroupTimeline(
      objective: objective,
      participants: builtParticipants,
      journals: journals,
      commodoreLabel: commodoreLabel
    )

    participants = builtParticipants
    workingSpeakers = builtParticipants.filter { $0.activity == .running }.map(\.speaker)
    groupEntries = composed.entries
    let visible: CommanderChatComposedTimeline
    switch scope {
    case .group:
      visible = composed
      isLoading = anyLoading
    case let .participant(id):
      visible = CommanderChatReducer.composeParticipantLedger(
        objective: objective, participants: builtParticipants, journals: journals,
        targetObjectiveId: id, commodoreLabel: commodoreLabel
      )
      isLoading = participantStates[id]?.isLoading == true
    }
    ledgerEntries = visible.entries
    isTruncated = visible.truncated
    unavailableObjectiveIds = unavailable
    cliFailure = visible.cliFailure
    cliFailurePrompt = visible.cliFailurePrompt
    missionNodes = CommanderChatReducer.computeMissionNodes(
      objective: objective,
      participants: builtParticipants,
      commanderLabel: commanderLabel
    )

    var recipients: [CommanderChatRecipient] = [.commander]
    for member in objective.members {
      recipients.append(.member(id: member.id, role: member.role))
    }
    recipients.append(.all)
    recipients.append(.commodore(id: objective.commodoreId, name: commodoreLabel))
    availableRecipients = recipients
  }
}

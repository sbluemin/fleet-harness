import Combine
import Foundation

struct CommanderParticipant: Identifiable, Equatable {
  let id: String
  let name: String
  /// `nil` for the commander.
  let member: ObjectiveMember?
  let hasSession: Bool
  let activity: String?

  var isWorking: Bool { activity == "running" }
}

struct CommanderPendingAsk: Identifiable, Equatable {
  let participantId: String
  let ask: AgentChatAsk
  var id: String { participantId + ":" + ask.id }
}

struct CommanderTimelineRow: Identifiable, Equatable {
  let entry: CommanderEntry
  let divider: String?
  /// Named only where the speaker changes, and only while more than one of them speaks here.
  var showsSpeaker = false
  var id: String { entry.id }
}

/// One objective's commander and members as a single conversation. Each participant has its own journal:
/// followed over the pinned socket while its chat is active, and read once from its saved record while it rests.
@MainActor
final class CommanderConversationStore: ObservableObject {
  /// `MAX_CONTEXT` of the objective routes and the plan-revision limit of `chat-answer`.
  static let messageLimit = 2_000
  static let commodoreMessageLimit = 16_000

  @Published private(set) var objective: ObjectiveItem
  @Published private(set) var participants: [CommanderParticipant] = []
  @Published private(set) var rows: [CommanderTimelineRow] = []
  /// The Commodore's words to the commander, kept out of the rows.
  @Published private(set) var directives: [CommanderEntry] = []
  @Published private(set) var pendingAsks: [CommanderPendingAsk] = []
  @Published private(set) var isLoading = true
  @Published private(set) var isReconnecting = false
  @Published private(set) var isTruncated = false
  @Published private(set) var isSending = false
  @Published private(set) var isStopping = false
  @Published private(set) var isAnswering = false
  @Published private(set) var isCompacting = false
  @Published var notice: Notice?
  /// Changes with every accepted send, so the view returns to the newest line.
  @Published private(set) var sentCount = 0

  struct Notice: Equatable { let text: String; let isError: Bool }

  @Published var quotes: [ConversationQuote] {
    didSet { drafts.setQuotes(quotes, for: scope) }
  }

  @Published var document: ComposerDocument {
    didSet {
      let single = document.keepingOneRecipient(after: oldValue)
      if !single.isIdentical(to: document) { document = single; return }
      drafts.setDocument(document, for: scope)
    }
  }

  let session: ConsoleSessionHandle
  let strings: CommanderChatStrings
  let attachments: AttachmentComposerStore
  let scope: ConversationScopeKey
  private let drafts: ConversationMemoryStore
  private let dividers: ConversationStrings

  private var journals: [String: CommanderJournal] = [:]
  private var sessions: [String: AgentSessionInfo] = [:]
  private var sent: [CommanderEntry] = []
  private var streams: [String: Task<Void, Never>] = [:]
  private var histories: [String: Task<Void, Never>] = [:]
  private var lost: Set<String> = []
  /// Answered or refused here. The journal says so a moment later, or never if the turn is gone.
  private var closedAsks: Set<String> = []
  private var isActive = false
  private var stops: [() -> Void] = []
  private var watchAgents: (() -> Void)?
  private var watchedIds: Set<String> = []
  private var invalidation: (@Sendable () -> Void)?
  private var refreshTask: Task<Void, Never>?
  private var rebuildTask: Task<Void, Never>?

  init(session: ConsoleSessionHandle, objective: ObjectiveItem, strings: CommanderChatStrings,
       drafts: ConversationMemoryStore? = nil) {
    let drafts = drafts ?? .shared
    self.session = session
    self.objective = objective
    self.strings = strings
    self.drafts = drafts
    dividers = ConversationStrings(language: strings.isKorean ? .ko : .en)
    scope = Self.scope(session: session, objective: objective)
    attachments = drafts.attachments(for: scope, sessionKey: session.sessionKey, transport: session)
    document = drafts.document(for: scope)
    quotes = drafts.quotes(for: scope)
    participants = roster()
    invalidation = session.onInvalidate { [weak self] in
      Task { @MainActor in self?.revoke() }
    }
  }

  deinit {
    invalidation?()
    refreshTask?.cancel(); rebuildTask?.cancel()
    streams.values.forEach { $0.cancel() }
    histories.values.forEach { $0.cancel() }
    let stops = stops + [watchAgents].compactMap { $0 }
    if !stops.isEmpty { Task { @MainActor in stops.forEach { $0() } } }
  }

  static func scope(session: ConsoleSessionHandle, objective: ObjectiveItem) -> ConversationScopeKey {
    ConversationScopeKey(consoleKey: session.activeConsoleId, accountKey: session.accountKey,
                         commodoreId: objective.commodoreId, thread: "commander:" + objective.id)
  }

  var canWrite: Bool { session.isValid && session.accessGrade == .full }
  /// A completed objective still talks with its commander; its members have closed their missions.
  var commanderOnly: Bool { objective.isDone }
  var draft: CommanderDraft { CommanderDraft(document, quotes: quotes) }
  var working: [CommanderParticipant] { participants.filter(\.isWorking) }
  var hasContent: Bool { !draft.text.isEmpty || !quotes.isEmpty || !attachments.isEmpty }
  var canSend: Bool { canWrite && !isSending && hasContent && !attachments.hasFailedUploads }
  /// The chat of this objective is resting: its record is readable and the next message opens it.
  var isResting: Bool { !isLoading && sessions[objective.id]?.isChatActive != true }
  var compactableCount: Int { ObjectiveContextCompaction.sessionCount(objective) }

  func name(of id: String) -> String {
    participants.first { $0.id == id }?.name ?? strings.someone
  }

  func name(of recipient: CommanderRecipient) -> String {
    switch recipient {
    case .commander: return strings.commander
    case .member(let id): return name(of: id)
    case .everyone: return strings.everyone
    case .commodore: return strings.commodore
    }
  }

  func name(of address: CommanderAddress?) -> String? {
    switch address {
    case .commander: return strings.commander
    case .session(let id): return participants.first { $0.id == id }?.name
    case .role(let role): return role
    case nil: return nil
    }
  }

  // MARK: - Lifetime

  func setActive(_ active: Bool) {
    guard active != isActive else { return }
    guard active, canWrite else { deactivate(); return }
    isActive = true
    stops = [session.conversationEvents.subscribe(objective.commodoreId) { [weak self] event in
      guard let self else { return }
      switch event {
      case .opened: self.refresh(board: true)
      case .objective(_, let id, _, _) where id == self.objective.id: self.refresh(board: true)
      default: break
      }
    }]
    refresh(board: true, coalesce: false)
  }

  private func deactivate() {
    isActive = false
    stops.forEach { $0() }
    stops = []
    watchAgents?(); watchAgents = nil; watchedIds = []
    refreshTask?.cancel(); rebuildTask?.cancel(); rebuildTask = nil
    streams.values.forEach { $0.cancel() }; streams = [:]
    histories.values.forEach { $0.cancel() }; histories = [:]
    lost = []
    isReconnecting = false
  }

  private func revoke() {
    deactivate()
    journals = [:]; sessions = [:]; sent = []
    rows = []; pendingAsks = []
    isLoading = false
  }

  /// The board names the participants and the session list says who is reachable. Agent activity only
  /// needs the latter.
  func refresh(board: Bool, coalesce: Bool = true) {
    guard isActive else { return }
    refreshTask?.cancel()
    refreshTask = Task { [weak self] in
      if coalesce { try? await Task.sleep(for: .milliseconds(180)) }
      guard !Task.isCancelled, let self else { return }
      let session = self.session, owner = self.objective.commodoreId, id = self.objective.id
      let language = self.strings.isKorean ? "ko" : "en"
      async let list = try? session.getSessions()
      async let state = board ? try? ObjectiveStateTransport.makeFetcher(session: session)(owner, language) : nil
      let (sessions, response) = await (list, state)
      guard !Task.isCancelled, self.isActive, self.canWrite else { return }
      if let next = response?.objectives.first(where: { $0.id == id && $0.commodoreId == owner }) { self.objective = next }
      if let sessions { self.adopt(sessions) }
      else if self.journals.isEmpty { self.isLoading = false }
    }
  }

  private func roster() -> [CommanderParticipant] {
    let commander = CommanderParticipant(
      id: objective.id, name: strings.commander, member: nil,
      hasSession: objective.commander.started || objective.hasSession == true || sessions[objective.id] != nil,
      activity: sessions[objective.id]?.resolvedActivity)
    return [commander] + objective.members.map { member in
      CommanderParticipant(id: member.id, name: member.role.isEmpty ? strings.someone : member.role, member: member,
                           hasSession: member.sessionName != nil, activity: sessions[member.id]?.resolvedActivity)
    }
  }

  private func adopt(_ list: [AgentSessionInfo]) {
    let ids = Set([objective.id] + objective.members.map(\.id))
    sessions = Dictionary(list.filter { ids.contains($0.sessionId) }.map { ($0.sessionId, $0) }, uniquingKeysWith: { _, last in last })
    let next = roster()
    if next != participants { participants = next }
    if ids != watchedIds {
      watchAgents?()
      watchedIds = ids
      watchAgents = session.conversationEvents.watchAgents(ids) { [weak self] in self?.refresh(board: false) }
    }
    for id in Array(streams.keys) where !ids.contains(id) || sessions[id]?.isChatActive != true {
      streams.removeValue(forKey: id)?.cancel()
      lost.remove(id)
      journals[id]?.isLive = false
    }
    for id in Array(journals.keys) where !ids.contains(id) { journals[id] = nil }
    for participant in participants where participant.hasSession {
      if sessions[participant.id]?.isChatActive == true { follow(participant.id) }
      else if journals[participant.id] == nil { readHistory(participant.id) }
    }
    if !participants[0].hasSession { isLoading = false }
    rebuild()
  }

  private func readHistory(_ id: String) {
    guard histories[id] == nil else { return }
    histories[id] = Task { [weak self, session] in
      let journal = try? await session.commanderChatHistory(id)
      guard !Task.isCancelled, let self else { return }
      self.histories[id] = nil
      // A socket that opened meanwhile holds the newer and complete journal.
      if self.streams[id] == nil || self.journals[id] == nil, let journal { self.journals[id] = journal }
      if id == self.objective.id, self.streams[id] == nil { self.isLoading = false }
      self.rebuild()
    }
  }

  private func follow(_ id: String) {
    guard streams[id] == nil else { return }
    // The saved record fills the screen until the socket's own replay takes its place.
    if journals[id] == nil { readHistory(id) }
    streams[id] = Task { [weak self, session] in
      var failures = 0
      while !Task.isCancelled, session.isValid {
        var opened = false
        do {
          try await session.followCommanderChat(id) { [weak self] journal in
            guard let self, self.streams[id] != nil else { return }
            opened = true
            self.receive(journal)
          }
        } catch CommanderChatError.notActive {
          guard !Task.isCancelled else { return }
          self?.rested(id)
          return
        } catch {}
        guard !Task.isCancelled, session.isValid else { return }
        self?.lostConnection(id)
        failures = opened ? 0 : min(failures + 1, 4)
        try? await Task.sleep(for: .seconds(min(15, 1 << failures)))
      }
    }
  }

  private func receive(_ journal: CommanderJournal) {
    let id = journal.owner
    journals[id] = journal
    if lost.remove(id) != nil { isReconnecting = !lost.isEmpty }
    if id == objective.id { isLoading = false }
    rebuild()
  }

  private func rested(_ id: String) {
    streams[id] = nil
    journals[id]?.isLive = false
    if lost.remove(id) != nil { isReconnecting = !lost.isEmpty }
    if journals[id] == nil { readHistory(id) } else if id == objective.id { isLoading = false }
    rebuild()
  }

  private func lostConnection(_ id: String) {
    lost.insert(id)
    isReconnecting = true
    rebuild()
  }

  /// Deltas arrive far faster than they need drawing.
  private func rebuild() {
    guard rebuildTask == nil else { return }
    rebuildTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(60))
      guard !Task.isCancelled, let self else { return }
      self.rebuildTask = nil
      self.project()
    }
  }

  private func project() {
    let ordered = participants.compactMap { journals[$0.id] }
    let merged = CommanderTimeline.merge(ordered, sent: sent)
    let entries = merged.filter { $0.isConversation(commanderId: objective.id) }
    let told = merged.filter { entry in
      if case .message = entry.body { return entry.speaker == .commodore }
      return false
    }
    if told != directives { directives = told }
    let recorded = Set(ordered.flatMap(\.lines).map(\.id))
    sent.removeAll { recorded.contains($0.id) }

    let calendar = Calendar.current, now = Date()
    var previous: Double?
    var lastSpeaker: CommanderSpeaker?
    func isAnswer(_ entry: CommanderEntry) -> Bool {
      if case .participant = entry.speaker, case .message = entry.body { return true }
      return false
    }
    let several = entries.contains { isAnswer($0) && $0.speaker != .participant(objective.id) }
    let next = entries.map { entry -> CommanderTimelineRow in
      let shows = several && isAnswer(entry) && entry.speaker != lastSpeaker
      if isAnswer(entry) || entry.speaker == .human { lastSpeaker = entry.speaker }
      guard let at = entry.at else { return CommanderTimelineRow(entry: entry, divider: nil, showsSpeaker: shows) }
      defer { previous = at }
      return CommanderTimelineRow(entry: entry, divider: dividers.dayDivider(ms: at, after: previous, now: now, calendar: calendar),
                                  showsSpeaker: shows)
    }
    if next != rows { rows = next }
    let asks = ordered.flatMap { journal in journal.pendingAsks.map { CommanderPendingAsk(participantId: journal.owner, ask: $0) } }
      .filter { !closedAsks.contains($0.id) }
    if asks != pendingAsks { pendingAsks = asks }
    let cut = ordered.contains(where: \.truncated)
    if cut != isTruncated { isTruncated = cut }
  }

  // MARK: - Writing

  func address(_ recipient: CommanderRecipient) {
    guard !commanderOnly || recipient == .commander || recipient == .commodore else { return }
    let next = document.addressed(to: recipient, name: name(of: recipient))
    if !next.isIdentical(to: document) { document = next }
  }

  func send() {
    guard canSend else { return }
    let draft = draft
    if let problem = refusal(of: draft) { notice = Notice(text: problem, isError: true); return }
    dispatch(draft, from: document, withAttachments: true)
  }

  /// An OpenUI button inside a reply answers whoever showed it and leaves the composer alone.
  func sendReply(_ text: String, to participantId: String) {
    guard canWrite, !isSending else { return }
    let recipient: CommanderRecipient = participantId == objective.id ? .commander : .member(participantId)
    let draft = CommanderDraft(ComposerDocument(text).addressed(to: recipient, name: name(of: recipient)))
    if let problem = refusal(of: draft) { notice = Notice(text: problem, isError: true); return }
    dispatch(draft, from: nil, withAttachments: false)
  }

  func fillDraft(_ text: String) {
    document = ComposerDocument(text).addressed(to: draft.recipient, name: name(of: draft.recipient))
  }

  private func refusal(of draft: CommanderDraft) -> String? {
    switch draft.recipient {
    case .member, .everyone:
      if commanderOnly { return strings.objectiveDone }
    case .commander, .commodore: break
    }
    if draft.recipient == .everyone, !attachments.isEmpty { return strings.imagesNeedOneRecipient(strings.everyone) }
    // The board and Commodore routes refuse a message made of images alone or beyond their limit.
    if draft.wireText.isEmpty, draft.recipient == .commodore { return strings.sendFailed }
    let limit = draft.recipient == .commodore ? Self.commodoreMessageLimit : Self.messageLimit
    return draft.wireText.utf16.count > limit ? strings.tooLong(limit: limit) : nil
  }

  private func dispatch(_ draft: CommanderDraft, from source: ComposerDocument?, withAttachments: Bool) {
    isSending = true
    notice = nil
    let language = strings.isKorean ? "ko" : "en", objectiveId = objective.id, owner = objective.commodoreId
    let sendId = UUID()
    // An explicit send finishes even if the person leaves the screen.
    Task {
      defer { isSending = false }
      do {
        let images = withAttachments ? try await attachments.prepareAttachmentIdsForSend() : []
        guard canWrite else { return }
        var result = CommanderSendResult(humanId: nil, notified: nil, targets: nil)
        switch draft.recipient {
        case .commander, .member:
          var memberId: String?
          if case .member(let id) = draft.recipient { memberId = id }
          result = try await session.sendToCommander(
            objectiveId: objectiveId, memberId: memberId, text: draft.wireText, attachmentIds: images,
            plugins: draft.plugins, language: language, clientSendId: sendId)
        case .everyone:
          result = try await session.broadcastToObjective(
            objectiveId: objectiveId, text: draft.wireText, plugins: draft.plugins, language: language, clientSendId: sendId)
        case .commodore:
          try await session.sendToCommodore(
            owner, about: objectiveId, text: draft.wireText, references: draft.references, attachmentIds: images,
            language: language, clientSendId: sendId)
        }
        accept(draft, result: result, images: images, source: source)
      } catch {
        guard session.isValid else { return }
        fail(CommanderChatError(error))
      }
    }
  }

  private func accept(_ draft: CommanderDraft, result: CommanderSendResult, images: [String], source: ComposerDocument?) {
    let missed = (result.targets ?? []).filter { $0.outcome != "sent" }
    if let targets = result.targets, missed.count == targets.count {
      // Nobody received it, so the words stay in the composer.
      notice = Notice(text: deliveryNotice(missed) ?? strings.sendFailed, isError: true)
      return
    }
    // Words typed while it was on its way belong to the next message.
    if let source, document.isIdentical(to: source) { document = ComposerDocument() }
    if !draft.quotes.isEmpty {
      let sentIds = Set(draft.quotes.map(\.id))
      quotes.removeAll { sentIds.contains($0.id) }
    }
    attachments.releaseSent(images)
    if let humanId = result.humanId {
      var recipient: String?
      if case .member(let id) = draft.recipient { recipient = id }
      sent.append(CommanderEntry(
        id: "human:" + humanId, at: Date().timeIntervalSince1970 * 1000, owner: recipient ?? objective.id, speaker: .human,
        body: .message(CommanderMessage(text: draft.text, isPending: true, recipient: recipient, quotes: draft.quotes, attachmentIds: images))))
      rebuild()
    }
    if draft.recipient == .commodore { notice = Notice(text: strings.sentToCommodore, isError: false) }
    else if case .member(let id) = draft.recipient, result.notified == false {
      notice = Notice(text: strings.notCopied(name(of: id)), isError: false)
    } else if let text = deliveryNotice(missed) { notice = Notice(text: text, isError: false) }
    sentCount += 1
    // The first message opens a resting session; its socket can be followed from now on.
    refresh(board: false)
  }

  private func deliveryNotice(_ missed: [CommanderSendResult.Target]) -> String? {
    let skipped = missed.filter { $0.outcome == "skipped" }.map { name(of: $0.targetId) }
    let failed = missed.filter { $0.outcome != "skipped" }.map { name(of: $0.targetId) }
    let parts = [skipped.isEmpty ? nil : strings.skipped(skipped.joined(separator: ", ")),
                 failed.isEmpty ? nil : strings.unreached(failed.joined(separator: ", "))].compactMap { $0 }
    return parts.isEmpty ? nil : parts.joined(separator: " ")
  }

  private func fail(_ error: CommanderChatError) {
    let text: String
    switch error {
    case .notActive: text = strings.describe("chat_not_active", fallback: strings.sendFailed)
    case .rejected(let code): text = strings.describe(code, fallback: strings.sendFailed)
    case .unconfirmed: text = strings.sendUnconfirmed
    }
    notice = Notice(text: text, isError: true)
  }

  // MARK: - Stopping, answering, compacting

  func stop(_ participantId: String) {
    runStop { [session] in
      do { try await session.stopAgentTurn(participantId) }
      catch CommanderChatError.rejected(code: "chat_idle") { return .stopNone }
      catch CommanderChatError.notActive { return .stopNone }
      return nil
    }
  }

  func stopEveryone() {
    let id = objective.id, language = strings.isKorean ? "ko" : "en"
    runStop { [session] in
      let targets = try await session.stopObjectiveTurns(id, language: language).targets ?? []
      if targets.contains(where: { $0.outcome == "failed" }) { return .stopFailed }
      return !targets.isEmpty && targets.allSatisfy { $0.outcome == "skipped" } ? .stopNone : nil
    }
  }

  private enum StopNote { case stopNone, stopFailed }

  private func runStop(_ action: @escaping @MainActor () async throws -> StopNote?) {
    guard canWrite, !isStopping else { return }
    isStopping = true
    notice = nil
    Task {
      defer { isStopping = false }
      do {
        switch try await action() {
        case .stopNone?: notice = Notice(text: strings.stopNone, isError: false)
        case .stopFailed?: notice = Notice(text: strings.stopFailed, isError: true)
        case nil: break
        }
      } catch {
        guard session.isValid else { return }
        notice = Notice(text: strings.stopFailed, isError: true)
      }
      refresh(board: false)
    }
  }

  /// Returns why the answer did not go through, or `nil` once the session has it.
  func answer(_ pending: CommanderPendingAsk, _ choice: AgentChatReply.Choice) async -> String? {
    guard canWrite else { return strings.readOnly }
    guard !isAnswering else { return nil }
    if choice == .approve, !pending.ask.canApprove { return strings.planTruncated }
    isAnswering = true
    defer { isAnswering = false }
    let reply = AgentChatReply(askId: pending.ask.id, choice: choice)
    do {
      try await session.answerAgentAsk(pending.participantId, reply)
      settle(pending, outcome: reply.outcome)
      return nil
    } catch {
      switch CommanderChatError(error) {
      case .rejected(code: "ask_not_found"):
        // Someone else answered, or the turn ended. It is no longer the person's to decide.
        settle(pending, outcome: "closed")
        notice = Notice(text: strings.askGone, isError: true)
        return strings.askGone
      case .rejected(let code): return strings.describe(code, fallback: strings.answerFailed)
      case .notActive: return strings.describe("chat_not_active", fallback: strings.answerFailed)
      case .unconfirmed: return strings.answerFailed
      }
    }
  }

  private func settle(_ pending: CommanderPendingAsk, outcome: String) {
    closedAsks.insert(pending.id)
    journals[pending.participantId]?.settle(pending.ask.id, outcome: outcome)
    project()
  }

  func compact() {
    guard canWrite, !isCompacting, compactableCount > 0 else { return }
    isCompacting = true
    notice = nil
    Task {
      defer { isCompacting = false }
      do {
        let counts = try await ObjectiveContextCompaction.run(session: session, objectiveId: objective.id, strings: strings)
        notice = Notice(text: counts.summary(strings), isError: counts.requested == 0)
        refresh(board: false)
      } catch {
        guard session.isValid else { return }
        notice = Notice(text: ObjectiveContextCompaction.describe(error, strings: strings), isError: true)
      }
    }
  }
}

import Combine
import Foundation

extension ConsoleSessionHandle {
  func transcript(commodoreId: String, before: Int?, limit: Int) async throws -> Data {
    var payload: [String: Any] = ["commodoreId": commodoreId, "limit": limit]
    if let before { payload["before"] = before }
    return try await post(.transcript, body: JSONSerialization.data(withJSONObject: payload)).checkedBody()
  }

  func sendMessage(commodoreId: String, text: String, references: [ComposerReference] = [],
                   attachmentIds: [String] = [], threadObjectiveId: String? = nil, clientSendId: UUID) async throws -> Data {
    var bodyObject: [String: Any] = ["commodoreId": commodoreId, "text": text]
    if let threadObjectiveId { bodyObject["threadObjectiveId"] = threadObjectiveId }
    if !references.isEmpty { bodyObject["references"] = references.map(\.wire) }
    AttachmentPayload.applyingAttachmentIds(attachmentIds, to: &bodyObject)
    let payload = try JSONSerialization.data(withJSONObject: bodyObject)
    return try await post(.message, body: payload, clientSendId: clientSendId).checkedMessageBody()
  }

  func stopCommodoreTurn(commodoreId: String) async throws -> Data {
    let payload = try JSONSerialization.data(withJSONObject: ["commodoreId": commodoreId])
    return try await post(.commodoreStop, body: payload).checkedBody()
  }

  func retryCommodore(commodoreId: String) async throws -> Data {
    let payload = try JSONSerialization.data(withJSONObject: ["commodoreId": commodoreId])
    return try await post(.commodoreRetry, body: payload).checkedBody()
  }

  func retryCommodoreNewSession(commodoreId: String) async throws -> Data {
    let payload = try JSONSerialization.data(withJSONObject: ["commodoreId": commodoreId])
    return try await post(.commodoreRetryNewSession, body: payload).checkedBody()
  }

  func skipCommodoreFailed(commodoreId: String) async throws -> Data {
    let payload = try JSONSerialization.data(withJSONObject: ["commodoreId": commodoreId])
    return try await post(.commodoreSkipFailed, body: payload).checkedBody()
  }

  func clearCommodoreTranscript(commodoreId: String) async throws -> Data {
    let payload = try JSONSerialization.data(withJSONObject: ["commodoreId": commodoreId, "confirm": true])
    return try await post(.commodoreClear, body: payload).checkedBody()
  }

  // One structured attempt: returning from this call also closes its socket. Decode
  // off the main actor and await delivery before reading the next bounded frame.
  fileprivate nonisolated func readCommodoreEvents(
    _ emit: @escaping CommodoreEventHub.Emit,
    presence: @escaping CommodoreEventHub.EmitPresence,
    handoff: @escaping @MainActor @Sendable (PhoneObjectiveHandoffFrame) -> Void,
    archive: @escaping @MainActor @Sendable (ArchiveSocketSignal) -> Void,
    experiments: @escaping @MainActor @Sendable (Bool) -> Void,
    admiral: @escaping @MainActor @Sendable (Data) -> Void,
    quotaModelEvent: @escaping @MainActor @Sendable (String) -> Void = { _ in }
  ) async throws {
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    let payload = try await post(.eventsTicket, body: Data("{}".utf8)).checkedBody()
    let ticket = try JSONDecoder().decode(EventTicket.self, from: payload)
    try await receiveEvents(ticket: ticket.ticket) { frame in
      switch frame {
      case .opened: await emit(.opened)
      case .text(let bytes):
        var change: ArchiveSocketSignal?
        var devices: PresenceDevicesFrame?
        var delivery: PhoneObjectiveHandoffFrame?
        var admiralEnabledUpdate: Bool?
        var admiralPayload: Data?
        var quotaModelChannel: String?
        let events = try CommodoreEnvelope.decodeEvents(
          bytes,
          presence: { devices = $0 },
          handoff: { delivery = $0 },
          archive: { change = $0 },
          experiments: { admiralEnabledUpdate = $0 },
          admiral: { admiralPayload = $0 },
          quotaModelEvent: { quotaModelChannel = $0 }
        )
        if let delivery { await handoff(delivery) }
        if let devices { await presence(devices) }
        if let change { await archive(change) }
        if let admiralEnabledUpdate { await experiments(admiralEnabledUpdate) }
        if let admiralPayload { await admiral(admiralPayload) }
        if let quotaModelChannel { await quotaModelEvent(quotaModelChannel) }
        for event in events { await emit(event) }
      }
    }
  }
}

private struct EventTicket: Decodable { let ticket: String }

struct CommodoreEnvelope: Decodable {
  let event: ConversationEvent?
  private(set) var archive: ArchiveSocketSignal?
  private enum Key: String, CodingKey {
    case revision, total
    case event, data, commodoreId, op, objectiveId, objective, id, archived, recorded, removed, session, sessionId, executionMode
  }

  init(from decoder: Decoder) throws {
    let root = try decoder.container(keyedBy: Key.self)
    switch try root.decode(String.self, forKey: .event) {
    case "commodore":
      let data = try root.nestedContainer(keyedBy: Key.self, forKey: .data)
      if try data.decodeIfPresent(String.self, forKey: .op)?.hasPrefix("taskforce-") == true {
        // Never interpret a room frame as an individual conversation, even if it contains an owner.
        event = (try? root.decode(TaskForceEvent.self, forKey: .data)).map(ConversationEvent.taskForce)
      } else {
        event = data.contains(.commodoreId) ? .data(try root.decode(ConversationWireEvent.self, forKey: .data)) : nil
      }
    case "session:updated", "session:attention":
      // Do not route an agent payload as board content or as a journal entry.
      guard let data = try? root.nestedContainer(keyedBy: Key.self, forKey: .data),
            let session = try? data.nestedContainer(keyedBy: Key.self, forKey: .session),
            let id = try? session.decode(String.self, forKey: .sessionId), !id.isEmpty else { event = nil; return }
      event = .agentChanged(id)
    case "objective:archive-changed":
      event = nil
      guard let data = try? root.nestedContainer(keyedBy: Key.self, forKey: .data),
            let revision = try? data.decode(Int.self, forKey: .revision), revision >= 0,
            let total = try? data.decode(Int.self, forKey: .total), total >= 0, total <= Int(Int32.max) else { return }
      archive = .archiveChanged(revision: revision, total: total)
    case "objective:cluster-changed":
      event = nil
      if (try? root.nestedContainer(keyedBy: Key.self, forKey: .data)) != nil {
        archive = .clusterChanged(objectiveId: nil)
      }
    case "objectives:objective":
      let data = try root.nestedContainer(keyedBy: Key.self, forKey: .data)
      let owner = try data.decode(String.self, forKey: .commodoreId)
      let id = try data.decode(String.self, forKey: .objectiveId)
      guard !owner.isEmpty, !id.isEmpty else { event = nil; return }
      let op = try data.decode(String.self, forKey: .op)
      // Never publish board content through chat. Hide an unavailable target
      // immediately; only a fresh owner-scoped snapshot can show it again.
      var visible = false
      var executionMode: String? = nil
      if op == "upsert",
         let row = try? data.nestedContainer(keyedBy: Key.self, forKey: .objective) {
        executionMode = try? row.decodeIfPresent(String.self, forKey: .executionMode)
        if try row.decode(String.self, forKey: .id) == id,
           try row.decode(String.self, forKey: .commodoreId) == owner,
           try row.decodeIfPresent(Bool.self, forKey: .archived) != true,
           try row.decodeIfPresent(Bool.self, forKey: .recorded) != false {
          visible = try !row.contains(.removed) || row.decodeNil(forKey: .removed)
        }
      }
      event = .objective(
        commodoreId: owner,
        objectiveId: id,
        hidden: !visible,
        executionMode: op == "remove" ? nil : executionMode
      )
    default: event = nil
    }
  }

  /// Decodes one WebSocket text frame into zero or more hub events without adding a second socket.
  static func decodeEvents(_ bytes: Data, presence: (PresenceDevicesFrame) -> Void = { _ in },
                           handoff: (PhoneObjectiveHandoffFrame) -> Void = { _ in },
                           archive: (ArchiveSocketSignal) -> Void = { _ in },
                           experiments: (Bool) -> Void = { _ in },
                           admiral: (Data) -> Void = { _ in },
                           quotaModelEvent: (String) -> Void = { _ in }) throws -> [ConversationEvent] {
    var events: [ConversationEvent] = []
    if let root = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
       let name = root["event"] as? String {
      switch (name, root["data"]) {
      case ("models:roster-changed", _),
           ("model-roster:changed", _),
           ("cli-auth-changed", _),
           ("models:cli-runtimes:changed", _):
        quotaModelEvent(name)
        return []
      case ("settings:experiments", let dataObject as [String: Any]):
        if let exp = dataObject["experiments"] as? [String: Any],
           let num = exp["admiral"] as? NSNumber,
           CFGetTypeID(num) == CFBooleanGetTypeID() {
          experiments(num.boolValue)
        }
        return []
      case ("admiral", let dataObject?):
        if JSONSerialization.isValidJSONObject(dataObject),
           let payload = try? JSONSerialization.data(withJSONObject: dataObject) {
          admiral(payload)
        }
        return []
      case ("objectives:phone-handoff", _):
        handoff(PhoneObjectiveHandoffFrame(root))
        return []
      case ("presence:devices", _):
        presence(PresenceDevicesFrame(root))
        return []
      case ("approval:state", let dataObject?):
        if JSONSerialization.isValidJSONObject(dataObject),
           let payload = try? JSONSerialization.data(withJSONObject: dataObject) {
          return [.attention(.approvalState(payload))]
        }
        return []
      case ("objective-use:state", let dataObject?):
        if JSONSerialization.isValidJSONObject(dataObject),
           let payload = try? JSONSerialization.data(withJSONObject: dataObject) {
          return [.attention(.objectiveUseState(payload))]
        }
        return []
      case ("browser:state", let dataObject?):
        // Read off the main actor: this frame repeats every tab while a browser is driven.
        return RemoteControlWire.handoffs(object: dataObject).map { [.attention(.browserHandoffs($0))] } ?? []
      case ("computer-preview:state", let dataObject?):
        return RemoteControlWire.screenShare(object: dataObject).map { [.attention(.screenShareState($0))] } ?? []
      case ("approval:notice", let dataObject?):
        if JSONSerialization.isValidJSONObject(dataObject),
           let payload = try? JSONSerialization.data(withJSONObject: dataObject) {
          return [.attention(.approvalNotice(payload))]
        }
        return []
      case ("commodore", let dataObject?):
        if let decoded = try JSONDecoder().decode(CommodoreEnvelope.self, from: bytes).event {
          events.append(decoded)
        }
        if let dict = dataObject as? [String: Any],
           let op = dict["op"] as? String, op == "state",
           let commodoreId = dict["commodoreId"] as? String, !commodoreId.isEmpty,
           JSONSerialization.isValidJSONObject(dict),
           let payload = try? JSONSerialization.data(withJSONObject: dict) {
          let change = dict["change"] as? String
          events.append(.attention(.commodoreState(commodoreId: commodoreId, change: change, data: payload)))
        }
        return events
      default:
        break
      }
    }
    let decoded = try JSONDecoder().decode(CommodoreEnvelope.self, from: bytes)
    if let change = decoded.archive { archive(change) }
    if let event = decoded.event { events.append(event) }
    return events
  }
}

struct ConversationSendRejected: Error {
  /// A chip names something that was removed, renamed away or switched off.
  var staleReference = false
}

extension ConsoleJSONResponse {
  // Only errors returned before transcriptAppend establish a definite rejection.
  // Neither arbitrary HTTP errors nor message text can establish non-delivery.
  func checkedMessageBody() throws -> Data {
    struct Rejection: Decodable { let error: String }
    if [400, 404, 409, 413].contains(status),
       let reason = try? JSONDecoder().decode(Rejection.self, from: body).error {
      switch (status, reason) {
      case (400, "invalid_request"), (409, "commodore_disabled"), (409, "commodore_inactive"):
        throw ConversationSendRejected()
      case (404, "unknown_commodore"), (409, "unknown_objective"), (409, "objective_owner_mismatch"),
           (409, "commodore_unavailable"), (409, "self_target"), (409, "plugin_not_found"),
           (409, "invalid_context_reference"):
        throw ConversationSendRejected(staleReference: true)
      case (400, let code) where code.hasPrefix("attachment_"),
           (409, let code) where code.hasPrefix("attachment_"),
           (413, let code) where code.hasPrefix("attachment_"):
        throw ConversationSendRejected()
      default: break
      }
    }
    return try checkedBody()
  }
}

private extension ConsoleJSONResponse {
  func checkedBody() throws -> Data {
    switch status {
    case 200...299: return body
    case 429: throw ConsoleClientError.rateLimited(retryAfterSeconds: nil)
    case 503: throw ConsoleClientError.serverBusy(retryAfterSeconds: nil)
    default: throw ConsoleClientError.httpStatus(status)
    }
  }
}

/// Per-scene barrier, not a per-roster revision. A normal new message changes
/// the list epoch but must neither reset the composer nor restart the transcript.
@MainActor
final class ConversationWindow: ObservableObject {
  @Published private(set) var activation: UUID?
  private weak var owner: ConsoleSessionHandle?
  private var floor: UInt64 = 0
  private var release: (() -> Void)?

  func resume(_ session: ConsoleSessionHandle, acquire: () -> () -> Void,
              current: () -> (ConsoleSessionHandle?, RosterValidation?)) {
    if activation != nil, owner === session { return }
    pause()
    guard session.isValid, session.accessGrade == .full, current().0 === session else { return }
    let end = acquire()
    // A first lease synchronously sends GAP. Another active scene may instead
    // retain a verified generation. The login's initial 0/verified is never enough.
    let (handle, stamp) = current()
    guard handle === session, session.isValid, let stamp else { end(); return }
    floor = max(1, stamp.epoch)
    owner = session
    release = end
    activation = UUID()
  }

  func pause() {
    guard activation != nil else { return }
    activation = nil
    owner = nil
    let end = release
    release = nil
    end?()
  }

  func phase(for turn: UUID?, session: ConsoleSessionHandle, rendered: RosterValidation?,
             current: ConsoleSessionHandle?, validation: RosterValidation?, rowsMatch: Bool) -> RosterValidationPhase? {
    guard let turn, turn == activation, session === owner, current === session,
          current?.sessionKey == session.sessionKey, session.isValid, session.accessGrade == .full,
          let rendered, rendered == validation, rendered.epoch >= floor, rowsMatch else { return nil }
    return rendered.phase
  }
}

/// Owned by one immutable login. Only list roots keep the socket alive; an
/// active chat subscribes synchronously and always reads its own fresh page.
@MainActor
final class CommodoreEventHub {
  typealias Emit = @MainActor @Sendable (ConversationEvent) -> Void
  typealias EmitPresence = @MainActor @Sendable (PresenceDevicesFrame) -> Void
  typealias Connect = @MainActor (ConsoleSessionHandle, @escaping Emit, @escaping EmitPresence) async throws -> Void

  let presence = PresenceDeviceListTracker()
  let handoffs: PhoneObjectiveHandoffStore

  private weak var session: ConsoleSessionHandle?
  private let connect: Connect?
  private let retry: @Sendable (Int) async throws -> Void
  private var leases = Set<UUID>()
  private var agentObservers: [UUID: (ids: Set<String>, refresh: @MainActor () -> Void)] = [:]

  func watchAgents(_ ids: Set<String>, refresh: @escaping @MainActor () -> Void) -> () -> Void {
    guard allowed else { return {} }
    let token = UUID()
    agentObservers[token] = (ids, refresh)
    return { [weak self] in self?.agentObservers[token] = nil }
  }

  // Nil signals a readiness change. Room observers do not acquire a transport lease.
  private var roomObservers: [UUID: @MainActor (TaskForceEvent?) -> Void] = [:]

  func watchTaskForces(_ receive: @escaping @MainActor (TaskForceEvent?) -> Void) -> () -> Void {
    guard allowed else { return {} }
    let token = UUID()
    roomObservers[token] = receive
    return { [weak self] in self?.roomObservers[token] = nil }
  }

  private func notifyRooms(_ event: TaskForceEvent? = nil) {
    for token in roomObservers.keys where allowed { roomObservers[token]?(event) }
  }

  // Search observes the same foreground connection without owning a lease.
  private var archiveObservers: [UUID: @MainActor (ArchiveSocketSignal) -> Void] = [:]

  func watchArchiveSearch(_ receive: @escaping @MainActor (ArchiveSocketSignal) -> Void) -> () -> Void {
    guard allowed else { return {} }
    let token = UUID()
    archiveObservers[token] = receive
    return { [weak self] in self?.archiveObservers[token] = nil }
  }

  private func notifyArchive(_ signal: ArchiveSocketSignal) {
    for token in archiveObservers.keys where allowed { archiveObservers[token]?(signal) }
  }

  private var experimentsObservers: [UUID: @MainActor (Bool) -> Void] = [:]

  func watchExperiments(_ receive: @escaping @MainActor (Bool) -> Void) -> () -> Void {
    guard allowed else { return {} }
    let token = UUID()
    experimentsObservers[token] = receive
    return { [weak self] in self?.experimentsObservers[token] = nil }
  }

  private func notifyExperiments(_ admiralEnabled: Bool) {
    for token in experimentsObservers.keys where allowed { experimentsObservers[token]?(admiralEnabled) }
  }

  // Nil signals socket readiness transition (reconnected / gap).
  private var admiralObservers: [UUID: @MainActor (Data?) -> Void] = [:]

  func watchAdmiral(_ receive: @escaping @MainActor (Data?) -> Void) -> () -> Void {
    guard allowed else { return {} }
    let token = UUID()
    admiralObservers[token] = receive
    return { [weak self] in self?.admiralObservers[token] = nil }
  }

  private func notifyAdmiral(_ payload: Data? = nil) {
    for token in admiralObservers.keys where allowed { admiralObservers[token]?(payload) }
  }

  private var quotaModelObservers: [UUID: @MainActor (String) -> Void] = [:]

  func watchQuotaAndModelEvents(_ receive: @escaping @MainActor (String) -> Void) -> () -> Void {
    guard allowed else { return {} }
    let token = UUID()
    quotaModelObservers[token] = receive
    return { [weak self] in self?.quotaModelObservers[token] = nil }
  }

  private func notifyQuotaModelEvent(_ channel: String) {
    for token in quotaModelObservers.keys where allowed { quotaModelObservers[token]?(channel) }
  }

  private var subscribers: [UUID: (id: String, receive: Emit)] = [:]
  private var attentionSubscribers: [UUID: Emit] = [:]
  private var loop: Task<Void, Never>?
  private var reconnectDelay: Task<Void, Error>?
  private var attempt: UUID?
  private var ready = false
  var isReady: Bool { ready && allowed }
  // Only sequence watermarks, never a transcript or a live delta.
  private var cleared: [String: Int] = [:]
  private var changed: [String: Int] = [:]
  let outbox = ConversationOutbox()
  private var detach: (@Sendable () -> Void)?

  init(session: ConsoleSessionHandle,
       connect: Connect? = nil,
       retry: @escaping @Sendable (Int) async throws -> Void = { failures in
         try await Task.sleep(for: .seconds(min(15, 1 << min(failures, 4))))
       }) {
    self.session = session
    self.handoffs = PhoneObjectiveHandoffStore(session: session)
    self.connect = connect
    self.retry = retry
    detach = session.onInvalidate { [weak self] in
      Task { @MainActor in self?.invalidate() }
    }
  }

  deinit { loop?.cancel(); detach?() }

  private var allowed: Bool { session?.isValid == true && session?.accessGrade == .full }

  func acquireForeground() -> () -> Void {
    guard allowed else { return {} }
    let token = UUID()
    leases.insert(token)
    if leases.count == 1 {
      // The chat may have just joined on this appearance. Only the roster
      // needs an initial gap; do not cancel the chat's fresh page request.
      session?.reportRosterEvent(.gap)
      // A fast resume must wait for the cancelled transport's defer to run.
      let previous = loop
      loop = Task { [weak self] in
        await previous?.value
        guard !Task.isCancelled else { return }
        await self?.run()
      }
    }
    return { [weak self] in
      guard let self, self.leases.remove(token) != nil, self.leases.isEmpty else { return }
      self.loop?.cancel()
      self.gap()
    }
  }

  private func invalidate() {
    attempt = nil
    presence.reset()
    handoffs.dismiss()
    loop?.cancel()
    leases.removeAll()
    subscribers.removeAll()
    attentionSubscribers.removeAll()
    agentObservers.removeAll()
    roomObservers.removeAll()
    archiveObservers.removeAll()
    experimentsObservers.removeAll()
    admiralObservers.removeAll()
    quotaModelObservers.removeAll()
    outbox.removeAll()
  }

  func subscribe(_ id: String, receive: @escaping Emit) -> () -> Void {
    guard allowed else { return {} }
    let token = UUID()
    subscribers[token] = (id, receive)
    return { [weak self] in self?.subscribers[token] = nil }
  }

  func subscribeAttention(_ receive: @escaping Emit) -> () -> Void {
    guard allowed else { return {} }
    let token = UUID()
    attentionSubscribers[token] = receive
    return { [weak self] in self?.attentionSubscribers[token] = nil }
  }

  private func run() async {
    var failures = 0
    while !Task.isCancelled, !leases.isEmpty, allowed, let session {
      let token = UUID()
      attempt = token
      do {
        let emit: Emit = { [weak self] event in
          guard let self, self.attempt == token, self.allowed, !Task.isCancelled else { return }
          self.consume(event)
        }
        let emitPresence: EmitPresence = { [weak self] frame in
          guard let self, self.attempt == token, self.isReady, !Task.isCancelled else { return }
          self.presence.applyFrame(frame)
        }
        if let connect {
          try await connect(session, emit, emitPresence)
        } else {
          try await session.readCommodoreEvents(
            emit,
            presence: emitPresence,
            handoff: { [weak self] frame in
              guard let self, self.attempt == token, self.isReady, !Task.isCancelled else { return }
              self.handoffs.receive(frame)
            },
            archive: { [weak self] signal in
              guard let self, self.attempt == token, self.isReady, !Task.isCancelled else { return }
              self.notifyArchive(signal)
            },
            experiments: { [weak self] admiralEnabled in
              guard let self, self.attempt == token, self.isReady, !Task.isCancelled else { return }
              self.notifyExperiments(admiralEnabled)
            },
            admiral: { [weak self] payload in
              guard let self, self.attempt == token, self.isReady, !Task.isCancelled else { return }
              self.notifyAdmiral(payload)
            },
            quotaModelEvent: { [weak self] channel in
              guard let self, self.attempt == token, self.isReady, !Task.isCancelled else { return }
              self.notifyQuotaModelEvent(channel)
            }
          )
        }
      } catch {
        // A ticket error is not evidence that a particular owner was removed.
        // HTTP 401 is handled by the session, not the reconnect loop.
      }
      guard !Task.isCancelled, attempt == token, allowed else { return }
      if ready { failures = 0 }
      gap()
      let delay = Task { [retry, failures] in try await retry(failures) }
      reconnectDelay = delay
      let result = await withTaskCancellationHandler { await delay.result } onCancel: { delay.cancel() }
      reconnectDelay = nil
      if case .failure = result, !delay.isCancelled { return }
      failures = min(failures + 1, 4)
    }
  }

  // During GAP the coordinator cannot refresh. Wake only the existing delay;
  // never interrupt an in-flight connection or start a second socket.
  func retryConnection() {
    guard allowed, !leases.isEmpty, !ready else { return }
    reconnectDelay?.cancel()
  }

  private func gap() {
    attempt = nil
    ready = false
    presence.reset()
    handoffs.dismiss()
    session?.reportRosterEvent(.gap)
    notifyArchive(.connectionGap)
    for sub in subscribers.values { sub.receive(.gap) }
    for sub in attentionSubscribers.values { sub(.gap) }
    notifyRooms()
    notifyAdmiral(nil)
  }

  private func consume(_ event: ConversationEvent) {
    switch event {
    case .opened:
      guard !ready else { return }
      ready = true
      session?.reportRosterEvent(.ready)
      session?.referenceModes.refresh()
      for sub in subscribers.values { sub.receive(.opened) }
      for sub in attentionSubscribers.values { sub(.opened) }
      notifyRooms()
      if isReady {
        notifyArchive(.reconnected)
        notifyAdmiral(nil)
        notifyQuotaModelEvent("reconnected")
      }
    case .taskForce(let payload):
      if isReady { notifyRooms(payload) }
    case .agentChanged(let id):
      guard isReady else { return }
      for observer in agentObservers.values where observer.ids.contains(id) { observer.refresh() }
    case .objective(let owner, let objectiveId, _, let executionMode):
      guard ready else { return }
      session?.referenceModes.update(objectiveId, mode: executionMode)
      for sub in subscribers.values where sub.id == owner { sub.receive(event) }
      for sub in attentionSubscribers.values { sub(event) }
    case .data(let wire):
      guard ready, !wire.commodoreId.isEmpty else { return }
      report(wire)
      for sub in subscribers.values where sub.id == wire.commodoreId { sub.receive(event) }
      if wire.op == "removing" || wire.op == "removed" {
        for sub in attentionSubscribers.values { sub(event) }
      }
      // The original conversation may have left the screen before the echo arrived.
      if wire.op == "transcript", let entry = wire.entry, entry.kind == "message",
         entry.seq > clearBoundary(for: wire.commodoreId), let raw = wire.clientSendId, let id = UUID(uuidString: raw) {
        outbox.confirm(id, owner: wire.commodoreId)
      }
    case .attention:
      guard ready else { return }
      for sub in attentionSubscribers.values { sub(event) }
    case .gap: gap()
    }
  }

  private func report(_ wire: ConversationWireEvent) {
    let id = wire.commodoreId
    switch wire.op {
    case "removing", "removed":
      outbox.remove(id)
      session?.reportRosterEvent(wire.op == "removed" ? .removed : .notFound, commodoreId: id)
    case "transcript":
      if let entry = wire.entry { confirmed(entry, for: id) }
    case "run": session?.reportRosterEvent(.changed, commodoreId: id)
    case "state":
      if let boundary = wire.state?.transcriptClearedThrough, advanceClear(boundary, for: id) { return }
      switch wire.change {
      case "clear" where wire.state?.transcriptClearedThrough == nil:
        outbox.remove(id)
        session?.reportRosterEvent(.cleared, commodoreId: id)
      case "created", "alias", "theaters", "order", "run": session?.reportRosterEvent(.changed, commodoreId: id)
      default: break
      }
    default: break
    }
  }

  func confirmed(_ entry: ConversationTranscriptEntry, for id: String) {
    guard entry.kind == "message" || entry.kind == "text",
          entry.seq > max(changed[id] ?? 0, cleared[id] ?? 0) else { return }
    changed[id] = entry.seq
    session?.reportRosterEvent(.changed, commodoreId: id)
  }

  func clearBoundary(for id: String) -> Int { cleared[id] ?? 0 }

  @discardableResult
  func advanceClear(_ boundary: Int, for id: String) -> Bool {
    guard boundary > (cleared[id] ?? 0) else { return false }
    outbox.remove(id)
    cleared[id] = boundary
    session?.reportRosterEvent(.cleared, commodoreId: id)
    return true
  }

  func denied(_ code: Int, for id: String) {
    guard code == 403 || code == 404 else { return }
    outbox.remove(id)
    session?.reportRosterEvent(code == 403 ? .forbidden : .notFound, commodoreId: id)
  }
}

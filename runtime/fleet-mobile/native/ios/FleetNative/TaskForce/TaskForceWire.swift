import Foundation

struct TaskForceSpeaker: Equatable, Sendable, Decodable {
  let kind: String
  let commodoreId: String?
  let code: String?
}

struct TaskForceCounts: Equatable, Sendable, Decodable {
  var person: Int = 0
  var commodore: Int = 0
}

struct TaskForceChain: Equatable, Sendable, Decodable {
  struct Pause: Equatable, Sendable, Decodable {
    let seq: Int
    let targets: [String]
  }
  let count: Int
  let limit: Int?
  let paused: Bool
  let pause: Pause?
}

struct TaskForceOutcome: Equatable, Sendable, Decodable {
  enum Kind: String, Sendable, Decodable { case spoke, silent, failed }
  let outcome: Kind
  let at: Int
}

struct TaskForceJudging: Equatable, Sendable, Decodable {
  let taskforceId: String?
  let judging: [String]
  let reviewing: [String]
  let outcomes: [String: TaskForceOutcome]
  let at: Int

  init(taskforceId: String? = nil, judging: [String], reviewing: [String]? = nil,
       outcomes: [String: TaskForceOutcome] = [:], at: Int) {
    self.taskforceId = taskforceId
    self.judging = judging
    self.reviewing = reviewing?.filter(Set(judging).contains) ?? judging
    self.outcomes = outcomes
    self.at = at
  }

  private enum Key: CodingKey { case taskforceId, judging, reviewing, outcomes, at }
  init(from decoder: Decoder) throws {
    let row = try decoder.container(keyedBy: Key.self)
    try self.init(taskforceId: row.decodeIfPresent(String.self, forKey: .taskforceId),
                  judging: row.decode([String].self, forKey: .judging),
                  reviewing: row.decodeIfPresent([String].self, forKey: .reviewing),
                  outcomes: row.decodeIfPresent([String: TaskForceOutcome].self, forKey: .outcomes) ?? [:],
                  at: row.decode(Int.self, forKey: .at))
    guard validIDs(judging), at >= 0 else { throw TaskForceFailure.invalid }
  }
}

struct TaskForcePreview: Equatable, Sendable, Decodable {
  let at: Int
  let text: String
  var seq: Int?
  var speaker: TaskForceSpeaker?
}

struct TaskForceSummary: Identifiable, Equatable, Sendable {
  let id: String
  var name: String
  var topic: String
  var members: [String]
  let createdAt: Int
  var lastSeq: Int
  var judging: [String]
  var preview: TaskForcePreview?
  var counts = TaskForceCounts()
  var chainPaused = false
  var chain: TaskForceChain?
  var status: TaskForceJudging?
  var unreadCount = 0

  mutating func applyStatus(_ update: TaskForceJudging) {
    guard update.at >= (status?.at ?? -1) else { return }
    status = update
    judging = chainPaused ? [] : update.judging
  }

  mutating func append(_ entry: TaskForceEntry) {
    guard entry.seq >= lastSeq else { return }
    if entry.seq > lastSeq {
      if isCountableTaskforceReply(entry) { counts.commodore += 1 }
      if entry.kind == "person" { counts.person += 1 }
    }
    lastSeq = entry.seq
    guard (entry.kind != "system" && !entry.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      || (entry.code == "created" && preview == nil) else { return }
    preview = TaskForcePreview(at: entry.at, text: entry.text, seq: entry.seq,
      speaker: TaskForceSpeaker(kind: entry.kind, commodoreId: entry.commodoreId, code: entry.code))
  }
}

struct TaskForceAction: Equatable, Sendable, Decodable {
  let objectiveId: String
  let title: String
}

struct TaskForcePostImage: Encodable, Equatable, Sendable {
  let name: String
  let mime: String
  let dataBase64: String
}

struct TaskForceLedgerImage: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let mime: String
  let name: String
  let size: Int

  private enum CodingKeys: String, CodingKey { case id, mime, name, size }

  init(id: String, mime: String, name: String, size: Int) {
    self.id = id
    self.mime = mime
    self.name = name
    self.size = size
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decodeIfPresent(String.self, forKey: .id) ?? ""
    mime = try container.decodeIfPresent(String.self, forKey: .mime) ?? "image/png"
    name = try container.decode(String.self, forKey: .name)
    size = try container.decodeIfPresent(Int.self, forKey: .size) ?? 0
  }
}

struct TaskForceEntry: Identifiable, Equatable, Sendable {
  let seq: Int
  let at: Int
  let kind: String
  let commodoreId: String?
  let code: String?
  let text: String
  let mentions: [String]
  let actions: [TaskForceAction]
  let images: [TaskForceLedgerImage]
  let replyTo: Int?
  let respondingTo: Int?
  let supersedes: Int?
  let previousTopic: String?
  let deferred: Bool?
  let admiralDelegationId: String?
  var imageNames: [String] { images.map(\.name) }
  var id: Int { seq }

  init(
    seq: Int,
    at: Int,
    kind: String,
    commodoreId: String?,
    code: String?,
    text: String,
    mentions: [String],
    actions: [TaskForceAction],
    imageNames: [String] = [],
    images: [TaskForceLedgerImage]? = nil,
    replyTo: Int? = nil,
    respondingTo: Int? = nil,
    supersedes: Int? = nil,
    previousTopic: String? = nil,
    deferred: Bool? = nil,
    admiralDelegationId: String? = nil
  ) {
    self.seq = seq
    self.at = at
    self.kind = kind
    self.commodoreId = commodoreId
    self.code = code
    self.text = text
    self.mentions = mentions
    self.actions = actions
    self.replyTo = replyTo
    self.respondingTo = respondingTo
    self.supersedes = supersedes
    self.previousTopic = previousTopic
    self.deferred = deferred
    self.admiralDelegationId = admiralDelegationId
    if let images {
      self.images = images
    } else {
      self.images = imageNames.enumerated().map { idx, name in
        TaskForceLedgerImage(id: "legacy-\(idx)", mime: "image/png", name: name, size: 0)
      }
    }
  }
}

struct TaskForcePage: Equatable, Sendable {
  let room: TaskForceSummary
  let entries: [TaskForceEntry]
  let hasMore: Bool
  let judgingAt: Int
}

struct TaskForceReceipt: Equatable, Sendable {
  let room: TaskForceSummary
  let entry: TaskForceEntry
}

enum TaskForceEvent: Equatable, Sendable {
  case state(TaskForceSummary)
  case ledger(id: String, entry: TaskForceEntry, clientSendId: UUID?)
  case judging(id: String, status: TaskForceJudging)
  case removed(id: String)
}

enum TaskForceFailure: Error { case unavailable, invalid, failed }

protocol TaskForceAPI: Sendable {
  func list() async throws -> [TaskForceSummary]
  func read(id: String, before: Int?) async throws -> TaskForcePage
  func post(
    id: String,
    text: String,
    mentions: [String],
    images: [TaskForcePostImage],
    supersedes: Int?,
    clientSendId: UUID
  ) async throws -> TaskForceReceipt
  func loadImage(taskforceId: String, seq: Int, imageId: String) async throws -> Data
}

extension TaskForceAPI {
  func loadImage(taskforceId: String, seq: Int, imageId: String) async throws -> Data {
    throw TaskForceFailure.unavailable
  }
}

private func validID(_ id: String) -> Bool {
  UUID(uuidString: id)?.uuidString.lowercased() == id
}

private func validIDs(_ ids: [String]) -> Bool {
  ids.count <= 32 && Set(ids).count == ids.count && ids.allSatisfy(validID)
}

// List rows carry a judging array; state frames and receipts carry a snapshot instead.
extension TaskForceSummary: Decodable {
  private enum Key: CodingKey { case id, name, topic, members, createdAt, lastSeq, judging, preview, counts, chain, chainPaused }

  init(from decoder: Decoder) throws {
    let row = try decoder.container(keyedBy: Key.self)
    id = try row.decode(String.self, forKey: .id)
    name = try row.decode(String.self, forKey: .name)
    topic = try row.decode(String.self, forKey: .topic)
    members = try row.decode([String].self, forKey: .members)
    createdAt = try row.decode(Int.self, forKey: .createdAt)
    lastSeq = try row.decode(Int.self, forKey: .lastSeq)
    preview = try row.decodeIfPresent(TaskForcePreview.self, forKey: .preview)
    counts = try row.decodeIfPresent(TaskForceCounts.self, forKey: .counts) ?? TaskForceCounts()
    chain = try row.decodeIfPresent(TaskForceChain.self, forKey: .chain)
    chainPaused = try row.decodeIfPresent(Bool.self, forKey: .chainPaused) ?? chain?.paused ?? false
    if let ids = try? row.decode([String].self, forKey: .judging) {
      judging = ids
    } else {
      status = try row.decodeIfPresent(TaskForceJudging.self, forKey: .judging)
      judging = status?.judging ?? []
    }
    guard validID(id), validIDs(members), validIDs(judging), !name.isEmpty,
          createdAt >= 0, lastSeq >= 0 else { throw TaskForceFailure.invalid }
  }
}

extension TaskForceEntry: Decodable {
  private enum Key: CodingKey {
    case seq, at, speaker, text, mentions, actions, images
    case replyTo, respondingTo, supersedes, previousTopic, deferred, admiralDelegationId
  }

  init(from decoder: Decoder) throws {
    let row = try decoder.container(keyedBy: Key.self)
    let speaker = try row.decode(TaskForceSpeaker.self, forKey: .speaker)
    seq = try row.decode(Int.self, forKey: .seq)
    at = try row.decode(Int.self, forKey: .at)
    text = try row.decode(String.self, forKey: .text)
    mentions = try row.decodeIfPresent([String].self, forKey: .mentions) ?? []
    actions = try row.decodeIfPresent([TaskForceAction].self, forKey: .actions) ?? []
    images = try row.decodeIfPresent([TaskForceLedgerImage].self, forKey: .images) ?? []
    replyTo = try row.decodeIfPresent(Int.self, forKey: .replyTo)
    respondingTo = try row.decodeIfPresent(Int.self, forKey: .respondingTo)
    supersedes = try row.decodeIfPresent(Int.self, forKey: .supersedes)
    previousTopic = try row.decodeIfPresent(String.self, forKey: .previousTopic)
    deferred = try row.decodeIfPresent(Bool.self, forKey: .deferred)
    admiralDelegationId = try row.decodeIfPresent(String.self, forKey: .admiralDelegationId)
    kind = speaker.kind
    commodoreId = speaker.commodoreId
    code = speaker.code
    guard seq >= 0, at >= 0, validIDs(mentions) else { throw TaskForceFailure.invalid }
    switch kind {
    case "admiral" where commodoreId == nil && code == nil: break
    case "person" where commodoreId == nil && code == nil: break
    case "commodore" where validID(commodoreId ?? "") && code == nil: break
    case "system" where code != nil && commodoreId == nil: break
    default: throw TaskForceFailure.invalid
    }
  }
}

// Decode only a taskforce payload routed here by the shared commodore event hub.
extension TaskForceEvent: Decodable {
  private enum Key: CodingKey { case op, taskforceId, state, entry, clientSendId }

  init(from decoder: Decoder) throws {
    let row = try decoder.container(keyedBy: Key.self)
    let id = try row.decode(String.self, forKey: .taskforceId)
    guard validID(id) else { throw TaskForceFailure.invalid }
    switch try row.decode(String.self, forKey: .op) {
    case "taskforce-state":
      let room = try row.decode(TaskForceSummary.self, forKey: .state)
      guard room.id == id else { throw TaskForceFailure.invalid }
      self = .state(room)
    case "taskforce-ledger":
      self = .ledger(id: id, entry: try row.decode(TaskForceEntry.self, forKey: .entry),
                     clientSendId: try row.decodeIfPresent(UUID.self, forKey: .clientSendId))
    case "taskforce-judging":
      self = .judging(id: id, status: try TaskForceJudging(from: decoder))
    case "taskforce-removed": self = .removed(id: id)
    default: throw TaskForceFailure.invalid
    }
  }
}

struct TaskForceWire: TaskForceAPI {
  enum Route: Sendable { case list, read, post }
  // Bound to a single pinned login. The send UUID correlates echoes, not retries.
  let request: @Sendable (Route, Data, UUID?) async throws -> (status: Int, body: Data)
  let imageFetcher: (@Sendable (String, Int, String) async throws -> Data)?

  init(
    request: @escaping @Sendable (Route, Data, UUID?) async throws -> (status: Int, body: Data),
    imageFetcher: (@Sendable (String, Int, String) async throws -> Data)? = nil
  ) {
    self.request = request
    self.imageFetcher = imageFetcher
  }

  private func fetch<T: Decodable>(_ route: Route, _ input: some Encodable, send: UUID? = nil) async throws -> T {
    try Task.checkCancellation()
    let reply = try await request(route, JSONEncoder().encode(input), send)
    try Task.checkCancellation()
    switch reply.status {
    case 200:
      do { return try JSONDecoder().decode(T.self, from: reply.body) }
      catch { throw TaskForceFailure.invalid }
    case 401, 403, 404: throw TaskForceFailure.unavailable
    case 400: throw TaskForceFailure.invalid
    default: throw TaskForceFailure.failed
    }
  }

  func list() async throws -> [TaskForceSummary] {
    struct Rows: Decodable { let taskforces: [TaskForceSummary] }
    let rows: Rows = try await fetch(.list, [String: String]())
    guard Set(rows.taskforces.map(\.id)).count == rows.taskforces.count else { throw TaskForceFailure.invalid }
    return rows.taskforces
  }

  func read(id: String, before: Int?) async throws -> TaskForcePage {
    struct Query: Encodable { let taskforceId: String; let before: Int? }
    struct Page: Decodable {
      var taskforce: TaskForceSummary
      let judging: TaskForceJudging
      let entries: [TaskForceEntry]
      let hasMore: Bool
    }
    guard validID(id), before ?? 0 >= 0 else { throw TaskForceFailure.invalid }
    var page: Page = try await fetch(.read, Query(taskforceId: id, before: before))
    guard page.taskforce.id == id, page.judging.taskforceId == id, validIDs(page.judging.judging),
          page.judging.at >= 0, !page.hasMore || !page.entries.isEmpty else { throw TaskForceFailure.invalid }
    var previous = -1
    for entry in page.entries {
      guard entry.seq > previous, entry.seq < (before ?? Int.max), entry.seq <= page.taskforce.lastSeq
      else { throw TaskForceFailure.invalid }
      previous = entry.seq
    }
    page.taskforce.applyStatus(page.judging)
    return TaskForcePage(room: page.taskforce, entries: page.entries, hasMore: page.hasMore, judgingAt: page.judging.at)
  }

  func post(
    id: String,
    text: String,
    mentions: [String],
    images: [TaskForcePostImage],
    supersedes: Int?,
    clientSendId: UUID
  ) async throws -> TaskForceReceipt {
    struct Message: Encodable {
      let taskforceId: String
      let text: String
      let mentions: [String]?
      let images: [TaskForcePostImage]?
      let supersedes: Int?
    }
    struct Reply: Decodable { let taskforce: TaskForceSummary; let entry: TaskForceEntry }
    let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard validID(id), !body.isEmpty, body.utf16.count <= 16_000, validIDs(mentions), images.count <= 15
    else { throw TaskForceFailure.invalid }
    let message = Message(
      taskforceId: id,
      text: body,
      mentions: mentions.isEmpty ? nil : mentions,
      images: images.isEmpty ? nil : images,
      supersedes: supersedes
    )
    let reply: Reply = try await fetch(.post, message, send: clientSendId)
    guard reply.taskforce.id == id, reply.entry.kind == "person", reply.entry.text == body,
          reply.entry.seq == reply.taskforce.lastSeq, reply.entry.mentions == mentions,
          reply.entry.supersedes == supersedes,
          Set(mentions).isSubset(of: reply.taskforce.members) else { throw TaskForceFailure.invalid }
    return TaskForceReceipt(room: reply.taskforce, entry: reply.entry)
  }

  func loadImage(taskforceId: String, seq: Int, imageId: String) async throws -> Data {
    guard validID(taskforceId), seq >= 0, !imageId.isEmpty, let imageFetcher else {
      throw TaskForceFailure.unavailable
    }
    return try await imageFetcher(taskforceId, seq, imageId)
  }
}

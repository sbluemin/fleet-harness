import Combine
import Foundation

/// The session owns drafts. A visit may disappear while its POST is still pending.
@MainActor
final class TaskForceDraft: ObservableObject {
  struct Content: Equatable, Sendable {
    var document = ComposerDocument()
    var images: [AttachmentDraftItem] = []
    var quotes: [ConversationQuote] = []
    var supersedes: Int?
  }

  struct Submission: Equatable, Identifiable, Sendable {
    let id: UUID
    let revision: UInt64
    let content: Content
    let text: String
    var mentions: [String] { content.document.ids }
    var images: [AttachmentDraftItem] { content.images }
    var uncertain = false
  }

  @Published var content = Content() {
    didSet {
      guard oldValue != content else { return }
      revision &+= 1
    }
  }
  private(set) var revision: UInt64 = 0
  @Published var pending: Submission?
  @Published var failed: Submission?
  @Published var error: TaskForceRoomViewModel.SendError?

  func begin(content: Content, names: [String: String], revision: UInt64) -> Submission {
    let submission = Submission(id: UUID(), revision: revision, content: content,
                                text: content.document.serialized(names: names))
    pending = submission
    failed = nil
    error = nil
    return submission
  }

  func settle(_ id: UUID) {
    guard let sent = pending ?? failed, sent.id == id else { return }
    if sent.revision == revision { content = Content() }
    pending = nil
    failed = nil
    error = nil
  }

  func fail(_ id: UUID, reason: TaskForceRoomViewModel.SendError) {
    guard var sent = pending, sent.id == id else { return }
    sent.uncertain = reason == .uncertain
    pending = nil
    error = reason
    failed = sent
  }

  func clear() {
    content = Content()
    pending = nil
    failed = nil
    error = nil
  }
}

@MainActor
final class TaskForceRoomStore {
  private let key: String?
  private let defaults: UserDefaults
  private var drafts: [String: TaskForceDraft] = [:]
  private(set) var cursors: [String: TaskforceReadCursor] = [:]
  private static func key(_ id: String) -> String { "taskforce.read.v1." + id }

  init(consoleId: String? = nil, defaults: UserDefaults = .standard) {
    self.defaults = defaults
    key = consoleId.map(Self.key)
    if let key, let data = defaults.data(forKey: key),
       let saved = try? JSONDecoder().decode([String: TaskforceReadCursor].self, from: data) {
      cursors = saved
    }
  }

  static func forget(_ id: String) { UserDefaults.standard.removeObject(forKey: key(id)) }

  func draft(for id: String) -> TaskForceDraft {
    if let existing = drafts[id] { return existing }
    let draft = TaskForceDraft()
    drafts[id] = draft
    return draft
  }

  func receive(_ event: TaskForceEvent) {
    switch event {
    case .removed(let id): remove(id)
    case .ledger(let id, let entry, let clientID):
      if entry.kind == "person", let clientID { drafts[id]?.settle(clientID) }
    default: break
    }
  }

  func discardDrafts() {
    for draft in drafts.values { draft.clear() }
    drafts.removeAll()
  }

  func remove(_ id: String) {
    drafts.removeValue(forKey: id)?.clear()
    if cursors.removeValue(forKey: id) != nil { persist() }
  }

  func reconcile(_ rows: [TaskForceSummary]) {
    let ids = Set(rows.map(\.id))
    for id in Set(cursors.keys).union(drafts.keys).subtracting(ids) { remove(id) }
    for row in rows { seedReadCursorIfAbsent(row) }
  }

  func seedReadCursorIfAbsent(_ room: TaskForceSummary) {
    guard cursors[room.id] == nil else { return }
    markTaskforceRead(room.id, seq: room.lastSeq, count: room.counts.commodore)
  }

  @discardableResult
  func markTaskforceRead(_ id: String, seq: Int, count: Int) -> TaskforceReadCursor {
    if let old = cursors[id], old.seq > seq || (old.seq == seq && old.readCommodoreCount >= count) { return old }
    let next = TaskforceReadCursor(seq: max(0, seq), readCommodoreCount: max(cursors[id]?.readCommodoreCount ?? 0, count))
    cursors[id] = next
    persist()
    return next
  }

  private func persist() {
    if let key, let data = try? JSONEncoder().encode(cursors) { defaults.set(data, forKey: key) }
  }
}

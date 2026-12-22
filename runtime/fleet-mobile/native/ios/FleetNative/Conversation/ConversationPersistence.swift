import Combine
import CoreGraphics
import Foundation

struct ConversationReadingAnchor: Equatable, Sendable {
  let anchorItemId: String?
  let anchorSeq: Int?
  /// Top edge offset of `anchorItemId` relative to the scroll viewport top, in points.
  let offsetPt: CGFloat
  let isAtBottom: Bool

  static let bottom = ConversationReadingAnchor(
    anchorItemId: nil,
    anchorSeq: nil,
    offsetPt: 0,
    isAtBottom: true
  )
}

struct ConversationAccess {
  let valid: @MainActor () -> Bool
  let observeInvalidation: @MainActor (@escaping @Sendable () -> Void) -> @Sendable () -> Void
}

/// One unconfirmed user submission per composer, bound to a single login's hub.
/// Never populated from history. A different edit, even of identical text, is a new draft.
@MainActor
final class ConversationOutbox {
  struct Submission {
    let id: UUID
    let original: String
    let composedText: String
    var references: [ComposerReference] = []
    var quoteIds: Set<UUID> = []
    var attachmentIds: [String]
    let revision: UUID
    let scope: ConversationScopeKey
    let store: ConversationMemoryStore
    var error: String?
    // A subsequent rejection cannot prove an earlier attempt wasn't recorded.
    var unconfirmed = false
    /// A reply sent by an OpenUI button: not the composer's draft. Its revision is never
    /// the store's, so confirming it cannot clear the draft, and it owns no attachments.
    var detached = false
  }

  private var slots: [ConversationScopeKey: Submission] = [:]
  let changes = PassthroughSubject<(owner: String, clearedRevision: UUID?), Never>()

  func pending(_ scope: ConversationScopeKey) -> Submission? {
    slots[scope]
  }

  private func scope(of id: UUID, owner: String) -> ConversationScopeKey? {
    slots.first { $0.value.id == id && $0.key.commodoreId == owner }?.key
  }

  func begin(
    _ scope: ConversationScopeKey,
    store: ConversationMemoryStore,
    revision: UUID?,
    text: String,
    composedText: String? = nil,
    references: [ComposerReference] = [],
    quoteIds: Set<UUID> = [],
    attachmentIds: [String] = []
  ) -> UUID? {
    guard let revision, store.revision(for: scope) == revision else { return nil }
    let owner = scope.commodoreId
    if let item = slots[scope] {
      guard item.error != nil, item.revision == revision else { return nil }
      slots[scope]?.error = nil
      if slots[scope]?.attachmentIds.isEmpty == true && !attachmentIds.isEmpty {
        slots[scope]?.attachmentIds = attachmentIds
      }
    } else {
      slots[scope] = Submission(
        id: UUID(),
        original: text,
        composedText: composedText ?? text,
        references: references,
        quoteIds: quoteIds,
        attachmentIds: attachmentIds,
        revision: revision,
        scope: scope,
        store: store
      )
    }
    changes.send((owner, nil))
    return slots[scope]?.id
  }

  /// Starts a reply that is separate from the composer (OpenUI send). The same one-slot
  /// guard applies: it cannot start while another submission for this owner is pending.
  func beginDetached(_ scope: ConversationScopeKey, store: ConversationMemoryStore, text: String) -> UUID? {
    guard slots[scope] == nil else { return nil }
    var item = Submission(
      id: UUID(),
      original: text,
      composedText: text,
      attachmentIds: [],
      revision: UUID(),
      scope: scope,
      store: store
    )
    item.detached = true
    slots[scope] = item
    changes.send((scope.commodoreId, nil))
    return item.id
  }

  func setAttachmentIds(_ ids: [String], for id: UUID, owner: String) {
    guard let scope = scope(of: id, owner: owner), slots[scope]?.attachmentIds.isEmpty == true, !ids.isEmpty else { return }
    slots[scope]?.attachmentIds = ids
  }

  func fail(_ id: UUID, owner: String, rejection: String?, unconfirmed: String) {
    guard let scope = scope(of: id, owner: owner), let item = slots[scope] else { return }
    let uncertain = item.unconfirmed || rejection == nil
    slots[scope]?.unconfirmed = uncertain
    slots[scope]?.error = uncertain ? unconfirmed : rejection
    // Nothing was recorded, so the next attempt takes the attachments as they are then.
    if !uncertain { slots[scope]?.attachmentIds = [] }
    changes.send((owner, nil))
  }

  @discardableResult
  func confirm(_ id: UUID, owner: String) -> Bool {
    guard let scope = scope(of: id, owner: owner), let item = slots.removeValue(forKey: scope) else { return false }
    let unchanged = item.store.settle(item.scope, revision: item.revision, quoteIds: item.quoteIds,
                                      attachmentIds: item.attachmentIds)
    changes.send((owner, unchanged ? item.revision : nil))
    return true
  }

  /// Every composer of one owner, when the owner's history is cleared or it is gone.
  func remove(_ owner: String) {
    let scopes = slots.keys.filter { $0.commodoreId == owner }
    for scope in scopes { slots[scope] = nil }
    if !scopes.isEmpty { changes.send((owner, nil)) }
  }

  func remove(_ scope: ConversationScopeKey) {
    if slots.removeValue(forKey: scope) != nil { changes.send((scope.commodoreId, nil)) }
  }

  func removeAll() { for owner in Set(slots.keys.map(\.commodoreId)) { remove(owner) } }
}

/// In-memory external store for drafts and reading anchors, scoped by `(consoleKey, accountKey, commodoreId)`.
/// A draft is everything in the composer: text with its chips, quotes, attachments and the caret.
/// Never writes drafts to `UserDefaults` or plaintext disk storage (matching `6272638ac`).
@MainActor
final class ConversationMemoryStore {
  static let shared = ConversationMemoryStore()

  private struct Record {
    var document = ComposerDocument()
    var revision: UUID?
    var quotes: [ConversationQuote] = []
    var selection: NSRange?
    var attachments: AttachmentComposerStore?
    var anchor: ConversationReadingAnchor?
    var touchedAt: TimeInterval = 0

    @MainActor var hasDraft: Bool {
      !document.text.isEmpty || !quotes.isEmpty || attachments?.isEmpty == false
    }
  }

  private let maxEntries: Int
  private var records: [ConversationScopeKey: Record] = [:]

  init(maxEntries: Int = 128) {
    self.maxEntries = maxEntries
  }

  func draft(for scope: ConversationScopeKey) -> String { document(for: scope).text }

  func document(for scope: ConversationScopeKey) -> ComposerDocument {
    records[scope]?.document ?? ComposerDocument()
  }

  /// Identifies the exact text a send was made from. Quotes and attachments are settled by ID.
  func revision(for scope: ConversationScopeKey) -> UUID? { records[scope]?.revision }

  func setDocument(_ document: ComposerDocument, for scope: ConversationScopeKey) {
    guard !document.isIdentical(to: self.document(for: scope)) else { return }
    update(scope) {
      $0.document = document
      $0.revision = document.text.isEmpty ? nil : UUID()
    }
  }

  /// A message may consist of quotes alone and still needs a boundary for its receipt.
  func ensureRevision(for scope: ConversationScopeKey) -> UUID {
    if let revision = revision(for: scope) { return revision }
    let revision = UUID()
    update(scope) { $0.revision = revision }
    return revision
  }

  func quotes(for scope: ConversationScopeKey) -> [ConversationQuote] { records[scope]?.quotes ?? [] }

  func setQuotes(_ quotes: [ConversationQuote], for scope: ConversationScopeKey) {
    guard quotes != self.quotes(for: scope) else { return }
    update(scope) { $0.quotes = quotes }
  }

  func selection(for scope: ConversationScopeKey) -> NSRange? { records[scope]?.selection }

  func setSelection(_ range: NSRange, for scope: ConversationScopeKey) {
    guard records[scope]?.hasDraft == true, range != selection(for: scope) else { return }
    update(scope) { $0.selection = range }
  }

  /// The same store survives leaving the conversation, so an upload in progress finishes behind it.
  func attachments(for scope: ConversationScopeKey, sessionKey: String,
                   transport: any AttachmentTransport) -> AttachmentComposerStore {
    if let existing = records[scope]?.attachments {
      existing.bind(transport, sessionKey: sessionKey)
      return existing
    }
    let created = AttachmentComposerStore(limits: .default)
    created.bind(transport, sessionKey: sessionKey)
    update(scope) { $0.attachments = created }
    return created
  }

  /// Removes what a recorded message carried. Returns whether its text was still untouched.
  @discardableResult
  func settle(_ scope: ConversationScopeKey, revision: UUID, quoteIds: Set<UUID>, attachmentIds: [String]) -> Bool {
    guard records[scope] != nil else { return false }
    let unchanged = self.revision(for: scope) == revision
    records[scope]?.attachments?.releaseSent(attachmentIds)
    update(scope) {
      $0.quotes.removeAll { quoteIds.contains($0.id) }
      if unchanged {
        $0.document = ComposerDocument()
        $0.revision = nil
        $0.selection = nil
      }
    }
    return unchanged
  }

  /// The Commodore no longer exists.
  func discardDraft(for scope: ConversationScopeKey) {
    records[scope]?.attachments?.discardAll()
    records.removeValue(forKey: scope)
  }

  func readingAnchor(for scope: ConversationScopeKey) -> ConversationReadingAnchor? {
    records[scope]?.anchor
  }

  func setReadingAnchor(_ anchor: ConversationReadingAnchor, for scope: ConversationScopeKey) {
    guard records[scope]?.anchor != anchor else { return }
    update(scope) { $0.anchor = anchor }
  }

  private func update(_ scope: ConversationScopeKey, _ change: (inout Record) -> Void) {
    var record = records[scope] ?? Record()
    change(&record)
    record.touchedAt = Date().timeIntervalSince1970
    if !record.hasDraft && record.revision == nil && record.anchor == nil && record.attachments == nil {
      records.removeValue(forKey: scope)
      return
    }
    records[scope] = record
    if records.count > maxEntries {
      let overflow = records.count - maxEntries
      // Bound expendable scroll history, never a message the person is still writing.
      let oldest = records.filter { !$0.value.hasDraft }.sorted { $0.value.touchedAt < $1.value.touchedAt }
      for item in oldest.prefix(overflow) { records.removeValue(forKey: item.key) }
    }
  }
}

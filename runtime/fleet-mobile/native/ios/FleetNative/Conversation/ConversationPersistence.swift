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

/// One unconfirmed user submission per owner, bound to a single login's hub.
/// Never populated from history. A different edit, even of identical text, is a new draft.
@MainActor
final class ConversationOutbox {
  struct Submission {
    let id: UUID
    let original: String
    let composedText: String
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

  private var slots: [String: Submission] = [:]
  let changes = PassthroughSubject<(owner: String, clearedRevision: UUID?), Never>()

  func pending(_ scope: ConversationScopeKey) -> Submission? {
    guard let item = slots[scope.commodoreId], item.scope == scope else { return nil }
    return item
  }

  func begin(
    _ scope: ConversationScopeKey,
    store: ConversationMemoryStore,
    revision: UUID?,
    text: String,
    composedText: String? = nil,
    attachmentIds: [String] = []
  ) -> UUID? {
    guard let revision, store.revision(for: scope) == revision else { return nil }
    let owner = scope.commodoreId
    if let item = slots[owner] {
      guard item.error != nil, item.scope == scope, item.revision == revision else { return nil }
      slots[owner]?.error = nil
      if slots[owner]?.attachmentIds.isEmpty == true && !attachmentIds.isEmpty {
        slots[owner]?.attachmentIds = attachmentIds
      }
    } else {
      slots[owner] = Submission(
        id: UUID(),
        original: text,
        composedText: composedText ?? text,
        attachmentIds: attachmentIds,
        revision: revision,
        scope: scope,
        store: store
      )
    }
    changes.send((owner, nil))
    return slots[owner]?.id
  }

  /// Starts a reply that is separate from the composer (OpenUI send). The same one-slot
  /// guard applies: it cannot start while another submission for this owner is pending.
  func beginDetached(_ scope: ConversationScopeKey, store: ConversationMemoryStore, text: String) -> UUID? {
    guard slots[scope.commodoreId] == nil else { return nil }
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
    slots[scope.commodoreId] = item
    changes.send((scope.commodoreId, nil))
    return item.id
  }

  func setAttachmentIds(_ ids: [String], for id: UUID, owner: String) {
    guard let item = slots[owner], item.id == id, item.attachmentIds.isEmpty, !ids.isEmpty else { return }
    slots[owner]?.attachmentIds = ids
  }

  func fail(_ id: UUID, owner: String, rejection: String?, unconfirmed: String) {
    guard let item = slots[owner], item.id == id else { return }
    let uncertain = item.unconfirmed || rejection == nil
    slots[owner]?.unconfirmed = uncertain
    slots[owner]?.error = uncertain ? unconfirmed : rejection
    changes.send((owner, nil))
  }

  @discardableResult
  func confirm(_ id: UUID, owner: String) -> Bool {
    guard let item = slots[owner], item.id == id else { return false }
    slots[owner] = nil
    let unchanged = item.store.revision(for: item.scope) == item.revision
    if unchanged { item.store.setDraft("", for: item.scope) }
    changes.send((owner, unchanged ? item.revision : nil))
    return true
  }

  func remove(_ owner: String) {
    if slots.removeValue(forKey: owner) != nil { changes.send((owner, nil)) }
  }

  func removeAll() { for owner in Array(slots.keys) { remove(owner) } }
}

/// In-memory external store for drafts and reading anchors, scoped by `(consoleKey, accountKey, commodoreId)`.
/// Never writes drafts to `UserDefaults` or plaintext disk storage (matching `6272638ac`).
@MainActor
final class ConversationMemoryStore {
  static let shared = ConversationMemoryStore()

  private struct Record {
    var draft: String?
    var revision: UUID?
    var anchor: ConversationReadingAnchor?
    var touchedAt: TimeInterval
  }

  private let maxEntries: Int
  private var records: [ConversationScopeKey: Record] = [:]

  init(maxEntries: Int = 128) {
    self.maxEntries = maxEntries
  }

  func draft(for scope: ConversationScopeKey) -> String {
    records[scope]?.draft ?? ""
  }

  func revision(for scope: ConversationScopeKey) -> UUID? { records[scope]?.revision }

  func setDraft(_ text: String, for scope: ConversationScopeKey) {
    let normalized = text.isEmpty ? nil : text
    var record = records[scope] ?? Record(draft: nil, anchor: nil, touchedAt: 0)
    guard record.draft?.utf8.elementsEqual(text.utf8) != true else { return }
    record.draft = normalized
    record.revision = text.isEmpty ? nil : UUID()
    record.touchedAt = Date().timeIntervalSince1970
    save(record, for: scope)
  }

  func readingAnchor(for scope: ConversationScopeKey) -> ConversationReadingAnchor? {
    records[scope]?.anchor
  }

  func setReadingAnchor(_ anchor: ConversationReadingAnchor, for scope: ConversationScopeKey) {
    var record = records[scope] ?? Record(draft: nil, anchor: nil, touchedAt: 0)
    guard record.anchor != anchor else { return }
    record.anchor = anchor
    record.touchedAt = Date().timeIntervalSince1970
    save(record, for: scope)
  }

  private func save(_ record: Record, for scope: ConversationScopeKey) {
    if record.draft == nil && record.anchor == nil {
      records.removeValue(forKey: scope)
      return
    }
    records[scope] = record
    if records.count > maxEntries {
      let overflow = records.count - maxEntries
      // Bound expendable scroll history, never a message the person is still writing.
      let oldest = records.filter { $0.value.draft == nil }.sorted { $0.value.touchedAt < $1.value.touchedAt }
      for item in oldest.prefix(overflow) { records.removeValue(forKey: item.key) }
    }
  }
}

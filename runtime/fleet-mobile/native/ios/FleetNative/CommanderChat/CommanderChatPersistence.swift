import Foundation

/// In-memory store for drafts, recipients, and reading anchors keyed by
/// `(consoleKey, accountKey, sessionKey, screenKind, rootObjectiveId, targetId?)`.
@MainActor
final class CommanderChatMemoryStore {
  static let shared = CommanderChatMemoryStore()

  private struct Record {
    var draft: String?
    var draftGeneration: UInt64 = 0
    var recipient: CommanderChatRecipient?
    var anchor: CommanderChatReadingAnchor?
    var touchedAt: TimeInterval
  }

  private let maxEntries: Int
  private var records: [CommanderChatPersistenceScope: Record] = [:]

  init(maxEntries: Int = 128) {
    self.maxEntries = maxEntries
  }

  func draft(for scope: CommanderChatPersistenceScope) -> String {
    records[scope]?.draft ?? ""
  }

  func draftGeneration(for scope: CommanderChatPersistenceScope) -> UInt64 {
    records[scope]?.draftGeneration ?? 0
  }

  func setDraft(_ text: String, for scope: CommanderChatPersistenceScope) {
    let normalized = text.isEmpty ? nil : text
    var record = records[scope] ?? Record(draft: nil, draftGeneration: 0, recipient: nil, anchor: nil, touchedAt: 0)
    guard record.draft != normalized else { return }
    record.draft = normalized
    record.draftGeneration &+= 1
    record.touchedAt = Date().timeIntervalSince1970
    save(record, for: scope)
  }

  func recipient(for scope: CommanderChatPersistenceScope) -> CommanderChatRecipient? {
    records[scope]?.recipient
  }

  func setRecipient(_ recipient: CommanderChatRecipient?, for scope: CommanderChatPersistenceScope) {
    var record = records[scope] ?? Record(draft: nil, draftGeneration: 0, recipient: nil, anchor: nil, touchedAt: 0)
    guard record.recipient != recipient else { return }
    record.recipient = recipient
    record.touchedAt = Date().timeIntervalSince1970
    save(record, for: scope)
  }

  func readingAnchor(for scope: CommanderChatPersistenceScope) -> CommanderChatReadingAnchor? {
    records[scope]?.anchor
  }

  func setReadingAnchor(_ anchor: CommanderChatReadingAnchor, for scope: CommanderChatPersistenceScope) {
    var record = records[scope] ?? Record(draft: nil, draftGeneration: 0, recipient: nil, anchor: nil, touchedAt: 0)
    guard record.anchor != anchor else { return }
    record.anchor = anchor
    record.touchedAt = Date().timeIntervalSince1970
    save(record, for: scope)
  }

  private func save(_ record: Record, for scope: CommanderChatPersistenceScope) {
    if record.draft == nil && record.recipient == nil && record.anchor == nil {
      records.removeValue(forKey: scope)
      return
    }
    records[scope] = record
    if records.count > maxEntries {
      let overflow = records.count - maxEntries
      let evictable = records
        .filter { $0.value.draft == nil }
        .sorted { $0.value.touchedAt < $1.value.touchedAt }
      for item in evictable.prefix(overflow) {
        records.removeValue(forKey: item.key)
      }
    }
  }
}

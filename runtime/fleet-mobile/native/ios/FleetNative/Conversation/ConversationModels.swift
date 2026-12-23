import Foundation

enum ConversationAttentionEvent: Sendable {
  case approvalState(Data)
  case objectiveUseState(Data)
  case approvalNotice(Data)
  case commodoreState(commodoreId: String, change: String?, data: Data)
  case browserHandoffs([BrowserHandoff])
  case screenShareState(ScreenShareState)
}

enum ConversationEvent: Sendable {
  case opened
  case gap
  case data(ConversationWireEvent)
  case taskForce(TaskForceEvent)
  case agentChanged(String)
  case objective(commodoreId: String, objectiveId: String, hidden: Bool, executionMode: String? = nil)
  case attention(ConversationAttentionEvent)
}

typealias ConversationTranscriptFetcher = @Sendable (_ before: Int?, _ limit: Int) async throws -> Data
typealias ConversationMessageSender = @Sendable (_ text: String, _ clientSendId: UUID) async throws -> Data
typealias ConversationRichMessageSender = @Sendable (
  _ text: String, _ references: [ComposerReference], _ attachmentIds: [String], _ clientSendId: UUID
) async throws -> Data
typealias ConversationTurnAction = @Sendable () async throws -> Data

struct ConversationScopeKey: Hashable, Sendable {
  let consoleKey: String
  let accountKey: String
  let commodoreId: String
  /// A composer other than the one-to-one chat (an objective's goal chat or commander chat) keeps its own draft.
  let thread: String?

  init(consoleKey: String, accountKey: String, commodoreId: String, thread: String? = nil) {
    self.consoleKey = consoleKey
    self.accountKey = accountKey
    self.commodoreId = commodoreId
    self.thread = thread
  }
}

struct ConversationTranscriptPage: Decodable, Sendable {
  let commodoreId: String
  let entries: [ConversationTranscriptEntry]
  let hasMore: Bool
  let clearedThrough: Int?
}

struct ConversationMessageResponse: Decodable, Sendable {
  let commodoreId: String
  let entry: ConversationTranscriptEntry
}

struct ConversationLiveEvent: Decodable, Equatable, Sendable {
  let kind: String
  let text: String?
  let name: String?
  let turnId: String?
  let source: String?
  let threadObjectiveId: String?
  let report: ConversationReportBlock?

  var streamKey: String {
    [turnId ?? "", source ?? "", threadObjectiveId ?? "", report?.blockId ?? ""].joined(separator: "\0")
  }
}

struct ConversationWireFailedMessage: Decodable, Equatable, Sendable {
  let seq: Int?
  let code: String?
}

struct ConversationWireRunStatus: Decodable, Equatable, Sendable {
  let phase: String
  let reason: String?
  let nextWakeAt: Double?
  let failedMessage: ConversationWireFailedMessage?
  /// What the running turn is doing now (`CommodoreRunStep`).
  let step: String?
  /// The session's context window after its last turn.
  private(set) var context: ConversationContextField? = nil

  init(
    phase: String,
    reason: String? = nil,
    nextWakeAt: Double? = nil,
    failedMessage: ConversationWireFailedMessage? = nil,
    step: String? = nil
  ) {
    self.phase = phase
    self.step = step
    self.reason = reason
    self.nextWakeAt = nextWakeAt
    self.failedMessage = failedMessage
  }
}

/// Never lets an unfamiliar breakdown reject the run status that carries it.
struct ConversationContextField: Decodable, Equatable, Sendable {
  let usage: ProfileContextUsage?

  private struct Wire: Decodable {
    struct Slice: Decodable { let name: String; let tokens: Double }
    struct Detail: Decodable { let total: Double?; let totalSource: String?; let slices: [Slice]? }
    let window: Double?
    let inputTokens: Double?
    let compactAt: Double?
    let detail: Detail?
  }

  init(from decoder: Decoder) throws {
    guard let wire = try? Wire(from: decoder) else { usage = nil; return }
    var json: [String: Any] = [:]
    json["window"] = wire.window
    json["inputTokens"] = wire.inputTokens
    json["compactAt"] = wire.compactAt
    if let detail = wire.detail {
      var part: [String: Any] = ["slices": (detail.slices ?? []).map { ["name": $0.name, "tokens": $0.tokens] as [String: Any] }]
      part["total"] = detail.total
      part["totalSource"] = detail.totalSource
      json["detail"] = part
    }
    usage = ProfileContextUsage(json: json)
  }
}

struct ConversationWireStateSnapshot: Decodable, Equatable, Sendable {
  let alias: String?
  let transcriptClearedThrough: Int?
}

struct ConversationActionStateResponse: Decodable, Sendable {
  let state: ConversationWireStateSnapshot?
  let run: ConversationWireRunStatus?
}

/// Failures the conversation cannot recover from on its own (web `commodoreCliCause`).
enum ConversationCliCause: Equatable, Sendable {
  case missing, signedOut

  init?(code: String?) {
    switch code {
    case "agent_cli_unavailable": self = .missing
    case "agent_signed_out": self = .signedOut
    default: return nil
    }
  }
}

struct ConversationWireEvent: Decodable, Sendable {
  let op: String
  let commodoreId: String
  let clientSendId: String?
  let entry: ConversationTranscriptEntry?
  let live: ConversationLiveEvent?
  let run: ConversationWireRunStatus?
  let state: ConversationWireStateSnapshot?
  let change: String?
}

struct ConversationPeerRef: Decodable, Equatable, Sendable {
  let id: String
  let alias: String
}

// Keep malformed slots in place: dropping one would shift every later U+FFFC target.
struct ConversationMessageReference: Decodable, Equatable, Sendable {
  let id: String
  let title: String
  let kind: String?

  private enum Key: CodingKey { case id, title, kind }
  init(from decoder: Decoder) throws {
    let fields = try? decoder.container(keyedBy: Key.self)
    id = (try? fields?.decode(String.self, forKey: .id)) ?? ""
    title = (try? fields?.decode(String.self, forKey: .title)) ?? ""
    // Only an absent kind denotes an objective. Explicit null is not an omission.
    kind = fields?.contains(.kind) == false ? nil : ((try? fields?.decode(String.self, forKey: .kind)) ?? "invalid")
  }
}

struct ConversationMessageAttachment: Decodable, Equatable, Sendable {
  let id: String
  let preview: Bool?

  init(id: String, preview: Bool? = nil) {
    self.id = id
    self.preview = preview
  }
}

struct ConversationQuote: Equatable, Sendable, Identifiable {
  let id: UUID
  let kind: String
  let excerpt: String
  let sourceLabel: String
  let sourceRef: String?
  let note: String?

  init(
    id: UUID = UUID(),
    kind: String = "comment",
    excerpt: String,
    sourceLabel: String,
    sourceRef: String? = nil,
    note: String? = nil
  ) {
    self.id = id
    self.kind = kind
    self.excerpt = excerpt
    self.sourceLabel = sourceLabel
    self.sourceRef = sourceRef
    self.note = note
  }
}

extension Array where Element == ConversationQuote {
  mutating func attach(_ quote: ConversationQuote) {
    guard count < ConversationQuoteCodec.maxQuotes,
          let excerpt = ConversationQuoteCodec.clean(quote.excerpt, maxLength: ConversationQuoteCodec.maxExcerpt),
          let label = ConversationQuoteCodec.clean(quote.sourceLabel, maxLength: ConversationQuoteCodec.maxLabel),
          !contains(where: { $0.excerpt == excerpt && $0.sourceLabel == label && $0.sourceRef == quote.sourceRef })
    else { return }
    append(ConversationQuote(id: quote.id, kind: quote.kind, excerpt: excerpt, sourceLabel: label,
                             sourceRef: quote.sourceRef, note: quote.note))
  }

  mutating func editQuote(id: UUID, kind: String, note: String) {
    guard let index = firstIndex(where: { $0.id == id }) else { return }
    let old = self[index]
    let limit = ConversationQuoteCodec.maxNote
    let cleaned = ConversationQuoteCodec.clean(ConversationQuoteCodec.prefix(note, limit: limit), maxLength: limit)
    guard old.kind != kind || old.note != cleaned else { return }
    // A late receipt for the previous version must leave this edit intact.
    self[index] = ConversationQuote(kind: kind, excerpt: old.excerpt, sourceLabel: old.sourceLabel,
                                    sourceRef: old.sourceRef, note: cleaned)
  }
}

enum ConversationQuoteCodec {
  static let linePrefix = "[Fleet quote] "
  static let maxQuotes = 8
  static let maxExcerpt = 600
  static let maxLabel = 120
  static let maxRef = 200
  static let maxNote = 300

  private struct WireQuote: Codable {
    let kind: String?
    let source: String?
    let ref: String?
    let excerpt: String?
    let note: String?
  }

  static func clean(_ raw: String?, maxLength: Int) -> String? {
    guard let raw else { return nil }
    let stripped = raw.unicodeScalars.map { scalar -> String in
      if scalar.value <= 0x1F || scalar.value == 0x7F || scalar.value == 0x2028 || scalar.value == 0x2029 {
        return " "
      }
      if scalar.value == 0xFFFC { return "" }
      return String(scalar)
    }.joined()
    let collapsed = stripped.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    guard !collapsed.isEmpty else { return nil }
    if collapsed.utf16.count > maxLength {
      return prefix(collapsed, limit: maxLength - 1) + "…"
    }
    return collapsed
  }

  /// Console limits are UTF-16 code units. Keep composed characters intact at the cut.
  static func prefix(_ value: String, limit: Int) -> String {
    var length = 0
    return String(value.prefix { character in
      length += character.utf16.count
      return length <= limit
    })
  }

  static func compose(text: String, quotes: [ConversationQuote]) -> String {
    guard !quotes.isEmpty else { return text }
    let encoder = JSONEncoder()
    let lines: [String] = quotes.prefix(maxQuotes).compactMap { quote in
      guard let excerpt = clean(quote.excerpt, maxLength: maxExcerpt),
            let source = clean(quote.sourceLabel, maxLength: maxLabel) else { return nil }
      let kind = (quote.kind == "question") ? "question" : "comment"
      let wire = WireQuote(
        kind: kind,
        source: source,
        ref: clean(quote.sourceRef, maxLength: maxRef),
        excerpt: excerpt,
        note: clean(quote.note, maxLength: maxNote)
      )
      guard let data = try? encoder.encode(wire), let json = String(data: data, encoding: .utf8) else { return nil }
      return linePrefix + json
    }
    guard !lines.isEmpty else { return text }
    let joined = lines.joined(separator: "\n")
    return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? joined : "\(text)\n\n\(joined)"
  }

  static func preview(_ text: String) -> String {
    let parts = split(text)
    return parts.text.isEmpty ? parts.quotes.first?.excerpt ?? "" : parts.text
  }

  static func split(_ text: String) -> (text: String, quotes: [ConversationQuote]) {
    guard text.contains(linePrefix) else { return (text, []) }
    let decoder = JSONDecoder()
    var kept: [String] = []
    var quotes: [ConversationQuote] = []
    for rawLine in text.split(separator: "\n", omittingEmptySubsequences: false) {
      let line = String(rawLine)
      if line.hasPrefix(linePrefix),
         let jsonData = String(line.dropFirst(linePrefix.count)).data(using: .utf8),
         let wire = try? decoder.decode(WireQuote.self, from: jsonData),
         let kind = wire.kind, (kind == "comment" || kind == "question"),
         let excerpt = clean(wire.excerpt, maxLength: maxExcerpt),
         let source = clean(wire.source, maxLength: maxLabel) {
        quotes.append(ConversationQuote(
          kind: kind,
          excerpt: excerpt,
          sourceLabel: source,
          sourceRef: clean(wire.ref, maxLength: maxRef),
          note: clean(wire.note, maxLength: maxNote)
        ))
      } else {
        kept.append(line)
      }
    }
    guard !quotes.isEmpty else { return (text, []) }
    let body = kept.joined(separator: "\n").replacingOccurrences(of: "\\s+$", with: "", options: .regularExpression)
    return (body, quotes)
  }
}

enum ConversationReferenceKind: Equatable, Sendable {
  case objective
  case commodore
  case peerObjective
  case plugin
  case file
  case unknown(String)

  init(rawKind: String?) {
    switch rawKind {
    case nil: self = .objective
    case "commodore": self = .commodore
    case "peerObjective": self = .peerObjective
    case "plugin": self = .plugin
    case "file": self = .file
    case let other?: self = .unknown(other)
    }
  }
}

struct ConversationStructuredReference: Equatable, Sendable, Identifiable {
  let slotId: String
  let targetId: String
  let title: String
  let kind: ConversationReferenceKind
  let isLeadObjective: Bool

  var id: String { slotId }

  var composerReference: ComposerReference? {
    switch kind {
    case .objective: return .objective(targetId)
    case .commodore: return .commodore(targetId)
    case .plugin: return .plugin(targetId)
    case .peerObjective: return .peerObjective(id: targetId, commodoreId: "")
    case .file, .unknown: return nil
    }
  }

  var openableObjectiveId: String? {
    guard kind == .objective,
          !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          ConversationProjector.isValidObjectiveId(targetId) else { return nil }
    return targetId
  }
}

struct ConversationReportObjective: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let title: String
  let state: String?

  var openableObjectiveId: String? {
    guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          ConversationProjector.isValidObjectiveId(id) else { return nil }
    return id
  }
}

extension ConversationReportObjective {
  private enum Key: CodingKey { case id, title, state, kind }
  init(from decoder: Decoder) throws {
    let fields = try? decoder.container(keyedBy: Key.self)
    id = fields?.contains(.kind) == false ? ((try? fields?.decode(String.self, forKey: .id)) ?? "") : ""
    title = (try? fields?.decode(String.self, forKey: .title)) ?? ""
    // An unfamiliar action is not a missing action. Never replace it with a tool fallback.
    do { state = try fields?.decodeIfPresent(String.self, forKey: .state) }
    catch { state = "" }
  }
}

struct ConversationReportBlock: Decodable, Equatable, Sendable {
  let blockId: String
  let objectives: [ConversationReportObjective]

  // Older hosts recorded successful archives on the tool, not on the reply.
  // Keep the reply's order, latest titles and any explicit action (including restore).
  static func mergingArchives(
    _ tools: [ConversationTranscriptEntry], into report: Self?, seq: Int
  ) -> Self? {
    guard !tools.isEmpty else { return report }
    var goals = report?.objectives ?? []
    var firstIndex: [String: Int] = [:]
    for i in goals.indices where firstIndex[goals[i].id] == nil { firstIndex[goals[i].id] = i }
    for tool in tools {
      for item in tool.archiveTargets {
        guard let id = item.openableObjectiveId else { continue }
        if let i = firstIndex[id] {
          if goals[i].state == nil {
            goals[i] = ConversationReportObjective(id: id, title: goals[i].title, state: "archive")
          }
        } else {
          firstIndex[id] = goals.count
          goals.append(ConversationReportObjective(id: id, title: item.title, state: "archive"))
        }
      }
    }
    guard !goals.isEmpty else { return report }
    return Self(blockId: report?.blockId ?? "archive:c\(seq)", objectives: goals)
  }
}

// Missing metadata and malformed metadata must not have the same effect. A malformed
// count is not proof of zero deletions, but should never prevent reading the page.
fileprivate struct ArchiveField<Value: Decodable & Equatable & Sendable>: Decodable, Equatable, Sendable {
  let value: Value?
  init(from decoder: Decoder) throws { value = try? Value(from: decoder) }
}

struct ConversationTranscriptEntry: Decodable, Equatable, Sendable, Identifiable {
  let seq: Int
  let at: Double
  let kind: String
  let text: String?
  let outcome: String?
  let error: String?
  let detail: String?
  let code: String?
  let retryAt: Double?
  let reason: String?
  let model: String?
  let name: String?
  private let ok: ArchiveField<Bool>?
  private let action: ArchiveField<String>?
  private let archived: ArchiveField<[ConversationReportObjective]>?
  private let deletedCount: ArchiveField<Int>?
  var archiveTargets: [ConversationReportObjective] {
    guard kind == "tool", action?.value == "archive" || action?.value == "remove",
          ok == nil || ok?.value == true, deletedCount == nil || deletedCount?.value == 0 else { return [] }
    return archived?.value ?? []
  }
  let title: String?
  let alias: String?
  let to: ConversationPeerRef?
  let from: ConversationPeerRef?
  let mediaId: String?
  let recording: Bool?
  let askId: String?
  let questions: [ConversationAskQuestion]?
  let answers: [ConversationAskAnswer]?
  let seqs: [Int]?
  let messageSeq: Int?
  let unrelayed: [ConversationPeerRef]?
  let messageId: String?
  let objective: ConversationMessageReference?
  let references: [ConversationMessageReference]?
  let attachments: [ConversationMessageAttachment]?
  let report: ConversationReportBlock?
  /// The objective whose goal chat this line belongs to.
  let threadObjectiveId: String?

  var id: Int { seq }

  private enum CodingKeys: String, CodingKey {
    case seq, at, kind, text, outcome, error, detail, code, retryAt, reason, model, name
    case ok, action, archived, deletedCount, title, alias, to, from, recording, askId, questions, answers
    case seqs, messageSeq, unrelayed, messageId, objective, references, attachments, report, threadObjectiveId
    // `read-media` names its stored image `id`; the row identity stays `seq`.
    case mediaId = "id"
  }
}

struct ConversationAskQuestion: Decodable, Equatable, Sendable {
  let text: String
  let options: [String]
  let multiSelect: Bool
}

struct ConversationAskAnswer: Decodable, Equatable, Sendable {
  let question: String
  let selected: [String]
  let text: String

  var summary: String {
    (selected + [text.trimmingCharacters(in: .whitespacesAndNewlines)]).filter { !$0.isEmpty }.joined(separator: ", ")
  }
}

/// A Commander's question to this Commodore. It lives on the board, not in the transcript.
struct ConversationConsult: Equatable, Sendable {
  let objectiveId: String
  let objectiveTitle: String
  let id: String
  let at: Double
  let question: String
  let repliedAt: Double?
  /// `nil` with `repliedAt` set means the Commodore closed it without advice.
  let reply: String?
  var repliedBy: ObjectiveActor? = nil
  var missionId: String? = nil
}

/// Facts the timeline shows but the transcript does not carry.
struct ConversationTimelineContext: Equatable, Sendable {
  var consults: [ConversationConsult] = []
  /// Ask ID → `open`, `answered` or `withdrawn`.
  var askStates: [String: String] = [:]
  /// Ask ID → the objective it was asked about.
  var askObjectives: [String: String] = [:]
  var clearedAt: Double? = nil
}

/// One line exchanged with another agent.
struct ConversationRelay: Equatable, Sendable {
  enum Peer: Equatable, Sendable {
    case commodore(id: String, name: String)
    case commander(objectiveId: String, title: String)
  }

  let peer: Peer
  let incoming: Bool
  let isConsult: Bool
  let text: String
  var failed = false
  var attachments: [AttachmentPreviewTarget] = []
}

struct ConversationQuestionRecord: Equatable, Sendable {
  let reason: String?
  let objectiveId: String?
  let objectiveTitle: String?
  let questions: [ConversationAskQuestion]
  let answers: [ConversationAskAnswer]
  let state: String?
}

struct ConversationReadMedia: Equatable, Sendable {
  let id: String
  let recording: Bool
}

enum ConversationDeliveryState: Equatable, Sendable {
  case delivered, pending, undelivered, skipped, cliBlocked
}

enum ConversationItem: Equatable, Sendable, Identifiable {
  case humanMessage(
    id: String,
    seq: Int,
    at: Double,
    text: String,
    quotes: [ConversationQuote] = [],
    references: [ConversationStructuredReference] = [],
    deliveryState: ConversationDeliveryState,
    deliveryNote: String?,
    messageId: String? = nil,
    attachments: [ConversationMessageAttachment] = [],
    attachmentCount: Int
  )
  case commodoreMessage(
    id: String,
    seq: Int,
    at: Double,
    text: String,
    report: ConversationReportBlock?,
    isStreaming: Bool
  )
  case note(id: String, seq: Int, at: Double, text: String, isWarning: Bool)
  case relay(id: String, seq: Int, at: Double, relay: ConversationRelay)
  case question(id: String, seq: Int, at: Double, record: ConversationQuestionRecord)
  case media(id: String, seq: Int, at: Double, items: [ConversationReadMedia])

  var id: String {
    switch self {
    case .humanMessage(let id, _, _, _, _, _, _, _, _, _, _),
         .commodoreMessage(let id, _, _, _, _, _),
         .note(let id, _, _, _, _),
         .relay(let id, _, _, _),
         .question(let id, _, _, _),
         .media(let id, _, _, _):
      return id
    }
  }

  var seq: Int {
    switch self {
    case .humanMessage(_, let seq, _, _, _, _, _, _, _, _, _),
         .commodoreMessage(_, let seq, _, _, _, _),
         .note(_, let seq, _, _, _),
         .relay(_, let seq, _, _),
         .question(_, let seq, _, _),
         .media(_, let seq, _, _):
      return seq
    }
  }

  var at: Double {
    switch self {
    case .humanMessage(_, _, let at, _, _, _, _, _, _, _, _),
         .commodoreMessage(_, _, let at, _, _, _),
         .note(_, _, let at, _, _),
         .relay(_, _, let at, _),
         .question(_, _, let at, _),
         .media(_, _, let at, _):
      return at
    }
  }

  var isHumanBubble: Bool {
    if case .humanMessage = self { return true }
    return false
  }
}

struct ConversationTimelineRow: Equatable, Sendable, Identifiable {
  let item: ConversationItem
  let timeDivider: String?

  var id: String { item.id }
  var seq: Int { item.seq }
}

enum ConversationProjector {
  private static let timeGapMs: Double = 5 * 60 * 1000
  private static let referenceMark = "\u{FFFC}"
  static func isValidObjectiveId(_ id: String) -> Bool {
    id.utf8.count == 36 && UUID(uuidString: id) != nil
  }

  static func inferIsTurning(entries: [ConversationTranscriptEntry]) -> Bool {
    for entry in entries.reversed() {
      switch entry.kind {
      case "wake", "wake-scope", "thinking", "tool": return true
      case "result", "session", "error": return false
      default: continue
      }
    }
    return false
  }

  /// The cause of the latest event, if that event is a CLI failure. Anything newer retires it.
  static func cliFailure(entries: [ConversationTranscriptEntry]) -> ConversationCliCause? {
    for entry in entries.reversed() {
      switch entry.kind {
      case "error": return ConversationCliCause(code: entry.code)
      case "result", "wake", "message", "text", "tool", "session", "ask", "ask-answered", "skipped", "compacted": return nil
      default: continue
      }
    }
    return nil
  }

  static func project(
    entries: [ConversationTranscriptEntry],
    live: [ConversationLiveEvent] = [],
    strings: ConversationStrings,
    ownerId: String = "",
    context: ConversationTimelineContext = .init(),
    hasMore: Bool = false,
    now: Date = Date()
  ) -> [ConversationTimelineRow] {
    var undeliveredMap: [Int: Bool] = [:]
    var skippedSeqs: Set<Int> = []
    var deliveredSeqs: Set<Int> = []
    var mentionUnrelayed: [Int: [ConversationPeerRef]] = [:]
    var lastWakeSeq = -1

    for entry in entries {
      switch entry.kind {
      case "wake":
        lastWakeSeq = max(lastWakeSeq, entry.seq)
      case "undelivered":
        for seq in entry.seqs ?? [] { undeliveredMap[seq] = true }
      case "delivered":
        for seq in entry.seqs ?? [] {
          undeliveredMap[seq] = false
          deliveredSeqs.insert(seq)
        }
      case "requeued":
        for seq in entry.seqs ?? [] { undeliveredMap[seq] = false }
      case "skipped":
        for seq in entry.seqs ?? [] {
          undeliveredMap[seq] = false
          skippedSeqs.insert(seq)
        }
      case "mention-result":
        if let messageSeq = entry.messageSeq, let peers = entry.unrelayed {
          mentionUnrelayed[messageSeq] = peers
        }
      default:
        break
      }
    }

    let undelivered = Set(undeliveredMap.compactMap { $0.value ? $0.key : nil })
    let requeuedWaiting = Set(
      entries.flatMap { ($0.kind == "requeued" && $0.seq > lastWakeSeq) ? ($0.seqs ?? []) : [] }
    )
    let cliBlocked = cliBlockedMessageSeqs(entries)

    var items: [ConversationItem] = []
    var pendingFailureDetail: String? = nil
    var pendingArchives: [ConversationTranscriptEntry] = []
    let answered = Dictionary(entries.compactMap { entry in
      entry.kind == "ask-answered" ? entry.askId.map { ($0, entry.answers ?? []) } : nil
    }, uniquingKeysWith: { _, last in last })
    let asked = Set(entries.compactMap { $0.kind == "ask" ? $0.askId : nil })

    for (index, entry) in entries.enumerated() {
      // Don't infer an association across a missing turn boundary during backfill.
      if !pendingArchives.isEmpty, index > 0, entry.seq > 0, entries[index - 1].seq != entry.seq - 1 {
        pendingArchives.removeAll()
      }
      // A closed turn without reply text keeps its own targets, never the next turn's.
      if !pendingArchives.isEmpty && ["result", "error", "session", "wake"].contains(entry.kind) {
        for tool in pendingArchives {
          guard let report = ConversationReportBlock.mergingArchives([tool], into: nil, seq: tool.seq) else { continue }
          items.append(.commodoreMessage(
            id: "c\(tool.seq)", seq: tool.seq, at: tool.at, text: "", report: report, isStreaming: false
          ))
        }
        pendingArchives.removeAll()
      }
      switch entry.kind {
      case "tool":
        if !entry.archiveTargets.isEmpty { pendingArchives.append(entry) }

      case "message":
        let projected = projectMessageReferences(entry)
        let isSkipped = skippedSeqs.contains(entry.seq)
        let isBlocked = cliBlocked.contains(entry.seq)
        let isUndelivered = !isBlocked && !isSkipped && undelivered.contains(entry.seq)
        let isPending = (entry.seq > lastWakeSeq || requeuedWaiting.contains(entry.seq))
          && !isUndelivered && !isSkipped && !isBlocked && !deliveredSeqs.contains(entry.seq)

        let state: ConversationDeliveryState = isSkipped ? .skipped
          : isBlocked ? .cliBlocked
          : isUndelivered ? .undelivered
          : isPending ? .pending
          : .delivered

        let note: String? = isSkipped ? strings.messageSkipped
          : (mentionUnrelayed[entry.seq].flatMap { $0.isEmpty ? nil : strings.messageUnrelayed(names: $0.map(\.alias).joined(separator: ", ")) })
          ?? (isBlocked ? strings.messageNotSent : nil)

        let split = ConversationQuoteCodec.split(projected.text)
        let entryAttachments = entry.attachments ?? []
        items.append(.humanMessage(
          id: "c\(entry.seq)",
          seq: entry.seq,
          at: entry.at,
          text: split.text,
          quotes: split.quotes,
          references: projected.references,
          deliveryState: state,
          deliveryNote: note,
          messageId: entry.messageId,
          attachments: entryAttachments,
          attachmentCount: entryAttachments.count
        ))

      case "text":
        let cleaned = stripReportMarkers(entry.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !cleaned.isEmpty {
          items.append(.commodoreMessage(
            id: "c\(entry.seq)",
            seq: entry.seq,
            at: entry.at,
            text: cleaned,
            report: ConversationReportBlock.mergingArchives(pendingArchives, into: entry.report, seq: entry.seq),
            isStreaming: false
          ))
          pendingArchives.removeAll()
        }

      case "result":
        if entry.outcome == "error" {
          if index + 1 < entries.count, entries[index + 1].kind == "error" {
            pendingFailureDetail = entry.detail
          } else {
            let reason = strings.failureSummary(code: entry.error, detail: entry.detail)
            items.append(.note(id: "c\(entry.seq)", seq: entry.seq, at: entry.at, text: strings.turnError(reason: reason), isWarning: true))
          }
        } else if entry.outcome == "cancelled" {
          items.append(.note(id: "c\(entry.seq)", seq: entry.seq, at: entry.at, text: strings.turnStopped, isWarning: false))
        }

      case "error":
        let detail = pendingFailureDetail ?? entry.detail
        pendingFailureDetail = nil
        let code = entry.code ?? "error"
        // The CLI card above the composer explains these and offers the way out.
        guard ConversationCliCause(code: code) == nil else { continue }
        let summary = strings.failureSummary(code: code, detail: detail)
        let text = entry.retryAt.map { strings.errorRetryNote(code: summary, time: strings.clockTime(ms: $0)) }
          ?? strings.errorNote(code: summary)
        items.append(.note(id: "c\(entry.seq)", seq: entry.seq, at: entry.at, text: text, isWarning: true))

      case "skipped":
        let reason = strings.failureSummary(code: entry.code, detail: entry.detail)
        items.append(.note(id: "c\(entry.seq)", seq: entry.seq, at: entry.at, text: strings.skippedNote(reason: reason), isWarning: true))

      case "sent", "received":
        let incoming = entry.kind == "received"
        guard let peer = incoming ? entry.from : entry.to else { continue }
        // The copy of an attachment is kept only by the recipient.
        let keeper = incoming ? ownerId : peer.id
        items.append(.relay(id: "c\(entry.seq)", seq: entry.seq, at: entry.at, relay: ConversationRelay(
          peer: .commodore(id: peer.id, name: peer.alias),
          incoming: incoming,
          isConsult: false,
          text: entry.text ?? "",
          failed: !incoming && entry.error != nil,
          attachments: entry.messageId.map { messageId in
            (entry.attachments ?? []).map { .commodore(commodoreId: keeper, messageId: messageId, attachmentId: $0.id) }
          } ?? []
        )))

      case "read-media":
        guard let mediaId = entry.mediaId else { continue }
        let media = ConversationReadMedia(id: mediaId, recording: entry.recording == true)
        if case .media(let id, let seq, let at, let shown)? = items.last {
          items[items.count - 1] = .media(id: id, seq: seq, at: at, items: shown + [media])
        } else {
          items.append(.media(id: "c\(entry.seq)", seq: entry.seq, at: entry.at, items: [media]))
        }

      case "ask":
        let reply = entry.askId.flatMap { answered[$0] }
        items.append(.question(id: "c\(entry.seq)", seq: entry.seq, at: entry.at, record: ConversationQuestionRecord(
          reason: entry.reason,
          objectiveId: entry.objective?.id,
          objectiveTitle: entry.objective?.title,
          questions: entry.questions ?? [],
          answers: reply ?? [],
          state: reply != nil ? "answered" : entry.askId.flatMap { context.askStates[$0] }
        )))

      case "ask-answered":
        // Normally shown on the question itself. Alone only while the question is on an older page.
        guard let askId = entry.askId, !asked.contains(askId) else { continue }
        items.append(.question(id: "c\(entry.seq)", seq: entry.seq, at: entry.at, record: ConversationQuestionRecord(
          reason: nil, objectiveId: nil, objectiveTitle: nil, questions: [],
          answers: entry.answers ?? [], state: "answered"
        )))

      case "session":
        if let note = strings.modelFallback(reason: entry.reason) {
          items.append(.note(id: "c\(entry.seq)", seq: entry.seq, at: entry.at, text: note, isWarning: false))
        }

      default:
        break
      }
    }

    // Consultations follow the loaded page: an older one waits until its part of the log is loaded.
    let floor = max(context.clearedAt ?? 0, hasMore ? (entries.first?.at ?? .infinity) - 1 : 0)
    items = merging(context.consults, after: floor, into: items)

    let baseSeq = entries.last?.seq ?? 0
    let nowMs = now.timeIntervalSince1970 * 1000.0
    var liveIndex = 0
    for event in live where event.kind == "text-delta" {
      let cleaned = stripReportMarkers(event.text ?? "")
      guard !cleaned.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
      liveIndex += 1
      let liveId = event.report.map { "live:\($0.blockId)" } ?? "live:\(liveIndex)"
      items.append(.commodoreMessage(
        id: liveId,
        seq: baseSeq + liveIndex,
        at: nowMs,
        text: cleaned,
        report: event.report,
        isStreaming: true
      ))
    }

    let calendar = Calendar.current
    return items.enumerated().map { idx, item in
      let divider: String?
      if idx == 0 {
        divider = strings.timeDivider(ms: item.at, now: now, calendar: calendar)
      } else {
        let prev = items[idx - 1]
        let prevDate = Date(timeIntervalSince1970: prev.at / 1000.0)
        let currDate = Date(timeIntervalSince1970: item.at / 1000.0)
        let show = !calendar.isDate(prevDate, inSameDayAs: currDate) || (item.at - prev.at) >= timeGapMs
        divider = show ? strings.timeDivider(ms: item.at, now: now, calendar: calendar) : nil
      }
      return ConversationTimelineRow(item: item, timeDivider: divider)
    }
  }

  private static func merging(
    _ consults: [ConversationConsult], after floor: Double, into items: [ConversationItem]
  ) -> [ConversationItem] {
    var lines: [(at: Double, id: String, relay: ConversationRelay)] = []
    for consult in consults {
      let peer = ConversationRelay.Peer.commander(objectiveId: consult.objectiveId, title: consult.objectiveTitle)
      let id = "consult:\(consult.objectiveId):\(consult.id)"
      if consult.at > floor {
        lines.append((consult.at, id + ":ask", ConversationRelay(
          peer: peer, incoming: true, isConsult: true, text: consult.question)))
      }
      if let at = consult.repliedAt, at > floor {
        lines.append((at, id + ":reply", ConversationRelay(
          peer: peer, incoming: false, isConsult: true, text: consult.reply ?? "")))
      }
    }
    guard !lines.isEmpty else { return items }
    var pending = lines.sorted { $0.at < $1.at }[...]
    var merged: [ConversationItem] = []
    for item in items {
      while let next = pending.first, next.at < item.at {
        merged.append(.relay(id: next.id, seq: merged.last?.seq ?? item.seq, at: next.at, relay: next.relay))
        pending.removeFirst()
      }
      merged.append(item)
    }
    for next in pending { merged.append(.relay(id: next.id, seq: merged.last?.seq ?? 0, at: next.at, relay: next.relay)) }
    return merged
  }

  private static func cliBlockedMessageSeqs(_ entries: [ConversationTranscriptEntry]) -> Set<Int> {
    var blocked: Set<Int> = []
    for (at, entry) in entries.enumerated() {
      if entry.kind == "requeued" || entry.kind == "delivered" {
        for seq in entry.seqs ?? [] { blocked.remove(seq) }
        continue
      }
      guard entry.kind == "undelivered", let seqs = entry.seqs, !seqs.isEmpty else { continue }
      for next in (at + 1)..<entries.count {
        let candidate = entries[next]
        if candidate.kind == "error" {
          if ConversationCliCause(code: candidate.code) != nil {
            for seq in seqs { blocked.insert(seq) }
          }
          break
        }
        if candidate.kind != "undelivered" && candidate.kind != "thinking" { break }
      }
    }
    return blocked
  }

  private static func projectMessageReferences(
    _ entry: ConversationTranscriptEntry
  ) -> (text: String, references: [ConversationStructuredReference]) {
    var structured: [ConversationStructuredReference] = []
    if let obj = entry.objective {
      structured.append(ConversationStructuredReference(
        slotId: "lead",
        targetId: obj.id,
        title: obj.title,
        kind: ConversationReferenceKind(rawKind: obj.kind),
        isLeadObjective: true
      ))
    }

    let rawText = entry.text ?? ""
    let inlineRefs = entry.references ?? []
    let markCount = rawText.unicodeScalars.filter { $0 == "\u{FFFC}" }.count

    guard markCount == inlineRefs.count else {
      // Mismatched U+FFFC mark count: preserve original text without stray marks and disable inline linking.
      let preserved = rawText.replacingOccurrences(of: referenceMark, with: "")
      return (preserved, structured)
    }

    for (idx, ref) in inlineRefs.enumerated() {
      structured.append(ConversationStructuredReference(
        slotId: "ref:\(idx)",
        targetId: ref.id,
        title: ref.title,
        kind: ConversationReferenceKind(rawKind: ref.kind),
        isLeadObjective: false
      ))
    }

    let labels = inlineRefs.map { ref -> String in
      let trimmed = ref.title.trimmingCharacters(in: .whitespacesAndNewlines)
      return trimmed.isEmpty ? "" : "@\(ref.title)"
    }
    return (resolveReferenceMarks(rawText, labels: labels), structured)
  }

  private static func resolveReferenceMarks(_ text: String, labels: [String]) -> String {
    guard text.contains(referenceMark) else { return text }
    var out = ""
    var idx = 0
    for ch in text {
      if String(ch) == referenceMark {
        if idx < labels.count {
          out.append(labels[idx])
          idx += 1
        }
      } else {
        out.append(ch)
      }
    }
    return out
  }

  static func stripReportMarkers(_ text: String) -> String {
    guard text.contains("[[report:") else { return text }
    var output: [String] = []
    var inFence = false
    for rawLine in text.split(separator: "\n", omittingEmptySubsequences: false) {
      let line = String(rawLine)
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
        inFence.toggle()
        output.append(line)
        continue
      }
      if inFence {
        output.append(line)
        continue
      }
      var stripped = ""
      var inCode = false
      var i = line.startIndex
      while i < line.endIndex {
        let ch = line[i]
        if ch == "`" {
          inCode.toggle()
          stripped.append(ch)
          i = line.index(after: i)
        } else if !inCode, line[i...].hasPrefix("[[report:"), let close = line[i...].range(of: "]]") {
          i = close.upperBound
        } else {
          stripped.append(ch)
          i = line.index(after: i)
        }
      }
      if trimmed.hasPrefix("[[report:") && stripped.trimmingCharacters(in: .whitespaces).isEmpty { continue }
      output.append(stripped)
    }
    return output.joined(separator: "\n")
  }
}

// MARK: - OpenUI open targets (web fleet-openui parseOpenUIOpenTarget + screen ports)

/// Internal targets an OpenUI `@Open` may name. HTTPS links are the renderer's.
enum ConversationOpenUITarget: Equatable, Sendable {
  case objective(String)
  case commodore(String)
  case mission(Int)

  /// `objective:`/`commodore:` + lowercase UUID, or `mission:1`…`mission:999`.
  static func parse(_ raw: String) -> ConversationOpenUITarget? {
    if let id = uuid(after: "objective:", in: raw) { return .objective(id) }
    if let id = uuid(after: "commodore:", in: raw) { return .commodore(id) }
    if raw.hasPrefix("mission:") {
      let digits = raw.dropFirst("mission:".count)
      guard (1...3).contains(digits.count), digits.first != "0",
            digits.allSatisfy({ $0.isASCII && $0.isNumber }), let number = Int(digits) else { return nil }
      return .mission(number)
    }
    return nil
  }

  private static func uuid(after prefix: String, in raw: String) -> String? {
    guard raw.hasPrefix(prefix) else { return nil }
    let id = String(raw.dropFirst(prefix.count))
    guard id.utf8.count == 36, UUID(uuidString: id) != nil, id == id.lowercased() else { return nil }
    return id
  }
}

/// Which internal targets each conversation's OpenUI `@Open` accepts, mirroring the web ports.
enum ConversationOpenUIRouting {
  /// Commodore conversation (web useCommodoreOpenUIPort): this owner's listed objectives and
  /// commodores on the roster that Home can open. `mission:N` never applies here.
  static func commodoreAccepts(
    _ raw: String,
    ownerObjectiveIds: Set<String>,
    canOpenObjective: Bool,
    canOpenCommodore: (String) -> Bool
  ) -> Bool {
    switch ConversationOpenUITarget.parse(raw) {
    case .objective(let id): return canOpenObjective && ownerObjectiveIds.contains(id)
    case .commodore(let id): return canOpenCommodore(id)
    case .mission, nil: return false
    }
  }

  /// Objective commander conversation (web objectiveOpenUIPort): a mission of this objective,
  /// or this objective itself. Other objectives have no route from the iOS commander screen.
  static func commanderAccepts(_ raw: String, objectiveId: String, missionCount: Int) -> Bool {
    switch ConversationOpenUITarget.parse(raw) {
    case .mission(let number): return number <= missionCount
    case .objective(let id): return id == objectiveId
    case .commodore, nil: return false
    }
  }
}

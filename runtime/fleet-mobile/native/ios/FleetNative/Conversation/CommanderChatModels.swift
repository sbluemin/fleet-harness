import Foundation

// The public Agent chat journal (`AgentChatJournalEvent`), reduced the way the Console's
// `group-timeline.ts` does: one journal per participant, then one timeline for the objective.

// MARK: - Wire

struct AgentChatOption: Decodable, Equatable, Sendable {
  let label: String
  let description: String?
}

struct AgentChatQuestion: Decodable, Equatable, Sendable {
  let header: String
  let question: String
  let multiSelect: Bool
  let options: [AgentChatOption]
}

struct AgentChatAnswer: Decodable, Equatable, Sendable {
  let header: String
  let value: String
}

/// A turn held open until the person answers a question or reviews a plan.
struct AgentChatAsk: Equatable, Sendable {
  let id: String
  let isPlan: Bool
  let questions: [AgentChatQuestion]
  let plan: String
  let truncated: Bool
  var outcome: String? = nil
  var answers: [AgentChatAnswer] = []

  /// Approval means agreeing to what was shown, so a plan cut short, or not shown at all, cannot be approved.
  var canApprove: Bool {
    isPlan && !truncated && !plan.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }
}

struct AgentChatJournalRow: Decodable, Sendable {
  let seq: Double
  let at: Double?
  let event: AgentChatEvent
}

struct AgentChatEvent: Decodable, Sendable {
  struct Origin: Decodable, Sendable {
    struct Human: Decodable, Sendable {
      let id: String
      let targetObjectiveId: String?
      let copy: Bool?
      let act: String?
      let author: String?
    }
    let kind: String
    let objectiveId: String?
    let title: String?
    let roster: Bool?
    let humanInput: Human?
  }
  struct Attachment: Decodable, Sendable {
    struct Quote: Decodable, Sendable {
      struct Source: Decodable, Sendable {
        let label: String
        let ref: String?
      }
      let kind: String?
      let note: String?
      let excerpt: String
      let source: Source?
    }
    let id: String?
    let quote: Quote?
  }
  struct ToolDetail: Decodable, Sendable {
    struct Section: Decodable, Sendable { let kind: String; let text: String }
    let sections: [Section]
  }
  struct Queued: Decodable, Sendable {
    let id: String
    let text: String
    let by: Origin?
  }
  struct Compact: Decodable, Sendable {
    let before: Double
    let after: Double?
    let trigger: String?
  }

  let kind: String
  let text: String?
  let id: String?
  let name: String?
  let at: Double?
  let by: Origin?
  let attachments: [Attachment]?
  let recording: Bool?
  let toolDetail: ToolDetail?
  let ok: Bool?
  let summary: String?
  let stopped: Bool?
  let code: String?
  let form: String?
  let questions: [AgentChatQuestion]?
  let plan: String?
  let truncated: Bool?
  let outcome: String?
  let answers: [AgentChatAnswer]?
  let entries: [Queued]?
  let inTurn: Bool?
  let compact: Compact?
}

// MARK: - Journal

enum CommanderCommandState: Equatable, Sendable {
  case running
  case done(String?)
  case failed
}

enum CommanderSpeaker: Hashable, Sendable {
  case human
  case commodore
  /// The commander or a member, by its session ID.
  case participant(String)
  /// Another session named only by its title.
  case named(String)
}

/// Whom a message tool addressed: resolved against the roster only when drawn.
enum CommanderAddress: Equatable, Sendable {
  case commander
  case session(String)
  case role(String)
}

struct CommanderEntry: Equatable, Sendable, Identifiable {
  enum Body: Equatable, Sendable {
    case message(CommanderMessage)
    case relay(to: CommanderAddress?, text: String, failed: Bool)
    case notice(String)
    case ask(AgentChatAsk)
    case failure(code: String)
    case command(name: String, state: CommanderCommandState, trigger: String?)
  }

  let id: String
  let at: Double?
  /// The participant whose journal holds the line.
  let owner: String
  let speaker: CommanderSpeaker
  var body: Body

  /// The chat draws what the person and the commander said, a member's answer to the person's own words, questions,
  /// and failures the person must know of. A member answering the commander is mail between sessions.
  /// The journal still reads tool calls, mail between sessions and host notices; they are never drawn.
  func isConversation(commanderId: String) -> Bool {
    switch body {
    case .message(let message):
      switch speaker {
      case .commodore, .named: return false
      case .participant(let id) where id != commanderId && !message.answersPerson: return false
      case .human, .participant: break
      }
      return !message.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || !message.quotes.isEmpty || !message.attachmentIds.isEmpty
    case .ask, .failure: return true
    case .command(_, let state, _): return state == .failed
    case .relay, .notice: return false
    }
  }
}

struct CommanderMessage: Equatable, Sendable {
  var text: String
  var isStreaming = false
  var isPending = false
  /// The commander's copy of words sent to a member. The original always wins over it.
  var isCopy = false
  /// Set when the person addressed someone other than the commander.
  var recipient: String? = nil
  var quotes: [ConversationQuote] = []
  var attachmentIds: [String] = []
  var media: [ConversationReadMedia] = []
  /// Said in a turn the person opened or joined by speaking to this participant directly.
  var answersPerson = false
}

/// One participant's conversation.
struct CommanderJournal: Equatable, Sendable {
  static let entryLimit = 600
  static let textLimit = 60_000
  private static let messageTools: Set<String> = [
    "mcp__fleet-objectives__message", "mcp__fleet-commander__member_message", "mcp__fleet-member__message_commander",
  ]

  let owner: String
  private(set) var entries: [CommanderEntry] = []
  private(set) var truncated = false
  /// What the running turn is doing, in the Console's step words.
  private(set) var step: String?
  /// The saved record of a resting session cannot be answered: only a live one holds its turn open.
  var isLive = false
  private var draftId: String?
  private var turn: String?
  private var lastClosedTurn: String?
  /// Whether the open turn holds the person's own words. A new turn starts without them.
  private var turnIsForPerson = false
  private var queue: [CommanderEntry] = []
  private var queueSeen: [String: Double] = [:]

  init(owner: String) { self.owner = owner }

  static func history(_ data: Data, owner: String) -> CommanderJournal? {
    struct Lossy: Decodable {
      let row: AgentChatJournalRow?
      init(from decoder: Decoder) throws { row = try? AgentChatJournalRow(from: decoder) }
    }
    struct Page: Decodable { let entries: [Lossy]; let truncated: Bool? }
    guard let page = try? JSONDecoder().decode(Page.self, from: data) else { return nil }
    var journal = CommanderJournal(owner: owner)
    for item in page.entries { if let row = item.row { journal.apply(row) } }
    if page.truncated == true { journal.truncated = true }
    return journal
  }

  var pendingAsks: [AgentChatAsk] {
    guard isLive else { return [] }
    return entries.compactMap { entry in
      if case .ask(let ask) = entry.body, ask.outcome == nil { return ask }
      return nil
    }
  }

  /// Everything to draw, words still waiting in the queue included.
  var lines: [CommanderEntry] { entries + queue }

  mutating func markTruncated() { truncated = true }

  mutating func apply(_ row: AgentChatJournalRow) {
    let event = row.event, at = row.at ?? event.at
    let id = "message:\(owner):\(row.seq)"
    let me = CommanderSpeaker.participant(owner)
    func open() -> String { "turn:\(owner):\(row.seq)" }

    switch event.kind {
    case "cleared":
      let live = isLive
      self = CommanderJournal(owner: owner)
      isLive = live
      return

    case "dispatch", "turn-inject":
      if event.kind == "dispatch" {
        turn = open()
        lastClosedTurn = nil
        step = "think"
        turnIsForPerson = false
      }
      let origin = event.by, human = origin?.kind == "plugin" ? origin?.humanInput : nil
      let raw = event.text ?? ""
      if origin?.kind == "plugin", human == nil {
        if !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          append(CommanderEntry(id: id, at: at, owner: owner, speaker: me, body: .notice(raw)))
        }
        break
      }
      // A roster message is drawn once, as the sender's relay line.
      if origin?.kind == "objectiveRecord", origin?.roster == true, origin?.objectiveId != owner { break }
      let speaker: CommanderSpeaker = human?.author == "commodore" ? .commodore
        : origin?.kind == "objectiveRecord" ? .named(origin?.title ?? "") : .human
      // A copy that names its target was said to someone else. Words to everyone are copies without one.
      if speaker == .human, human?.copy != true || human?.targetObjectiveId == nil { turnIsForPerson = true }
      let split = ConversationQuoteCodec.split(human?.act == nil ? raw : Self.unquoted(raw))
      append(CommanderEntry(
        id: human.map { "human:\($0.id)" } ?? id, at: at, owner: owner, speaker: speaker,
        body: .message(CommanderMessage(
          text: split.text,
          isCopy: human?.copy == true, recipient: human?.targetObjectiveId,
          quotes: split.quotes + (event.attachments ?? []).compactMap { item in
            item.quote.map {
              ConversationQuote(id: Self.quoteId, kind: $0.kind ?? "comment", excerpt: $0.excerpt,
                                sourceLabel: $0.source?.label ?? "", sourceRef: $0.source?.ref, note: $0.note)
            }
          },
          attachmentIds: (event.attachments ?? []).compactMap(\.id)
        ))
      ))

    case "text-delta":
      guard let text = event.text, !text.isEmpty else { return }
      step = "text"
      if let draftId, let index = entries.lastIndex(where: { $0.id == draftId }), case .message(var message) = entries[index].body {
        message.text = String((message.text + text).prefix(Self.textLimit))
        entries[index].body = .message(message)
      } else {
        turn = turn ?? open()
        draftId = id
        append(CommanderEntry(id: id, at: at, owner: owner, speaker: me,
                              body: .message(CommanderMessage(text: String(text.prefix(Self.textLimit)), isStreaming: true,
                                                              answersPerson: turnIsForPerson))))
      }

    case "text":
      guard let text = event.text else { return }
      // The finished text replaces its own draft in place, so the bubble neither doubles nor moves.
      if let draftId, let index = entries.lastIndex(where: { $0.id == draftId }), case .message(var message) = entries[index].body {
        message.text = text
        message.isStreaming = false
        entries[index].body = .message(message)
      } else if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        turn = turn ?? open()
        append(CommanderEntry(id: id, at: at, owner: owner, speaker: me, body: .message(CommanderMessage(text: text, answersPerson: turnIsForPerson))))
      }
      draftId = nil

    case "request-start": step = "think"

    case "tool-start": step = Self.step(for: event.name) ?? step

    case "tool":
      step = Self.step(for: event.name) ?? step
      guard let name = event.name, Self.messageTools.contains(name), let toolId = event.id else { return }
      let message = event.toolDetail?.sections.first { $0.kind == "message" }?.text ?? ""
      let addressed = message.hasPrefix("→ ")
      let split = message.firstIndex(of: "\n")
      let token = addressed ? String(message[..<(split ?? message.endIndex)].dropFirst(2)) : ""
      let body = !addressed ? message : split.map { String(message[message.index(after: $0)...]) } ?? ""
      append(CommanderEntry(id: "relay:\(owner):\(toolId)", at: at, owner: owner, speaker: me,
                            body: .relay(to: Self.address(token), text: body, failed: false)))

    case "tool-result":
      guard let toolId = event.id, event.ok == false,
            let index = entries.lastIndex(where: { $0.id == "relay:\(owner):\(toolId)" }),
            case .relay(let to, let text, _) = entries[index].body else { return }
      entries[index].body = .relay(to: to, text: text, failed: true)

    case "read-media":
      guard let mediaId = event.id else { return }
      let media = ConversationReadMedia(id: mediaId, recording: event.recording == true)
      turn = turn ?? open()
      if let last = entries.indices.last, entries[last].speaker == me, case .message(var message) = entries[last].body, !message.isStreaming {
        message.media.append(media)
        entries[last].body = .message(message)
      } else {
        append(CommanderEntry(id: id, at: at, owner: owner, speaker: me, body: .message(CommanderMessage(text: "", media: [media]))))
      }

    case "ask":
      guard let askId = event.id else { return }
      append(CommanderEntry(id: "ask:\(owner):\(askId)", at: at, owner: owner, speaker: me, body: .ask(AgentChatAsk(
        id: askId, isPlan: event.form == "plan", questions: event.questions ?? [], plan: event.plan ?? "",
        truncated: event.truncated == true
      ))))

    case "ask-settled":
      guard let askId = event.id else { return }
      settle(askId, outcome: event.outcome ?? "dismissed", answers: event.answers ?? [])

    case "turn-start":
      guard turn == nil else { return }
      turn = open()
      lastClosedTurn = nil
      step = "think"

    case "turn-end":
      closeDraft()
      lastClosedTurn = turn
      turn = nil
      turnIsForPerson = false
      step = nil
      if event.ok == false, event.stopped != true {
        append(failure("turn_failed", id: "failure:\(lastClosedTurn ?? String(row.seq))", at: at))
      }

    case "error":
      guard let code = event.code else { return }
      // The cause arrives next to the failed turn. It replaces the plain line instead of standing twice.
      append(failure(code, id: "failure:\(turn ?? lastClosedTurn ?? String(row.seq))", at: at))

    case "command":
      append(CommanderEntry(id: "command:\(owner):\(row.seq)", at: at, owner: owner, speaker: me,
                            body: .command(name: event.name ?? "", state: .running, trigger: nil)))

    case "command-progress":
      step = "compact"
      guard runningCommand == nil else { return }
      append(CommanderEntry(id: "command:\(owner):\(row.seq)", at: at, owner: owner, speaker: me,
                            body: .command(name: "/compact", state: .running, trigger: event.inTurn == true ? "auto" : nil)))

    case "command-end":
      if turn == nil { step = nil }
      let index = runningCommand ?? {
        entries.append(CommanderEntry(id: "command:\(owner):\(row.seq)", at: at, owner: owner, speaker: me,
                                      body: .command(name: "/compact", state: .running, trigger: nil)))
        return entries.count - 1
      }()
      guard case .command(let name, _, let trigger) = entries[index].body else { return }
      let state: CommanderCommandState = event.ok == false ? .failed : .done(event.compact.map(Self.compactSummary))
      entries[index].body = .command(name: name, state: state, trigger: event.compact?.trigger ?? trigger)

    case "queue":
      var seen: [String: Double] = [:]
      queue = (event.entries ?? []).enumerated().compactMap { index, item in
        let human = item.by?.kind == "plugin" ? item.by?.humanInput : nil
        guard item.by == nil || (human != nil && human?.author != "commodore"),
              !item.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        let first = queueSeen[item.id] ?? at.map { $0 + Double(index) }
        if let first { seen[item.id] = first }
        let split = ConversationQuoteCodec.split(human?.act == nil ? item.text : Self.unquoted(item.text))
        return CommanderEntry(
          id: human.map { "human:\($0.id)" } ?? "pending:\(owner):\(item.id)", at: first, owner: owner, speaker: .human,
          body: .message(CommanderMessage(text: split.text, isPending: true,
                                          isCopy: human?.copy == true, recipient: human?.targetObjectiveId, quotes: split.quotes))
        )
      }
      queueSeen = seen

    default: return
    }
  }

  /// Also used right after the server accepted an answer, before its journal line arrives.
  mutating func settle(_ askId: String, outcome: String, answers: [AgentChatAnswer] = []) {
    guard let index = entries.lastIndex(where: { $0.id == "ask:\(owner):\(askId)" }),
          case .ask(var ask) = entries[index].body, ask.outcome == nil || !answers.isEmpty else { return }
    ask.outcome = outcome
    ask.answers = answers
    entries[index].body = .ask(ask)
  }

  private var runningCommand: Int? {
    entries.lastIndex { if case .command(_, .running, _) = $0.body { return true } else { return false } }
  }

  private func failure(_ code: String, id: String, at: Double?) -> CommanderEntry {
    CommanderEntry(id: id, at: at, owner: owner, speaker: .participant(owner), body: .failure(code: code))
  }

  private mutating func closeDraft() {
    if let draftId, let index = entries.lastIndex(where: { $0.id == draftId }), case .message(var message) = entries[index].body {
      message.isStreaming = false
      entries[index].body = .message(message)
    }
    draftId = nil
  }

  private mutating func append(_ entry: CommanderEntry) {
    // The same coordinate stands once: a replayed or refined line keeps its place.
    if let index = entries.lastIndex(where: { $0.id == entry.id }) { entries[index].body = entry.body; return }
    entries.append(entry)
    if entries.count > Self.entryLimit {
      entries.removeFirst(entries.count - Self.entryLimit)
      truncated = true
    }
  }

  private static let quoteId = UUID(uuid: (0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0))

  private static func unquoted(_ text: String) -> String {
    text.split(separator: "\n", omittingEmptySubsequences: false).map { line in
      line.hasPrefix("> ") ? line.dropFirst(2) : line.hasPrefix(">") ? line.dropFirst() : line
    }.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private static func address(_ token: String) -> CommanderAddress? {
    let value = token.trimmingCharacters(in: .whitespaces)
    guard !value.isEmpty, value.range(of: #"^objective-[0-9a-f]{6}-(?:cmdr|member-\d+)$"#, options: [.regularExpression, .caseInsensitive]) == nil else { return nil }
    if value == "commander" { return .commander }
    return UUID(uuidString: value) != nil ? .session(value.lowercased()) : .role(value)
  }

  private static func compactSummary(_ result: AgentChatEvent.Compact) -> String {
    let strings = CommanderChatStrings()
    let percent = result.after.flatMap { result.before > 0 ? Int(((1 - $0 / result.before) * 100).rounded()) : nil }
    return strings.compacted(before: ProfileContextUsage.tokens(result.before),
                             after: result.after.map(ProfileContextUsage.tokens), percent: percent)
  }

  private static func step(for tool: String?) -> String? {
    guard let tool else { return nil }
    if messageTools.contains(tool) { return "delegate" }
    switch tool {
    case "Read", "Grep", "Glob", "LS", "NotebookRead": return "read"
    case "Edit", "MultiEdit", "Write", "NotebookEdit": return "edit"
    case "Bash", "BashOutput", "KillShell": return "run"
    case "WebFetch", "WebSearch": return "fetch"
    case "Task", "Agent", "Workflow": return "delegate"
    default: return nil
    }
  }
}

// MARK: - Timeline

enum CommanderTimeline {
  /// One order for everything said around an objective. Words that are known by the same send ID in two
  /// journals stand once, with the original kept over the commander's copy and a delivered line over a waiting one.
  static func merge(_ journals: [CommanderJournal], sent: [CommanderEntry] = []) -> [CommanderEntry] {
    var order: [String] = []
    var byId: [String: CommanderEntry] = [:]
    func rank(_ entry: CommanderEntry) -> Int {
      guard case .message(let message) = entry.body else { return 0 }
      return (message.isPending ? 0 : 2) + (message.isCopy ? 0 : 1)
    }
    for entry in sent + journals.flatMap(\.lines) {
      if let held = byId[entry.id] {
        if rank(entry) > rank(held) { byId[entry.id] = entry }
      } else {
        order.append(entry.id)
        byId[entry.id] = entry
      }
    }
    // Lines without a time keep their own journal's order behind the line before them.
    var last: [String: Double] = [:]
    let keyed = order.enumerated().compactMap { index, id -> (at: Double, index: Int, entry: CommanderEntry)? in
      guard let entry = byId[id] else { return nil }
      var at = entry.at ?? last[entry.owner] ?? 0
      if case .message(let message) = entry.body, message.isPending, entry.at == nil { at = .greatestFiniteMagnitude }
      last[entry.owner] = at
      return (at, index, entry)
    }
    return keyed.sorted { ($0.at, $0.index) < ($1.at, $1.index) }.map(\.entry)
  }
}

// MARK: - Recipients

/// Where the composer's words go. Nothing chosen means the commander.
enum CommanderRecipient: Hashable, Sendable {
  case commander
  case member(String)
  case everyone
  case commodore

  static let prefix = "to:"

  var chipId: String {
    switch self {
    case .commander: return Self.prefix + "commander"
    case .member(let id): return Self.prefix + "member:" + id
    case .everyone: return Self.prefix + "everyone"
    case .commodore: return Self.prefix + "commodore"
    }
  }

  init?(chipId: String) {
    guard chipId.hasPrefix(Self.prefix) else { return nil }
    let value = String(chipId.dropFirst(Self.prefix.count))
    switch value {
    case "commander": self = .commander
    case "everyone": self = .everyone
    case "commodore": self = .commodore
    default:
      guard value.hasPrefix("member:") else { return nil }
      self = .member(String(value.dropFirst("member:".count)))
    }
  }
}

/// A composer document read as one send: a single recipient, the words without its chip, and the plugins.
struct CommanderDraft: Equatable {
  let quotes: [ConversationQuote]
  var wireText: String { ConversationQuoteCodec.compose(text: text, quotes: quotes) }
  let recipient: CommanderRecipient
  let text: String
  let references: [ComposerReference]
  /// `contextReferences` of the objective routes; the names stay in the text.
  let plugins: [(id: String, label: String)]

  static func == (a: Self, b: Self) -> Bool {
    a.recipient == b.recipient && a.quotes == b.quotes && a.text == b.text && a.references == b.references
      && a.plugins.map(\.id) == b.plugins.map(\.id)
  }

  init(_ document: ComposerDocument, quotes: [ConversationQuote] = []) {
    self.quotes = quotes
    recipient = document.recipientChips.first?.recipient ?? .commander
    var stripped = document
    for (offset, _) in document.recipientChips.reversed() {
      stripped.replace(stripped.chipRange(at: offset), with: "")
    }
    if recipient == .commodore {
      // The Commodore's own route takes a mark per reference, like the one-to-one chat.
      let outgoing = stripped.outgoing()
      text = outgoing.text
      references = outgoing.references
      plugins = []
    } else {
      var seen = Set<String>()
      plugins = stripped.chips.sorted { $0.key < $1.key }.compactMap { _, chip in
        guard case .plugin(let id)? = chip.reference, seen.insert(id).inserted else { return nil }
        return (id, chip.name)
      }
      references = []
      text = stripped.serialized(names: [:])
    }
  }
}

extension ComposerDocument {
  var recipientChips: [(offset: Int, recipient: CommanderRecipient)] {
    chips.sorted { $0.key < $1.key }.compactMap { offset, chip in
      CommanderRecipient(chipId: chip.id).map { (offset, $0) }
    }
  }

  fileprivate func chipRange(at offset: Int) -> NSRange {
    let source = text as NSString
    let spaced = offset + 1 < source.length && source.character(at: offset + 1) == 32
    return NSRange(location: offset, length: spaced ? 2 : 1)
  }

  /// A message has one recipient: the newest choice replaces the one before it.
  func keepingOneRecipient(after previous: ComposerDocument) -> ComposerDocument {
    let chosen = recipientChips
    guard chosen.count > 1 else { return self }
    let before = Set(previous.recipientChips.map(\.recipient))
    let keep = chosen.last { !before.contains($0.recipient) } ?? chosen[chosen.count - 1]
    var next = self
    for item in chosen.reversed() where item.offset != keep.offset {
      next.replace(next.chipRange(at: item.offset), with: "")
    }
    return next
  }

  func addressed(to recipient: CommanderRecipient, name: String) -> ComposerDocument {
    var next = self
    for item in recipientChips.reversed() { next.replace(next.chipRange(at: item.offset), with: "") }
    if recipient != .commander {
      next.replace(NSRange(location: 0, length: 0), with: "\u{fffc} ",
                   chip: ComposerCandidate(id: recipient.chipId, name: name, label: name))
    }
    return next
  }
}

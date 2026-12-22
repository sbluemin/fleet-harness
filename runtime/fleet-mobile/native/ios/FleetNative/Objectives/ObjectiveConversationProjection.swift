import Foundation

/// The Console's `projectObjectiveConversation`: what the owning Commodore's log says about one objective,
/// joined with the objective's consultations and decisions in order of time.
struct ObjectiveConversation: Equatable {
  enum Speaker: Hashable {
    case human
    case commander
    /// The owner, or another Commodore by ID.
    case commodore(String)
    case session(id: String, title: String?)
  }

  enum Kind: Equatable { case message, ask, answer, consult(isAnswered: Bool), reply }

  struct Line: Equatable, Identifiable {
    enum Body: Equatable {
      case text(Kind, String, missionId: String?)
      case decision(ObjectiveDecision)
    }
    let id: String
    let at: Double
    let speaker: Speaker
    let body: Body
    var quotes: [ConversationQuote] = []
    var isStreaming = false

    var decision: ObjectiveDecision? { if case .decision(let decision) = body { return decision } else { return nil } }
  }

  private(set) var lines: [Line] = []
  private(set) var speakers: [Speaker] = []
  var decisionCount: Int { lines.reduce(0) { $0 + ($1.decision == nil ? 0 : 1) } }

  init(objectiveId id: String, ownerId: String, decisions: [ObjectiveDecision], entries: [ConversationTranscriptEntry],
       live: [ConversationLiveEvent] = [], context: ConversationTimelineContext = .init(), isKorean: Bool) {
    func speaker(_ actor: ObjectiveActor?) -> Speaker {
      switch actor {
      case .commander: return .commander
      case .commodore(let commodoreId, _): return .commodore(commodoreId)
      case .objectiveRecord(let sessionId, let title): return .session(id: sessionId, title: title)
      case .human, nil: return .human
      }
    }
    // Neighbouring lines never lend each other an objective: only what the host recorded counts.
    func addressed(_ thread: String?, _ report: ConversationReportBlock?) -> Bool {
      report.map { $0.objectives.contains { $0.id == id } } ?? (thread == id)
    }
    // A question may lie outside the loaded page; the state still knows which objective it was about.
    var targets = context.askObjectives

    for entry in entries {
      func add(_ speaker: Speaker, _ kind: Kind, _ text: String, quotes: [ConversationQuote] = []) {
        lines.append(Line(id: "c\(entry.seq)", at: entry.at, speaker: speaker, body: .text(kind, text, missionId: nil), quotes: quotes))
      }
      switch entry.kind {
      case "message":
        if let parsed = Self.message(entry, about: id) { add(.human, .message, parsed.text, quotes: parsed.quotes) }
      case "text":
        guard addressed(entry.threadObjectiveId, entry.report) else { continue }
        let text = ConversationProjector.stripReportMarkers(entry.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { add(.commodore(ownerId), .message, text) }
      case "ask":
        guard let askId = entry.askId, let target = entry.objective?.id ?? targets[askId] ?? entry.threadObjectiveId else { continue }
        targets[askId] = target
        if target == id { add(.commodore(ownerId), .ask, Self.question(entry)) }
      case "ask-answered":
        guard let askId = entry.askId, targets[askId] == id else { continue }
        let answers = entry.answers ?? []
        add(.human, .answer, answers.enumerated().map { index, answer in
          (answers.count > 1 ? "\(index + 1). " : "") + (answer.summary.isEmpty ? "—" : answer.summary)
        }.joined(separator: "\n"))
      default: continue
      }
    }
    for consult in context.consults where consult.objectiveId == id {
      lines.append(Line(id: "consult:" + consult.id, at: consult.at, speaker: .commander,
                        body: .text(.consult(isAnswered: consult.repliedAt != nil), consult.question, missionId: consult.missionId)))
      if let at = consult.repliedAt {
        lines.append(Line(id: "reply:" + consult.id, at: at, speaker: consult.repliedBy.map(speaker) ?? .commodore(ownerId),
                          body: .text(.reply, consult.reply ?? (isKorean ? "추가 의견 없음" : "No additional advice"), missionId: consult.missionId)))
      }
    }
    for decision in decisions {
      lines.append(Line(id: "decision:" + decision.id, at: decision.at, speaker: speaker(decision.by), body: .decision(decision)))
    }
    lines = lines.enumerated().sorted { ($0.element.at, $0.offset) < ($1.element.at, $1.offset) }.map(\.element)

    // A delta has no time of its own. It belongs after everything, and only to the turn that is still open.
    if let boundary = entries.last(where: { ["wake", "result", "session", "error"].contains($0.kind) }), boundary.kind == "wake" {
      for (index, event) in live.enumerated() where event.kind == "text-delta" && addressed(event.threadObjectiveId, event.report) {
        let text = ConversationProjector.stripReportMarkers(event.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { continue }
        lines.append(Line(id: "live:\(event.report?.blockId ?? String(index))", at: max(boundary.at, lines.last?.at ?? 0),
                          speaker: .commodore(ownerId), body: .text(.message, text, missionId: nil), isStreaming: true))
      }
    }
    for line in lines where !speakers.contains(line.speaker) { speakers.append(line.speaker) }
  }

  /// Only the token this app or the Console added for the objective itself is dropped; other references keep their names.
  private static func message(_ entry: ConversationTranscriptEntry, about id: String) -> (text: String, quotes: [ConversationQuote])? {
    let references = entry.references ?? []
    guard entry.threadObjectiveId == id || entry.objective?.id == id
      || references.contains(where: { $0.kind == nil && $0.id == id }) else { return nil }
    let raw = ConversationQuoteCodec.split(entry.text ?? "")
    let source = raw.text
    let stands = !source.dropFirst().trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    var output = "", index = 0
    for (offset, character) in source.enumerated() {
      guard character == "\u{fffc}" else { output.append(character); continue }
      defer { index += 1 }
      guard references.indices.contains(index) else { continue }
      let reference = references[index]
      if offset == 0, reference.kind == nil, reference.id == id, stands { continue }
      output += "@" + reference.title
    }
    let text = output.trimmingCharacters(in: .whitespacesAndNewlines)
    return text.isEmpty && raw.quotes.isEmpty ? nil : (text, raw.quotes)
  }

  private static func question(_ entry: ConversationTranscriptEntry) -> String {
    let questions = entry.questions ?? []
    let lines = questions.enumerated().map { index, question in
      let options = question.options.isEmpty ? "" : " (" + question.options.joined(separator: " / ") + ")"
      return "- " + (questions.count > 1 ? "\(index + 1). " : "") + question.text + options
    }
    let reason = (entry.reason ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    return ((reason.isEmpty ? [] : ["> " + reason.replacingOccurrences(of: "\n", with: "\n> ")]) + [lines.joined(separator: "\n")])
      .filter { !$0.isEmpty }.joined(separator: "\n\n")
  }
}

struct ObjectiveConversationStrings {
  let isKorean: Bool
  private func pick(_ ko: String, _ en: String) -> String { isKorean ? ko : en }

  var title: String { pick("목표 대화", "Goal chat") }
  var open: String { pick("목표 대화 열기", "Open goal chat") }
  var collapse: String { pick("목표 대화 접기", "Collapse goal chat") }
  var decisionsOnly: String { pick("결정만", "Decisions only") }
  func summary(_ count: Int) -> String { pick("결정 \(count)개 · 시간순", "Decisions: \(count) · Oldest first") }
  var empty: String { pick("아직 대화가 없어요. 이 목표에 대해 사령관에게 물어보세요.", "No messages yet. Ask the Commodore about this goal.") }
  var noDecisions: String { pick("아직 결정 기록이 없어요.", "No decisions yet.") }
  var decision: String { pick("결정", "Decision") }
  var consult: String { pick("자문", "Consultation") }
  var unanswered: String { pick("답변 대기", "Unanswered") }
  var reply: String { pick("답변", "Reply") }
  var ask: String { pick("질문", "Question") }
  var why: String { pick("근거", "Reason") }
  var declined: String { pick("결정 안 함", "No decision") }
  func mission(_ number: Int) -> String { pick("임무 \(number)", "Mission \(number)") }
}

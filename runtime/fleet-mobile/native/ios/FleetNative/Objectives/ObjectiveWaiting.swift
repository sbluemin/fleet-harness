import SwiftUI

/// Top of the objective detail: who on this objective waits for the person and the last question they asked.
/// Read-only — it never sends, saves or opens a stream. It reuses Home's waiting rule (agent sessions list:
/// `chatActive && attentionPending`, the commander before members) and the existing chat-history read for the
/// question text. Shown only on a valid full-access session, for this objective's own participants.
struct ObjectiveWaitingInfo: View {
  let session: ConsoleSessionHandle
  let objective: ObjectiveItem
  let isKorean: Bool
  let onTalk: (() -> Void)?
  /// Opens the waiting participant's chat, by its session ID.
  let onAnswer: ((String) -> Void)?

  @State private var waiting: ObjectiveWaitingQuestion?

  init(session: ConsoleSessionHandle, objective: ObjectiveItem, isKorean: Bool, onTalk: (() -> Void)?,
       onAnswer: ((String) -> Void)? = nil) {
    self.session = session
    self.objective = objective
    self.isKorean = isKorean
    self.onTalk = onTalk
    self.onAnswer = onAnswer
  }

  /// The objective's own sessions: the commander (objective id) and its members. Nothing outside this scope is read.
  private var participants: [String: String?] {
    var out: [String: String?] = [objective.id: nil]
    for member in objective.members { out[member.id] = member.role }
    return out
  }

  private var eligible: Bool {
    session.isValid && session.accessGrade == .full && objective.archived != true && objective.removed == nil
  }

  var body: some View {
    Group {
      if eligible, let waiting {
        VStack(alignment: .leading, spacing: 8) {
          Label(title(waiting.role), systemImage: "hourglass")
            .fleetFont(.subheadline, weight: .semibold)
            .foregroundStyle(FleetPalette.warn)
          if let question = waiting.question {
            Text(question)
              .fleetFont(.subheadline)
              .foregroundStyle(FleetPalette.text)
              .lineLimit(4)
              .textSelection(.enabled)
              .accessibilityIdentifier("objectiveWaitingQuestion")
          }
          if let onAnswer {
            Button { onAnswer(waiting.participantId) } label: {
              Label(CommanderChatStrings(isKorean: isKorean).answerInChat, systemImage: "bubble.left.and.text.bubble.right")
            }
            .buttonStyle(ObjectiveNeutralProminentButtonStyle())
            .accessibilityIdentifier("objectiveAnswerInChat")
          } else if let onTalk {
            Button(action: onTalk) {
              Label(isKorean ? "사령관에게 말하기" : "Talk to the Commodore", systemImage: "bubble.left")
                .fleetFont(.subheadline, weight: .medium)
            }
            .accessibilityIdentifier("objectiveTalkToCommodore")
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("objectiveWaitingNotice")
      }
    }
    .task(id: taskKey) { await watch() }
  }

  private var taskKey: String {
    "\(session.sessionKey)|\(objective.id)|\(objective.members.map(\.id).sorted().joined(separator: ","))|\(eligible)"
  }

  private func title(_ role: String?) -> String {
    guard let role else { return isKorean ? "지휘관이 입력을 기다려요" : "The commander is waiting for you" }
    let name = role.isEmpty ? (isKorean ? "대원" : "A member") : role
    return isKorean ? "\(name)이(가) 입력을 기다려요" : "\(name) is waiting for you"
  }

  /// Load once, then re-read when the existing agent feed reports activity for these participants (coalesced).
  @MainActor
  private func watch() async {
    guard eligible else {
      waiting = nil
      return
    }
    let ids = Set(participants.keys)
    let (changes, continuation) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
    let stop = session.conversationEvents.isReady
      ? session.conversationEvents.watchAgents(ids) { continuation.yield() }
      : {}
    defer {
      stop()
      continuation.finish()
    }
    await refresh()
    // No timer: wake only on agent activity for these participants, coalesced like Home (180 ms).
    for await _ in changes {
      try? await Task.sleep(nanoseconds: 180_000_000)
      guard !Task.isCancelled else { break }
      await refresh()
    }
  }

  @MainActor
  private func refresh() async {
    let scope = participants
    let current = session
    guard eligible else {
      waiting = nil
      return
    }
    let next = await ObjectiveWaitingQuestion.load(session: current, participants: scope)
    guard !Task.isCancelled, current.isValid, current.accessGrade == .full else { return }
    if next != waiting { waiting = next }
  }
}

/// The waiting participant and its last unsettled question, read from existing data only.
struct ObjectiveWaitingQuestion: Equatable, Sendable {
  let participantId: String
  /// nil = the commander, otherwise the member's board role.
  let role: String?
  let question: String?

  static let questionLimit = 280

  static func load(session: ConsoleSessionHandle, participants: [String: String?]) async -> ObjectiveWaitingQuestion? {
    guard let sessions = try? await session.getSessions() else { return nil }
    let waitingIds = Set(sessions.filter { $0.isChatActive && $0.attentionPending == true }.map(\.sessionId))
      .intersection(participants.keys)
    // Home's rule (`withWaitingSessions`): the commander first, else the lowest member id.
    let commanderId = participants.first { $0.value == nil }?.key
    guard let waitingId = commanderId.flatMap({ waitingIds.contains($0) ? $0 : nil }) ?? waitingIds.min() else { return nil }
    let role = participants[waitingId] ?? nil
    var question: String?
    if let id = UUID(uuidString: waitingId), let response = try? await session.agentRead(.history(id)), response.status == 200 {
      // Same order as Android: an unanswered ask first, else the last assistant text after the last prompt.
      question = lastOpenAsk(in: response.body) ?? lastMessage(in: response.body)
    }
    return ObjectiveWaitingQuestion(participantId: waitingId, role: role, question: question)
  }

  /// The last `ask` journal event with no later `ask-settled` for the same id. Questions join their text;
  /// a plan shows its opening lines. Bounded to `questionLimit` characters.
  static func lastOpenAsk(in data: Data) -> String? {
    guard
      let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let entries = root["entries"] as? [[String: Any]]
    else { return nil }
    var settled = Set<String>()
    for entry in entries.reversed() {
      guard let event = entry["event"] as? [String: Any], let kind = event["kind"] as? String else { continue }
      let id = event["id"] as? String ?? ""
      if kind == "ask-settled" {
        settled.insert(id)
        continue
      }
      guard kind == "ask", !settled.contains(id) else { continue }
      let text: String
      if let questions = event["questions"] as? [[String: Any]], !questions.isEmpty {
        text = questions.compactMap { ($0["question"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) }
          .filter { !$0.isEmpty }
          .joined(separator: "\n")
      } else {
        text = (event["plan"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      }
      return excerpt(text)
    }
    return nil
  }

  /// Android `ObjectiveWaiting.lastMessage`: the last assistant `text` block (or `text-delta` run) after the last
  /// prompt. A later `dispatch` / `turn-inject` / `cleared` hides it. User and system messages are never text events.
  static func lastMessage(in data: Data) -> String? {
    guard
      let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let entries = root["entries"] as? [[String: Any]]
    else { return nil }
    var last: String?
    var delta = ""
    func flush() {
      if !delta.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { last = delta }
      delta = ""
    }
    for entry in entries {
      guard let event = entry["event"] as? [String: Any] else { continue }
      switch (event["kind"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines) {
      case "text-delta":
        delta += event["text"] as? String ?? ""
      case "text":
        delta = ""
        if let text = event["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { last = text }
      case "dispatch", "turn-inject", "cleared":
        delta = ""
        last = nil
      default:
        flush()
      }
    }
    flush()
    return last.flatMap(excerpt)
  }

  /// Android `ObjectiveWaiting.excerpt`: trim, fold 3+ blank lines, cap at `questionLimit` with an ellipsis.
  static func excerpt(_ text: String) -> String? {
    let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "\n{3,}", with: "\n\n", options: .regularExpression)
    guard !clean.isEmpty else { return nil }
    guard clean.count > questionLimit else { return clean }
    let cut = String(clean.prefix(questionLimit))
    return cut.replacingOccurrences(of: "\\s+$", with: "", options: .regularExpression) + "…"
  }
}

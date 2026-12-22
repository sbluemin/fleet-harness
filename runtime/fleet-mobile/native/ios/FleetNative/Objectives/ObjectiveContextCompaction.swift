import SwiftUI

/// Compacting an objective's sessions, reached from the commander chat and the objective's overflow menu.
enum ObjectiveContextCompaction {
  struct Counts: Decodable, Equatable, Sendable {
    let requested: Int
    let woken: Int
    let rejected: Int
    let excluded: Int

    private enum Key: CodingKey { case requested, woken, rejected, excluded }

    init(requested: Int, woken: Int = 0, rejected: Int = 0, excluded: Int = 0) {
      self.requested = requested; self.woken = woken; self.rejected = rejected; self.excluded = excluded
    }

    init(from decoder: Decoder) throws {
      let row = try decoder.container(keyedBy: Key.self)
      requested = try row.decodeIfPresent(Int.self, forKey: .requested) ?? 0
      woken = try row.decodeIfPresent(Int.self, forKey: .woken) ?? 0
      rejected = try row.decodeIfPresent(Int.self, forKey: .rejected) ?? 0
      excluded = try row.decodeIfPresent(Int.self, forKey: .excluded) ?? 0
    }

    /// The Console's `objectives.compact.*` words.
    func summary(_ strings: CommanderChatStrings) -> String {
      let ko = strings.isKorean
      guard requested > 0 else { return ko ? "압축 요청을 받은 세션이 없어요" : "No session accepted the compaction request" }
      return [
        ko ? "\(requested)곳 압축 요청" : "Compaction requested for \(requested)",
        woken > 0 ? (ko ? "\(woken)곳 깨움" : "\(woken) woken") : nil,
        rejected > 0 ? (ko ? "\(rejected)곳 거절" : "\(rejected) declined") : nil,
        excluded > 0 ? (ko ? "\(excluded)곳 제외" : "\(excluded) excluded") : nil,
      ].compactMap { $0 }.joined(separator: " · ")
    }
  }

  /// Sessions the request reaches. The server refuses a completed objective.
  static func sessionCount(_ objective: ObjectiveItem) -> Int {
    guard !objective.isDone, objective.commander.started || objective.hasSession == true else { return 0 }
    return Set([objective.id] + objective.members.filter { $0.sessionName != nil }.map(\.id)).count
  }

  @MainActor
  static func run(session: ConsoleSessionHandle, objectiveId: String, strings: CommanderChatStrings) async throws -> Counts {
    let body = try JSONSerialization.data(withJSONObject: [
      "objectiveId": objectiveId, "language": strings.isKorean ? "ko" : "en",
    ])
    let data = try await session.post(.commanderCompact, body: body).acceptedChatBody()
    return try JSONDecoder().decode(Counts.self, from: data)
  }

  static func describe(_ error: Error, strings: CommanderChatStrings) -> String {
    let words = ObjectiveStrings(isKorean: strings.isKorean)
    if case .rejected(let code?) = CommanderChatError(error) { return words.describeServerErrorCode(code) }
    return words.describeTransientError(.client(.unreachable))
  }
}

/// Earlier messages survive only as a summary, so it always asks first.
struct ContextCompactionConfirmation: ViewModifier {
  @Binding var isPresented: Bool
  let count: Int
  let strings: CommanderChatStrings
  let run: () -> Void

  func body(content: Content) -> some View {
    content.alert(strings.compactTitle, isPresented: $isPresented) {
      Button(strings.cancel, role: .cancel) {}
      Button(strings.compactConfirm, role: .destructive, action: run)
    } message: { Text(strings.compactMessage(count)) }
  }
}

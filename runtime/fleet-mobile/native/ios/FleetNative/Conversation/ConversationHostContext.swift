import Foundation

/// Why the selected model's CLI cannot answer (web `chatCliGateStatus`).
enum ConversationCliProblem: Equatable, Sendable {
  enum Cli: Equatable, Sendable { case claude, antigravity, codex }
  case missing(Cli)
  case signedOut

  var cliName: String {
    switch self {
    case .missing(.antigravity): return "Antigravity"
    case .missing(.codex): return "Codex"
    case .missing(.claude), .signedOut: return "Claude Code"
    }
  }

  var command: String {
    switch self {
    case .missing(.antigravity): return "agy"
    case .missing(.codex): return "codex"
    case .missing(.claude), .signedOut: return "claude"
    }
  }

  var installGuide: URL? {
    self == .missing(.claude) ? URL(string: "https://docs.claude.com/en/docs/claude-code/setup") : nil
  }

  init?(status: String?, cli: String?) {
    switch (status, cli) {
    case ("missing", "agy"): self = .missing(.antigravity)
    case ("missing", "codex"): self = .missing(.codex)
    case ("missing", _): self = .missing(.claude)
    case ("signedout", _): self = .signedOut
    default: return nil
    }
  }

  init(cause: ConversationCliCause, model: String?) {
    guard cause == .missing else { self = .signedOut; return }
    let id = model.map { $0.hasPrefix("claude-gateway--") ? String($0.dropFirst("claude-gateway--".count)) : $0 } ?? ""
    self = .missing(id.hasPrefix("antigravity--") ? .antigravity : id.hasPrefix("codex--") ? .codex : .claude)
  }
}

struct ConversationPlugin: Equatable, Sendable, Identifiable {
  let id: String
  let name: String
  let source: String

  init(id: String) {
    self.id = id
    // `plugin@marketplace`
    let at = id.lastIndex(of: "@")
    let plugin = at.map { String(id[..<$0]) } ?? id
    name = plugin.isEmpty ? id : plugin
    source = at.map { String(id[id.index(after: $0)...]) } ?? ""
  }
}

/// What the Console knows about this conversation beyond its transcript: the model settings
/// behind `/`, the plugins behind `@`, whether the CLI can answer, and board consultations.
/// A failed read leaves its part empty; none of these may hold back the conversation.
@MainActor
final class ConversationHostContext: ObservableObject {
  @Published private(set) var view: ProfileCommodoreView?
  @Published private(set) var roster: [ProfileModelGroup] = []
  @Published private(set) var plugins: [ConversationPlugin] = []
  @Published private(set) var cliProblem: ConversationCliProblem?
  @Published private(set) var isCheckingCli = false
  @Published private(set) var isSaving = false
  @Published private(set) var timeline = ConversationTimelineContext()

  private let session: ConsoleSessionHandle
  private let commodoreId: String
  private var unsubscribe: (() -> Void)?
  private var stateTask: Task<Void, Never>?
  private var consultTask: Task<Void, Never>?
  private var cliTask: Task<Void, Never>?
  private var catalogTask: Task<Void, Never>?

  init(session: ConsoleSessionHandle, commodoreId: String) {
    self.session = session
    self.commodoreId = commodoreId
  }

  deinit {
    stateTask?.cancel(); consultTask?.cancel(); cliTask?.cancel(); catalogTask?.cancel()
    if let unsubscribe { Task { @MainActor in unsubscribe() } }
  }

  var model: String? { view.map { $0.state.model ?? $0.defaults.model } }
  var effort: String? { view.map { $0.state.effort ?? $0.defaults.effort } }

  var currentRow: ProfileModelRow? {
    guard let model else { return nil }
    return roster.lazy.flatMap(\.rows).first { $0.modelId == model }
  }

  var efforts: [String] {
    let supported = currentRow?.chips.map(\.effort) ?? []
    return supported.isEmpty ? ProfileConstants.defaultEfforts : supported
  }

  func setActive(_ active: Bool) {
    guard active, session.isValid, session.accessGrade == .full else {
      unsubscribe?(); unsubscribe = nil
      stateTask?.cancel(); consultTask?.cancel(); cliTask?.cancel()
      isCheckingCli = false
      return
    }
    guard unsubscribe == nil else { return }
    unsubscribe = session.conversationEvents.subscribe(commodoreId) { [weak self] event in
      guard let self else { return }
      switch event {
      case .opened: self.reload()
      case .objective: self.loadConsults(coalesce: true)
      case .data(let wire) where wire.op == "state": self.loadState()
      default: break
      }
    }
    reload()
  }

  private func reload() {
    loadState()
    loadConsults(coalesce: false)
    recheckCli()
  }

  private func post(_ route: ConsoleRoute, _ payload: [String: Any]) async throws -> Data {
    let response = try await session.post(route, body: JSONSerialization.data(withJSONObject: payload))
    guard (200..<300).contains(response.status) else { throw ConsoleClientError.httpStatus(response.status) }
    return response.body
  }

  private struct StateExtras: Decodable {
    struct State: Decodable {
      struct Ask: Decodable {
        struct Settled: Decodable { let outcome: String? }
        let id: String
        let objectiveId: String?
        let settled: Settled?
      }
      let asks: [Ask]?
      let transcriptClearedAt: Double?
    }
    let state: State
  }

  private func loadState() {
    stateTask?.cancel()
    stateTask = Task { [weak self, commodoreId] in
      guard let data = try? await self?.post(.commodoreState, ["commodoreId": commodoreId]),
            !Task.isCancelled, let self else { return }
      self.adopt(data)
    }
  }

  private func adopt(_ data: Data) {
    let modelBefore = model
    if let next = try? ProfileJSONParser.parseCommodoreView(from: data), next != view { view = next }
    if let extras = try? JSONDecoder().decode(StateExtras.self, from: data) {
      timeline.clearedAt = extras.state.transcriptClearedAt
      timeline.askStates = Dictionary((extras.state.asks ?? []).map { ask in
        (ask.id, ask.settled.map { $0.outcome == "withdrawn" ? "withdrawn" : "answered" } ?? "open")
      }, uniquingKeysWith: { _, last in last })
      timeline.askObjectives = Dictionary((extras.state.asks ?? []).compactMap { ask in
        ask.objectiveId.map { (ask.id, $0) }
      }, uniquingKeysWith: { _, last in last })
    }
    // Another model may run on another CLI.
    if modelBefore != nil, modelBefore != model { recheckCli() }
  }

  private struct ConsultBoard: Decodable {
    struct Objective: Decodable {
      struct Consult: Decodable {
        struct Reply: Decodable { let text: String?; let at: Double; let by: ObjectiveActor? }
        let id: String
        let at: Double
        let question: String
        let missionId: String?
        let reply: Reply?
      }
      let id: String
      let title: String
      let consultations: [Consult]?
    }
    let objectives: [Objective]
  }

  private func loadConsults(coalesce: Bool) {
    consultTask?.cancel()
    consultTask = Task { [weak self, commodoreId] in
      if coalesce { try? await Task.sleep(for: .milliseconds(180)) }
      guard !Task.isCancelled, let data = try? await self?.post(.objectivesState, ["commodoreId": commodoreId]) else { return }
      let consults = await Task.detached { Self.consults(from: data) }.value
      guard !Task.isCancelled, let self, let consults, consults != self.timeline.consults else { return }
      self.timeline.consults = consults
    }
  }

  nonisolated static func consults(from data: Data) -> [ConversationConsult]? {
    guard let board = try? JSONDecoder().decode(ConsultBoard.self, from: data) else { return nil }
    return board.objectives.flatMap { objective in
      (objective.consultations ?? []).map {
        ConversationConsult(objectiveId: objective.id, objectiveTitle: objective.title, id: $0.id, at: $0.at,
                            question: $0.question, repliedAt: $0.reply?.at, reply: $0.reply?.text, repliedBy: $0.reply?.by, missionId: $0.missionId)
      }
    }
  }

  func recheckCli() {
    cliTask?.cancel()
    isCheckingCli = true
    cliTask = Task { [weak self, commodoreId] in
      struct Status: Decodable { let status: String?; let cli: String? }
      let data = try? await self?.post(.commodoreCliStatus, ["commodoreId": commodoreId])
      guard !Task.isCancelled, let self else { return }
      self.isCheckingCli = false
      // An unreadable status is no reason to block sending.
      let status = data.flatMap { try? JSONDecoder().decode(Status.self, from: $0) }
      self.cliProblem = ConversationCliProblem(status: status?.status, cli: status?.cli)
    }
  }

  /// Loaded when a deck first opens. Reading a conversation never needs either list.
  func loadCatalog() {
    guard catalogTask == nil else { return }
    catalogTask = Task { [weak self] in
      struct Installed: Decodable { let plugins: [String] }
      guard let session = self?.session else { return }
      async let groups = try? ProfileAPI(session: session).loadModelRoster(target: "agent")
      async let installed = try? self?.post(.commodoreGlobalPlugins, [:])
      let (roster, data) = await (groups, installed)
      guard !Task.isCancelled, let self else { return }
      if let roster { self.roster = roster }
      if let data, let list = try? JSONDecoder().decode(Installed.self, from: data) {
        self.plugins = list.plugins.map(ConversationPlugin.init)
      }
      // Let a later opening retry a list that failed to load.
      if roster == nil || data == nil { self.catalogTask = nil }
    }
  }

  func setModel(_ row: ProfileModelRow) async -> Bool {
    let supported = row.chips.map(\.effort)
    let kept = effort.flatMap { supported.isEmpty || supported.contains($0) ? $0 : nil }
    return await save(model: row.modelId, effort: kept ?? row.defaultEffort ?? supported.first ?? "high", speed: nil)
  }

  func setEffort(_ next: String) async -> Bool {
    guard let model else { return false }
    return await save(model: model, effort: next, speed: view?.state.speed)
  }

  private func save(model: String, effort: String, speed: String?) async -> Bool {
    guard !isSaving else { return false }
    isSaving = true
    defer { isSaving = false }
    var payload: [String: Any] = ["commodoreId": commodoreId, "model": model, "effort": effort]
    if let speed { payload["speed"] = speed }
    guard let data = try? await post(.commodoreCoordinates, payload) else { return false }
    adopt(data)
    return true
  }
}

import Combine
import Foundation

/// The one message being written to Admiral. Chat and the planning screen share it, and it outlives both,
/// so leaving either screen keeps the text. Kept apart from `AdmiralStore` so typing does not redraw its observers.
@MainActor
final class AdmiralDraft: ObservableObject {
  @Published var document = ComposerDocument()
  let attachments: AttachmentComposerStore

  init(session: ConsoleSessionHandle) {
    attachments = AttachmentComposerStore(limits: .default, transport: session, strings: AttachmentStrings())
  }

  /// A send can finish after the person came back and wrote more, so only what was sent goes away.
  func clearSent(_ sent: ComposerDocument, attachmentIds: [String]) {
    if document == sent { document = ComposerDocument() }
    attachments.releaseSent(attachmentIds)
  }

  func clear() {
    document = ComposerDocument()
    attachments.discardAll()
  }
}

/// Session-scoped state & transport store for Admiral on iOS.
/// Shares the session's single foreground WebSocket (`CommodoreEventHub.watchAdmiral`).
@MainActor
final class AdmiralStore: ObservableObject {
  private static let collapsedSectionsKey = "fleet.admiral.activitySectionsCollapsed.v1"

  @Published private(set) var state: AdmiralStateView?
  @Published private(set) var style: AdmiralStyle = .default
  @Published private(set) var transcript: [AdmiralTranscriptEntry] = []
  @Published private(set) var hasMoreTranscript: Bool = false
  @Published private(set) var loading: Bool = false
  @Published private(set) var loadingOlder: Bool = false
  @Published private(set) var sending: Bool = false
  @Published private(set) var error: String?

  // Live streaming turn state
  @Published private(set) var liveText: String = ""
  @Published private(set) var liveThinking: String = ""
  @Published private(set) var liveTurnId: String?
  @Published private(set) var livePlanId: String?
  @Published private(set) var liveReportDelegationIds: [String] = []
  @Published private(set) var liveTools: [AdmiralLiveTool] = []

  // Operation planning stage state
  @Published private(set) var composingPlan: Bool = false
  /// Set only by this screen: resuming a plan or sending its first message. A plan started elsewhere never sets it.
  @Published private(set) var planStageRequested: Bool = false
  /// The plan last seen before the server data was dropped on a pause, to tell on return whether it is still the same one.
  private var pausedPlanId: String?
  @Published private(set) var planWaitingSinceMs: Int64?
  @Published var planError: String?
  @Published private(set) var savingPlanEdit: Bool = false
  @Published private(set) var launchingPlan: Bool = false
  @Published private(set) var closingPlan: Bool = false

  // Past/archived operation history search state
  @Published private(set) var historyTasks: [AdmiralTask] = []
  @Published private(set) var historyDelegations: [AdmiralDelegation] = []
  @Published private(set) var historyNextOffset: Int?
  @Published private(set) var historyLoading: Bool = false
  @Published private(set) var historyLoadingMore: Bool = false
  @Published private(set) var historyQuery: String = ""

  // Linked auto-reports cached per operation (`taskId`)
  @Published private(set) var taskReportsById: [String: [AdmiralTranscriptEntry]] = [:]
  @Published private(set) var loadingTaskReportIds: Set<String> = []

  // Model roster & action busy flags
  @Published private(set) var agentModels: [SettingsModelGroup] = []
  @Published private(set) var loadingModels: Bool = false
  @Published private(set) var savingReportLevel: Bool = false
  @Published private(set) var savingCoordinates: Bool = false
  @Published private(set) var savingStyle: Bool = false
  @Published private(set) var savingCommandMode: Bool = false
  @Published private(set) var busyRoutineIds: Set<String> = []
  @Published private(set) var busyApprovalIds: Set<String> = []
  @Published private(set) var advancingTaskIds: Set<String> = []
  @Published private(set) var recallingTaskIds: Set<String> = []

  // UI coordination & persisted activity section folding
  @Published var focusedAskKey: String?
  @Published var preferredDecisionFocus: AdmiralDecisionFocus?
  @Published var lastRecallResult: AdmiralRecallResult?
  @Published private(set) var collapsedActivitySections: Set<AdmiralActivitySectionKey>

  let draft: AdmiralDraft

  private weak var session: ConsoleSessionHandle?
  private var stopAdmiralWatch: (() -> Void)?
  private var isEnabled: Bool = false
  private var isConversationVisible: Bool = false
  private var approvalsRevision: UInt64 = 0
  private var refreshTask: Task<Void, Never>?
  private var historyTask: Task<Void, Never>?

  init(session: ConsoleSessionHandle) {
    self.session = session
    self.draft = AdmiralDraft(session: session)
    let saved = (UserDefaults.standard.stringArray(forKey: Self.collapsedSectionsKey) ?? [])
      .compactMap(AdmiralActivitySectionKey.init(rawValue:))
    self.collapsedActivitySections = Set(saved)
    if session.accessGrade == .full {
      stopAdmiralWatch = session.conversationEvents.watchAdmiral { [weak self] payload in
        self?.handleSocketPayload(payload)
      }
    }
  }

  deinit {
    refreshTask?.cancel()
    historyTask?.cancel()
    stopAdmiralWatch?()
  }

  var star: AdmiralStarStatus { state?.star ?? .initial }
  var run: AdmiralRunStatus { state?.run ?? .initial }
  var reportLevel: AdmiralReportLevel { state?.reportLevel ?? .milestones }
  var commandMode: AdmiralCommandMode { state?.command ?? .ask }
  var planning: AdmiralPlan? { state?.planning }
  var isPlanStageOpen: Bool { planStageRequested && planning != nil }
  var approvals: [AdmiralApproval] { state?.approvals ?? [] }
  var effectiveCoordinates: AdmiralCoordinates {
    state?.coordinates ?? state?.defaults ?? .defaultFallback
  }
  var defaultCoordinates: AdmiralCoordinates {
    state?.defaults ?? .defaultFallback
  }
  var isUsingDefaultCoordinates: Bool { state?.coordinates == nil }
  var openAskItems: [AdmiralAskItem] {
    AdmiralProjections.collectOpenAsks(from: state?.delegations ?? [])
  }
  var hasUnacknowledgedTasks: Bool {
    guard let state else { return false }
    return AdmiralProjections.hasUnacknowledgedTasks(state)
  }
  /// True if the live text stream belongs to main chat (not planning stage and not an auto-report).
  var hasVisibleLiveText: Bool {
    !liveText.isEmpty && (livePlanId?.isEmpty ?? true) && liveReportDelegationIds.isEmpty
  }

  /// True if any transcript or live stream exists in main chat (C-A01 filtered).
  var visibleTranscript: [AdmiralTranscriptEntry] {
    AdmiralProjections.visibleChatEntries(from: transcript, clearedThrough: state?.clearedThrough ?? 0)
  }

  var hasVisibleTranscript: Bool {
    if hasVisibleLiveText { return true }
    if run.phase == .turn && (livePlanId?.isEmpty ?? true) { return true }
    return !visibleTranscript.isEmpty
  }

  /// True if any conversation history exists (used by C-A08 context section to avoid false empty state).
  var hasAnyConversationHistory: Bool {
    let boundary = state?.clearedThrough ?? 0
    return hasVisibleLiveText || transcript.contains { $0.seq > boundary && $0.kind != .clear }
  }

  var delegationsById: [String: AdmiralDelegation] {
    var map: [String: AdmiralDelegation] = [:]
    for d in historyDelegations { map[d.id] = d }
    for d in state?.delegations ?? [] { map[d.id] = d }
    return map
  }

  func toggleActivitySectionCollapsed(_ section: AdmiralActivitySectionKey) {
    if collapsedActivitySections.contains(section) {
      collapsedActivitySections.remove(section)
    } else {
      collapsedActivitySections.insert(section)
    }
    UserDefaults.standard.set(collapsedActivitySections.map(\.rawValue), forKey: Self.collapsedSectionsKey)
  }

  func clearError() { error = nil }
  func clearPlanError() { planError = nil }

  /// Returns to chat without closing the plan, which the server keeps.
  func leavePlanStage() {
    guard planStageRequested else { return }
    planStageRequested = false
    composingPlan = false
  }

  /// Picks planning, reopening the stage when a plan already exists. Full command turns off here and never comes back
  /// on by itself; if it cannot be turned off, the screen stays on full command.
  func enterPlanning() async -> AdmiralErrorPayload? {
    if commandMode == .full, let failure = await setCommandMode(.ask) { return failure }
    guard commandMode != .full else { return nil }
    planStageRequested = planning != nil
    planError = nil
    composingPlan = planning == nil
    return nil
  }

  func exitPlanCompose() {
    composingPlan = false
  }

  /// Admiral was turned off for this Console: nothing here waits for a return.
  func discardLocalWork() {
    draft.clear()
    composingPlan = false
    planStageRequested = false
    pausedPlanId = nil
  }

  /// False also while the app is in the background or reconnecting, so what the person was doing here stays.
  func setEnabled(_ enabled: Bool) {
    guard isEnabled != enabled else { return }
    isEnabled = enabled
    if enabled {
      refreshAll()
    } else {
      refreshTask?.cancel()
      historyTask?.cancel()
      pausedPlanId = planning?.id ?? pausedPlanId
      approvalsRevision &+= 1
      state = nil
      transcript = []
      hasMoreTranscript = false
      taskReportsById = [:]
      lastRecallResult = nil
      planWaitingSinceMs = nil
      planError = nil
      clearLiveStream()
      error = nil
    }
  }

  func setConversationVisible(_ visible: Bool) {
    isConversationVisible = visible
    if visible, isEnabled {
      if state == nil || transcript.isEmpty {
        refreshAll()
      }
      acknowledgeIfComplete()
    }
  }

  func refreshAll() {
    guard isEnabled, let session, session.isValid, session.accessGrade == .full else { return }
    refreshTask?.cancel()
    loading = state == nil
    refreshTask = Task { [weak self] in
      guard let self else { return }
      async let stateLoad: Void = self.loadState(session: session)
      async let styleLoad: Void = self.loadStyle(session: session)
      async let transcriptLoad: Void = self.loadLatestTranscript(session: session)
      _ = await (stateLoad, styleLoad, transcriptLoad)
      self.loading = false
      self.acknowledgeIfComplete()
    }
  }

  /// C-A06: Re-fetches latest shared style from `/api/v1/admiral/style` when opening Look sheet.
  @discardableResult
  func refreshStyle() async -> AdmiralStyle {
    guard let session, session.isValid, session.accessGrade == .full else { return style }
    await loadStyle(session: session)
    return style
  }

  func loadAgentModelsIfNeeded() async {
    guard !loadingModels, agentModels.isEmpty,
          let session, session.isValid, session.accessGrade == .full else { return }
    loadingModels = true
    defer { loadingModels = false }
    do {
      let response = try await session.readModelRoster(target: "agent")
      agentModels = try SettingsConsoleExtrasCodec.decodeModelRoster(
        status: response.status,
        body: response.body
      )
    } catch {
      // Keep empty fallback; user can still reset to default.
    }
  }

  func loadOlderTranscript() async {
    guard !loadingOlder, hasMoreTranscript,
          let firstSeq = transcript.first?.seq, firstSeq > 1,
          let session, session.isValid, session.accessGrade == .full else { return }
    loadingOlder = true
    defer { loadingOlder = false }
    do {
      let body = try JSONSerialization.data(withJSONObject: ["limit": 50, "before": firstSeq])
      let response = try await session.post(.admiralTranscript, body: body)
      guard (200..<300).contains(response.status) else { return }
      let page = try AdmiralWire.decodeTranscriptPage(from: response.body)
      mergeTranscriptEntries(page.entries, prepend: true)
      hasMoreTranscript = page.hasMore
    } catch {
      // Non-fatal pagination error.
    }
  }

  /// C-A01 / C-A03: Fetches auto-reports (`reportsOnly: true, taskId`) for Operation Detail drilldown.
  func loadTaskReports(taskId: String) async {
    guard !taskId.isEmpty, !loadingTaskReportIds.contains(taskId),
          let session, session.isValid, session.accessGrade == .full else { return }
    loadingTaskReportIds.insert(taskId)
    defer { loadingTaskReportIds.remove(taskId) }
    do {
      let body = try JSONSerialization.data(withJSONObject: [
        "reportsOnly": true,
        "taskId": taskId,
        "limit": 50,
      ])
      let response = try await session.post(.admiralTranscript, body: body)
      guard (200..<300).contains(response.status) else { return }
      let page = try AdmiralWire.decodeTranscriptPage(from: response.body)
      taskReportsById[taskId] = page.entries
    } catch {
      // Non-fatal; in-memory transcript reports still display.
    }
  }

  /// Merges server-fetched task reports with any live/recent transcript reports referencing this operation's delegations.
  func reports(for task: AdmiralTask) -> [AdmiralTranscriptEntry] {
    let delIds = Set(task.delegationIds)
    var bySeq: [Int: AdmiralTranscriptEntry] = [:]
    for entry in taskReportsById[task.id] ?? [] {
      bySeq[entry.seq] = entry
    }
    for entry in transcript {
      if case .text(_, let reportIds) = entry.kind,
         !reportIds.isEmpty,
         reportIds.contains(where: { delIds.contains($0) }) {
        bySeq[entry.seq] = entry
      }
    }
    return bySeq.values.sorted { $0.seq > $1.seq }
  }

  @discardableResult
  func sendMessage(
    text: String,
    references: [ComposerReference] = [],
    withoutOperations: (text: String, references: [ComposerReference])? = nil,
    attachmentIds: [String] = [],
    plan: Bool = false
  ) async -> Bool {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, let session, session.isValid else {
      return false
    }
    if session.accessGrade != .full {
      let msg = AdmiralStrings().errorMessage(code: "monitoring_read_only", context: plan ? .plan : .general)
      failMessage(msg, plan: plan)
      return false
    }
    sending = true
    error = nil
    if plan {
      planStageRequested = true
      planError = nil
      planWaitingSinceMs = Self.nowMs()
    }
    defer { sending = false }
    do {
      var payload: [String: Any] = [
        "text": trimmed,
        "language": FleetAppLanguage.resolvedLocaleIdentifier,
      ]
      if !references.isEmpty {
        payload["references"] = references.map(\.wire)
      }
      if !attachmentIds.isEmpty {
        payload["attachmentIds"] = attachmentIds
      }
      if plan {
        payload["plan"] = true
      }
      var response = try await session.post(.admiralMessage, body: JSONSerialization.data(withJSONObject: payload))
      // A Console without operation references refuses the whole message before storing it. Send it once more with their titles.
      if response.status == 400, let plain = withoutOperations, references.contains(where: \.isOperation),
         AdmiralWire.decodeErrorCode(from: response.body) == "invalid_request" {
        payload["text"] = plain.text
        payload["references"] = plain.references.isEmpty ? nil : plain.references.map(\.wire)
        response = try await session.post(.admiralMessage, body: JSONSerialization.data(withJSONObject: payload))
      }
      guard (200..<300).contains(response.status) else {
        let errPayload = AdmiralWire.decodeErrorPayload(from: response.body)
        let msg = AdmiralStrings().errorMessage(
          code: errPayload?.code ?? (plan ? "request_failed" : "HTTP \(response.status)"),
          retriedBy: errPayload?.retriedBy,
          context: plan ? .plan : .general
        )
        failMessage(msg, plan: plan)
        return false
      }
      if plan {
        composingPlan = false
        if state?.planning == nil {
          await loadState(session: session)
        }
      }
      return true
    } catch {
      failMessage(
        plan ? AdmiralStrings().errorMessage(code: "request_failed", context: .plan) : error.localizedDescription,
        plan: plan
      )
      return false
    }
  }

  /// An open plan shows its own errors. Without one there is no planning screen, so the chat shows them,
  /// and the screen stops waiting for a plan that never opened.
  private func failMessage(_ message: String, plan: Bool) {
    if plan { planWaitingSinceMs = nil }
    if plan, planning != nil {
      planError = message
    } else {
      if plan { planStageRequested = false }
      error = message
    }
  }

  func stopTurn() async {
    guard let session, session.isValid, session.accessGrade == .full else { return }
    do {
      let response = try await session.post(.admiralStop, body: Data("{}".utf8))
      if !(200..<300).contains(response.status) {
        let errPayload = AdmiralWire.decodeErrorPayload(from: response.body)
        error = AdmiralStrings().errorMessage(
          code: errPayload?.code ?? "HTTP \(response.status)",
          retriedBy: errPayload?.retriedBy,
          context: .general
        )
      }
    } catch {
      self.error = error.localizedDescription
    }
  }

  @discardableResult
  func clearConversation() async -> Bool {
    guard let session, session.isValid, session.accessGrade == .full else { return false }
    do {
      let response = try await session.post(.admiralClear, body: Data("{}".utf8))
      guard (200..<300).contains(response.status) else {
        let errPayload = AdmiralWire.decodeErrorPayload(from: response.body)
        error = AdmiralStrings().errorMessage(
          code: errPayload?.code ?? "HTTP \(response.status)",
          retriedBy: errPayload?.retriedBy,
          context: .general
        )
        return false
      }
      transcript = []
      hasMoreTranscript = false
      taskReportsById = [:]
      clearLiveStream()
      error = nil
      return true
    } catch {
      self.error = error.localizedDescription
      return false
    }
  }

  func acknowledge() async {
    guard let session, session.isValid, session.accessGrade == .full else { return }
    do {
      let response = try await session.post(.admiralAcknowledge, body: Data("{}".utf8))
      if (200..<300).contains(response.status), var current = state {
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        current.lastAcknowledgedAt = nowMs
        if current.star.state == .complete {
          current.star = AdmiralStarStatus(
            state: .idle,
            reason: nil,
            activeTasks: current.star.activeTasks,
            attentionCount: current.star.attentionCount,
            updatedAt: nowMs
          )
        }
        state = current
      }
    } catch {
      // Ignore transient acknowledge failures.
    }
  }

  // MARK: - Operation Planning Actions (`plan-edit`, `plan-undo`, `plan-launch`, `plan-close`)

  func editPlan(planId: String, rev: Int, edit: AdmiralPlanEdit) async -> AdmiralErrorPayload? {
    guard !savingPlanEdit, let session, session.isValid else { return nil }
    guard session.accessGrade == .full else {
      let err = AdmiralErrorPayload(code: "monitoring_read_only")
      planError = AdmiralStrings().errorMessage(code: err.code, context: .plan)
      return err
    }
    let isOption: Bool = {
      if case .option = edit { return true }
      return false
    }()
    savingPlanEdit = true
    planError = nil
    if isOption {
      planWaitingSinceMs = Self.nowMs()
    }
    defer { savingPlanEdit = false }
    do {
      let body = try JSONSerialization.data(withJSONObject: [
        "planId": planId,
        "rev": rev,
        "edit": edit.wirePayload,
      ])
      let response = try await session.post(.admiralPlanEdit, body: body)
      if (200..<300).contains(response.status) {
        if let decoded = try? AdmiralWire.decodeStateView(from: response.body) {
          applyStateView(decoded)
        } else {
          await loadState(session: session)
        }
        planError = nil
        return nil
      }
      if isOption { planWaitingSinceMs = nil }
      let err = AdmiralWire.decodeErrorPayload(from: response.body)
        ?? AdmiralErrorPayload(code: "request_failed")
      if ["proposal_expired", "plan_changed", "unknown_plan", "unknown_ship", "ship_set_aside"].contains(err.code) {
        await loadState(session: session)
      }
      if err.code == "unknown_plan" {
        resetLocalPlanStage()
      } else {
        planError = AdmiralStrings().errorMessage(code: err.code, retriedBy: err.retriedBy, context: .plan)
      }
      return err
    } catch {
      if isOption { planWaitingSinceMs = nil }
      let err = AdmiralErrorPayload(code: "request_failed")
      planError = AdmiralStrings().errorMessage(code: err.code, context: .plan)
      return err
    }
  }

  func undoPlan(planId: String, moveId: String? = nil) async -> AdmiralErrorPayload? {
    guard !savingPlanEdit, let session, session.isValid else { return nil }
    guard session.accessGrade == .full else {
      let err = AdmiralErrorPayload(code: "monitoring_read_only")
      planError = AdmiralStrings().errorMessage(code: err.code, context: .plan)
      return err
    }
    savingPlanEdit = true
    planError = nil
    defer { savingPlanEdit = false }
    do {
      var payload: [String: Any] = ["planId": planId]
      if let moveId, !moveId.isEmpty {
        payload["moveId"] = moveId
      }
      let body = try JSONSerialization.data(withJSONObject: payload)
      let response = try await session.post(.admiralPlanUndo, body: body)
      if (200..<300).contains(response.status) {
        if let decoded = try? AdmiralWire.decodeStateView(from: response.body) {
          applyStateView(decoded)
        } else {
          await loadState(session: session)
        }
        planError = nil
        return nil
      }
      let err = AdmiralWire.decodeErrorPayload(from: response.body)
        ?? AdmiralErrorPayload(code: "request_failed")
      if ["unknown_plan", "unknown_move", "plan_changed"].contains(err.code) {
        await loadState(session: session)
      }
      if err.code == "unknown_plan" {
        resetLocalPlanStage()
      } else {
        planError = AdmiralStrings().errorMessage(code: err.code, retriedBy: err.retriedBy, context: .plan)
      }
      return err
    } catch {
      let err = AdmiralErrorPayload(code: "request_failed")
      planError = AdmiralStrings().errorMessage(code: err.code, context: .plan)
      return err
    }
  }

  /// Launches the operation strictly with the person-reviewed `rev`.
  /// Never auto-retries on `409 plan_changed` — reloads latest state and returns the error to the confirmation UI.
  func launchPlan(planId: String, rev: Int) async -> Result<String, AdmiralErrorPayload> {
    guard !launchingPlan, let session, session.isValid else {
      return .failure(AdmiralErrorPayload(code: "busy"))
    }
    guard session.accessGrade == .full else {
      let err = AdmiralErrorPayload(code: "monitoring_read_only")
      planError = AdmiralStrings().errorMessage(code: err.code, context: .plan)
      return .failure(err)
    }
    launchingPlan = true
    planError = nil
    defer { launchingPlan = false }
    do {
      let body = try JSONSerialization.data(withJSONObject: [
        "planId": planId,
        "rev": rev,
      ])
      let response = try await session.post(.admiralPlanLaunch, body: body)
      if (200..<300).contains(response.status) {
        let launch = try AdmiralWire.decodePlanLaunchResponse(from: response.body)
        if let nextState = launch.state {
          applyStateView(nextState)
        } else {
          if var current = state {
            current.planning = nil
            state = current
          }
          await loadState(session: session)
        }
        resetLocalPlanStage()
        return .success(launch.taskId)
      }
      let err = AdmiralWire.decodeErrorPayload(from: response.body)
        ?? AdmiralErrorPayload(code: "request_failed")
      if ["plan_changed", "plan_empty", "unknown_plan"].contains(err.code) {
        await loadState(session: session)
      }
      if err.code == "unknown_plan" {
        resetLocalPlanStage()
      } else {
        planError = AdmiralStrings().errorMessage(code: err.code, retriedBy: err.retriedBy, context: .plan)
      }
      return .failure(err)
    } catch {
      let err = AdmiralErrorPayload(code: "request_failed")
      planError = AdmiralStrings().errorMessage(code: err.code, context: .plan)
      return .failure(err)
    }
  }

  func closePlan(planId: String) async -> AdmiralErrorPayload? {
    guard !closingPlan, let session, session.isValid else { return nil }
    guard session.accessGrade == .full else {
      let err = AdmiralErrorPayload(code: "monitoring_read_only")
      planError = AdmiralStrings().errorMessage(code: err.code, context: .plan)
      return err
    }
    closingPlan = true
    planError = nil
    defer { closingPlan = false }
    do {
      let body = try JSONSerialization.data(withJSONObject: ["planId": planId])
      let response = try await session.post(.admiralPlanClose, body: body)
      if (200..<300).contains(response.status) {
        if let decoded = try? AdmiralWire.decodeStateView(from: response.body) {
          applyStateView(decoded)
        } else if var current = state {
          current.planning = nil
          state = current
        }
        resetLocalPlanStage()
        return nil
      }
      let err = AdmiralWire.decodeErrorPayload(from: response.body)
        ?? AdmiralErrorPayload(code: "request_failed")
      if err.code == "unknown_plan" {
        await loadState(session: session)
        resetLocalPlanStage()
        return nil
      }
      planError = AdmiralStrings().errorMessage(code: err.code, retriedBy: err.retriedBy, context: .plan)
      return err
    } catch {
      let err = AdmiralErrorPayload(code: "request_failed")
      planError = AdmiralStrings().errorMessage(code: err.code, context: .plan)
      return err
    }
  }

  // MARK: - #3737 Command, Approval, Advance, Recall

  func setCommandMode(_ mode: AdmiralCommandMode) async -> AdmiralErrorPayload? {
    guard !savingCommandMode, let session, session.isValid else { return nil }
    guard session.accessGrade == .full else { return AdmiralErrorPayload(code: "monitoring_read_only") }
    savingCommandMode = true
    defer { savingCommandMode = false }
    do {
      let body = try JSONSerialization.data(withJSONObject: ["mode": mode.rawValue])
      let response = try await session.post(.admiralCommand, body: body)
      guard (200..<300).contains(response.status) else {
        return AdmiralWire.decodeErrorPayload(from: response.body)
          ?? AdmiralErrorPayload(code: "HTTP \(response.status)")
      }
      if var current = state {
        current.command = mode
        state = current
      }
      return nil
    } catch {
      return AdmiralErrorPayload(code: error.localizedDescription)
    }
  }

  func settleApproval(id: String, approve: Bool) async -> AdmiralErrorPayload? {
    guard !busyApprovalIds.contains(id), let session, session.isValid else { return nil }
    guard session.accessGrade == .full else { return AdmiralErrorPayload(code: "monitoring_read_only") }
    busyApprovalIds.insert(id)
    defer { busyApprovalIds.remove(id) }
    let revisionBeforeRequest = approvalsRevision
    do {
      let body = try JSONSerialization.data(withJSONObject: [
        "id": id,
        "approve": approve,
      ])
      let response = try await session.post(.admiralApproval, body: body)
      if (200..<300).contains(response.status) {
        // Keep a newer server approvals list received while this request was in flight.
        if approvalsRevision == revisionBeforeRequest, var current = state {
          current.approvals.removeAll { $0.id == id }
          state = current
        }
        return nil
      }
      let err = AdmiralWire.decodeErrorPayload(from: response.body)
        ?? AdmiralErrorPayload(code: "HTTP \(response.status)")
      if err.code == "unknown_approval",
         approvalsRevision == revisionBeforeRequest,
         var current = state {
        current.approvals.removeAll { $0.id == id }
        state = current
      }
      // On target-unavailable errors (`unknown_commodore`, etc.), keep the card visible as server preserves it.
      return err
    } catch {
      return AdmiralErrorPayload(code: error.localizedDescription)
    }
  }

  func advanceTask(taskId: String) async -> AdmiralErrorPayload? {
    guard !advancingTaskIds.contains(taskId), let session, session.isValid else { return nil }
    guard session.accessGrade == .full else { return AdmiralErrorPayload(code: "monitoring_read_only") }
    advancingTaskIds.insert(taskId)
    defer { advancingTaskIds.remove(taskId) }
    do {
      let body = try JSONSerialization.data(withJSONObject: ["taskId": taskId])
      let response = try await session.post(.admiralAdvance, body: body)
      guard (200..<300).contains(response.status) else {
        return AdmiralWire.decodeErrorPayload(from: response.body)
          ?? AdmiralErrorPayload(code: "HTTP \(response.status)")
      }
      await loadState(session: session)
      return nil
    } catch {
      return AdmiralErrorPayload(code: error.localizedDescription)
    }
  }

  func recallTask(_ task: AdmiralTask) async -> Result<AdmiralRecallResult, AdmiralErrorPayload> {
    guard !recallingTaskIds.contains(task.id), let session, session.isValid else {
      return .failure(AdmiralErrorPayload(code: "busy"))
    }
    guard session.accessGrade == .full else {
      return .failure(AdmiralErrorPayload(code: "monitoring_read_only"))
    }
    recallingTaskIds.insert(task.id)
    defer { recallingTaskIds.remove(task.id) }
    do {
      let body = try JSONSerialization.data(withJSONObject: ["taskId": task.id])
      let response = try await session.post(.admiralRecall, body: body)
      guard (200..<300).contains(response.status) else {
        let err = AdmiralWire.decodeErrorPayload(from: response.body)
          ?? AdmiralErrorPayload(code: "HTTP \(response.status)")
        return .failure(err)
      }
      let result = try AdmiralWire.decodeRecallResult(from: response.body, taskTitle: task.title)
      lastRecallResult = result
      await loadState(session: session)
      return .success(result)
    } catch {
      return .failure(AdmiralErrorPayload(code: error.localizedDescription))
    }
  }

  /// Returns `nil` on success, or the server error code / message on failure.
  func answerAsk(
    delegationId: String,
    askId: String,
    answers: [AdmiralAskAnswerEntry]
  ) async -> String? {
    guard let session, session.isValid else {
      return "session_invalid"
    }
    guard session.accessGrade == .full else { return "monitoring_read_only" }
    do {
      let payload: [String: Any] = [
        "delegationId": delegationId,
        "askId": askId,
        "answers": answers.map { entry in
          [
            "questionId": entry.questionId,
            "selectedOptionIds": entry.selectedOptionIds,
            "text": entry.text,
          ] as [String: Any]
        },
      ]
      let body = try JSONSerialization.data(withJSONObject: payload)
      let response = try await session.post(.admiralAnswerAsk, body: body)
      if (200..<300).contains(response.status) {
        removeAnsweredAskOptimistically(delegationId: delegationId, askId: askId)
        return nil
      }
      let code = AdmiralWire.decodeErrorCode(from: response.body) ?? "HTTP \(response.status)"
      if AdmiralProjections.endedAskCodes.contains(code) {
        removeAnsweredAskOptimistically(delegationId: delegationId, askId: askId)
      }
      return code
    } catch {
      return error.localizedDescription
    }
  }

  @discardableResult
  func setReportLevel(_ level: AdmiralReportLevel) async -> Bool {
    guard !savingReportLevel, let session, session.isValid, session.accessGrade == .full else {
      return false
    }
    savingReportLevel = true
    defer { savingReportLevel = false }
    do {
      let body = try JSONSerialization.data(withJSONObject: ["reportLevel": level.rawValue])
      let response = try await session.post(.admiralReportLevel, body: body)
      guard (200..<300).contains(response.status) else { return false }
      if var current = state {
        current.reportLevel = level
        state = current
      }
      return true
    } catch {
      return false
    }
  }

  @discardableResult
  func setCoordinates(_ coordinates: AdmiralCoordinates?) async -> Bool {
    guard !savingCoordinates, let session, session.isValid, session.accessGrade == .full else {
      return false
    }
    savingCoordinates = true
    defer { savingCoordinates = false }
    do {
      var payload: [String: Any]
      if let coordinates {
        payload = [
          "model": coordinates.model,
          "effort": coordinates.effort,
        ]
        if let speed = coordinates.speed {
          payload["speed"] = speed.rawValue
        }
      } else {
        payload = [
          "model": NSNull(),
          "effort": NSNull(),
        ]
      }
      let body = try JSONSerialization.data(withJSONObject: payload)
      let response = try await session.post(.admiralCoordinates, body: body)
      guard (200..<300).contains(response.status) else { return false }
      if var current = state {
        current.coordinates = coordinates
        state = current
      }
      return true
    } catch {
      return false
    }
  }

  @discardableResult
  func saveStyle(_ next: AdmiralStyle) async -> Bool {
    guard !savingStyle, let session, session.isValid, session.accessGrade == .full else { return false }
    savingStyle = true
    defer { savingStyle = false }
    do {
      let body = try JSONSerialization.data(withJSONObject: next.wirePayload)
      let response = try await session.post(.admiralStyle, body: body)
      guard (200..<300).contains(response.status) else { return false }
      let saved = (try? AdmiralWire.decodeStyleResponse(from: response.body)) ?? next
      style = saved
      if var current = state {
        current.style = saved
        state = current
      }
      return true
    } catch {
      return false
    }
  }

  func toggleRoutine(routineId: String, enabled: Bool) async {
    guard !busyRoutineIds.contains(routineId),
          let session, session.isValid, session.accessGrade == .full else { return }
    busyRoutineIds.insert(routineId)
    defer { busyRoutineIds.remove(routineId) }
    do {
      let body = try JSONSerialization.data(withJSONObject: [
        "routineId": routineId,
        "enabled": enabled,
      ])
      let response = try await session.post(.admiralRoutineToggle, body: body)
      if (200..<300).contains(response.status) {
        await loadState(session: session)
      }
    } catch {
      // Wait for next state sync.
    }
  }

  func removeRoutine(routineId: String) async {
    guard !busyRoutineIds.contains(routineId),
          let session, session.isValid, session.accessGrade == .full else { return }
    busyRoutineIds.insert(routineId)
    defer { busyRoutineIds.remove(routineId) }
    do {
      let body = try JSONSerialization.data(withJSONObject: ["routineId": routineId])
      let response = try await session.post(.admiralRoutineRemove, body: body)
      if (200..<300).contains(response.status) {
        await loadState(session: session)
      }
    } catch {
      // Wait for next state sync.
    }
  }

  /// C-A08: Disabled routines cannot run now; active routines wrap with `runNowPrompt`.
  @discardableResult
  func runRoutineNow(_ routine: CommodoreRoutine) async -> Bool {
    guard routine.enabled else { return false }
    let trimmed = routine.task.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return false }
    let prompt = RoutinesStrings(isKorean: FleetAppLanguage.isKorean).runNowPrompt(routine: routine)
    return await sendMessage(text: prompt)
  }

  func searchTaskHistory(query: String, append: Bool = false) {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    historyTask?.cancel()
    if trimmed.isEmpty {
      historyQuery = ""
      historyTasks = []
      historyDelegations = []
      historyNextOffset = nil
      historyLoading = false
      historyLoadingMore = false
      return
    }
    guard let session, session.isValid, session.accessGrade == .full else { return }
    let offset = append ? (historyNextOffset ?? 0) : 0
    if append {
      guard historyNextOffset != nil else { return }
      historyLoadingMore = true
    } else {
      historyQuery = trimmed
      historyLoading = true
    }
    historyTask = Task { [weak self] in
      guard let self else { return }
      if !append {
        try? await Task.sleep(for: .milliseconds(220))
        guard !Task.isCancelled else { return }
      }
      do {
        var payload: [String: Any] = ["query": trimmed]
        if offset > 0 { payload["offset"] = offset }
        let body = try JSONSerialization.data(withJSONObject: payload)
        let response = try await session.post(.admiralTaskHistory, body: body)
        guard !Task.isCancelled else { return }
        if (200..<300).contains(response.status) {
          let page = try AdmiralWire.decodeTaskHistoryPage(from: response.body)
          if append {
            var existingIds = Set(self.historyTasks.map(\.id))
            let newTasks = page.tasks.filter { existingIds.insert($0.id).inserted }
            self.historyTasks.append(contentsOf: newTasks)
            var existingDelIds = Set(self.historyDelegations.map(\.id))
            let newDels = page.delegations.filter { existingDelIds.insert($0.id).inserted }
            self.historyDelegations.append(contentsOf: newDels)
          } else {
            self.historyTasks = page.tasks
            self.historyDelegations = page.delegations
          }
          self.historyNextOffset = page.nextOffset
        }
      } catch {
        // Keep previous history list on cancel/transient failure.
      }
      self.historyLoading = false
      self.historyLoadingMore = false
    }
  }

  /// One page of matches for the composer's `@` list, which keeps its own results apart from the activity search.
  func findOperations(query: String) async -> AdmiralTaskHistoryPage? {
    guard let session, session.isValid, session.accessGrade == .full,
          let body = try? JSONSerialization.data(withJSONObject: ["query": query]),
          let response = try? await session.post(.admiralTaskHistory, body: body),
          (200..<300).contains(response.status) else { return nil }
    return try? AdmiralWire.decodeTaskHistoryPage(from: response.body)
  }

  func delegation(byId id: String) -> AdmiralDelegation? {
    state?.delegations.first(where: { $0.id == id })
      ?? historyDelegations.first(where: { $0.id == id })
  }

  // MARK: - Private Network & Socket Handling

  private func loadState(session: ConsoleSessionHandle) async {
    do {
      let body = try JSONSerialization.data(withJSONObject: [
        "language": FleetAppLanguage.resolvedLocaleIdentifier,
      ])
      let response = try await session.post(.admiralState, body: body)
      guard (200..<300).contains(response.status) else { return }
      let decoded = try AdmiralWire.decodeStateView(from: response.body)
      applyStateView(decoded)
    } catch {
      // Non-fatal; retry on next reconnect/refresh.
    }
  }

  private func loadStyle(session: ConsoleSessionHandle) async {
    do {
      let response = try await session.readAdmiralStyle()
      guard (200..<300).contains(response.status) else { return }
      let fetched = try AdmiralWire.decodeStyleResponse(from: response.body)
      style = fetched
      if var current = state {
        current.style = fetched
        state = current
      }
    } catch {
      // Fallback to state.style or default amber.
    }
  }

  private func loadLatestTranscript(session: ConsoleSessionHandle) async {
    do {
      let body = try JSONSerialization.data(withJSONObject: ["limit": 50])
      let response = try await session.post(.admiralTranscript, body: body)
      guard (200..<300).contains(response.status) else { return }
      let page = try AdmiralWire.decodeTranscriptPage(from: response.body)
      transcript = page.entries
      hasMoreTranscript = page.hasMore
    } catch {
      // Non-fatal.
    }
  }

  private func handleSocketPayload(_ payload: Data?) {
    guard isEnabled else { return }
    guard let payload else {
      // Reconnect or readiness transition — re-sync full state cleanly.
      if session?.conversationEvents.isReady == true {
        refreshAll()
      }
      return
    }
    guard let obj = try? JSONSerialization.jsonObject(with: payload) as? [String: Any],
          let op = obj["op"] as? String else { return }
    applyEventObject(op: op, obj: obj)
  }

  func applyEventObject(op: String, obj: [String: Any]) {
    switch op {
    case "state":
      if let stateObj = obj["state"] as? [String: Any] {
        let decoded = AdmiralWire.decodeStateViewObject(stateObj)
        applyStateView(decoded)
        acknowledgeIfComplete()
      }
    case "style":
      if let styleObj = obj["style"] as? [String: Any] {
        let next = AdmiralWire.decodeStyle(styleObj)
        style = next
        if var current = state {
          current.style = next
          state = current
        }
      }
    case "tasks":
      if var current = state {
        if let rawTasks = obj["tasks"] as? [[String: Any]] {
          current.tasks = rawTasks.compactMap(AdmiralWire.decodeTask)
        }
        if let historyCount = AdmiralWire.intVal(obj["historyCount"]) {
          current.historyCount = historyCount
        }
        if let starObj = obj["star"] as? [String: Any] {
          current.star = AdmiralWire.decodeStarStatus(starObj)
        }
        state = current
        acknowledgeIfComplete()
      }
    case "approvals":
      if var current = state {
        let rawApprovals = (obj["approvals"] as? [[String: Any]]) ?? []
        current.approvals = rawApprovals.compactMap(AdmiralWire.decodeApproval)
        if let starObj = obj["star"] as? [String: Any] {
          current.star = AdmiralWire.decodeStarStatus(starObj)
        }
        approvalsRevision &+= 1
        state = current
      }
    case "plan":
      if var current = state {
        if let planObj = obj["plan"] as? [String: Any],
           let decoded = AdmiralWire.decodePlan(planObj) {
          syncPlanStage(from: current.planning?.id, to: decoded.id)
          current.planning = decoded
          if decoded.consults.contains(where: { $0.status == .pending }) && planWaitingSinceMs == nil {
            planWaitingSinceMs = Self.nowMs()
          }
        } else {
          syncPlanStage(from: current.planning?.id, to: nil)
          current.planning = nil
        }
        state = current
      }
    case "run":
      if var current = state {
        if let runObj = obj["run"] as? [String: Any] {
          let nextRun = AdmiralWire.decodeRunStatus(runObj)
          current.run = nextRun
          // `endAborted()` transitions turn -> idle without a result entry: never synthesize a stopped row.
          if nextRun.phase != .turn {
            clearLiveStream()
            let hasPendingConsult = current.planning?.consults.contains(where: { $0.status == .pending }) ?? false
            if !hasPendingConsult {
              planWaitingSinceMs = nil
            }
          } else if current.planning != nil && planWaitingSinceMs == nil {
            planWaitingSinceMs = Self.nowMs()
          }
        }
        if let starObj = obj["star"] as? [String: Any] {
          current.star = AdmiralWire.decodeStarStatus(starObj)
        }
        state = current
        acknowledgeIfComplete()
      }
    case "delegation":
      if var current = state {
        if let delObj = obj["delegation"] as? [String: Any],
           let decoded = AdmiralWire.decodeDelegation(delObj) {
          if let idx = current.delegations.firstIndex(where: { $0.id == decoded.id }) {
            current.delegations[idx] = decoded
          } else {
            current.delegations.insert(decoded, at: 0)
          }
        }
        if let starObj = obj["star"] as? [String: Any] {
          current.star = AdmiralWire.decodeStarStatus(starObj)
        }
        state = current
        acknowledgeIfComplete()
      }
    case "activity":
      if var current = state, let starObj = obj["star"] as? [String: Any] {
        current.star = AdmiralWire.decodeStarStatus(starObj)
        state = current
      }
    case "transcript":
      if let entryObj = obj["entry"] as? [String: Any],
         let entry = AdmiralWire.decodeTranscriptEntry(entryObj) {
        mergeTranscriptEntries([entry], prepend: false)
        switch entry.kind {
        case .text:
          liveText = ""
          liveTurnId = nil
          livePlanId = nil
          liveReportDelegationIds = []
          if let activePlan = state?.planning, entry.planId == activePlan.id {
            let hasPendingConsult = activePlan.consults.contains(where: { $0.status == .pending })
            if run.phase != .turn && !hasPendingConsult {
              planWaitingSinceMs = nil
            }
          }
        case .thinking:
          liveThinking = ""
        case .tool(_, _, _, _, let toolUseId):
          if let toolUseId {
            liveTools.removeAll { $0.id == toolUseId }
          }
        case .result:
          clearLiveStream()
          let hasPendingConsult = state?.planning?.consults.contains(where: { $0.status == .pending }) ?? false
          if !hasPendingConsult {
            planWaitingSinceMs = nil
          }
        case .clear:
          transcript = []
          hasMoreTranscript = false
          taskReportsById = [:]
          clearLiveStream()
        default:
          break
        }
      }
      if let ack = AdmiralWire.int64(obj["lastAcknowledgedAt"]), var current = state {
        current.lastAcknowledgedAt = ack
        state = current
      }
    case "live":
      if let eventObj = obj["event"] as? [String: Any],
         let kind = eventObj["kind"] as? String {
        let incomingTurnId = eventObj["turnId"] as? String
        switch kind {
        case "text-delta":
          let sameTurn = incomingTurnId == nil || liveTurnId == nil || incomingTurnId == liveTurnId
          if !sameTurn {
            liveText = ""
            liveThinking = ""
            livePlanId = nil
            liveReportDelegationIds = []
          }
          if let incomingTurnId, !incomingTurnId.isEmpty {
            liveTurnId = incomingTurnId
          }
          if let planId = eventObj["planId"] as? String, !planId.isEmpty {
            livePlanId = planId
          } else if !sameTurn {
            livePlanId = nil
          }
          if let chunk = eventObj["text"] as? String {
            liveText += chunk
          }
          if let ids = eventObj["reportDelegationIds"] as? [String], !ids.isEmpty {
            liveReportDelegationIds = ids
          }
        case "thinking-delta":
          let sameTurn = incomingTurnId == nil || liveTurnId == nil || incomingTurnId == liveTurnId
          if !sameTurn {
            liveText = ""
            liveThinking = ""
            livePlanId = nil
            liveReportDelegationIds = []
          }
          if let incomingTurnId, !incomingTurnId.isEmpty {
            liveTurnId = incomingTurnId
          }
          if let chunk = eventObj["text"] as? String {
            liveThinking += chunk
          }
        case "tool-start":
          let name = (eventObj["name"] as? String) ?? "tool"
          let id = (eventObj["toolUseId"] as? String) ?? "\(name)-\(liveTools.count)"
          let detail = eventObj["detail"] as? String
          if !liveTools.contains(where: { $0.id == id }) {
            liveTools.append(AdmiralLiveTool(id: id, name: name, detail: detail, ok: nil))
          }
        case "tool-end":
          let name = (eventObj["name"] as? String) ?? "tool"
          let ok = AdmiralWire.boolVal(eventObj["ok"]) ?? true
          if let id = eventObj["toolUseId"] as? String,
             let idx = liveTools.firstIndex(where: { $0.id == id }) {
            liveTools[idx].ok = ok
          } else if let idx = liveTools.lastIndex(where: { $0.name == name && $0.ok == nil }) {
            liveTools[idx].ok = ok
          }
        default:
          break
        }
      }
    case "cleared":
      let boundary = AdmiralWire.intVal(obj["clearedThrough"]) ?? 0
      if var current = state {
        current.clearedThrough = boundary
        if let starObj = obj["star"] as? [String: Any] {
          current.star = AdmiralWire.decodeStarStatus(starObj)
        }
        state = current
      }
      transcript = transcript.filter { $0.seq > boundary && $0.kind != .clear }
      hasMoreTranscript = false
      taskReportsById = [:]
      clearLiveStream()
    default:
      break
    }
  }

  private func mergeTranscriptEntries(_ incoming: [AdmiralTranscriptEntry], prepend: Bool) {
    guard !incoming.isEmpty else { return }
    var bySeq: [Int: AdmiralTranscriptEntry] = Dictionary(uniqueKeysWithValues: transcript.map { ($0.seq, $0) })
    for entry in incoming {
      bySeq[entry.seq] = entry
    }
    let boundary = state?.clearedThrough ?? 0
    transcript = bySeq.values
      .filter { $0.seq > boundary && $0.kind != .clear }
      .sorted { $0.seq < $1.seq }
    _ = prepend
  }

  private func clearLiveStream() {
    liveText = ""
    liveThinking = ""
    liveTurnId = nil
    livePlanId = nil
    liveReportDelegationIds = []
    liveTools = []
  }

  private func applyStateView(_ decoded: AdmiralStateView) {
    syncPlanStage(from: planning?.id ?? pausedPlanId, to: decoded.planning?.id)
    pausedPlanId = nil
    approvalsRevision &+= 1
    state = decoded
    if decoded.command == .full { composingPlan = false }
    style = decoded.style
    if let nextPlan = decoded.planning {
      if decoded.run.phase == .turn || nextPlan.consults.contains(where: { $0.status == .pending }) {
        if planWaitingSinceMs == nil {
          planWaitingSinceMs = Self.nowMs()
        }
      } else {
        planWaitingSinceMs = nil
      }
    }
  }

  /// Returns to chat when the plan on screen ends or gives way to another. A plan that was not there before
  /// closes nothing: it may be the one just requested here.
  private func syncPlanStage(from previousId: String?, to nextId: String?) {
    if nextId == nil {
      planWaitingSinceMs = nil
      planError = nil
    }
    guard let previousId, previousId != nextId else { return }
    planStageRequested = false
    composingPlan = false
    planError = nil
  }

  private func resetLocalPlanStage() {
    planStageRequested = false
    planWaitingSinceMs = nil
    planError = nil
  }

  private static func nowMs() -> Int64 {
    Int64(Date().timeIntervalSince1970 * 1000)
  }

  private func acknowledgeIfComplete() {
    guard isConversationVisible,
          state?.star.state == .complete,
          !hasUnacknowledgedTasks else { return }
    Task { [weak self] in
      await self?.acknowledge()
    }
  }

  private func removeAnsweredAskOptimistically(delegationId: String, askId: String) {
    guard var current = state,
          let idx = current.delegations.firstIndex(where: { $0.id == delegationId }) else { return }
    let existing = current.delegations[idx]
    let remaining = existing.openAsks.filter { $0.id != askId }
    guard remaining.count != existing.openAsks.count else { return }
    current.delegations[idx] = AdmiralDelegation(
      id: existing.id,
      taskId: existing.taskId,
      targetKind: existing.targetKind,
      taskforceId: existing.taskforceId,
      taskforceName: existing.taskforceName,
      commodoreId: existing.commodoreId,
      commodoreAlias: existing.commodoreAlias,
      theaterLabel: existing.theaterLabel,
      objectiveId: existing.objectiveId,
      objectiveTitle: existing.objectiveTitle,
      objectiveExecutionMode: existing.objectiveExecutionMode,
      request: existing.request,
      fields: existing.fields,
      status: existing.status,
      needsAttention: !remaining.isEmpty || existing.needsAttention,
      attentionReason: existing.attentionReason,
      summary: existing.summary,
      latestReply: existing.latestReply,
      objectives: existing.objectives,
      openAsks: remaining,
      retryOf: existing.retryOf,
      recoveredBy: existing.recoveredBy,
      excludedAt: existing.excludedAt,
      createdAt: existing.createdAt,
      updatedAt: existing.updatedAt,
      completedAt: existing.completedAt
    )
    state = current
  }
}

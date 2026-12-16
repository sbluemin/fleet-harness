import Combine
import CoreGraphics
import Foundation
import SwiftUI

struct ConversationScrollTarget: Equatable, Sendable {
  enum Kind: Equatable, Sendable {
    case bottom(animated: Bool)
    case item(id: String, offsetPt: CGFloat, animated: Bool)
  }

  let nonce: UInt64
  let kind: Kind
  let isInitialBottom: Bool
}

private enum ConversationValidationError: Error {
  case mismatchedCommodore
  case invalidReceiptKind
}

@MainActor
final class CommodoreConversationViewModel: ObservableObject {
  @Published private(set) var rows: [ConversationTimelineRow] = []
  @Published private(set) var hasMore: Bool = false
  @Published private(set) var isInitialLoading: Bool = false
  @Published private(set) var isLoadingOlder: Bool = false
  var isSending: Bool {
    guard let send = eventHub.outbox.pending(scopeKey) else { return false }
    return send.error == nil
  }
  @Published private(set) var isTurning: Bool = false
  @Published private(set) var isReconnecting: Bool = false
  @Published private(set) var loadError: String? = nil
  @Published private(set) var runStatus: ConversationWireRunStatus? = nil
  @Published private(set) var isStoppingTurn: Bool = false
  @Published private(set) var isRetryingTurn: Bool = false
  @Published private(set) var isClearingHistory: Bool = false
  @Published var isConfirmingClearHistory: Bool = false
  @Published private(set) var turnActionError: String? = nil
  @Published private(set) var quotes: [ConversationQuote] = []
  var sendError: String? { eventHub.outbox.pending(scopeKey)?.error }

  private static let cliErrorCodes: Set<String> = [
    "cli_missing", "claude_cli_missing", "agy_cli_missing", "cli_signed_out", "claude_signed_out",
  ]

  var showRetryBand: Bool {
    guard canSend, !revoked, !isTurning, let phase = effectiveRunPhase,
          phase == "retrying" || phase == "error" else { return false }
    if let reason = effectiveRunReason, Self.cliErrorCodes.contains(reason) { return false }
    return true
  }

  var effectiveRunPhase: String? {
    if let phase = runStatus?.phase { return phase }
    for entry in entries.reversed() {
      switch entry.kind {
      case "error":
        return entry.retryAt != nil ? "retrying" : "error"
      case "result":
        return entry.outcome == "error" ? "error" : "idle"
      case "wake", "wake-scope", "thinking", "tool":
        return "turn"
      case "session":
        return "idle"
      default:
        continue
      }
    }
    return nil
  }

  var effectiveRunReason: String? {
    if let reason = runStatus?.reason, !reason.isEmpty { return reason }
    for entry in entries.reversed() {
      if entry.kind == "error" { return entry.code ?? entry.detail }
      if entry.kind == "result" { return entry.outcome == "error" ? (entry.error ?? entry.detail) : nil }
      if entry.kind == "wake" || entry.kind == "session" { return nil }
    }
    return nil
  }

  var effectiveNextWakeAt: Double? {
    if let nextWakeAt = runStatus?.nextWakeAt { return nextWakeAt }
    for entry in entries.reversed() {
      if entry.kind == "error" { return entry.retryAt }
      if entry.kind == "result" || entry.kind == "wake" || entry.kind == "session" { return nil }
    }
    return nil
  }

  var canSkipFailedMessage: Bool {
    if runStatus?.failedMessage != nil { return true }
    return rows.contains { row in
      if case .humanMessage(_, _, _, _, _, _, let state, _, _, _, _) = row.item {
        return state == .undelivered
      }
      return false
    }
  }

  var hasClearableHistory: Bool {
    !rows.isEmpty || isTurning
  }

  var canSendWithCurrentInput: Bool {
    canSubmit && (!draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !quotes.isEmpty)
  }

  private var separateSubmission: ConversationOutbox.Submission? {
    guard let send = eventHub.outbox.pending(scopeKey), send.error != nil,
          send.revision != draftRevision else { return nil }
    return send
  }

  var failedOriginal: ConversationOutbox.Submission? {
    guard canSend, canPresentComposer(in: composerWindow) else { return nil }
    return separateSubmission
  }

  // MARK: - Composer lease (detail Log section)

  /// While the detail's Log section shows this conversation's composer, it borrows the one draft,
  /// attachment, outbox and receipt path without presenting history. The conversation list keeps its
  /// rows, scroll and reading anchor; its own composer and OpenUI draft/send are held until the lease ends.
  @Published private(set) var composerLease: UUID?

  /// One composer at a time. Nil while another lease is held or this login can no longer send.
  func acquireComposerLease() -> UUID? {
    guard composerLease == nil, !revoked, canSend, access?.valid() != false else { return nil }
    let lease = UUID()
    if retryPrompt != nil { retryPrompt = nil }
    composerLease = lease
    return lease
  }

  func releaseComposerLease(_ lease: UUID) {
    guard composerLease == lease else { return }
    if retryPrompt?.window == lease { retryPrompt = nil }
    if clearRequestLease == lease {
      // A clear already confirmed keeps running; only an open question goes away with the Log.
      isConfirmingClearHistory = false
      if !isClearingHistory { clearRequestLease = nil; turnActionError = nil }
    }
    composerLease = nil
  }

  /// The window the composer's failed original and retry prompt belong to.
  private var composerWindow: UUID { composerLease ?? activeWindow }

  private func canPresentComposer(in window: UUID?) -> Bool {
    if let composerLease {
      return window == composerLease && !revoked && canSend && access?.valid() != false
    }
    return canPresentHistory(in: window)
  }

  /// The caller holds the composer: the lease holder while one is out, otherwise the active conversation.
  private func holdsComposer(_ lease: UUID?) -> Bool {
    if let composerLease { return lease == composerLease }
    return lease == nil && isActive
  }

  struct RetryPrompt: Equatable {
    let nonce = UUID()
    let sendID: UUID
    let revision: UUID
    let window: UUID
  }

  @Published private(set) var retryPrompt: RetryPrompt?
  var canSubmit: Bool { canSend && !isSending && separateSubmission == nil && retryPrompt == nil }

  func cancelRetry(_ prompt: RetryPrompt) {
    if retryPrompt == prompt { retryPrompt = nil }
  }

  func confirmRetry(_ prompt: RetryPrompt) {
    guard retryPrompt == prompt else { return }
    retryPrompt = nil
    guard canSubmit, canPresentComposer(in: prompt.window),
          let send = eventHub.outbox.pending(scopeKey), send.id == prompt.sendID,
          send.unconfirmed, send.error != nil, send.revision == prompt.revision,
          draftRevision == prompt.revision else { return }
    submit(retry: prompt)
  }

  func discardFailedOriginal(_ id: UUID) {
    guard let original = failedOriginal, original.id == id else { return }
    eventHub.outbox.remove(scopeKey.commodoreId)
    // An OpenUI reply never carried the composer's attachments.
    if !original.detached { onAttachmentsDiscarded?() }
  }

  // MARK: - OpenUI ports (web commodore-chat-pane sendOpenUI / draftOpenUI)

  /// Whether an OpenUI button may send right now. Same gate as the composer's send
  /// button, so a send in flight, a failed submission, read-only or an expired login
  /// leave the buttons inert.
  var canSendOpenUIReply: Bool {
    isActive && composerLease == nil && !revoked && canSubmit && access?.valid() != false
  }

  /// Whether an OpenUI button may fill the composer.
  var canFillOpenUIDraft: Bool {
    isActive && composerLease == nil && !revoked && canSend && access?.valid() != false
  }

  /// Sends the button's text as the person's message through the composer's outbox,
  /// guards and failure handling. The draft, quotes and attachments stay untouched.
  /// The renderer has already validated the text and its length.
  func sendOpenUIReply(_ text: String) {
    guard canSendOpenUIReply else { return }
    let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !message.isEmpty,
          let sendId = eventHub.outbox.beginDetached(scopeKey, store: store, text: message) else { return }
    startSend(sendId: sendId, targetScope: scopeKey, payloadText: message, retry: nil, detached: true)
  }

  /// Fills the composer like the web draft button: the text replaces the draft and is
  /// not sent. Quotes and attachments stay.
  func fillOpenUIDraft(_ text: String) {
    guard canFillOpenUIDraft, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    draftText = text
  }

  func addQuote(_ quote: ConversationQuote) {
    guard canSend, !revoked, quotes.count < ConversationQuoteCodec.maxQuotes else { return }
    guard !quotes.contains(where: { $0.excerpt == quote.excerpt && $0.sourceLabel == quote.sourceLabel }) else { return }
    quotes.append(quote)
  }

  func removeQuote(id: UUID) {
    quotes.removeAll { $0.id == id }
  }

  func clearQuotes() {
    if !quotes.isEmpty { quotes.removeAll() }
  }

  func dismissTurnActionError() {
    turnActionError = nil
  }

  /// Who asked to clear: nil for the conversation, or the Log's composer lease. Only that side shows
  /// the confirmation and its failure, so the two never stack.
  @Published private(set) var clearRequestLease: UUID?

  func isConfirmingClear(for lease: UUID?) -> Bool {
    isConfirmingClearHistory && clearRequestLease == lease
  }

  /// The clear's failure belongs to whoever confirmed it.
  func turnActionError(for lease: UUID?) -> String? {
    clearRequestLease == lease ? turnActionError : nil
  }

  func requestClearHistory(lease: UUID? = nil) {
    guard holdsComposer(lease), !revoked, canSend, !isClearingHistory, clearHistoryAction != nil else { return }
    turnActionError = nil
    clearRequestLease = lease
    isConfirmingClearHistory = true
  }

  func cancelClearHistory() {
    isConfirmingClearHistory = false
  }

  func confirmClearHistory(lease: UUID? = nil) {
    guard isConfirmingClearHistory, clearRequestLease == lease, holdsComposer(lease),
          !revoked, canSend, !isClearingHistory, let action = clearHistoryAction else {
      isConfirmingClearHistory = false
      return
    }
    isConfirmingClearHistory = false
    isClearingHistory = true
    turnActionError = nil
    let shouldClearSlashDraft = draftText.trimmingCharacters(in: .whitespacesAndNewlines) == "/clear"
    turnActionTask?.cancel()
    turnActionTask = Task { [weak self] in
      guard let self else { return }
      defer {
        self.isClearingHistory = false
        // The Log that asked has closed: its result now belongs to the conversation.
        if let asked = self.clearRequestLease, asked != self.composerLease { self.clearRequestLease = nil }
      }
      do {
        let data = try await action()
        guard !Task.isCancelled, self.access?.valid() != false else { return }
        if shouldClearSlashDraft {
          self.draftText = ""
        }
        self.clearQuotes()
        self.onAttachmentsDiscarded?()
        if let decoded = try? JSONDecoder().decode(ConversationActionStateResponse.self, from: data) {
          if let run = decoded.run { self.applyRunStatus(run) }
          if let boundary = decoded.state?.transcriptClearedThrough, boundary > self.clearedThrough {
            self.applyClear(through: boundary)
            return
          }
        }
        self.startReconcile(isInitial: true)
      } catch {
        guard !Task.isCancelled, !self.denied(error) else { return }
        self.turnActionError = self.safeError(error, fallback: self.strings.actionFailedFallback)
      }
    }
  }

  func stopTurn() {
    guard isActive, !revoked, canSend, isTurning, !isStoppingTurn, let action = stopTurnAction else { return }
    isStoppingTurn = true
    turnActionError = nil
    clearRequestLease = nil
    turnActionTask?.cancel()
    turnActionTask = Task { [weak self] in
      guard let self else { return }
      defer { self.isStoppingTurn = false }
      do {
        let data = try await action()
        guard !Task.isCancelled, self.access?.valid() != false else { return }
        if let decoded = try? JSONDecoder().decode(ConversationActionStateResponse.self, from: data),
           let run = decoded.run {
          self.applyRunStatus(run)
        }
      } catch {
        guard !Task.isCancelled, !self.denied(error) else { return }
        self.turnActionError = self.safeError(error, fallback: self.strings.actionFailedFallback)
      }
    }
  }

  func retryTurnNow() {
    performRetryAction(retryTurnAction)
  }

  func retryTurnNewSession() {
    performRetryAction(retryNewSessionAction)
  }

  func skipFailedMessage() {
    performRetryAction(skipFailedAction)
  }

  private func performRetryAction(_ action: ConversationTurnAction?) {
    guard isActive, !revoked, canSend, !isRetryingTurn, let action else { return }
    clearRequestLease = nil
    isRetryingTurn = true
    turnActionError = nil
    turnActionTask?.cancel()
    turnActionTask = Task { [weak self] in
      guard let self else { return }
      defer { self.isRetryingTurn = false }
      do {
        let data = try await action()
        guard !Task.isCancelled, self.access?.valid() != false else { return }
        if let decoded = try? JSONDecoder().decode(ConversationActionStateResponse.self, from: data),
           let run = decoded.run {
          self.applyRunStatus(run)
        }
      } catch {
        guard !Task.isCancelled, !self.denied(error) else { return }
        self.turnActionError = self.safeError(error, fallback: self.strings.actionFailedFallback)
      }
    }
  }

  private func applyRunStatus(_ run: ConversationWireRunStatus) {
    runStatus = run
    liveRunPhase = run.phase
    if run.phase != "turn" && !liveEvents.isEmpty {
      liveEvents.removeAll()
      liveMutationVersion &+= 1
      rebuildRows()
    }
    recomputeTurning()
  }
  @Published private(set) var isFollowingBottom: Bool = true
  @Published private(set) var unreadCountBelow: Int = 0
  @Published private(set) var recentlySentSeq: Int? = nil
  @Published private(set) var scrollTarget: ConversationScrollTarget? = nil
  @Published private(set) var canSend: Bool = true
  @Published private(set) var strings: ConversationStrings

  @Published var draftText: String = "" {
    didSet {
      guard !suppressDraftSave, !draftText.utf8.elementsEqual(oldValue.utf8) else { return }
      if retryPrompt != nil { retryPrompt = nil }
      store.setDraft(draftText, for: scopeKey)
      draftRevision = store.revision(for: scopeKey)
    }
  }

  // Pinned per-instance to one (consoleKey, accountKey, commodoreId) & sessionKey generation.
  let scopeKey: ConversationScopeKey
  let sessionKey: String
  private let transcriptFetcher: ConversationTranscriptFetcher
  private let messageSender: ConversationMessageSender
  private let richMessageSender: ConversationRichMessageSender?
  private let prepareAttachments: (@MainActor () async throws -> [String])?
  private let onAttachmentsSent: (@MainActor () -> Void)?
  private let onAttachmentsDiscarded: (@MainActor () -> Void)?
  private let stopTurnAction: ConversationTurnAction?
  private let retryTurnAction: ConversationTurnAction?
  private let retryNewSessionAction: ConversationTurnAction?
  private let skipFailedAction: ConversationTurnAction?
  private let clearHistoryAction: ConversationTurnAction?
  private let eventHub: CommodoreEventHub
  private let store: ConversationMemoryStore
  private let access: ConversationAccess?
  private var detach: (@Sendable () -> Void)?
  private var revoked = false
  private var confirmedDuringRead = Set<Int>()
  private var turnActionTask: Task<Void, Never>? = nil

  private(set) var commodoreName: String
  private var isActive: Bool

  private var entries: [ConversationTranscriptEntry] = []
  /// Highest seq up to which `entries` is guaranteed gap-free from its oldest loaded entry.
  private var contiguousMaxSeq: Int? = nil
  private var liveEvents: [ConversationLiveEvent] = []
  private var liveMutationVersion: UInt64 = 0
  private var clearedThrough: Int = 0
  private var liveRunPhase: String? = nil
  private var scrollNonce: UInt64 = 0
  private var suppressDraftSave: Bool = false
  private var draftRevision: UUID?
  private var submissionChanges: AnyCancellable?

  private var unsubscribe: (@MainActor () -> Void)?
  private var reconcileTask: Task<Void, Never>? = nil
  private var reconcilePending = false
  private var reconcileRetryTask: Task<Void, Never>? = nil
  private var olderLoadTask: Task<Void, Never>? = nil
  private var sendTask: Task<Void, Never>? = nil
  private var clearRecentSentTask: Task<Void, Never>? = nil

  private var consecutiveReconcileFailures: Int = 0
  private var pendingRestoreAnchor: ConversationReadingAnchor? = nil
  private var hasAppliedInitialRestore: Bool = false
  // Only an initial, nonanimated bottom alignment suppresses transient positions.
  // A target that never reaches the view must not suppress viewport updates.
  private enum InitialBottom: Equatable {
    case scheduled(UInt64), aligning(UInt64)
  }
  private var initialBottom: InitialBottom?
  private var anchorRestorePagesFetched: Int = 0

  private static let pageLimit = 100
  private static let olderPageLimit = 80
  private static let maxHeldEntries = 2_000
  private static let maxLiveTextLength = 60_000
  private static let maxReconnectBackfillPages = 20
  private static let maxAnchorRestorePages = 10

  init(
    scopeKey: ConversationScopeKey,
    sessionKey: String,
    commodoreName: String?,
    canSend: Bool,
    isActive: Bool,
    language: ConversationLanguage = .resolved(),
    transcript: @escaping ConversationTranscriptFetcher,
    sendMessage: @escaping ConversationMessageSender,
    sendRichMessage: ConversationRichMessageSender? = nil,
    prepareAttachments: (@MainActor () async throws -> [String])? = nil,
    onAttachmentsSent: (@MainActor () -> Void)? = nil,
    onAttachmentsDiscarded: (@MainActor () -> Void)? = nil,
    stopTurn: ConversationTurnAction? = nil,
    retryTurn: ConversationTurnAction? = nil,
    retryNewSession: ConversationTurnAction? = nil,
    skipFailed: ConversationTurnAction? = nil,
    clearHistory: ConversationTurnAction? = nil,
    eventHub: CommodoreEventHub,
    access: ConversationAccess? = nil,
    store: ConversationMemoryStore? = nil
  ) {
    let resolvedStrings = ConversationStrings(language: language)
    self.scopeKey = scopeKey
    self.sessionKey = sessionKey
    self.strings = resolvedStrings
    self.commodoreName = Self.resolvedName(commodoreName, fallback: resolvedStrings.commodoreName)
    self.canSend = canSend
    self.isActive = isActive
    self.transcriptFetcher = transcript
    self.messageSender = sendMessage
    self.richMessageSender = sendRichMessage
    self.prepareAttachments = prepareAttachments
    self.onAttachmentsSent = onAttachmentsSent
    self.onAttachmentsDiscarded = onAttachmentsDiscarded
    self.stopTurnAction = stopTurn
    self.retryTurnAction = retryTurn
    self.retryNewSessionAction = retryNewSession
    self.skipFailedAction = skipFailed
    self.clearHistoryAction = clearHistory
    self.eventHub = eventHub
    self.store = store ?? .shared
    self.access = access
    loadPersistedScopeState(for: scopeKey)
    submissionChanges = eventHub.outbox.changes.sink { [weak self] change in
      guard let self, change.owner == self.scopeKey.commodoreId else { return }
      if self.retryPrompt != nil { self.retryPrompt = nil }
      if let revision = change.clearedRevision, revision == self.draftRevision {
        self.suppressDraftSave = true
        self.draftText = ""
        self.draftRevision = nil
        self.suppressDraftSave = false
        self.clearQuotes()
        self.onAttachmentsSent?()
      } else {
        self.objectWillChange.send()
      }
    }
    detach = access?.observeInvalidation { [weak self] in
      Task { @MainActor in self?.revoke() }
    }
  }

  deinit {
    detach?()
    if let unsubscribe { Task { @MainActor in unsubscribe() } }
    reconcileTask?.cancel()
    reconcileRetryTask?.cancel()
    olderLoadTask?.cancel()
    sendTask?.cancel()
    turnActionTask?.cancel()
    clearRecentSentTask?.cancel()
  }

  // The same login can stay live in a different window. A newly active scene
  // must not display this controller's previous rows, even for a single update.
  private var activeWindow = UUID()
  @Published private var verifiedWindow: UUID?
  private var historyVerified: Bool { verifiedWindow == activeWindow }

  func canPresentHistory(in window: UUID?) -> Bool {
    isActive && !revoked && access?.valid() != false && window == activeWindow && historyVerified
  }

  // Never reuse message bodies across a lifecycle or subscription gap. A new
  // page will restore the anchor from the account-scoped store, not old rows.
  private func hideHistory() {
    if retryPrompt != nil { retryPrompt = nil }
    initialBottom = nil
    verifiedWindow = nil
    olderLoadTask?.cancel(); isLoadingOlder = false
    entries.removeAll(); liveEvents.removeAll(); confirmedDuringRead.removeAll()
    contiguousMaxSeq = nil; liveRunPhase = nil; liveMutationVersion &+= 1
    rows = []; hasMore = false; isTurning = false; scrollTarget = nil
    hasAppliedInitialRestore = false; anchorRestorePagesFetched = 0
    pendingRestoreAnchor = store.readingAnchor(for: scopeKey)
    isInitialLoading = true
  }

  private func revoke() {
    guard !revoked else { return }
    revoked = true
    composerLease = nil
    setActive(false)
    olderLoadTask?.cancel(); sendTask?.cancel(); turnActionTask?.cancel()
    entries.removeAll(); liveEvents.removeAll(); rows.removeAll()
    hasMore = false; isInitialLoading = false; isLoadingOlder = false
    canSend = false; isTurning = false
    isStoppingTurn = false; isRetryingTurn = false; isClearingHistory = false; isConfirmingClearHistory = false
    clearQuotes()
    onAttachmentsDiscarded?()
    eventHub.outbox.remove(scopeKey.commodoreId)
    loadError = strings.composerReadOnlyHint
  }

  private func denied(_ error: Error) -> Bool {
    guard let failure = error as? ConsoleClientError else { return false }
    switch failure {
    case .httpStatus(let code) where code == 403 || code == 404:
      eventHub.denied(code, for: scopeKey.commodoreId)
      revoke()
      return true
    case .sessionEnded, .unauthorized, .monitoringAccessDenied, .httpStatus(401):
      revoke()
      return true
    default: return false
    }
  }

  func updateHostState(
    commodoreName newName: String?,
    canSend newCanSend: Bool,
    isActive newIsActive: Bool,
    window: UUID? = nil,
    language newLanguage: ConversationLanguage
  ) {
    guard !revoked else { return }
    if canSend && !newCanSend { revoke(); return }
    let languageChanged = newLanguage != strings.language
    if canSend != newCanSend { canSend = newCanSend }
    if languageChanged { strings = ConversationStrings(language: newLanguage) }
    commodoreName = Self.resolvedName(newName, fallback: strings.commodoreName)
    if languageChanged { rebuildRows() }
    recomputeTurning()
    setActive(newIsActive, window: window)
  }

  func setActive(_ active: Bool, window: UUID? = nil) {
    if active && revoked { return }
    if active, let window, window != activeWindow {
      // SwiftUI may coalesce away the inactive phase during a rapid round trip.
      if isActive { setActive(false) }
      activeWindow = window
    }
    guard isActive != active else {
      if active && unsubscribe == nil { startActiveConnection() }
      return
    }
    isActive = active
    if active {
      startActiveConnection()
    } else {
      unsubscribe?(); unsubscribe = nil
      reconcileTask?.cancel(); reconcileTask = nil
      reconcilePending = false
      hideHistory()
      reconcileRetryTask?.cancel(); reconcileRetryTask = nil
      isReconnecting = false
    }
  }

  func retryInitialLoad() {
    guard isActive else { return }
    loadError = nil
    consecutiveReconcileFailures = 0
    startReconcile(isInitial: entries.isEmpty)
  }

  func loadOlder() {
    guard !isLoadingOlder, hasMore, let oldestSeq = entries.first?.seq else { return }
    isLoadingOlder = true
    let preserveAnchor: ConversationReadingAnchor? = pendingRestoreAnchor ?? {
      guard let saved = store.readingAnchor(for: scopeKey), !saved.isAtBottom else { return nil }
      return saved
    }()
    let fallbackId = rows.first?.id
    let fetcher = transcriptFetcher
    let expectedCommodoreId = scopeKey.commodoreId

    olderLoadTask?.cancel()
    olderLoadTask = Task { [weak self] in
      guard let self else { return }
      do {
        let page = try await Self.fetchTranscriptPage(
          using: fetcher,
          expectedCommodoreId: expectedCommodoreId,
          before: oldestSeq,
          limit: Self.olderPageLimit
        )
        guard !Task.isCancelled else { return }
        self.isLoadingOlder = false
        guard self.access?.valid() != false else { return }
        if let cleared = page.clearedThrough, cleared > self.clearedThrough {
          self.applyClear(through: cleared)
          self.startReconcile(isInitial: self.entries.isEmpty)
          return
        }
        guard oldestSeq == self.entries.first?.seq, page.clearedThrough == self.clearedThrough else { return }
        self.mergeEntries(page.entries, clearedThrough: page.clearedThrough, isOlderPage: true, pageHasMore: page.hasMore)
        if let anchorId = preserveAnchor?.anchorItemId,
           self.rows.contains(where: { $0.id == anchorId }) {
          self.emitScrollTarget(.item(id: anchorId, offsetPt: preserveAnchor?.offsetPt ?? 0, animated: false))
        } else if let fallbackId,
                  self.rows.contains(where: { $0.id == fallbackId }) {
          self.emitScrollTarget(.item(id: fallbackId, offsetPt: 0, animated: false))
        }
      } catch {
        guard !Task.isCancelled, !self.denied(error) else { return }
        self.isLoadingOlder = false
        self.loadError = self.safeError(error, fallback: self.strings.loadFailedBanner)
      }
    }
  }

  /// `lease` is the Log section's composer lease; the conversation passes nil.
  func sendCurrentDraft(overrideText: String? = nil, lease: UUID? = nil) {
    guard holdsComposer(lease), !revoked, canSubmit, access?.valid() != false else { return }
    if let overrideText, !overrideText.utf8.elementsEqual(draftText.utf8) {
      draftText = overrideText
    }
    guard canSubmit else { return }
    let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed == "/clear", quotes.isEmpty, clearHistoryAction != nil {
      requestClearHistory(lease: lease)
      return
    }
    if let item = eventHub.outbox.pending(scopeKey), item.unconfirmed {
      guard canPresentComposer(in: composerWindow), store.revision(for: scopeKey) == item.revision else { return }
      retryPrompt = RetryPrompt(sendID: item.id, revision: item.revision, window: composerWindow)
      return
    }
    submit(retry: nil)
  }

  private func submit(retry: RetryPrompt?) {
    let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
    let composed = ConversationQuoteCodec.compose(text: trimmed, quotes: quotes)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    guard !composed.isEmpty else { return }
    if draftRevision == nil {
      // Quote-only message: ensure store has a revision for the outbox boundary.
      store.setDraft(composed, for: scopeKey)
      draftRevision = store.revision(for: scopeKey)
    }
    let existingAttachmentIds = eventHub.outbox.pending(scopeKey)?.attachmentIds ?? []
    guard let sendId = eventHub.outbox.begin(
      scopeKey,
      store: store,
      revision: draftRevision,
      text: draftText.isEmpty ? composed : draftText,
      composedText: composed,
      attachmentIds: existingAttachmentIds
    ) else { return }
    let targetScope = scopeKey
    let payloadText = eventHub.outbox.pending(targetScope)?.composedText ?? composed
    startSend(sendId: sendId, targetScope: targetScope, payloadText: payloadText, retry: retry, detached: false)
  }

  /// The one send pipeline for the composer and OpenUI replies. A detached reply skips
  /// the composer's attachments and quotes, and its receipt cannot clear the draft.
  private func startSend(
    sendId: UUID,
    targetScope: ConversationScopeKey,
    payloadText: String,
    retry: RetryPrompt?,
    detached: Bool
  ) {
    let sender = messageSender
    let richSender = richMessageSender
    let prepare = detached ? nil : prepareAttachments
    // A send from the Log's lease lands in the transcript like any new entry: it never pulls the
    // conversation to the bottom or rewrites its reading anchor.
    let leased = composerLease != nil

    sendTask?.cancel()
    // The explicit send belongs to this login even if SwiftUI releases the screen
    // before the task starts. Never leave an unstarted submission wedged in the hub.
    sendTask = Task { [self] in
      guard !Task.isCancelled, access?.valid() != false,
            eventHub.outbox.pending(targetScope)?.id == sendId else { return }
      if let retry, !canPresentComposer(in: retry.window) || store.revision(for: scopeKey) != retry.revision {
        eventHub.outbox.fail(sendId, owner: scopeKey.commodoreId, rejection: nil, unconfirmed: strings.unconfirmedSend)
        return
      }
      do {
        let attachmentIds: [String]
        if let savedIds = eventHub.outbox.pending(targetScope)?.attachmentIds, !savedIds.isEmpty {
          attachmentIds = savedIds
        } else if let prepare {
          let prepared = try await prepare()
          guard !Task.isCancelled, self.access?.valid() != false,
                self.eventHub.outbox.pending(targetScope)?.id == sendId else { return }
          self.eventHub.outbox.setAttachmentIds(prepared, for: sendId, owner: targetScope.commodoreId)
          attachmentIds = prepared
        } else {
          attachmentIds = []
        }
        let data: Data
        if let richSender {
          data = try await richSender(payloadText, attachmentIds, sendId)
        } else {
          data = try await sender(payloadText, sendId)
        }
        guard !Task.isCancelled, self.access?.valid() != false else { return }
        let decoded = try JSONDecoder().decode(ConversationMessageResponse.self, from: data)
        guard decoded.commodoreId == targetScope.commodoreId else {
          throw ConversationValidationError.mismatchedCommodore
        }
        guard decoded.entry.kind == "message",
              decoded.entry.seq > self.eventHub.clearBoundary(for: targetScope.commodoreId) else {
          throw ConversationValidationError.invalidReceiptKind
        }
        guard self.eventHub.outbox.confirm(sendId, owner: targetScope.commodoreId) else { return }
        if !detached {
          self.clearQuotes()
          self.onAttachmentsSent?()
        }
        self.eventHub.confirmed(decoded.entry, for: targetScope.commodoreId)
        self.applyConfirmedEntry(decoded.entry, isOwnSend: !leased)
      } catch {
        guard !Task.isCancelled, !self.denied(error), self.access?.valid() != false else { return }
        let rejected = error is ConversationSendRejected
          || error is AttachmentValidationError
          || (error as? ConsoleClientError) == .invalidRequest
        self.eventHub.outbox.fail(sendId, owner: targetScope.commodoreId,
                                  rejection: rejected ? self.strings.sendFailedPreserved : nil,
                                  unconfirmed: self.strings.unconfirmedSend)
      }
    }
  }

  func jumpToBottom() {
    isFollowingBottom = true
    unreadCountBelow = 0
    persistAnchor(.bottom)
    emitScrollTarget(.bottom(animated: true))
  }

  /// Suppress only intermediate geometry in the update that executes the initial
  /// nonanimated scroll. A missing position callback cannot leave suppression on.
  func beginInitialBottom(_ target: ConversationScrollTarget) -> Bool {
    guard target.isInitialBottom, scrollTarget == target, initialBottom == .scheduled(target.nonce),
          isActive, historyVerified, access?.valid() != false, !rows.isEmpty else { return false }
    initialBottom = .aligning(target.nonce)
    DispatchQueue.main.async { [weak self] in
      guard self?.initialBottom == .aligning(target.nonce) else { return }
      self?.initialBottom = nil
    }
    return true
  }

  func interruptInitialBottom() {
    guard initialBottom != nil else { return }
    initialBottom = nil
    // A reply or keyboard resize can arrive before the drag's first geometry.
    // Do not pull the user back or invent a position to persist in that gap.
    if isFollowingBottom { isFollowingBottom = false }
  }

  func recordViewportPosition(topItemId: String?, topSeq: Int?, topOffsetPt: CGFloat, isAtBottom: Bool) {
    guard hasAppliedInitialRestore else { return }
    if isAtBottom {
      initialBottom = nil
    } else if case .aligning = initialBottom {
      return
    }
    if isFollowingBottom != isAtBottom { isFollowingBottom = isAtBottom }
    if isAtBottom {
      if unreadCountBelow != 0 { unreadCountBelow = 0 }
      persistAnchor(.bottom)
    } else if let topItemId {
      persistAnchor(ConversationReadingAnchor(
        anchorItemId: topItemId,
        anchorSeq: topSeq,
        offsetPt: topOffsetPt,
        isAtBottom: false
      ))
    }
  }

  func markInitialRestoreConsumed() {
    hasAppliedInitialRestore = true
  }

  // MARK: - Event Stream & Reconciliation

  private func startActiveConnection() {
    // The transcript is a full-access POST. Don't wait on a slow socket to show it.
    guard canSend, access?.valid() != false else {
      isInitialLoading = false
      loadError = strings.composerReadOnlyHint
      return
    }
    // Attach synchronously before reading. If the shared socket is already open,
    // this request itself is the post-subscription reconciliation.
    clearedThrough = max(clearedThrough, eventHub.clearBoundary(for: scopeKey.commodoreId))
    unsubscribe = eventHub.subscribe(scopeKey.commodoreId) { [weak self] event in
      guard let self, self.isActive, self.access?.valid() != false else { return }
      self.handleStreamEvent(event)
    }
    startReconcile(isInitial: entries.isEmpty)
  }

  private func handleStreamDisconnected() {
    isReconnecting = true
    reconcileTask?.cancel(); reconcileTask = nil
    reconcileRetryTask?.cancel(); reconcileRetryTask = nil
    reconcilePending = false
    hideHistory()
  }

  private func handleStreamEvent(_ event: ConversationEvent) {
    switch event {
    case .objective, .agentChanged, .attention, .taskForce: break
    case .gap:
      handleStreamDisconnected()
    case .opened:
      isReconnecting = false
      consecutiveReconcileFailures = 0
      // Reconcile once after stream opens/reconnects.
      startReconcile(isInitial: entries.isEmpty)

    case .data(let wire):
      guard wire.commodoreId == scopeKey.commodoreId else { return }

      switch wire.op {
      case "live":
        if let live = wire.live { applyLiveEvent(live) }

      case "transcript":
        guard let entry = wire.entry, entry.seq > clearedThrough else { return }
        let isOwnEcho: Bool
        if entry.kind == "message", let raw = wire.clientSendId, let id = UUID(uuidString: raw) {
          isOwnEcho = eventHub.outbox.confirm(id, owner: scopeKey.commodoreId)
        } else {
          isOwnEcho = false
        }

        let hasGap: Bool
        if let ceiling = contiguousMaxSeq {
          if entry.seq <= ceiling + 1 {
            contiguousMaxSeq = max(ceiling, entry.seq)
            hasGap = false
          } else {
            // Keep `contiguousMaxSeq` at the pre-gap ceiling so reconcile backfills the full gap.
            hasGap = true
          }
        } else {
          hasGap = false
        }

        applyConfirmedEntry(entry, isOwnSend: isOwnEcho)
        if hasGap {
          startReconcile(isInitial: false)
        }

      case "run":
        if let run = wire.run {
          applyRunStatus(run)
        }

      case "state":
        if let alias = wire.state?.alias?.trimmingCharacters(in: .whitespacesAndNewlines), !alias.isEmpty {
          commodoreName = alias
        }
        if let boundary = wire.state?.transcriptClearedThrough, boundary > clearedThrough {
          applyClear(through: boundary)
        } else if wire.change == "clear", wire.state?.transcriptClearedThrough == nil {
          handleStreamDisconnected()
          isReconnecting = false
          startReconcile(isInitial: true)
        }

      case "removing", "removed":
        revoke()

      default:
        break
      }
    }
  }

  private func applyLiveEvent(_ event: ConversationLiveEvent) {
    let wasFollowing = isFollowingBottom
    if event.kind == "text-delta", let delta = event.text, !delta.isEmpty {
      if let last = liveEvents.last, last.kind == "text-delta", last.streamKey == event.streamKey {
        let combined = String(((last.text ?? "") + delta).prefix(Self.maxLiveTextLength))
        liveEvents[liveEvents.count - 1] = ConversationLiveEvent(
          kind: last.kind, text: combined, name: last.name,
          turnId: last.turnId, source: last.source,
          threadObjectiveId: last.threadObjectiveId,
          report: event.report ?? last.report
        )
      } else {
        liveEvents.append(event)
      }
      liveMutationVersion &+= 1
    } else if event.kind == "tool-start" {
      liveEvents.append(event)
      liveMutationVersion &+= 1
    }

    if liveRunPhase == nil { liveRunPhase = "turn" }
    rebuildRows()
    recomputeTurning()
    if wasFollowing && historyVerified { emitScrollTarget(.bottom(animated: false)) }
  }

  private func settleLive(for entry: ConversationTranscriptEntry) {
    guard !liveEvents.isEmpty else { return }
    let beforeCount = liveEvents.count
    switch entry.kind {
    case "text":
      if let blockId = entry.report?.blockId {
        liveEvents.removeAll { $0.kind == "text-delta" && $0.report?.blockId == blockId }
      } else {
        liveEvents.removeAll { $0.kind == "text-delta" && $0.report?.blockId == nil }
      }
    case "thinking", "message", "delivered", "requeued":
      break
    case "tool":
      if let name = entry.name, let idx = liveEvents.firstIndex(where: { $0.kind == "tool-start" && $0.name == name }) {
        liveEvents.remove(at: idx)
      }
    default:
      liveEvents.removeAll()
    }
    if liveEvents.count != beforeCount {
      liveMutationVersion &+= 1
    }
  }

  private func applyConfirmedEntry(_ entry: ConversationTranscriptEntry, isOwnSend: Bool) {
    guard entry.seq > clearedThrough else { return }
    guard isActive, !isReconnecting else { return }
    if reconcileTask != nil { confirmedDuringRead.insert(entry.seq) }
    let previousRowCount = rows.count
    let isNewSeq = !entries.contains { $0.seq == entry.seq }
    if isNewSeq && entry.seq > (entries.last?.seq ?? clearedThrough) { settleLive(for: entry) }
    mergeEntries([entry], clearedThrough: nil, isOlderPage: false, pageHasMore: nil)

    guard historyVerified else { return }
    if isOwnSend {
      markRecentlySent(seq: entry.seq)
      isFollowingBottom = true
      unreadCountBelow = 0
      persistAnchor(.bottom)
      emitScrollTarget(.bottom(animated: true))
      return
    }

    if isNewSeq && hasAppliedInitialRestore {
      let added = max(0, rows.count - previousRowCount)
      if added > 0 {
        if isFollowingBottom {
          emitScrollTarget(.bottom(animated: true))
        } else {
          unreadCountBelow += added
        }
      }
    }
  }

  private func applyClear(through nextCleared: Int) {
    guard nextCleared > clearedThrough else { return }
    initialBottom = nil
    eventHub.advanceClear(nextCleared, for: scopeKey.commodoreId)
    clearedThrough = nextCleared
    entries.removeAll { $0.seq <= clearedThrough }
    contiguousMaxSeq = entries.last?.seq
    liveEvents.removeAll()
    liveMutationVersion &+= 1
    hasMore = false
    unreadCountBelow = 0
    isFollowingBottom = true
    persistAnchor(.bottom)
    rebuildRows()
    recomputeTurning()
  }

  private func startReconcile(isInitial: Bool) {
    guard isActive, canSend else { return }
    // Do not throw away the initial response on upgrade. One subsequent read
    // starting after all queued open/gap events closes their subscription gap.
    if reconcileTask != nil {
      reconcilePending = true
      return
    }
    reconcilePending = false
    reconcileRetryTask?.cancel()
    reconcileRetryTask = nil
    if isInitial && entries.isEmpty {
      isInitialLoading = true
      loadError = nil
    }

    let fetcher = transcriptFetcher
    let expectedCommodoreId = scopeKey.commodoreId
    confirmedDuringRead.removeAll()
    let clearAtStart = clearedThrough
    let targetContiguousCeiling = contiguousMaxSeq
    let liveVersionAtStart = liveMutationVersion
    let maxSeqAtStart = entries.last?.seq ?? 0
    let requestWindow = activeWindow

    reconcileTask = Task { [weak self] in
      guard let self, !Task.isCancelled else { return }
      defer {
        if !Task.isCancelled {
          self.reconcileTask = nil
          if self.reconcilePending { self.startReconcile(isInitial: self.entries.isEmpty) }
        }
      }
      do {
        let page = try await Self.fetchTranscriptPage(
          using: fetcher,
          expectedCommodoreId: expectedCommodoreId,
          before: nil,
          limit: Self.pageLimit
        )
        guard !Task.isCancelled else { return }

        var combined = page.entries
        var oldestReached = page.entries.first?.seq
        var remainingHasMore = page.hasMore

        if let ceiling = targetContiguousCeiling {
          var pages = 0
          while let cursor = oldestReached,
                cursor > ceiling + 1,
                remainingHasMore,
                pages < Self.maxReconnectBackfillPages {
            let gapPage = try await Self.fetchTranscriptPage(
              using: fetcher,
              expectedCommodoreId: expectedCommodoreId,
              before: cursor,
              limit: Self.pageLimit
            )
            guard !Task.isCancelled else { return }
            if let clear = gapPage.clearedThrough, clear > (page.clearedThrough ?? 0) {
              self.applyClear(through: clear)
              self.reconcilePending = true
              return
            }
            if gapPage.entries.isEmpty { break }
            combined.append(contentsOf: gapPage.entries)
            guard let oldest = gapPage.entries.first?.seq, oldest < cursor else { break }
            oldestReached = oldest
            remainingHasMore = gapPage.hasMore
            pages += 1
          }
        }

        guard self.isActive, self.activeWindow == requestWindow, self.access?.valid() != false else { return }
        // Only a clear that raced this read warrants another automatic read.
        // A persistently stale server must not cause a tight retry loop.
        let boundary = max(self.clearedThrough, self.eventHub.clearBoundary(for: expectedCommodoreId))
        if (page.clearedThrough ?? 0) < boundary {
          if boundary > clearAtStart {
            self.applyClear(through: boundary)
            self.reconcilePending = true
            return
          }
          throw ConsoleClientError.invalidResponse
        }
        let previousRowCount = self.rows.count
        if let clear = page.clearedThrough, clear > self.clearedThrough, self.hasAppliedInitialRestore {
          self.applyClear(through: clear)
        }
        let wasHistoryVerified = self.historyVerified
        if !wasHistoryVerified { self.verifiedWindow = requestWindow }
        // A snapshot cannot overwrite a confirmation received while it was in flight.
        combined.removeAll { self.confirmedDuringRead.contains($0.seq) }
        self.consecutiveReconcileFailures = 0
        if self.isInitialLoading { self.isInitialLoading = false }
        if self.loadError != nil { self.loadError = nil }

        // The post-upgrade read is essential: a message can land between the
        // first read and socket open. Skip only the merge and UI work when the
        // entire confirmed tail (not just its last sequence) is unchanged.
        if self.hasAppliedInitialRestore, self.liveEvents.isEmpty,
           self.contiguousMaxSeq == self.entries.last?.seq,
           (page.clearedThrough ?? 0) == self.clearedThrough,
           !combined.isEmpty, self.entries.suffix(combined.count).elementsEqual(combined) {
          return
        }

        // A delayed snapshot of the previous turn is not a signal to drop a
        // newer delta. Settle only on a new confirmation or a stream phase change.
        if self.liveMutationVersion == liveVersionAtStart {
          for entry in combined.sorted(by: { $0.seq < $1.seq }) where entry.seq > maxSeqAtStart {
            self.settleLive(for: entry)
          }
        }

        // If we were away for more than a full history window, leave the older
        // entries pageable. Retrying the same bounded fetch cannot close this gap.
        if remainingHasMore, let oldestReached, let ceiling = targetContiguousCeiling,
           oldestReached > ceiling + 1 {
          self.entries.removeAll { $0.seq < oldestReached }
          self.hasMore = true
        }
        let isInitialPage = !wasHistoryVerified || targetContiguousCeiling == nil
        let clearsExisting = (page.clearedThrough ?? 0) > self.clearedThrough
        let pageHasMore: Bool? = (isInitialPage || self.entries.isEmpty || clearsExisting) ? remainingHasMore : nil
        self.mergeEntries(
          combined,
          clearedThrough: page.clearedThrough,
          isOlderPage: false,
          isInitialPage: isInitialPage,
          pageHasMore: pageHasMore
        )
        if let latest = page.entries.last?.seq {
          self.contiguousMaxSeq = max(self.contiguousMaxSeq ?? latest, latest)
        }

        if !self.hasAppliedInitialRestore {
          await self.restoreAnchorIfNeeded()
        } else {
          let added = max(0, self.rows.count - previousRowCount)
          if added > 0 {
            if self.isFollowingBottom {
              self.emitScrollTarget(.bottom(animated: true))
            } else {
              self.unreadCountBelow += added
            }
          }
        }
      } catch {
        guard !Task.isCancelled, !self.denied(error) else { return }
        self.hideHistory()
        self.isInitialLoading = false
        self.loadError = self.safeError(error, fallback: self.strings.loadFailedBanner)
        guard let failure = error as? ConsoleClientError else { return }
        switch failure {
        case .unreachable, .serverBusy, .rateLimited:
          guard self.consecutiveReconcileFailures < 3 else { return }
          self.consecutiveReconcileFailures += 1
          self.scheduleReconcileRetry()
        default: break
        }
      }
    }
  }

  private func scheduleReconcileRetry() {
    guard isActive else { return }
    reconcileRetryTask?.cancel()
    let delay = backoffSeconds(failures: max(1, consecutiveReconcileFailures))
    reconcileRetryTask = Task { [weak self] in
      try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
      guard !Task.isCancelled, let self, self.isActive else { return }
      self.startReconcile(isInitial: self.entries.isEmpty)
    }
  }

  private func restoreAnchorIfNeeded() async {
    guard !hasAppliedInitialRestore else { return }
    guard let anchor = pendingRestoreAnchor, !anchor.isAtBottom else {
      hasAppliedInitialRestore = true
      isFollowingBottom = true
      if !rows.isEmpty { emitScrollTarget(.bottom(animated: false), initial: true) }
      return
    }

    let fetcher = transcriptFetcher
    let expectedCommodoreId = scopeKey.commodoreId
    if let targetSeq = anchor.anchorSeq {
      while hasMore,
            let oldestSeq = entries.first?.seq,
            oldestSeq > targetSeq,
            anchorRestorePagesFetched < Self.maxAnchorRestorePages {
        anchorRestorePagesFetched += 1
        do {
          let older = try await Self.fetchTranscriptPage(
            using: fetcher,
            expectedCommodoreId: expectedCommodoreId,
            before: oldestSeq,
            limit: Self.olderPageLimit
          )
          guard !Task.isCancelled else { return }
          guard access?.valid() != false else { return }
          if let clear = older.clearedThrough, clear > clearedThrough {
            applyClear(through: clear)
            reconcilePending = true
            break
          }
          guard oldestSeq == entries.first?.seq, older.clearedThrough == clearedThrough else { break }
          mergeEntries(older.entries, clearedThrough: older.clearedThrough, isOlderPage: true, pageHasMore: older.hasMore)
          if older.entries.isEmpty { break }
        } catch {
          if Task.isCancelled || denied(error) { return }
          break
        }
      }
    }

    hasAppliedInitialRestore = true
    if let id = anchor.anchorItemId, rows.contains(where: { $0.id == id }) {
      isFollowingBottom = false
      emitScrollTarget(.item(id: id, offsetPt: anchor.offsetPt, animated: false))
    } else if let targetSeq = anchor.anchorSeq, let nearest = rows.first(where: { $0.seq >= targetSeq }) {
      isFollowingBottom = false
      emitScrollTarget(.item(id: nearest.id, offsetPt: anchor.offsetPt, animated: false))
    } else {
      isFollowingBottom = true
      if !rows.isEmpty { emitScrollTarget(.bottom(animated: false), initial: true) }
    }
  }

  private nonisolated static func fetchTranscriptPage(
    using fetcher: ConversationTranscriptFetcher,
    expectedCommodoreId: String,
    before: Int?,
    limit: Int
  ) async throws -> ConversationTranscriptPage {
    let data = try await fetcher(before, limit)
    let page = try JSONDecoder().decode(ConversationTranscriptPage.self, from: data)
    guard page.commodoreId == expectedCommodoreId else {
      throw ConversationValidationError.mismatchedCommodore
    }
    guard let boundary = page.clearedThrough, boundary >= 0 else { throw ConsoleClientError.invalidResponse }
    return page
  }

  private func mergeEntries(
    _ incoming: [ConversationTranscriptEntry],
    clearedThrough incomingCleared: Int?,
    isOlderPage: Bool,
    isInitialPage: Bool = false,
    pageHasMore: Bool?
  ) {
    if let incomingCleared, incomingCleared > clearedThrough {
      eventHub.advanceClear(incomingCleared, for: scopeKey.commodoreId)
      clearedThrough = incomingCleared
      entries.removeAll { $0.seq <= clearedThrough }
      if let ceiling = contiguousMaxSeq, ceiling <= clearedThrough {
        contiguousMaxSeq = nil
      }
    }
    if let pageHasMore, (isOlderPage || isInitialPage || entries.isEmpty) {
      hasMore = pageHasMore
    }
    if !incoming.isEmpty {
      var bySeq = Dictionary(uniqueKeysWithValues: entries.map { ($0.seq, $0) })
      for entry in incoming where entry.seq > clearedThrough {
        bySeq[entry.seq] = entry
      }
      var merged = bySeq.values.sorted { $0.seq < $1.seq }
      if merged.count > Self.maxHeldEntries && isFollowingBottom {
        merged = Array(merged.suffix(Self.maxHeldEntries))
        hasMore = true
      }
      entries = merged
    }
    rebuildRows()
    recomputeTurning()
  }

  private func rebuildRows() {
    guard historyVerified, isActive, !revoked else { return }
    let next = ConversationProjector.project(entries: entries, live: liveEvents, strings: strings)
    if next != rows { rows = next }
  }

  private func recomputeTurning() {
    let turning = liveRunPhase.map { $0 == "turn" }
      ?? (!liveEvents.isEmpty || ConversationProjector.inferIsTurning(entries: entries))
    if turning != isTurning { isTurning = turning }
  }

  private func loadPersistedScopeState(for scope: ConversationScopeKey) {
    suppressDraftSave = true
    draftText = store.draft(for: scope)
    draftRevision = store.revision(for: scope)
    suppressDraftSave = false
    let saved = store.readingAnchor(for: scope)
    pendingRestoreAnchor = saved
    isFollowingBottom = saved?.isAtBottom ?? true
  }

  private func persistAnchor(_ anchor: ConversationReadingAnchor) {
    pendingRestoreAnchor = anchor
    store.setReadingAnchor(anchor, for: scopeKey)
  }

  private func emitScrollTarget(_ kind: ConversationScrollTarget.Kind, initial: Bool = false) {
    scrollNonce &+= 1
    initialBottom = initial ? .scheduled(scrollNonce) : nil
    scrollTarget = ConversationScrollTarget(nonce: scrollNonce, kind: kind, isInitialBottom: initial)
  }

  private func markRecentlySent(seq: Int) {
    recentlySentSeq = seq
    clearRecentSentTask?.cancel()
    clearRecentSentTask = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 550_000_000)
      guard !Task.isCancelled else { return }
      if self?.recentlySentSeq == seq { self?.recentlySentSeq = nil }
    }
  }

  private func backoffSeconds(failures: Int) -> Double {
    let delays = [1.5, 2.5, 4.0, 6.0, 9.0, 12.0]
    return delays[max(0, min(failures - 1, delays.count - 1))]
  }

  /// Never exposes raw server error payloads or request URLs to the user.
  private func safeError(_ error: Error, fallback: String) -> String {
    if let clientError = error as? ConsoleClientError, strings.language == .ko {
      return clientError.koreanMessage
    }
    return fallback
  }

  private static func resolvedName(_ name: String?, fallback: String) -> String {
    guard let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
      return fallback
    }
    return trimmed
  }
}

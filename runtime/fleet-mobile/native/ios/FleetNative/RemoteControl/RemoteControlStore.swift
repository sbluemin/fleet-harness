import Foundation
import Observation
import UIKit

/// The latest still of one host window. It lives in memory only while something on screen shows it.
@MainActor
@Observable
final class ScreenSharePicture {
  /// Same limit as the Console: past this the picture no longer counts as live.
  static let staleAfter: TimeInterval = 5

  private(set) var image: UIImage?
  /// When the shown still was taken, or when waiting began.
  private(set) var freshAt = Date()

  fileprivate func show(_ image: UIImage, takenAt: Date) {
    self.image = image
    freshAt = takenAt
  }

  fileprivate func clear(at now: Date) {
    if image != nil { image = nil }
    freshAt = now
  }

  func staleSeconds(at now: Date) -> Int? {
    let elapsed = now.timeIntervalSince(freshAt)
    return elapsed > Self.staleAfter ? Int(elapsed) : nil
  }
}

/// The latest JPEG still of one agent browser tab. Lives strictly in memory while a card or viewer shows it.
@MainActor
@Observable
final class BrowserPreviewPicture {
  private(set) var image: UIImage?
  private(set) var hasError = false

  fileprivate func show(_ image: UIImage) {
    self.image = image
    if hasError { hasError = false }
  }

  fileprivate func markError() {
    if !hasError { hasError = true }
  }

  fileprivate func clear() {
    if image != nil { image = nil }
    if hasError { hasError = false }
  }
}

enum BrowserHandoffExtendState: Equatable, Sendable {
  case idle
  case pending(previousExpiresAt: Int64)
  case failed

  var isPending: Bool {
    if case .pending = self { return true }
    return false
  }
}

/// What the person's computer and browser are doing for this login, plus full-access remote actions
/// (individual computer-use stop, view-only browser tab previews, and +2m handoff time extension).
@MainActor
@Observable
final class RemoteControlStore {
  static let browserPreviewPollInterval: Duration = .milliseconds(450)
  static let browserPreviewBackoffBaseMs = 1500
  static let browserPreviewBackoffStepMs = 500
  static let browserPreviewBackoffMaxMs = 3000
  nonisolated static let defaultExtendConfirmationTimeout: Duration = .seconds(6)

  private(set) var handoffs: [BrowserHandoff] = []
  private(set) var computerUse = ComputerUse()
  private(set) var browserPreviews: [BrowserPreview] = []
  private(set) var screenShare = ScreenShareState()
  private(set) var stoppingOperatorIds: Set<String> = []
  private(set) var failedStopOperatorIds: Set<String> = []
  private(set) var handoffExtendStates: [String: BrowserHandoffExtendState] = [:]

  var canControl: Bool { transport?.isValid == true && transport?.accessGrade == .full }

  @ObservationIgnored private weak var transport: (any RemoteControlTransport)?
  @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
  @ObservationIgnored private let now: () -> Date
  @ObservationIgnored private let extendConfirmationTimeout: Duration
  @ObservationIgnored private var detach: (() -> Void)?

  /// A read that started before the stream spoke, or before a gap, must not undo it.
  @ObservationIgnored private var generation = 0
  /// Advances on every `WS objective-use:state`, `load`, and `clear`, guarding targeted 404 re-fetches.
  @ObservationIgnored private var objectiveUseEpoch = 0
  @ObservationIgnored private var streamed: Set<RemoteControlReadRoute> = []
  @ObservationIgnored private var reads: Task<Void, Never>?

  @ObservationIgnored private var rawBrowserPreviews: [BrowserPreview] = []
  /// Snapshot at the moment of `404 browser_preview_not_current`; cleared as soon as the item changes or disappears.
  @ObservationIgnored private var dismissedBrowserPreviews: [BrowserPreview.Key: BrowserPreview] = [:]
  @ObservationIgnored private var handoffExtendTasks: [String: Task<Void, Never>] = [:]

  @MainActor
  private struct Feed {
    let picture = ScreenSharePicture()
    var viewers: Set<UUID> = []
    var poll: Task<Void, Never>?
    /// The host ended this window. The next state decides whether to ask again.
    var ended = false
  }
  @ObservationIgnored private var feeds: [String: Feed] = [:]

  @MainActor
  private struct BrowserFeed {
    let picture = BrowserPreviewPicture()
    var viewers: Set<UUID> = []
    var poll: Task<Void, Never>?
    var forbidden = false
  }
  @ObservationIgnored private var browserFeeds: [BrowserPreview.Key: BrowserFeed] = [:]

  init(transport: any RemoteControlTransport,
       now: @escaping () -> Date = Date.init,
       sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
       extendConfirmationTimeout: Duration = RemoteControlStore.defaultExtendConfirmationTimeout) {
    self.transport = transport
    self.now = now
    self.sleep = sleep
    self.extendConfirmationTimeout = extendConfirmationTimeout
  }

  deinit {
    reads?.cancel()
    for feed in feeds.values { feed.poll?.cancel() }
    for feed in browserFeeds.values { feed.poll?.cancel() }
    for task in handoffExtendTasks.values { task.cancel() }
  }

  // MARK: - State

  func attach(to hub: CommodoreEventHub) {
    detach?()
    detach = hub.subscribeAttention { [weak self] in self?.receive($0) }
  }

  func receive(_ event: ConversationEvent) {
    switch event {
    case .opened: load(RemoteControlReadRoute.allCases)
    case .gap: clear()
    case .attention(.browserHandoffs(let next)):
      streamed.insert(.browser)
      apply(next, fromStream: true)
    case .attention(.objectiveUseState(let data)):
      guard let next = RemoteControlWire.objectiveUse(data) else { return }
      objectiveUseEpoch += 1
      streamed.insert(.computerUse)
      applyObjectiveUse(next)
    case .attention(.screenShareState(let next)):
      streamed.insert(.screenShare)
      apply(next)
    default: break
    }
  }

  /// Monitoring owns no event socket, so its one readable state follows the roster's own refreshes.
  func refreshForMonitoring() async {
    guard transport?.accessGrade == .monitoring else { return }
    load([.computerUse])
    await reads?.value
  }

  /// Lost connection or ended login: keep neither a picture nor a claim about who uses the computer.
  func clear() {
    generation += 1
    objectiveUseEpoch += 1
    streamed = []
    reads?.cancel()
    reads = nil
    for task in handoffExtendTasks.values { task.cancel() }
    handoffExtendTasks = [:]
    if !handoffExtendStates.isEmpty { handoffExtendStates = [:] }
    if !stoppingOperatorIds.isEmpty { stoppingOperatorIds = [] }
    if !failedStopOperatorIds.isEmpty { failedStopOperatorIds = [] }
    dismissedBrowserPreviews = [:]
    rawBrowserPreviews = []
    apply([BrowserHandoff](), fromStream: false)
    applyObjectiveUse(ObjectiveUseSnapshot())
    apply(ScreenShareState())
  }

  private func load(_ routes: [RemoteControlReadRoute]) {
    generation += 1
    objectiveUseEpoch += 1
    streamed = []
    reads?.cancel()
    let expected = generation
    reads = Task { [weak self] in
      await withTaskGroup(of: Void.self) { group in
        for route in routes { group.addTask { await self?.read(route, generation: expected) } }
      }
    }
  }

  private func read(_ route: RemoteControlReadRoute, generation expected: Int) async {
    guard let transport, transport.isValid, transport.accessGrade == .full || route.monitoringCanRead else { return }
    let response = try? await transport.remoteControlRead(route)
    guard expected == generation, !Task.isCancelled, !streamed.contains(route) else { return }
    // A refusal or a failed read leaves nothing to show; there is no retry loop.
    let body = response.flatMap { $0.status == 200 ? $0.body : nil }
    switch route {
    case .browser: apply(body.flatMap(RemoteControlWire.handoffs) ?? [], fromStream: false)
    case .computerUse: applyObjectiveUse(body.flatMap(RemoteControlWire.objectiveUse) ?? ObjectiveUseSnapshot())
    case .screenShare: apply(body.flatMap(RemoteControlWire.screenShare) ?? ScreenShareState())
    }
  }

  private func refreshObjectiveUseAfterNotFound() async {
    guard let transport, transport.isValid, transport.accessGrade == .full else { return }
    let expectedGeneration = generation
    let expectedEpoch = objectiveUseEpoch
    let response = try? await transport.remoteControlRead(.computerUse)
    guard expectedGeneration == generation, expectedEpoch == objectiveUseEpoch, !Task.isCancelled else { return }
    guard let body = response.flatMap({ $0.status == 200 ? $0.body : nil }),
          let snapshot = RemoteControlWire.objectiveUse(body) else { return }
    applyObjectiveUse(snapshot)
  }

  private func apply(_ next: [BrowserHandoff], fromStream: Bool) {
    let previous = handoffs
    if handoffs != next { handoffs = next }
    guard fromStream, !handoffExtendStates.isEmpty else { return }
    let nowMs = Int64(now().timeIntervalSince1970 * 1000)
    for (spaceId, state) in handoffExtendStates {
      let updated = next.first { $0.spaceId == spaceId }
      switch state {
      case .pending(let previousExpiresAt):
        if let nextExpiresAt = updated?.expiresAt, nextExpiresAt > previousExpiresAt {
          handoffExtendTasks[spaceId]?.cancel()
          handoffExtendTasks[spaceId] = nil
          handoffExtendStates[spaceId] = nil
        } else if updated == nil || (updated?.expiresAt.map { $0 <= nowMs } ?? false) {
          handoffExtendTasks[spaceId]?.cancel()
          handoffExtendTasks[spaceId] = nil
          handoffExtendStates[spaceId] = .failed
        }
      case .failed:
        let prior = previous.first { $0.spaceId == spaceId }
        if let updated, prior == nil || updated.expiresAt != prior?.expiresAt || updated.requestedAt != prior?.requestedAt {
          handoffExtendStates[spaceId] = nil
        }
      case .idle:
        handoffExtendStates[spaceId] = nil
      }
    }
  }

  private func applyObjectiveUse(_ snapshot: ObjectiveUseSnapshot) {
    if computerUse != snapshot.computerUse { computerUse = snapshot.computerUse }
    if !failedStopOperatorIds.isEmpty {
      let activeOperatorIds = Set((snapshot.computerUse.operators ?? []).map(\.id))
      let remainingFailures = failedStopOperatorIds.intersection(activeOperatorIds)
      if remainingFailures != failedStopOperatorIds { failedStopOperatorIds = remainingFailures }
    }
    guard canControl else {
      rawBrowserPreviews = []
      dismissedBrowserPreviews = [:]
      if !browserPreviews.isEmpty { browserPreviews = [] }
      for key in Array(browserFeeds.keys) { updateBrowserPoll(key) }
      return
    }
    rawBrowserPreviews = snapshot.browserPreviews
    let incomingByKey = Dictionary(rawBrowserPreviews.map { ($0.key, $0) }, uniquingKeysWith: { first, _ in first })
    dismissedBrowserPreviews = dismissedBrowserPreviews.filter { key, dismissed in
      incomingByKey[key] == dismissed
    }
    let visible = rawBrowserPreviews.filter { dismissedBrowserPreviews[$0.key] != $0 }
    if browserPreviews != visible { browserPreviews = visible }
    for key in Array(browserFeeds.keys) {
      browserFeeds[key]?.forbidden = false
      updateBrowserPoll(key)
    }
  }

  private func apply(_ next: ScreenShareState) {
    if screenShare != next { screenShare = next }
    for id in feeds.keys {
      feeds[id]?.ended = false
      updatePoll(id)
    }
  }

  // MARK: - Individual Computer-Use Stop

  func isStoppingOperator(_ id: String) -> Bool { stoppingOperatorIds.contains(id) }
  func hasStopFailure(for id: String) -> Bool { failedStopOperatorIds.contains(id) }

  /// One-tap individual operator stop. Full-access only; locks until finished, re-reads `objective-use` on 404,
  /// and surfaces a visible failure message on 403/5xx/network errors rather than silently unlocking.
  func stopComputerOperator(_ operatorId: String) async {
    guard canControl, let transport, !operatorId.isEmpty, !stoppingOperatorIds.contains(operatorId) else { return }
    let expectedGeneration = generation
    failedStopOperatorIds.remove(operatorId)
    stoppingOperatorIds.insert(operatorId)
    defer {
      if expectedGeneration == generation {
        stoppingOperatorIds.remove(operatorId)
      }
    }
    do {
      let result = try await transport.stopComputerOperator(id: operatorId)
      guard expectedGeneration == generation else { return }
      switch result {
      case .stopped:
        break
      case .notFound:
        await refreshObjectiveUseAfterNotFound()
      case .forbidden, .failed:
        failedStopOperatorIds.insert(operatorId)
      }
    } catch is CancellationError {
      return
    } catch {
      guard expectedGeneration == generation else { return }
      failedStopOperatorIds.insert(operatorId)
    }
  }

  // MARK: - Browser Handoff Extend

  func handoffExtendState(for spaceId: String) -> BrowserHandoffExtendState {
    handoffExtendStates[spaceId] ?? .idle
  }

  /// Requests a +2m handoff wait extension. Locks immediately; confirms ONLY when `WS browser:state` advances `expiresAt`.
  func extendBrowserHandoff(spaceId: String) {
    guard canControl,
          !handoffExtendState(for: spaceId).isPending,
          let handoff = handoffs.first(where: { $0.spaceId == spaceId }),
          let previousExpiresAt = handoff.expiresAt else { return }
    handoffExtendTasks[spaceId]?.cancel()
    handoffExtendStates[spaceId] = .pending(previousExpiresAt: previousExpiresAt)
    handoffExtendTasks[spaceId] = Task { [weak self] in
      await self?.runExtendBrowserHandoff(spaceId: spaceId, previousExpiresAt: previousExpiresAt)
    }
  }

  private func runExtendBrowserHandoff(spaceId: String, previousExpiresAt: Int64) async {
    guard let transport, canControl else {
      if handoffExtendStates[spaceId] == .pending(previousExpiresAt: previousExpiresAt) {
        handoffExtendStates[spaceId] = .failed
      }
      handoffExtendTasks[spaceId] = nil
      return
    }
    let expectedGeneration = generation
    defer { handoffExtendTasks[spaceId] = nil }
    do {
      let result = try await transport.extendBrowserHandoff(
        spaceId: spaceId, extendMs: PinnedHTTPClient.browserHandoffExtendMs
      )
      guard expectedGeneration == generation, !Task.isCancelled else { return }
      guard handoffExtendStates[spaceId] == .pending(previousExpiresAt: previousExpiresAt) else { return }
      switch result {
      case .accepted:
        try await sleep(extendConfirmationTimeout)
        guard expectedGeneration == generation, !Task.isCancelled else { return }
        if handoffExtendStates[spaceId] == .pending(previousExpiresAt: previousExpiresAt) {
          handoffExtendStates[spaceId] = .failed
        }
      case .forbidden, .failed:
        handoffExtendStates[spaceId] = .failed
      }
    } catch is CancellationError {
      return
    } catch {
      guard expectedGeneration == generation, !Task.isCancelled else { return }
      if handoffExtendStates[spaceId] == .pending(previousExpiresAt: previousExpiresAt) {
        handoffExtendStates[spaceId] = .failed
      }
    }
  }

  // MARK: - Browser Tab Previews

  func browserPreviews(for commodoreId: String) -> [BrowserPreview] {
    guard canControl else { return [] }
    let spaceId = BrowserHandoff.commodorePrefix + commodoreId
    return browserPreviews.filter { $0.spaceId == spaceId }
  }

  func browserPicture(for key: BrowserPreview.Key) -> BrowserPreviewPicture { browserFeed(key).picture }

  private func browserFeed(_ key: BrowserPreview.Key) -> BrowserFeed {
    if let feed = browserFeeds[key] { return feed }
    let feed = BrowserFeed()
    browserFeeds[key] = feed
    return feed
  }

  /// Keeps one browser tab preview polling sequentially while a card or enlarged viewer is visible in foreground.
  func watchBrowserPreview(_ key: BrowserPreview.Key) async {
    let viewer = UUID()
    _ = browserFeed(key)
    browserFeeds[key]?.viewers.insert(viewer)
    updateBrowserPoll(key)
    defer {
      browserFeeds[key]?.viewers.remove(viewer)
      updateBrowserPoll(key)
    }
    while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
  }

  private func updateBrowserPoll(_ key: BrowserPreview.Key) {
    guard let feed = browserFeeds[key] else { return }
    let present = browserPreviews.contains { $0.key == key }
    let wanted = !feed.viewers.isEmpty && present && canControl && !feed.forbidden
    if wanted {
      guard feed.poll == nil else { return }
      feed.picture.clear()
      browserFeeds[key]?.poll = Task { [weak self] in await self?.pollBrowserPreview(key) }
    } else {
      feed.poll?.cancel()
      browserFeeds[key]?.poll = nil
      feed.picture.clear()
      if !present, feed.viewers.isEmpty { browserFeeds[key] = nil }
    }
  }

  private func pollBrowserPreview(_ key: BrowserPreview.Key) async {
    var failures = 0
    while !Task.isCancelled, let transport, canControl {
      let pause: Duration
      do {
        let result = try await transport.browserPreviewFrame(
          spaceId: key.spaceId, participantId: key.participantId, tabId: key.tabId
        )
        guard !Task.isCancelled else { return }
        switch result {
        case .frame(let jpeg):
          failures = 0
          let image = await UIImage(data: jpeg)?.byPreparingForDisplay()
          guard !Task.isCancelled else { return }
          if let image { browserFeeds[key]?.picture.show(image) }
          pause = Self.browserPreviewPollInterval
        case .none:
          failures = 0
          pause = Self.browserPreviewPollInterval
        case .notCurrent:
          dismissBrowserPreview(key)
          return
        case .forbidden:
          browserFeeds[key]?.forbidden = true
          updateBrowserPoll(key)
          return
        }
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled else { return }
        browserFeeds[key]?.picture.markError()
        let delayMs = min(
          Self.browserPreviewBackoffMaxMs,
          Self.browserPreviewBackoffBaseMs + failures * Self.browserPreviewBackoffStepMs
        )
        failures += 1
        pause = .milliseconds(delayMs)
      }
      do { try await sleep(pause) } catch { return }
    }
  }

  private func dismissBrowserPreview(_ key: BrowserPreview.Key) {
    if let snapshot = rawBrowserPreviews.first(where: { $0.key == key }) {
      dismissedBrowserPreviews[key] = snapshot
    }
    let visible = rawBrowserPreviews.filter { dismissedBrowserPreviews[$0.key] != $0 }
    if browserPreviews != visible { browserPreviews = visible }
    updateBrowserPoll(key)
  }

  // MARK: - Computer Screen Share Pictures

  func picture(for target: String) -> ScreenSharePicture { feed(target).picture }

  private func feed(_ target: String) -> Feed {
    if let feed = feeds[target] { return feed }
    let feed = Feed()
    feeds[target] = feed
    return feed
  }

  /// Keeps the window's picture coming until the calling task is cancelled. A card and its enlarged view
  /// may both watch; they share one request, and the last one to leave cancels it and drops the picture.
  func watch(_ target: String) async {
    let viewer = UUID()
    _ = feed(target)
    feeds[target]?.viewers.insert(viewer)
    updatePoll(target)
    defer {
      feeds[target]?.viewers.remove(viewer)
      updatePoll(target)
    }
    while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
  }

  private func updatePoll(_ id: String) {
    guard let feed = feeds[id] else { return }
    let target = screenShare.targets.first { $0.id == id }
    let wanted = !feed.viewers.isEmpty && screenShare.sending && target?.minimized == false
      && canControl
    if wanted, !feed.ended {
      guard feed.poll == nil else { return }
      feed.picture.clear(at: now())
      feeds[id]?.poll = Task { [weak self] in await self?.poll(id) }
    } else {
      feed.poll?.cancel()
      feeds[id]?.poll = nil
      feed.picture.clear(at: now())
      if target == nil, feed.viewers.isEmpty { feeds[id] = nil }
    }
  }

  private func poll(_ id: String) async {
    var seq = 0
    var failures = 0
    while !Task.isCancelled, let transport {
      var pause: Duration?
      do {
        let result = try await transport.screenShareFrame(target: id, afterSeq: seq)
        guard !Task.isCancelled else { return }
        failures = 0
        switch result {
        case .frame(let jpeg, let next, let ageMs):
          seq = next
          let takenAt = now().addingTimeInterval(-Double(ageMs) / 1000)
          // Decoded off the main actor and only from memory.
          let image = await UIImage(data: jpeg)?.byPreparingForDisplay()
          guard !Task.isCancelled else { return }
          if let image { feeds[id]?.picture.show(image, takenAt: takenAt) }
        case .none:
          // Another device window can take the wait over at once; never answer that in a tight loop.
          pause = .milliseconds(250)
        case .busy:
          pause = .seconds(3)
        case .ended:
          feeds[id]?.ended = true
          updatePoll(id)
          return
        }
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled else { return }
        pause = .seconds(min(5, 1 << min(failures, 3)))
        failures += 1
      }
      if let pause {
        do { try await sleep(pause) } catch { return }
      }
    }
  }
}

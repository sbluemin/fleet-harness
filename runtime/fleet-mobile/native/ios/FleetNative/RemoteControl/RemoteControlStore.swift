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

/// What the person's computer and browser are doing for this login. Read-only: nothing here can act on the host.
@MainActor
@Observable
final class RemoteControlStore {
  private(set) var handoffs: [BrowserHandoff] = []
  private(set) var computerUse = ComputerUse()
  private(set) var screenShare = ScreenShareState()

  @ObservationIgnored private weak var transport: (any RemoteControlTransport)?
  @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
  @ObservationIgnored private let now: () -> Date
  @ObservationIgnored private var detach: (() -> Void)?

  /// A read that started before the stream spoke, or before a gap, must not undo it.
  @ObservationIgnored private var generation = 0
  @ObservationIgnored private var streamed: Set<RemoteControlReadRoute> = []
  @ObservationIgnored private var reads: Task<Void, Never>?

  @MainActor
  private struct Feed {
    let picture = ScreenSharePicture()
    var viewers: Set<UUID> = []
    var poll: Task<Void, Never>?
    /// The host ended this window. The next state decides whether to ask again.
    var ended = false
  }
  @ObservationIgnored private var feeds: [String: Feed] = [:]

  init(transport: any RemoteControlTransport,
       now: @escaping () -> Date = Date.init,
       sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
    self.transport = transport
    self.now = now
    self.sleep = sleep
  }

  deinit {
    reads?.cancel()
    for feed in feeds.values { feed.poll?.cancel() }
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
      apply(next)
    case .attention(.objectiveUseState(let data)):
      guard let next = RemoteControlWire.computerUse(data) else { return }
      streamed.insert(.computerUse)
      apply(next)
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
    streamed = []
    reads?.cancel()
    reads = nil
    apply([BrowserHandoff]())
    apply(ComputerUse())
    apply(ScreenShareState())
  }

  private func load(_ routes: [RemoteControlReadRoute]) {
    generation += 1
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
    case .browser: apply(body.flatMap(RemoteControlWire.handoffs) ?? [])
    case .computerUse: apply(body.flatMap(RemoteControlWire.computerUse) ?? ComputerUse())
    case .screenShare: apply(body.flatMap(RemoteControlWire.screenShare) ?? ScreenShareState())
    }
  }

  private func apply(_ next: [BrowserHandoff]) { if handoffs != next { handoffs = next } }
  private func apply(_ next: ComputerUse) { if computerUse != next { computerUse = next } }

  private func apply(_ next: ScreenShareState) {
    if screenShare != next { screenShare = next }
    for id in feeds.keys {
      feeds[id]?.ended = false
      updatePoll(id)
    }
  }

  // MARK: - Pictures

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
      && transport?.isValid == true && transport?.accessGrade == .full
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

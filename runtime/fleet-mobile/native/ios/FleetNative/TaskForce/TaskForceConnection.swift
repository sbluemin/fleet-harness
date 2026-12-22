import Combine
import Foundation

// These closures capture one login. The home owns the foreground lease, not the room.
@MainActor
struct TaskForceChannel {
  let isReady: @MainActor () -> Bool
  let observe: @MainActor (@escaping @MainActor (TaskForceEvent?) -> Void) -> () -> Void
  let request: @MainActor (TaskForceWire.Route, Data, UUID?) async throws -> (Int, Data)
  let fetchImage: (@MainActor (String, Int, String) async throws -> Data)?
  let markdownImageLoader: MarkdownImageLoader?

  init(
    isReady: @escaping @MainActor () -> Bool,
    observe: @escaping @MainActor (@escaping @MainActor (TaskForceEvent?) -> Void) -> () -> Void,
    request: @escaping @MainActor (TaskForceWire.Route, Data, UUID?) async throws -> (Int, Data),
    fetchImage: (@MainActor (String, Int, String) async throws -> Data)? = nil,
    markdownImageLoader: MarkdownImageLoader? = nil
  ) {
    self.isReady = isReady
    self.observe = observe
    self.request = request
    self.fetchImage = fetchImage
    self.markdownImageLoader = markdownImageLoader
  }
}

@MainActor
final class TaskForceConnection: ObservableObject {
  @Published private(set) var snapshot = TaskForceDirectoryState()
  @Published private(set) var room: TaskForceRoomViewModel?
  private let channel: TaskForceChannel
  private var active = false
  private var stop: (() -> Void)?
  private var load: Task<Void, Never>?
  private var visit: TaskForceVisit?
  private var permitted: Bool { active && channel.isReady() }
  private lazy var directory = TaskForceDirectory(api: api(for: nil)) { [weak self] in self?.permitted == true }

  private let store: TaskForceRoomStore
  private var stopInvalidation: (@Sendable () -> Void)?

  init(channel: TaskForceChannel, store: TaskForceRoomStore? = nil) {
    self.channel = channel
    self.store = store ?? TaskForceRoomStore()
  }

  deinit { load?.cancel(); stop?(); stopInvalidation?() }

  // Validate again on Main immediately before dispatch. A pending callback from an
  // earlier visit to this same room must not be able to use its replacement's session.
  private func api(for visit: TaskForceVisit?) -> TaskForceWire {
    TaskForceWire(
      request: { [weak self] route, body, sendID in
        guard let self else { throw CancellationError() }
        return try await self.dispatch(route, body, sendID, visit: visit)
      },
      imageFetcher: { [weak self] taskforceId, seq, imageId in
        guard let self else { throw CancellationError() }
        return try await self.dispatchImage(taskforceId: taskforceId, seq: seq, imageId: imageId, visit: visit)
      }
    )
  }

  private func dispatchImage(taskforceId: String, seq: Int, imageId: String, visit: TaskForceVisit?) async throws -> Data {
    guard permitted, !Task.isCancelled else { throw CancellationError() }
    if let visit {
      guard directory.isCurrent(visit) else { throw CancellationError() }
    }
    guard let fetchImage = channel.fetchImage else { throw TaskForceFailure.unavailable }
    return try await fetchImage(taskforceId, seq, imageId)
  }

  private func dispatch(_ route: TaskForceWire.Route, _ body: Data, _ sendID: UUID?,
                        visit: TaskForceVisit?) async throws -> (Int, Data) {
    guard permitted, !Task.isCancelled else { throw CancellationError() }
    if let visit {
      guard directory.isCurrent(visit) else { throw CancellationError() }
    } else if route != .list { throw TaskForceFailure.invalid }
    return try await channel.request(route, body, sendID)
  }

  func setActive(_ enabled: Bool) {
    if !enabled {
      active = false
      stop?(); stop = nil
      conceal()
      return
    }
    active = true
    if stop == nil {
      stop = channel.observe { [weak self] event in self?.receive(event) }
    }
    receive(nil)
  }

  private func conceal() {
    load?.cancel(); load = nil
    guard directory.snapshot.phase != .hidden || snapshot.phase != .hidden else { return }
    directory.hide(reconnecting: true)
    publish()
  }

  private func receive(_ event: TaskForceEvent?) {
    guard permitted else { conceal(); return }
    if let event {
      store.receive(event)
      directory.receive(event)
      room?.receive(event)
      publish()
    } else if directory.snapshot.phase == .hidden {
      retry()
    }
  }

  func retry() {
    guard permitted, load == nil, directory.snapshot.phase == .hidden || directory.snapshot.phase == .failed else { return }
    snapshot = TaskForceDirectoryState(phase: .loading)
    let directory = self.directory
    load = Task { [weak self] in
      guard !Task.isCancelled else { return }
      await directory.load()
      guard let self, !Task.isCancelled else { return }
      self.load = nil
      self.publish()
    }
  }

  @discardableResult
  func onOpenTaskForce(_ taskForceId: String, from generation: UUID) -> Bool {
    guard permitted else { conceal(); return false }
    let opened = directory.onOpenTaskForce(taskForceId, from: generation)
    publish()
    return opened
  }

  func close(_ visit: TaskForceVisit) {
    directory.close(visit)
    publish()
  }

  func dismissUnavailable() {
    directory.dismissUnavailable()
    publish()
  }

  private func publish() {
    var next = directory.snapshot
    if next.phase == .ready {
      if snapshot.generation != next.generation { store.reconcile(next.rows) }
      for index in next.rows.indices {
        let row = next.rows[index]
        store.seedReadCursorIfAbsent(row)
        next.rows[index].unreadCount = computeTaskforceUnreadCount(row, cursor: store.cursors[row.id])
      }
    }
    if visit != next.visit {
      room?.refreshVisibility()
      visit = next.visit
      room = next.visit.map { target in
        TaskForceRoomViewModel(roomId: target.id, initialSummary: next.rows.first { $0.id == target.id },
          api: api(for: target), markdownImageLoader: channel.markdownImageLoader,
          store: store, onRead: { [weak self] in self?.publish() },
          isCurrent: { [weak self] in self?.directory.isCurrent(target) == true })
      }
    }
    snapshot = next
  }
}

extension TaskForceConnection {
  convenience init(session: ConsoleSessionHandle, isAuthorized: @escaping @MainActor () -> Bool) {
    let hub = session.conversationEvents
    self.init(channel: TaskForceChannel(
      isReady: { session.isValid && session.accessGrade == .full && hub.isReady && isAuthorized() },
      observe: { receive in
        let detach = hub.watchTaskForces(receive)
        let invalidate = session.onInvalidate { Task { @MainActor in receive(nil) } }
        return { detach(); invalidate() }
      },
      request: { action, body, sendID in
        let route: ConsoleRoute
        switch action {
        case .list: route = .taskForceList
        case .read: route = .taskForceRead
        case .post: route = .taskForcePost
        }
        let result = try await session.post(route, body: body, clientSendId: sendID)
        return (result.status, result.body)
      },
      fetchImage: { taskforceId, seq, imageId in
        let preview = try await session.fetchAttachmentPreview(
          .taskForce(taskforceId: taskforceId, seq: seq, imageId: imageId)
        )
        return preview.data
      },
      markdownImageLoader: session.markdownImageLoader),
      store: TaskForceRoomStore(consoleId: session.activeConsoleId))
    stopInvalidation = session.onInvalidate { [weak store] in
      Task { @MainActor in store?.discardDrafts() }
    }
  }
}

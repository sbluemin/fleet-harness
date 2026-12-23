import Foundation
import SwiftUI

// MARK: - Fetch Contract

enum ObjectiveModesFetchResult: Sendable {
  case ok([String: String?])
  /// Old server without `/api/v1/objectives/modes` (404 / 405 / 501).
  case unsupported
  /// Transient network, non-2xx, or decode error.
  case failed
}

typealias ObjectiveModesFetcher = @Sendable ([String]) async -> ObjectiveModesFetchResult

// MARK: - Per-Session Reference Modes Store

/// Per-console cache for `GET /api/v1/objectives/modes?objectiveId=...` with exact parity to
/// `runtime/fleet-screen/features/objectives/client/reference-modes.ts`:
/// - Tracks only active referenced IDs with a per-entry generation token and tri-state mode (`unset` vs `known(String?)`).
/// - Batches newly requested IDs asynchronously in chunks of at most 100 (`maxBatchSize`).
/// - Applies live WS `objectives:objective` updates and authoritative board snapshots immediately.
/// - On WS `.opened` (reconnect), `refresh()` replaces each tracked entry with a fresh `unset` generation and re-enqueues.
/// - Late HTTP responses apply ONLY when the entry token still matches AND its state is still `.unset`.
/// - On old servers (404/non-2xx/decode/network failure), silently hides glyphs without surfacing errors or tight-loop retrying.
@MainActor
final class ObjectiveReferenceModesStore: ObservableObject {
  static let maxBatchSize = 100
  static let endpointPath = "/api/v1/objectives/modes"

  enum ModeState: Equatable {
    case unset
    case known(String?)
  }

  private final class Entry {
    let token: UInt64
    var state: ModeState
    /// Last resolved mode kept visible across reconnect `refresh()` so glyphs do not flicker to `nil`.
    var displayedMode: String?
    var listeners: [UUID: @MainActor (String?) -> Void]

    init(
      token: UInt64,
      state: ModeState = .unset,
      displayedMode: String? = nil,
      listeners: [UUID: @MainActor (String?) -> Void] = [:]
    ) {
      self.token = token
      self.state = state
      self.displayedMode = displayedMode
      self.listeners = listeners
    }
  }

  private struct ModesWireResponse: Decodable {
    let modes: [String: String?]
  }

  /// Monotonically increases whenever any tracked entry's resolved mode changes.
  @Published private(set) var revision: UInt64 = 0

  private let fetcher: ObjectiveModesFetcher
  private var entries: [String: Entry] = [:]
  private var pending: Set<String> = []
  private var nextTokenCounter: UInt64 = 0
  private var flushTask: Task<Void, Never>?
  private var inFlightTasks: [UUID: Task<Void, Never>] = [:]
  private var routeUnsupported = false

  init(fetcher: @escaping ObjectiveModesFetcher) {
    self.fetcher = fetcher
  }

  convenience init(session: ConsoleSessionHandle) {
    self.init(fetcher: Self.makeFetcher(session: session))
  }

  deinit {
    flushTask?.cancel()
    for task in inFlightTasks.values {
      task.cancel()
    }
  }

  /// Builds `/api/v1/objectives/modes?objectiveId=...` with percent-encoded query parameters.
  /// Returns `nil` when `ids` is empty or exceeds `maxBatchSize`.
  nonisolated static func modesPath(ids: [String]) -> String? {
    let cleaned = ids.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    guard !cleaned.isEmpty, cleaned.count <= maxBatchSize else { return nil }
    var components = URLComponents()
    components.path = endpointPath
    components.queryItems = cleaned.map { URLQueryItem(name: "objectiveId", value: $0) }
    return components.string
  }

  nonisolated static func decodeModesResponse(_ data: Data) -> [String: String?]? {
    try? JSONDecoder().decode(ModesWireResponse.self, from: data).modes
  }

  private static func makeFetcher(session: ConsoleSessionHandle) -> ObjectiveModesFetcher {
    { [weak session] ids in
      guard let session, !ids.isEmpty else { return .failed }
      let (isValid, accessGrade) = await MainActor.run { (session.isValid, session.accessGrade) }
      guard isValid, accessGrade == .full else { return .failed }
      do {
        let response = try await session.readObjectiveModes(ids: ids)
        switch response.status {
        case 200...299:
          guard let modes = decodeModesResponse(response.body) else { return .failed }
          return .ok(modes)
        case 404, 405, 501:
          return .unsupported
        default:
          return .failed
        }
      } catch {
        return .failed
      }
    }
  }

  /// Synchronous read of the last resolved mode (retained across reconnect refresh).
  /// Never mutates state (safe during SwiftUI `body`).
  func knownMode(for id: String) -> String? {
    entries[id]?.displayedMode
  }

  /// Subscribes to live mode updates for `id`. Enqueues a batched `/modes` lookup if not yet tracked.
  /// Removing the last subscriber evicts the entry and cancels any pending lookup for it.
  @discardableResult
  func subscribe(_ id: String, onChange: @escaping @MainActor (String?) -> Void) -> () -> Void {
    let trimmed = id.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return {} }

    let entry: Entry
    if let existing = entries[trimmed] {
      entry = existing
    } else {
      let initialState: ModeState = routeUnsupported ? .known(nil) : .unset
      entry = Entry(token: nextToken(), state: initialState)
      entries[trimmed] = entry
      if !routeUnsupported {
        enqueue(trimmed)
      }
    }

    let listenerId = UUID()
    entry.listeners[listenerId] = onChange

    return { [weak self] in
      guard let self, let current = self.entries[trimmed] else { return }
      current.listeners.removeValue(forKey: listenerId)
      if current.listeners.isEmpty {
        self.entries.removeValue(forKey: trimmed)
        self.pending.remove(trimmed)
      }
    }
  }

  /// Applies an authoritative update (WS `objectives:objective`, board `/state`, `/objective/get`).
  /// Marks the entry `.known(mode)` so any in-flight HTTP `/modes` response cannot overwrite it.
  func update(_ id: String, mode: String?) {
    guard let entry = entries[id] else { return }
    let nextState = ModeState.known(mode)
    let displayChanged = entry.displayedMode != mode
    pending.remove(id)
    entry.state = nextState
    entry.displayedMode = mode
    guard displayChanged else { return }
    revision &+= 1
    let listeners = Array(entry.listeners.values)
    for listener in listeners {
      listener(mode)
    }
  }

  func updateBatch(_ pairs: [(String, String?)]) {
    var changed = false
    for (id, mode) in pairs {
      guard let entry = entries[id] else { continue }
      pending.remove(id)
      let nextState = ModeState.known(mode)
      let displayChanged = entry.displayedMode != mode
      entry.state = nextState
      entry.displayedMode = mode
      guard displayChanged else { continue }
      changed = true
      let listeners = Array(entry.listeners.values)
      for listener in listeners {
        listener(mode)
      }
    }
    if changed {
      revision &+= 1
    }
  }

  /// Called on WS `.opened` (reconnect). Replaces every tracked entry with a fresh `.unset` generation,
  /// clears `routeUnsupported`, and re-enqueues all tracked IDs while retaining `displayedMode` until
  /// the new response or a live update arrives (preventing glyph flicker on reconnect).
  func refresh() {
    routeUnsupported = false
    pending.removeAll()
    flushTask?.cancel()
    flushTask = nil
    let snapshot = entries
    for (id, oldEntry) in snapshot {
      let replacement = Entry(
        token: nextToken(),
        state: .unset,
        displayedMode: oldEntry.displayedMode,
        listeners: oldEntry.listeners
      )
      entries[id] = replacement
      enqueue(id)
    }
  }

  /// Clears all entries and cancels in-flight requests on disconnect / console switch.
  func reset() {
    flushTask?.cancel()
    flushTask = nil
    for task in inFlightTasks.values {
      task.cancel()
    }
    inFlightTasks.removeAll()
    entries.removeAll()
    pending.removeAll()
    routeUnsupported = false
    revision &+= 1
  }

  private func nextToken() -> UInt64 {
    nextTokenCounter &+= 1
    return nextTokenCounter
  }

  private func enqueue(_ id: String) {
    let wasEmpty = pending.isEmpty
    pending.insert(id)
    if wasEmpty && flushTask == nil {
      flushTask = Task { @MainActor [weak self] in
        await Task.yield()
        guard !Task.isCancelled else { return }
        self?.flushPending()
      }
    }
  }

  private func flushPending() {
    flushTask = nil
    guard !pending.isEmpty else { return }
    let ids = pending.sorted()
    pending.removeAll()
    guard !routeUnsupported else {
      for id in ids {
        if let entry = entries[id], entry.state == .unset {
          entry.state = .known(nil)
        }
      }
      return
    }

    var index = 0
    while index < ids.count {
      let end = min(index + Self.maxBatchSize, ids.count)
      let chunk = Array(ids[index..<end])
      index = end

      var capturedTokens: [String: UInt64] = [:]
      capturedTokens.reserveCapacity(chunk.count)
      for id in chunk {
        if let entry = entries[id], entry.state == .unset {
          capturedTokens[id] = entry.token
        }
      }
      let activeIds = chunk.filter { capturedTokens[$0] != nil }
      guard !activeIds.isEmpty else { continue }

      let taskId = UUID()
      inFlightTasks[taskId] = Task { @MainActor [weak self] in
        guard let self else { return }
        await self.load(ids: activeIds, capturedTokens: capturedTokens)
        self.inFlightTasks.removeValue(forKey: taskId)
      }
    }
  }

  private func load(ids: [String], capturedTokens: [String: UInt64]) async {
    let result = await fetcher(ids)
    guard !Task.isCancelled else { return }
    switch result {
    case .ok(let modes):
      var changed = false
      for id in ids {
        guard let expectedToken = capturedTokens[id],
              let current = entries[id],
              current.token == expectedToken,
              current.state == .unset else {
          continue
        }
        let resolvedMode = modes[id] ?? nil
        current.state = .known(resolvedMode)
        if current.displayedMode != resolvedMode {
          current.displayedMode = resolvedMode
          changed = true
          let listeners = Array(current.listeners.values)
          for listener in listeners {
            listener(resolvedMode)
          }
        }
      }
      if changed {
        revision &+= 1
      }

    case .unsupported:
      routeUnsupported = true
      pending.removeAll()
      for id in ids {
        guard let expectedToken = capturedTokens[id],
              let current = entries[id],
              current.token == expectedToken,
              current.state == .unset else {
          continue
        }
        current.state = .known(nil)
      }

    case .failed:
      // Mark matching unset entries known(nil) so we do not tight-loop retry on old/broken servers;
      // reconnect (`refresh()`) resets entries and retries cleanly.
      for id in ids {
        guard let expectedToken = capturedTokens[id],
              let current = entries[id],
              current.token == expectedToken,
              current.state == .unset else {
          continue
        }
        current.state = .known(nil)
      }
    }
  }
}

// MARK: - SwiftUI Environment

extension EnvironmentValues {
  @Entry var objectiveReferenceModes: ObjectiveReferenceModesStore? = nil
}

import SwiftUI
import UIKit

@MainActor
final class ConsoleSessionViewModel: ObservableObject {
  /// Publish a whole generation together. A newly selected title can never accompany the previous list.
  private struct Live {
    let session: ConsoleSessionHandle
    let client: any ConsoleTransportClient
    var endpoint: ConsoleEndpoint
    var commodores: [CommodoreSummary]
    var avatars: [String: MongleLook] = [:]
    var updatedAt = Date()
    var refreshing = false
    var error: String?
  }

  @Published private var live: Live?
  @Published private var snapshot = ConsoleSnapshot()
  @Published private var pendingId: String?
  @Published private(set) var isConnecting = false
  @Published var linkInput = ""
  @Published var connectError: String?
  @Published var isConsoleManagerPresented = false

  var consoles: [ConsoleEntry] { snapshot.records.map { $0.toEntry() } }
  var activeConsoleId: String? { session?.activeConsoleId ?? pendingId }
  var session: ConsoleSessionHandle? { live?.session }
  var sessionKey: String? { session?.sessionKey }
  var accountKey: String? { session?.accountKey }
  var accessGrade: ConsoleAccessGrade? { session?.accessGrade }
  var connectedEndpoint: ConsoleEndpoint? { live?.endpoint }
  var commodores: [CommodoreSummary] { live?.commodores ?? [] }
  var avatarBook: [String: MongleLook] { live?.avatars ?? [:] }
  var lastUpdatedAt: Date? { live?.updatedAt }
  var listError: String? { live?.error }
  var isRefreshing: Bool { live?.refreshing ?? false }
  var isConnected: Bool { live != nil }
  var isMonitoringReadOnly: Bool { accessGrade == .monitoring }
  var canWrite: Bool { session?.isValid == true && accessGrade == .full }
  var canSubmitLink: Bool {
    !isConnecting && !linkInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private let store: any ConsoleCredentialStore
  private let transportFactory: any ConsoleTransportFactory
  private let strings: ConnectionStrings
  private let deviceNameProvider: @MainActor () -> String
  private var loaded = false
  private var restored = false
  private var generation = UUID()
  private var listGeneration = UUID()
  private var attachTask: Task<Void, Never>?
  private var avatarTask: Task<Void, Never>?

  init(store: any ConsoleCredentialStore = KeychainConsoleStore(),
       transportFactory: any ConsoleTransportFactory = PinnedConsoleTransportFactory(),
       strings: ConnectionStrings = .current,
       deviceNameProvider: @escaping @MainActor () -> String = { UIDevice.current.name }) {
    self.store = store
    self.transportFactory = transportFactory
    self.strings = strings
    self.deviceNameProvider = deviceNameProvider
    loadIfNeeded()
  }

  @discardableResult private func loadIfNeeded() -> Bool {
    if loaded { return true }
    do {
      snapshot = try store.load()
      loaded = true
      return true
    } catch {
      connectError = strings.persistenceFailed
      return false
    }
  }

  @discardableResult private func save(_ next: ConsoleSnapshot) -> Bool {
    guard loaded else { return false }
    do {
      if next != snapshot { try store.save(next) }
      snapshot = next
      return true
    } catch {
      connectError = strings.persistenceFailed
      return false
    }
  }

  func restoreOnLaunch() async {
    guard !restored, loadIfNeeded() else { return }
    restored = true
    guard let id = snapshot.lastActiveId, let record = record(id), record.state == .ready else { return }
    await authenticate(record, generation: begin(id))
  }

  func openConsoleManager() { isConsoleManagerPresented = true }

  private func record(_ id: String) -> StoredConsoleRecord? {
    snapshot.records.first { $0.id == id }
  }

  func selectConsole(_ id: String) {
    guard let record = record(id) else { return }
    isConsoleManagerPresented = false
    if session?.activeConsoleId == id, session?.isValid == true { return }
    guard record.state == .ready else {
      connectError = record.state == .closed ? strings.closedHint : strings.unpairedHint
      return
    }
    let attempt = begin(id)
    attachTask = Task { [weak self] in await self?.authenticate(record, generation: attempt) }
  }

  func reopenConsole(_ id: String) async {
    guard let record = record(id) else { return }
    guard record.state != .unpaired else { connectError = strings.unpairedHint; return }
    await authenticate(record, generation: begin(id))
  }

  func renameConsole(_ id: String, to newName: String) {
    let name = ConsoleLabelSanitizer.sanitize(newName)
    var next = snapshot
    guard !name.isEmpty, let index = next.records.firstIndex(where: { $0.id == id }) else { return }
    next.records[index].label = name
    if save(next), activeConsoleId == id { live?.endpoint = next.records[index].endpoint }
  }

  func closeConsole(_ id: String) { retire(id, state: .closed) }
  func forgetConsole(_ id: String) { retire(id, state: nil) }
  func disconnect() {
    if let id = activeConsoleId { closeConsole(id) } else { reset() }
  }

  /// A local close keeps the pairing. Forgetting never claims to remove the device on the server.
  private func retire(_ id: String, state: ConsoleConnectionState?, message: String? = nil) {
    var next = snapshot
    guard let index = next.records.firstIndex(where: { $0.id == id }) else { return }
    if activeConsoleId == id { reset() }
    if next.lastActiveId == id { next.lastActiveId = nil }
    if let state {
      next.records[index].state = state
      if state == .unpaired { next.records[index].pairingSecret = nil }
    } else {
      next.records.remove(at: index)
    }
    if save(next) { connectError = message }
  }

  func pasteLinkFromClipboard() {
    guard let text = UIPasteboard.general.string else { return }
    linkInput = text.trimmingCharacters(in: .whitespacesAndNewlines)
    connectError = nil
  }

  func connect() async { await connect(withRawLink: linkInput) }

  func connect(withRawLink raw: String) async {
    guard !isConnecting else { return }
    linkInput = ""
    guard loadIfNeeded() else { return }
    guard let target = try? AccessLinkParser.parse(raw) else {
      connectError = strings.describe(.invalidLink)
      return
    }
    let previous = snapshot.records.first {
      $0.matchesIdentity(origin: target.origin, port: target.port, fingerprint: target.fingerprint)
    }
    // A new grant is a new account boundary even if the server address didn't change.
    let candidate = StoredConsoleRecord(
      id: previous?.id ?? UUID().uuidString, accountKey: UUID().uuidString,
      origin: target.origin, hostname: target.hostname, port: target.port, fingerprint: target.fingerprint,
      label: previous?.label ?? target.label, pairingSecret: previous?.pairingSecret,
      state: .ready, lastAccessGrade: nil
    )
    await authenticate(candidate, generation: begin(candidate.id), grant: target)
  }

  private func reset() {
    generation = UUID()
    attachTask?.cancel()
    avatarTask?.cancel()
    live?.session.invalidate()
    live?.client.resetSession()
    live = nil
    pendingId = nil
    isConnecting = false
    connectError = nil
    linkInput = ""
  }

  private func begin(_ id: String) -> UUID {
    reset()
    restored = true
    pendingId = id
    isConnecting = true
    return generation
  }

  private func authenticate(_ candidate: StoredConsoleRecord, generation attempt: UUID, grant: AccessTarget? = nil) async {
    guard generation == attempt else { return }
    let client = transportFactory.makeClient(origin: candidate.origin, port: candidate.port)
    defer {
      if generation == attempt { isConnecting = false; pendingId = nil }
      if live?.client !== client { client.resetSession() }
    }
    let id = candidate.id
    do {
      if let secret = candidate.pairingSecret { try client.restorePairing(secret) }
      let device = deviceNameProvider().trimmingCharacters(in: .whitespacesAndNewlines)
      let grade: ConsoleAccessGrade?
      if let grant {
        grade = try await client.join(target: grant, deviceName: device.isEmpty ? "iPhone" : device)
      } else {
        guard candidate.pairingSecret != nil else { throw ConsoleClientError.unauthorized }
        grade = try await client.resume(endpoint: candidate.endpoint, deviceName: device.isEmpty ? "iPhone" : device)
      }
      guard generation == attempt else { return }
      guard let grade, let pairing = client.pairingSecret, !pairing.isEmpty else { throw ConsoleClientError.invalidResponse }
      var next = snapshot
      var paired = candidate
      paired.pairingSecret = pairing
      paired.lastAccessGrade = grade
      paired.state = .ready
      if let index = next.records.firstIndex(where: { $0.id == id }) {
        paired.label = next.records[index].label
        next.records[index] = paired
      } else {
        guard grant != nil else { return }
        next.records.append(paired)
      }
      next.lastActiveId = id
      // Commit the consumed grant before reading the roster. A failed read can then be retried without it.
      guard save(next) else { return }
      let rows = try await fetchList(client, paired.endpoint, grade)
      guard generation == attempt, let current = record(id), current.state == .ready else { return }
      let handle = ConsoleSessionHandle(
        activeConsoleId: id, accountKey: current.accountKey, sessionKey: attempt.uuidString,
        accessGrade: grade, endpoint: current.endpoint, client: client
      ) { [weak self] ended in
        guard let self, self.generation == attempt else { return }
        if ended { self.retire(id, state: .closed, message: self.strings.sessionEndedMessage) }
        else { self.selectConsole(id) }
      }
      live = Live(session: handle, client: client, endpoint: current.endpoint, commodores: rows)
      isConsoleManagerPresented = false
      loadAvatars(client, current.endpoint)
    } catch {
      guard generation == attempt else { return }
      let failure = error as? ConsoleClientError ?? .unreachable
      switch failure {
      case .sessionEnded where record(id) != nil:
        retire(id, state: .closed, message: strings.sessionEndedMessage)
      case .unauthorized where grant == nil:
        retire(id, state: .unpaired, message: strings.unpairedErrorMessage)
      default: connectError = strings.describe(failure)
      }
    }
  }

  private func fetchList(_ client: any ConsoleTransportClient, _ endpoint: ConsoleEndpoint,
                         _ grade: ConsoleAccessGrade) async throws -> [CommodoreSummary] {
    if grade == .monitoring { return try await client.fetchRoster(endpoint: endpoint) }
    return try await client.fetchCommodores(endpoint: endpoint).orderedCommodores
  }

  func refresh() async {
    guard let current = live, !current.refreshing else { return }
    let attempt = generation
    let id = current.session.activeConsoleId
    live?.refreshing = true
    live?.error = nil
    defer { if generation == attempt { live?.refreshing = false } }
    do {
      let rows = try await fetchList(current.client, current.endpoint, current.session.accessGrade)
      guard generation == attempt, !Task.isCancelled else { return }
      live?.commodores = rows
      live?.updatedAt = Date()
      loadAvatars(current.client, current.endpoint)
    } catch {
      guard generation == attempt, !Task.isCancelled else { return }
      let failure = error as? ConsoleClientError ?? .unreachable
      switch failure {
      case .sessionEnded: retire(id, state: .closed, message: strings.sessionEndedMessage)
      case .unauthorized, .monitoringAccessDenied:
        if let record = record(id) { await authenticate(record, generation: begin(id)) }
      case .hostMismatch, .pinMismatch, .certificateUnverified:
        retire(id, state: .closed, message: strings.describe(failure))
      default: live?.error = strings.describe(failure)
      }
    }
  }

  private func loadAvatars(_ client: any ConsoleTransportClient, _ endpoint: ConsoleEndpoint) {
    avatarTask?.cancel()
    listGeneration = UUID()
    let list = listGeneration
    let attempt = generation
    avatarTask = Task { [weak self] in
      guard let book = try? await client.fetchAvatars(endpoint: endpoint), !Task.isCancelled,
            let self, self.generation == attempt, self.listGeneration == list, self.live?.client === client else { return }
      self.live?.avatars = book
    }
  }
}

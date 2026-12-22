import SwiftUI
import UIKit

enum RosterValidationPhase: Equatable {
  case gap, verifying, verified, failed
}

/// Compare only within the same live login. A scene may miss both intermediate phases.
struct RosterValidation: Equatable {
  let epoch: UInt64
  let phase: RosterValidationPhase

  fileprivate func next(_ phase: RosterValidationPhase) -> Self {
    Self(epoch: epoch &+ 1, phase: phase)
  }
}

@MainActor
final class ConsoleSessionViewModel: ObservableObject {
  /// Publish a whole generation together. A newly selected title can never accompany the previous list.
  private struct Live {
    let session: ConsoleSessionHandle
    let client: any ConsoleTransportClient
    let objectiveStore: ObjectiveBrowserStore?
    var endpoint: ConsoleEndpoint
    var commodores: [CommodoreSummary]
    // Live is created only after the login's list succeeds, before any foreground lease.
    var validation = RosterValidation(epoch: 0, phase: .verified)
    var avatars: [String: MongleLook] = [:]
    /// False until this login's first avatar read (or a save) lands; an empty book alone does not say that.
    var avatarsLoaded = false
    var updatedAt = Date()
    var refreshing = false
    var error: String?
    let attentionBridge: ConsoleAttentionHubBridge
  }

  // A single-owner redaction invalidates an in-flight read without closing the
  // public validation barrier for the other owners.
  private struct RosterSync {
    var epoch: UInt64 = 0
    var removed: Set<String> = []
    var task: Task<Void, Never>?
    var pending = false
  }

  @Published private var live: Live?
  @Published private(set) var attentionStore: AttentionStore?
  let settingsEnvironment: SettingsSessionEnvironment
  @Published private var snapshot = ConsoleSnapshot()
  @Published private var pendingId: String?
  @Published private(set) var isConnecting = false
  @Published var linkInput = ""
  @Published var connectError: String?
  @Published var isConsoleManagerPresented = false

  var consoles: [ConsoleEntry] { snapshot.records.map { $0.toEntry() } }
  var activeConsoleId: String? { session?.activeConsoleId ?? pendingId }
  var session: ConsoleSessionHandle? { live?.session }
  var objectiveStore: ObjectiveBrowserStore? {
    guard let current = live, current.session.isValid, current.session.accessGrade == .full else {
      return nil
    }
    return current.objectiveStore
  }
  var sessionKey: String? { session?.sessionKey }
  var accountKey: String? { session?.accountKey }
  var accessGrade: ConsoleAccessGrade? { session?.accessGrade }
  var connectedEndpoint: ConsoleEndpoint? { live?.endpoint }
  var commodores: [CommodoreSummary] { live?.commodores ?? [] }
  var rosterValidation: RosterValidation? { live?.validation }
  var avatarBook: [String: MongleLook] { live?.avatars ?? [:] }
  /// The stored book once it is known, nil before. The look editor waits for it so a fallback look is never
  /// shown (or saved) as if it were the Commodore's real one.
  var loadedAvatarBook: [String: MongleLook]? { live?.avatarsLoaded == true ? live?.avatars : nil }
  var lastUpdatedAt: Date? { live?.updatedAt }
  var listError: String? { live?.error }
  var isRefreshing: Bool { live?.refreshing ?? false }
  var isConnected: Bool { live != nil }
  var isMonitoringReadOnly: Bool { accessGrade == .monitoring }
  var canWrite: Bool { session?.isValid == true && accessGrade == .full }
  var canSubmitLink: Bool {
    !isConnecting && !linkInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  func updateAttentionObjectiveOwner(objectiveId: String, ownerId: String?) {
    live?.attentionBridge.updateObjectiveOwner(objectiveId: objectiveId, ownerId: ownerId)
  }

  func updateAttentionDescription(_ description: String, for ownerId: String) {
    live?.attentionBridge.updateDescription(description, for: ownerId)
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
  private var roster = RosterSync()
  private var isSceneActive = true

  init(store: any ConsoleCredentialStore = KeychainConsoleStore(),
       transportFactory: any ConsoleTransportFactory = PinnedConsoleTransportFactory(),
       strings: ConnectionStrings = .current,
       appearanceStorage: any DeviceAppearanceStorage = UserDefaultsDeviceAppearanceStorage(defaults: .standard),
       deviceNameProvider: @escaping @MainActor () -> String = { UIDevice.current.name }) {
    self.store = store
    self.transportFactory = transportFactory
    self.strings = strings
    self.settingsEnvironment = SettingsSessionEnvironment(appearanceStorage: appearanceStorage)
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
    if save(next) {
      if state == nil { TaskForceRoomStore.forget(id) }
      connectError = message
    }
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
    roster.task?.cancel()
    roster = RosterSync()
    live?.attentionBridge.detach()
    attentionStore = nil
    live?.objectiveStore?.invalidateSession()
    live?.objectiveStore?.teardown()
    live?.session.invalidate()
    live?.client.resetSession()
    live = nil
    settingsEnvironment.syncSession(activeHandle: nil, homeRegistration: .unregistered)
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
        accessGrade: grade, endpoint: current.endpoint, client: client,
        onRosterEvent: { [weak self] event, commodoreId in
          self?.handleRosterEvent(event, commodoreId: commodoreId, generation: attempt)
        }
      ) { [weak self] ended in
        guard let self, self.generation == attempt else { return }
        if ended { self.retire(id, state: .closed, message: self.strings.sessionEndedMessage) }
        else { self.selectConsole(id) }
      }
      let attentionBridge = ConsoleAttentionHubBridge(session: handle, onUnauthorized: { [weak self] _ in
        guard let self, self.generation == attempt else { return }
        if handle.isValid {
          handle.invalidate()
          self.selectConsole(id)
        }
      })
      if grade == .full {
        attentionBridge.attach(to: handle.conversationEvents)
        attentionBridge.syncRosterOwners(rows.map(\.id))
      }
      let objectiveStore: ObjectiveBrowserStore?
      if grade == .full && handle.isValid {
        let boardStore = ObjectiveBrowserStore()
        boardStore.bind(session: handle, commodores: rows)
        objectiveStore = boardStore
      } else {
        objectiveStore = nil
      }
      live = Live(
        session: handle, client: client, objectiveStore: objectiveStore, endpoint: current.endpoint,
        commodores: rows, attentionBridge: attentionBridge
      )
      attentionStore = attentionBridge.store
      syncObjectiveStoreGate()
      settingsEnvironment.syncSession(activeHandle: handle, homeRegistration: .unregistered)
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
    guard var current = live, current.validation.phase != .gap,
          current.session.isValid, !current.refreshing else { return }
    if current.validation.phase == .failed { current.validation = current.validation.next(.verifying) }
    current.refreshing = true
    current.error = nil
    live = current
    await requestRoster().value
  }

  private func handleRosterEvent(_ event: HomeRosterEvent, commodoreId: String?, generation attempt: UUID) {
    guard generation == attempt, var current = live,
          current.session.isValid, current.session.accessGrade == .full else { return }
    switch event {
    case .gap, .ready:
      roster.pending = false
      current.validation = current.validation.next(event == .gap ? .gap : .verifying)
      current.error = nil
      current.commodores = current.commodores.map { $0.clearingLast() }
      current.refreshing = false
      current.objectiveStore?.handlePrivacyCover()
    case .removed:
      guard let id = commodoreId else { return }
      roster.removed.insert(id)
      current.commodores.removeAll { $0.id == id }
      current.refreshing = false
      current.error = nil
      current.objectiveStore?.bind(session: current.session, commodores: current.commodores)
    case .cleared, .forbidden, .notFound:
      current.commodores = current.commodores.map { $0.id == commodoreId ? $0.clearingLast() : $0 }
    case .changed:
      // Appends coalesce without making a busy conversation starve the current read.
      if current.validation.phase != .gap { requestRoster() }
      return
    }
    // Dropping the actual last value redacts search, labels and timestamps too.
    // READY can request a new list, never unmask the old one.
    roster.epoch &+= 1
    live = current
    if current.validation.phase != .gap { requestRoster() }
  }

  @discardableResult
  private func requestRoster() -> Task<Void, Never> {
    if let task = roster.task {
      roster.pending = true
      return task
    }
    let attempt = generation
    let task = Task { @MainActor [weak self] in
      guard let self else { return }
      await self.drainRosterRequests(generation: attempt)
    }
    roster.task = task
    return task
  }

  private func drainRosterRequests(generation attempt: UUID) async {
    defer {
      if generation == attempt {
        roster.task = nil
        if live?.refreshing == true { live?.refreshing = false }
      }
    }
    repeat {
      guard generation == attempt, var source = live, source.session.isValid,
            source.validation.phase != .gap else { return }
      // A coalesced change can also retry a failed foreground validation.
      if source.validation.phase == .failed {
        source.validation = source.validation.next(.verifying)
        source.error = nil
        live = source
      }
      roster.pending = false
      let epoch = roster.epoch
      let result: Result<[CommodoreSummary], Error>
      do {
        result = .success(try await fetchList(source.client, source.endpoint, source.session.accessGrade))
      } catch {
        result = .failure(error)
      }
      guard generation == attempt, !Task.isCancelled, var current = live,
            current.session === source.session, current.session.isValid else { return }
      // A late 401 is as stale as a late success across a newer gap/clear.
      guard roster.epoch == epoch, current.validation.phase != .gap else { continue }
      switch result {
      case .success(let rows):
        current.commodores = rows.filter { !roster.removed.contains($0.id) }
        let validation = current.validation
        current.validation = validation.phase == .verified
          ? validation.next(.verified) : RosterValidation(epoch: validation.epoch, phase: .verified)
        current.updatedAt = Date()
        current.error = nil
        live = current
        current.attentionBridge.syncRosterOwners(current.commodores.map(\.id))
        current.objectiveStore?.bind(session: current.session, commodores: current.commodores)
        syncObjectiveStoreGate()
        loadAvatars(current.client, current.endpoint)
      case .failure(let error):
        let id = current.session.activeConsoleId
        let failure = error as? ConsoleClientError ?? .unreachable
        switch failure {
        case .sessionEnded: retire(id, state: .closed, message: strings.sessionEndedMessage)
        case .unauthorized, .monitoringAccessDenied:
          if let record = record(id) {
            roster.task = nil // begin() must not cancel the task that will reauthenticate.
            await authenticate(record, generation: begin(id))
          }
        case .hostMismatch, .pinMismatch, .certificateUnverified:
          retire(id, state: .closed, message: strings.describe(failure))
        default:
          // Ordinary row updates keep unaffected previews available on failure.
          if current.validation.phase == .verifying {
            current.validation = RosterValidation(epoch: current.validation.epoch, phase: .failed)
          }
          current.error = strings.describe(failure)
          live = current
          syncObjectiveStoreGate()
        }
      }
    } while generation == attempt && roster.pending
  }

  func handleScenePhaseChange(isActive: Bool) {
    isSceneActive = isActive
    syncObjectiveStoreGate()
  }

  private func syncObjectiveStoreGate() {
    guard let current = live, let boardStore = current.objectiveStore else { return }
    guard current.session.isValid && current.session.accessGrade == .full else {
      boardStore.invalidateSession()
      return
    }
    if isSceneActive && current.validation.phase == .verified {
      boardStore.handleResume()
    } else {
      boardStore.handlePrivacyCover()
    }
  }

  /// A saved look shows at once in every avatar of this login. A read still in flight from before the
  /// save is dropped so it cannot paint the old look back.
  func applyAvatarBook(_ book: [String: MongleLook], from session: ConsoleSessionHandle) {
    guard let current = live, current.session === session, session.isValid else { return }
    avatarTask?.cancel()
    listGeneration = UUID()
    live?.avatars = book
    live?.avatarsLoaded = true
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
      self.live?.avatarsLoaded = true
    }
  }
}

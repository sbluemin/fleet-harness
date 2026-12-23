import SwiftUI

// MARK: - Board activity

extension ObjectiveItem {
  private static let activeUnreadActions: Set<String> = [
    "criteria-approved", "criteria-rejected", "hand-off", "complete", "reopen", "followup-selected",
    "followup-discarded", "extend", "steer", "plan", "commence", "decision"
  ]

  // The board has no transcript clear time. Seed from server activity, never the phone clock.
  var latestActivityAt: Double {
    let latest = consultations.reduce(0.0) { max($0, $1.at, $1.reply?.at ?? 0) }
    return actions.reduce(latest) { at, action in
      guard case .commodore = action.by, Self.activeUnreadActions.contains(action.kind) else { return at }
      return max(at, action.at)
    }
  }
}

/// Read-modify-write on the main actor so windows sharing a console cannot move a cursor back.
@MainActor
struct CommodoreSessionReads {
  private let defaults: UserDefaults
  private let key: String

  init(consoleId: String, defaults: UserDefaults = .standard) {
    self.defaults = defaults
    key = "commodore.sessions.read.v1.\(consoleId)"
  }

  func unreadIDs(_ items: [ObjectiveItem], viewing: String? = nil) -> Set<String> {
    var marks = defaults.dictionary(forKey: key) as? [String: Double] ?? [:]
    var changed = false
    var unread = Set<String>()
    for item in items where item.isActiveListed {
      let latest = item.latestActivityAt
      guard let previous = marks[item.id] else {
        marks[item.id] = latest
        changed = true
        continue
      }
      guard latest > previous else { continue }
      if item.id == viewing {
        marks[item.id] = latest
        changed = true
      } else if !item.isDone {
        unread.insert(item.id)
      }
    }
    if changed { defaults.set(marks, forKey: key) }
    return unread
  }
}

// MARK: - Snapshot

enum CommodoreSessionFilter: CaseIterable {
  case all, active, waiting

  func label(_ ko: Bool) -> String {
    switch self {
    case .all: ko ? "전체" : "All"
    case .active: ko ? "진행 중" : "In progress"
    case .waiting: ko ? "확인 대기" : "Waiting"
    }
  }
}

struct CommodoreSessionOptions {
  var query = "" {
    didSet { if query != oldValue { searchOverrides.removeAll() } }
  }
  var filter = CommodoreSessionFilter.all
  var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
  var filtering: Bool { !term.isEmpty || filter != .all }
  private var expanded: Set<ObjectiveFlowColumn> = [.fresh]
  private var searchOverrides: [ObjectiveFlowColumn: Bool] = [:]

  func isOpen(_ column: ObjectiveFlowColumn) -> Bool {
    term.isEmpty ? expanded.contains(column) : searchOverrides[column] ?? true
  }

  mutating func toggle(_ column: ObjectiveFlowColumn) {
    if !term.isEmpty {
      searchOverrides[column] = !isOpen(column)
    } else if expanded.contains(column) {
      expanded.remove(column)
    } else {
      expanded.insert(column)
    }
  }
}

struct CommodoreSessionsSnapshot {
  let objectives: [ObjectiveItem]
  let attention: [AttentionRow]
  let waiting: Set<String>
  private let attentionCount: Int

  init(commodoreId: String, objectives: [ObjectiveItem], attention: [AttentionRow],
       projection: AttentionProjection? = nil) {
    let listed = objectives.filter { $0.commodoreId == commodoreId && $0.isActiveListed }
    let ids = Set(listed.map(\.id))
    let owned = attention.filter { $0.ownerId == nil || $0.ownerId == commodoreId }
    var pending = Set<String>()
    self.attention = owned.filter { row in
      let objectiveId: String?
      switch row.destination {
      case .commander(_, let id), .information(_, let id): objectiveId = id
      case .entry("objectives", let id, _): objectiveId = id
      default:
        let request = projection?.decision(for: row)?.request
        if case .computer(let id, _, _, _) = request?.payload {
          objectiveId = id
        } else {
          objectiveId = request?.questionObjectiveId
        }
      }
      guard let objectiveId, ids.contains(objectiveId) else { return true }
      pending.insert(objectiveId)
      return false
    }
    self.objectives = listed
    self.waiting = pending.union(listed.filter { $0.flowColumn == .review }.map(\.id))
    self.attentionCount = owned.count
  }

  /// 6272638ac `isLive`: not finished, not removed.
  var liveObjectives: [ObjectiveItem] { objectives.filter { !$0.isDone } }

  /// 6272638ac `isRunningObjective`: commenced, not finished, not waiting for the person's review or hand-off.
  var runningCount: Int {
    liveObjectives.filter { $0.commander.started && !$0.awaitingReview && !$0.awaitingHandoff }.count
  }

  /// Profile row value: needs-you count first, then running objectives, then the number of live objectives.
  func summary(isKorean: Bool) -> String? {
    if attentionCount > 0 { return isKorean ? "확인 필요 \(attentionCount)" : "Needs you \(attentionCount)" }
    if runningCount > 0 { return isKorean ? "진행 중 \(runningCount)" : "In progress \(runningCount)" }
    let live = liveObjectives.count
    if live > 0 { return isKorean ? "\(live)개" : "\(live)" }
    return nil
  }

  func results(_ options: CommodoreSessionOptions) -> Results {
    let term = options.term
    let others = attention.filter {
      options.filter != .active && (term.isEmpty || $0.title.localizedCaseInsensitiveContains(term)
        || $0.detail.localizedCaseInsensitiveContains(term))
    }
    var result = Results(attention: others)
    for item in objectives where term.isEmpty || item.title.localizedCaseInsensitiveContains(term) {
      let waits = waiting.contains(item.id)
      if options.filter == .waiting && !waits { continue }
      if item.isDone {
        if options.filter == .all { result.completed.append(item) }
      } else if item.flowColumn == .fresh && !waits {
        if options.filter == .all { result.fresh.append(item) }
      } else {
        result.active.append(item)
      }
    }
    result.active.sort(by: precedes)
    result.fresh.sort(by: precedes)
    result.completed.sort(by: ObjectiveItem.flowSortOrder)
    return result
  }

  struct Results {
    let attention: [AttentionRow]
    var active = [ObjectiveItem]()
    var fresh = [ObjectiveItem]()
    var completed = [ObjectiveItem]()
    var isEmpty: Bool { attention.isEmpty && active.isEmpty && fresh.isEmpty && completed.isEmpty }
  }

  /// Status label for a session row: completed, review wait, reply wait (attention or unsettled hold),
  /// not started, running, or idle.
  static func statusLabel(for item: ObjectiveItem, waiting: Bool, isKorean: Bool) -> String {
    if item.isDone { return isKorean ? "완료" : "Completed" }
    if item.awaitingReview { return isKorean ? "검토 대기" : "Awaiting review" }
    if waiting || item.hasLivePersonHold { return isKorean ? "응답 대기" : "Awaiting reply" }
    if item.flowColumn == .fresh { return isKorean ? "시작 전" : "Not started" }
    let running = item.stoppedAt == nil && (item.planning || (item.commenced && !item.awaitingHandoff))
    return running ? (isKorean ? "진행 중" : "In progress") : (isKorean ? "대기" : "Idle")
  }

  private func precedes(_ a: ObjectiveItem, _ b: ObjectiveItem) -> Bool {
    if waiting.contains(a.id) != waiting.contains(b.id) { return waiting.contains(a.id) }
    let left = a.missions.isEmpty ? -1 : a.missionProgressFraction
    let right = b.missions.isEmpty ? -1 : b.missionProgressFraction
    if left != right { return left > right }
    let aTime = max(a.effectiveUpdatedAt, a.latestActivityAt)
    let bTime = max(b.effectiveUpdatedAt, b.latestActivityAt)
    return aTime == bTime ? a.id < b.id : aTime > bTime
  }
}

// MARK: - Loading

enum CommodoreSessionsError: Error, Equatable {
  case readOnly
  case signedOut
  case failed
}

@MainActor
enum CommodoreSessionsLoader {
  /// This commodore's board only. Questions, approvals and waiting sessions come from Home's attention projection.
  static func objectives(session: ConsoleSessionHandle, commodoreId: String, isKorean: Bool) async throws -> [ObjectiveItem] {
    guard session.isValid else { throw CommodoreSessionsError.signedOut }
    guard session.accessGrade == .full else { throw CommodoreSessionsError.readOnly }
    let fetch = ObjectiveStateTransport.makeFetcher(session: session)
    do {
      let board = try await fetch(commodoreId, isKorean ? "ko" : "en")
      guard session.isValid else { throw CommodoreSessionsError.signedOut }
      return board.objectives.filter { $0.commodoreId == commodoreId }
    } catch is CancellationError {
      guard session.isValid else { throw CommodoreSessionsError.signedOut }
      throw CancellationError()
    } catch let error as CommodoreSessionsError {
      throw error
    } catch ObjectiveLoadError.forbidden {
      throw CommodoreSessionsError.readOnly
    } catch ObjectiveLoadError.unauthorized {
      throw CommodoreSessionsError.signedOut
    } catch {
      throw CommodoreSessionsError.failed
    }
  }
}

/// Value of the detail screen's sessions row. `nil` keeps the row to its chevron (still loading, failed, or empty).
/// `attention` is Home's `AttentionProjection.rows(for: commodore.commodoreId)`.
@MainActor
func commodoreSessionsValue(session: ConsoleSessionHandle, commodore: CommodoreSummary, isKorean: Bool, attention: [AttentionRow]) async -> String? {
  let id = commodore.commodoreId
  guard session.isValid, session.accessGrade == .full else { return nil }
  // Needs-you comes first and needs no board read.
  let owned = CommodoreSessionsSnapshot(commodoreId: id, objectives: [], attention: attention)
  if !owned.attention.isEmpty { return owned.summary(isKorean: isKorean) }
  guard let objectives = try? await CommodoreSessionsLoader.objectives(session: session, commodoreId: id, isKorean: isKorean) else { return nil }
  return CommodoreSessionsSnapshot(commodoreId: id, objectives: objectives, attention: attention).summary(isKorean: isKorean)
}

@MainActor
final class CommodoreSessionsStore: ObservableObject {
  enum Phase: Equatable {
    case loading
    case loaded([ObjectiveItem])
    case failed(CommodoreSessionsError)
  }

  @Published private(set) var phase: Phase = .loading
  @Published private(set) var unread = Set<String>()
  private let reads: CommodoreSessionReads

  func viewed(_ item: ObjectiveItem) {
    guard session.isValid, session.accessGrade == .full, item.commodoreId == commodoreId else { return }
    _ = reads.unreadIDs([item], viewing: item.id)
    unread.remove(item.id)
  }

  /// Turns raw model IDs into the names the Console shows. Without it a name is still derived from the ID.
  @Published private(set) var roster: [ObjectiveLaunchModelGroup] = []

  private let session: ConsoleSessionHandle
  private let commodoreId: String
  private let isKorean: Bool
  private var generation = 0
  private var unsubscribe: (() -> Void)?
  private var stopInvalidation: (@Sendable () -> Void)?
  private var coalesce: Task<Void, Never>?

  init(session: ConsoleSessionHandle, commodoreId: String, isKorean: Bool) {
    self.session = session
    reads = CommodoreSessionReads(consoleId: session.activeConsoleId)
    self.commodoreId = commodoreId
    self.isKorean = isKorean
  }

  func load() async {
    generation &+= 1
    let attempt = generation
    if case .failed = phase { phase = .loading }
    do {
      let objectives = try await CommodoreSessionsLoader.objectives(session: session, commodoreId: commodoreId, isKorean: isKorean)
      guard attempt == generation else { return }
      unread = reads.unreadIDs(objectives)
      phase = .loaded(objectives)
    } catch is CancellationError {
      return
    } catch let error as CommodoreSessionsError {
      guard attempt == generation else { return }
      // A transient failure keeps what is on screen; losing access drops it.
      if case .loaded = phase, error == .failed { return }
      phase = .failed(error)
    } catch {
      guard attempt == generation else { return }
      if case .loaded = phase { return }
      phase = .failed(.failed)
    }
  }

  func loadRoster() async {
    guard roster.isEmpty, session.isValid, session.accessGrade == .full,
          let response = try? await session.readModelRoster(target: "launch"), response.status == 200,
          let parsed = try? ObjectiveLaunchRosterParser.parse(from: response.body) else { return }
    roster = parsed
  }

  /// Board changes for this commodore reload the list once, coalesced. Attention rows follow Home's projection.
  func start() {
    guard unsubscribe == nil, session.isValid, session.accessGrade == .full else { return }
    stopInvalidation = session.onInvalidate { [weak self] in
      Task { @MainActor in self?.wipe() }
    }
    unsubscribe = session.conversationEvents.subscribe(commodoreId) { [weak self] event in
      switch event {
      case .objective, .opened: self?.scheduleReload()
      default: break
      }
    }
  }

  func stop() {
    unsubscribe?()
    unsubscribe = nil
    stopInvalidation?()
    stopInvalidation = nil
    coalesce?.cancel()
    coalesce = nil
  }

  private func wipe() {
    generation &+= 1
    coalesce?.cancel()
    phase = .failed(.signedOut)
  }

  private func scheduleReload() {
    coalesce?.cancel()
    coalesce = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 250_000_000)
      guard !Task.isCancelled else { return }
      await self?.load()
    }
  }
}

// MARK: - View

/// The detail screen's sessions section. The host owns the title and the back button.
struct CommodoreSessionsView: View {
  let session: ConsoleSessionHandle
  let commodore: CommodoreSummary
  let isKorean: Bool
  let onRequest: (OwnerConversationRequest) -> Void
  /// 6272638ac theater chips and the board / archived-finished links below the commander list.
  let onTheaters: () -> Void
  let onBoard: () -> Void
  let onArchive: () -> Void

  @StateObject private var store: CommodoreSessionsStore
  @Environment(\.commodoreAttentionProjection) private var attentionProjection
  @Environment(\.openCommodoreAttention) private var openCommodoreAttention
  @Environment(\.commodoreSessionBoard) private var board
  @Environment(\.commodoreDetailAvatarBook) private var avatarBook
  @State private var chat: CommanderChatEntry?
  @State private var detail: ObjectiveTargetKey?
  @State private var chatDetail = false
  @State private var options = CommodoreSessionOptions()

  init(
    session: ConsoleSessionHandle,
    commodore: CommodoreSummary,
    isKorean: Bool,
    onRequest: @escaping (OwnerConversationRequest) -> Void,
    onTheaters: @escaping () -> Void,
    onBoard: @escaping () -> Void,
    onArchive: @escaping () -> Void
  ) {
    self.session = session
    self.commodore = commodore
    self.isKorean = isKorean
    self.onRequest = onRequest
    self.onTheaters = onTheaters
    self.onBoard = onBoard
    self.onArchive = onArchive
    _store = StateObject(wrappedValue: CommodoreSessionsStore(session: session, commodoreId: commodore.commodoreId, isKorean: isKorean))
  }

  private var strings: ObjectiveStrings { ObjectiveStrings(isKorean: isKorean) }

  /// Access lost or narrowed: show nothing from Home's projection either.
  private var attention: [AttentionRow] {
    guard session.isValid, session.accessGrade == .full else { return [] }
    return attentionProjection?.rows(for: commodore.commodoreId) ?? []
  }

  var body: some View {
    content
      .background(FleetPalette.canvas.ignoresSafeArea())
      .task { await store.load() }
      .task { await store.loadRoster() }
      .onAppear { store.start() }
      .onDisappear { store.stop() }
      .navigationDestination(item: $detail) { target in
        objectiveDetail(target) { detail = nil }
      }
      .navigationDestination(item: $chat) { entry in
        CommanderConversationView(entry: entry, avatarBook: avatarBook ?? [:], isKorean: isKorean,
                                  onOpenObjective: { chatDetail = true })
          .modifier(SessionReadObserver(board: board, target: entry.objective.targetKey, session: entry.session))
          .navigationDestination(isPresented: $chatDetail) {
            objectiveDetail(entry.objective.targetKey) { chatDetail = false }
          }
      }
      .accessibilityIdentifier("commodoreSessionsView")
  }

  @ViewBuilder
  private func objectiveDetail(_ target: ObjectiveTargetKey, back: @escaping () -> Void) -> some View {
    if let board, session.isValid, session.accessGrade == .full, board.scope?.sessionKey == session.sessionKey {
      ObjectiveDetailView(store: board, target: target, avatarBook: avatarBook ?? [:], strings: strings,
                          showBackButton: false, onBack: back)
    } else {
      Text(failureText(.signedOut))
    }
  }

  @ViewBuilder
  private var content: some View {
    switch store.phase {
    case .loading:
      ProgressView(isKorean ? "지휘관 세션을 불러오는 중…" : "Loading commander sessions…")
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    case .failed(let error):
      CommodoreSectionMessage(
        icon: error == .failed ? "exclamationmark.triangle" : "lock",
        text: failureText(error),
        retryLabel: error == .failed ? (isKorean ? "다시 시도" : "Try again") : nil,
        retry: { Task { await store.load() } }
      )
    case .loaded(let objectives):
      let snapshot = CommodoreSessionsSnapshot(commodoreId: commodore.commodoreId, objectives: objectives,
                                                attention: attention, projection: attentionProjection)
      VStack(spacing: 0) {
        searchBar
        list(snapshot)
      }
    }
  }

  private var searchBar: some View {
    HStack(spacing: 8) {
      HStack(spacing: 6) {
        Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
        TextField(isKorean ? "목표 검색" : "Search objectives", text: $options.query)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .submitLabel(.search)
          .accessibilityIdentifier("commodoreSessionsSearch")
        if !options.query.isEmpty {
          Button { options.query = "" } label: {
            Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary).frame(width: 32, height: 44)
          }
          .accessibilityLabel(isKorean ? "검색 지우기" : "Clear search")
        }
      }
      .padding(.horizontal, 10)
      .frame(height: 44)
      .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
      Menu {
        Picker(isKorean ? "목표 필터" : "Filter objectives", selection: $options.filter) {
          ForEach(CommodoreSessionFilter.allCases, id: \.self) { filter in
            Text(filter.label(isKorean)).tag(filter)
          }
        }
      } label: {
        HStack(spacing: 5) {
          Image(systemName: "line.3.horizontal.decrease.circle")
          if options.filter != .all {
            Text(options.filter.label(isKorean)).lineLimit(1).minimumScaleFactor(0.75)
            Circle().frame(width: 6, height: 6)
          }
        }
        .padding(.horizontal, 8)
        .frame(minWidth: 44, maxWidth: options.filter == .all ? 44 : 150, minHeight: 44, maxHeight: 44)
        .background(Color.accentColor.opacity(options.filter == .all ? 0 : 0.13), in: Capsule())
      }
      .accessibilityLabel(isKorean ? "목표 필터" : "Filter objectives")
      .accessibilityValue(options.filter.label(isKorean))
      .accessibilityIdentifier("commodoreSessionsFilter")
    }
    .fleetFont(.subheadline)
    .padding(.horizontal, 16)
    .padding(.top, 8)
  }

  private func failureText(_ error: CommodoreSessionsError) -> String {
    switch error {
    case .readOnly:
      return isKorean ? "이 연결 권한으로는 지휘관 세션을 볼 수 없어요." : "This connection can't view commander sessions."
    case .signedOut:
      return isKorean ? "연결이 끝나 지휘관 세션을 볼 수 없어요. 다시 연결해 주세요." : "The connection ended. Reconnect to view commander sessions."
    case .failed:
      return isKorean ? "지휘관 세션을 불러오지 못했어요." : "Couldn't load commander sessions."
    }
  }

  /// Close the detail first, then let Home route the row to its native destination (objective,
  /// objective information, the question card, or the approvals panel).
  private func open(_ row: AttentionRow) {
    onRequest(OwnerConversationRequest())
    openCommodoreAttention(row)
  }

  private func list(_ snapshot: CommodoreSessionsSnapshot) -> some View {
    let results = snapshot.results(options)
    let name = commodore.displayName
    return List {
      if !options.filtering {
        Section {
          entrance(icon: "rectangle.split.3x1",
                   title: isKorean ? "플로우에서 \(name) 목표 보기" : "View \(name)'s objectives in Flow",
                   action: onBoard, id: "commodoreSessionsBoard")
        }
      }
      if !results.attention.isEmpty {
        Section {
          ForEach(results.attention) { row in
            Button { open(row) } label: { attentionRow(row) }
              .accessibilityIdentifier("commodoreSessionsAttention.\(row.id)")
          }
        } header: {
          Text((isKorean ? "확인 필요" : "Needs you") + " · \(results.attention.count)")
        }
      }
      if !results.active.isEmpty {
        Section { rows(results.active, waiting: snapshot.waiting) }
      }
      collapsible(.fresh, items: results.fresh, title: isKorean ? "시작 전" : "Not started")
      collapsible(.done, items: results.completed, title: isKorean ? "완료 됨" : "Completed")
      if results.isEmpty {
        VStack(spacing: 10) {
          if options.filtering {
            Text(isKorean ? "조건에 맞는 목표가 없어요." : "No objectives match.")
            if options.filter != .all {
              Button(isKorean ? "필터 해제" : "Clear filter") { options.filter = .all }
                .buttonStyle(.bordered)
            }
          } else {
            Text(isKorean ? "등록된 목표가 없어요." : "No objectives yet.")
          }
        }
        .fleetFont(.subheadline)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 24)
        .listRowBackground(Color.clear)
      }
      if !options.filtering { entranceSections }
    }
    .textCase(nil)
    .listStyle(.insetGrouped)
    .buttonStyle(.plain)
    .scrollDismissesKeyboard(.interactively)
    .refreshable { await store.load() }
  }

  @ViewBuilder
  private func collapsible(_ column: ObjectiveFlowColumn, items: [ObjectiveItem], title: String) -> some View {
    if !items.isEmpty {
      let expanded = options.isOpen(column)
      Section {
        if expanded { rows(items, waiting: []) }
      } header: {
        Button { options.toggle(column) } label: {
          HStack {
            Text("\(title) · \(items.count)")
            Spacer()
            Image(systemName: expanded ? "chevron.down" : "chevron.right")
          }
          .frame(minHeight: 44)
          .contentShape(Rectangle())
        }
        .accessibilityValue(expanded ? (isKorean ? "펼침" : "Expanded") : (isKorean ? "접힘" : "Collapsed"))
      }
    }
  }

  private func rows(_ items: [ObjectiveItem], waiting: Set<String>) -> some View {
    ForEach(items) { item in
      Button {
        guard session.isValid, session.accessGrade == .full, item.commodoreId == commodore.commodoreId else { return }
        store.viewed(item)
        if item.hasSession == true {
          chat = CommanderChatEntry(session: session, objective: item)
        } else {
          detail = item.targetKey
        }
      } label: { objectiveRow(item, waiting: waiting.contains(item.id)) }
        .accessibilityIdentifier("commodoreSessionsObjective.\(item.id)")
    }
  }

  @ViewBuilder
  private var entranceSections: some View {
    Section {
      if commodore.theaters.isEmpty {
        Text(isKorean ? "추가한 작전 구역이 없어요. 목표는 사령관 폴더 안에서만 작업해요." : "No Theaters added. Objectives work only inside the commodore folder.")
          .fleetFont(.subheadline)
          .foregroundStyle(.secondary)
      } else {
        ForEach(commodore.theaters) { theater in
          HStack(spacing: 10) {
            Image(systemName: "folder")
              .foregroundStyle(theater.status == "missing" ? Color.secondary : FleetPalette.apex)
              .accessibilityHidden(true)
            Text(theater.label).fleetFont(.body).lineLimit(1)
            if theater.status == "missing" {
              Text(isKorean ? "찾을 수 없음" : "Missing").fleetFont(.caption1).foregroundStyle(FleetPalette.warn)
            }
            Spacer(minLength: 0)
          }
          .accessibilityElement(children: .combine)
        }
      }
      entrance(
        icon: "folder.badge.gearshape",
        title: isKorean ? "작전 구역 관리" : "Manage theaters",
        action: onTheaters,
        id: "commodoreSessionsTheaters"
      )
    } header: {
      Text((isKorean ? "작전 구역" : "Theaters") + (commodore.theaters.isEmpty ? "" : " · \(commodore.theaters.count)"))
    }
    Section {
      entrance(
        icon: "archivebox",
        title: isKorean ? "보관한 완료 목표" : "Archived completed objectives",
        action: onArchive,
        id: "commodoreSessionsArchive"
      )
    }
  }

  private func entrance(icon: String, title: String, action: @escaping () -> Void, id: String) -> some View {
    Button(action: action) {
      HStack(spacing: 12) {
        Image(systemName: icon)
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(Color.secondary)
          .frame(width: 30, height: 30)
          .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          .accessibilityHidden(true)
        Text(title).fleetFont(.body).foregroundStyle(.primary)
        Spacer(minLength: 8)
        chevron
      }
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier(id)
  }

  private func attentionRow(_ row: AttentionRow) -> some View {
    let tint = row.isReview ? FleetPalette.apex : FleetPalette.warn
    return HStack(spacing: 12) {
      Image(systemName: row.destination.symbolName)
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(tint)
        .frame(width: 30, height: 30)
        .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        if let kind = row.kind {
          Text(kind).fleetFont(.caption1, weight: .semibold).foregroundStyle(tint)
        }
        SwarmTitleView(
          row.title,
          mode: row.objectiveExecutionMode,
          referenceId: row.objectiveId,
          textStyle: .body
        )
          .fleetFont(.body).foregroundStyle(FleetPalette.text).lineLimit(2)
        Text(row.detail).fleetFont(.subheadline).foregroundStyle(FleetPalette.secondary).lineLimit(2)
      }
      Spacer(minLength: 8)
      chevron
    }
    .frame(minHeight: 44)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isButton)
  }

  private func status(_ item: ObjectiveItem, waiting: Bool) -> String {
    CommodoreSessionsSnapshot.statusLabel(for: item, waiting: waiting, isKorean: isKorean)
  }

  private func objectiveRow(_ item: ObjectiveItem, waiting: Bool) -> some View {
    let unread = store.unread.contains(item.id)
    let column: ObjectiveFlowColumn = waiting ? .review : item.flowColumn
    return HStack(spacing: 12) {
      Image(systemName: glyph(for: column))
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(column.tint)
        .frame(width: 30, height: 30)
        .background(column.tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        SwarmTitleView(item.title, mode: item.executionMode, textStyle: .body)
          .fleetFont(.body, weight: unread ? .bold : .regular).foregroundStyle(.primary).lineLimit(2)
        HStack(spacing: 6) {
          Text(status(item, waiting: waiting))
            .fontWeight(waiting ? .semibold : .regular)
            .foregroundStyle(waiting ? column.tint : Color.secondary)
            .layoutPriority(1)
          if let progress = item.missionProgressText { Text("· \(progress)") }
          if let model = item.commander.model, !model.isEmpty {
            Text("· " + ObjectiveLaunchRosterParser.displayLabel(
              model: model, effort: item.commander.effort, roster: store.roster,
              defaultModelLabel: strings.modelDefaultLabel, autoEffortLabel: strings.modelEffortAutoLabel))
              .lineLimit(1).truncationMode(.tail)
          }
        }
        .fleetFont(.subheadline)
        .foregroundStyle(.secondary)
      }
      Spacer(minLength: 8)
      if unread {
        Circle().fill(Color.accentColor).frame(width: 8, height: 8)
          .accessibilityLabel(isKorean ? "새 소식" : "New update")
      }
      chevron
    }
    .frame(minHeight: 44)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isButton)
  }

  private var chevron: some View {
    Image(systemName: "chevron.right")
      .font(.system(size: 13, weight: .semibold))
      .foregroundStyle(.tertiary)
      .accessibilityHidden(true)
  }

  private func glyph(for column: ObjectiveFlowColumn) -> String {
    switch column {
    case .review: return "hand.raised"
    case .active: return "play.circle"
    case .fresh: return "circle.dashed"
    case .done: return "checkmark.circle"
    }
  }
}

/// Follow the same login's live board while a detail or chat is visible, including entry from Flow.
struct SessionReadObserver: ViewModifier {
  let board: ObjectiveBrowserStore?
  let target: ObjectiveTargetKey
  let session: ConsoleSessionHandle?
  @State private var visible = false

  func body(content: Content) -> some View {
    if let board, let session {
      content
        .onAppear {
          visible = true
          if let item = board.objective(for: target) { mark(item, in: board, session: session) }
        }
        .onDisappear { visible = false }
        .onReceive(board.$objectivesByCommodore) { boards in
          if visible, let item = boards[target.commodoreId]?.first(where: { $0.id == target.objectiveId }) {
            mark(item, in: board, session: session)
          }
        }
    } else {
      content
    }
  }

  private func mark(_ item: ObjectiveItem, in board: ObjectiveBrowserStore, session: ConsoleSessionHandle) {
    guard board.detailSession === session, item.targetKey == target else { return }
    let reads = CommodoreSessionReads(consoleId: session.activeConsoleId)
    _ = reads.unreadIDs([item], viewing: target.objectiveId)
  }
}

/// Centered loading/empty/error message shared by the sessions section.
struct CommodoreSectionMessage: View {
  let icon: String
  let text: String
  let retryLabel: String?
  let retry: () -> Void

  var body: some View {
    ScrollView {
      VStack(spacing: 12) {
        Image(systemName: icon)
          .font(.system(size: 30, weight: .regular))
          .foregroundStyle(.secondary)
          .accessibilityHidden(true)
        Text(text)
          .fleetFont(.subheadline)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
        if let retryLabel {
          Button(retryLabel, action: retry)
            .buttonStyle(.bordered)
            .accessibilityIdentifier("commodoreSectionRetry")
        }
      }
      .padding(32)
      .frame(maxWidth: .infinity)
      .padding(.top, 80)
    }
  }
}

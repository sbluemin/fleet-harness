import SwiftUI

// Commodore detail → "Commander sessions" (6272638ac `MobileCommodoreSessions` and the profile row's `sessionsValue`).
// Everything here is scoped to one commodore UUID. The board is this commodore's `objectives/state`; the needs-you
// rows are Home's `AttentionProjection.rows(for:)` (environment `commodoreAttentionProjection`), so questions,
// approvals and waiting sessions are never read twice. A needs-you row closes the detail and Home routes it
// (`openCommodoreAttention`); an objective row hands the conversation an `OwnerConversationRequest`.

// MARK: - Snapshot

/// One commodore's sessions, already isolated from every other owner.
struct CommodoreSessionsSnapshot: Equatable {
  let commodoreId: String
  /// Active-listed objectives of this commodore only (not removed, recorded, not archived).
  let objectives: [ObjectiveItem]
  /// Home's `AttentionProjection.rows(for: commodoreId)`, kept to this owner.
  let attention: [AttentionRow]

  init(commodoreId: String, objectives: [ObjectiveItem], attention: [AttentionRow]) {
    self.commodoreId = commodoreId
    self.objectives = objectives.filter { $0.commodoreId == commodoreId && $0.isActiveListed }
    self.attention = attention.filter { $0.destination.attentionOwnerId.map { $0 == commodoreId } ?? true }
  }

  /// 6272638ac `isLive`: not finished, not removed.
  var liveObjectives: [ObjectiveItem] { objectives.filter { !$0.isDone } }

  /// 6272638ac `isRunningObjective`: commenced, not finished, not waiting for the person's review or hand-off.
  var runningCount: Int {
    liveObjectives.filter { $0.commander.started && !$0.awaitingReview && !$0.awaitingHandoff }.count
  }

  /// Profile row value: needs-you count first, then running objectives, then the number of live objectives.
  func summary(isKorean: Bool) -> String? {
    if !attention.isEmpty { return isKorean ? "확인 필요 \(attention.count)" : "Needs you \(attention.count)" }
    if runningCount > 0 { return isKorean ? "진행 중 \(runningCount)" : "In progress \(runningCount)" }
    let live = liveObjectives.count
    if live > 0 { return isKorean ? "\(live)개" : "\(live)" }
    return nil
  }

  /// Fixed order of the commander list: what waits for the person, then running, not started, done.
  func sections() -> [CommodoreSessionsSection] {
    let order: [ObjectiveFlowColumn] = [.review, .active, .fresh, .done]
    return order.compactMap { column in
      let items = objectives.filter { $0.flowColumn == column }.sorted(by: ObjectiveItem.flowSortOrder)
      return items.isEmpty ? nil : CommodoreSessionsSection(column: column, items: items)
    }
  }
}

struct CommodoreSessionsSection: Identifiable {
  let column: ObjectiveFlowColumn
  let items: [ObjectiveItem]
  var id: ObjectiveFlowColumn { column }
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
    guard session.isValid else { throw CancellationError() }
    guard session.accessGrade == .full else { throw CommodoreSessionsError.readOnly }
    let fetch = ObjectiveStateTransport.makeFetcher(session: session)
    do {
      let board = try await fetch(commodoreId, isKorean ? "ko" : "en")
      guard session.isValid else { throw CancellationError() }
      return board.objectives.filter { $0.commodoreId == commodoreId }
    } catch is CancellationError {
      throw CancellationError()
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
  @Environment(\.openOwnedObjective) private var openOwnedObjective
  @Environment(\.commodoreDetailAvatarBook) private var avatarBook
  @State private var chat: CommanderChatEntry?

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
      .navigationDestination(item: $chat) { entry in
        CommanderConversationView(entry: entry, avatarBook: avatarBook ?? [:], isKorean: isKorean, onOpenObjective: {
          onRequest(OwnerConversationRequest())
          openOwnedObjective(entry.objective.commodoreId, entry.objective.id)
        })
      }
      .accessibilityIdentifier("commodoreSessionsView")
  }

  @ViewBuilder
  private var content: some View {
    switch store.phase {
    case .loading:
      ProgressView(isKorean ? "세션을 불러오는 중…" : "Loading sessions…")
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    case .failed(let error):
      CommodoreSectionMessage(
        icon: error == .failed ? "exclamationmark.triangle" : "lock",
        text: failureText(error),
        retryLabel: error == .failed ? (isKorean ? "다시 시도" : "Try again") : nil,
        retry: { Task { await store.load() } }
      )
    case .loaded(let objectives):
      let snapshot = CommodoreSessionsSnapshot(commodoreId: commodore.commodoreId, objectives: objectives, attention: attention)
      if snapshot.objectives.isEmpty && snapshot.attention.isEmpty {
        // No sessions yet: the theaters and the board / archive entrances still stand (web keeps them too).
        List {
          Section {
            VStack(spacing: 10) {
              Image(systemName: "scope")
                .font(.system(size: 30))
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
              Text(isKorean ? "이 사령관의 지휘관 세션이 아직 없어요." : "This Commodore has no commander sessions yet.")
                .fleetFont(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 24)
            .listRowBackground(Color.clear)
          }
          entranceSections
        }
        .listStyle(.insetGrouped)
        .buttonStyle(.plain)
        .refreshable { await store.load() }
      } else {
        list(snapshot)
      }
    }
  }

  private func failureText(_ error: CommodoreSessionsError) -> String {
    switch error {
    case .readOnly:
      return isKorean ? "모니터링 권한으로는 세션을 볼 수 없어요." : "Sessions aren’t available with monitoring access."
    case .signedOut:
      return isKorean ? "연결이 끝나 세션을 볼 수 없어요. 다시 연결해 주세요." : "The connection ended. Reconnect to see sessions."
    case .failed:
      return isKorean ? "세션을 불러오지 못했어요." : "Couldn’t load sessions."
    }
  }

  /// Close the detail first, then let Home route the row to its native destination (objective,
  /// objective information, the question card, or the approvals panel).
  private func open(_ row: AttentionRow) {
    onRequest(OwnerConversationRequest())
    openCommodoreAttention(row)
  }

  private func list(_ snapshot: CommodoreSessionsSnapshot) -> some View {
    List {
      if !snapshot.attention.isEmpty {
        Section {
          ForEach(snapshot.attention) { row in
            Button { open(row) } label: { attentionRow(row) }
              .accessibilityIdentifier("commodoreSessionsAttention.\(row.id)")
          }
        } header: {
          Text(isKorean ? "확인 필요 \(snapshot.attention.count)" : "Needs you \(snapshot.attention.count)")
        }
      }
      ForEach(snapshot.sections()) { section in
        Section {
          ForEach(section.items) { item in
            Button {
              guard session.isValid, session.accessGrade == .full, item.commodoreId == commodore.commodoreId else { return }
              if item.hasSession == true {
                chat = CommanderChatEntry(session: session, objective: item)
              } else {
                onRequest(OwnerConversationRequest(objectiveId: item.id))
              }
            } label: { objectiveRow(item) }
              .accessibilityIdentifier("commodoreSessionsObjective.\(item.id)")
          }
        } header: {
          Text("\(strings.flowColumnLabel(section.column)) \(section.items.count)")
        }
      }
      entranceSections
    }
    .listStyle(.insetGrouped)
    .buttonStyle(.plain)
    .refreshable { await store.load() }
  }

  /// The commodore's theaters, then the Flow board and the archived-finished list (6272638ac
  /// `mobile-home-sessions-theaters`, `mobile-commodore-board-link`, `MobileArchivedFinished`).
  @ViewBuilder
  private var entranceSections: some View {
    Section {
      if commodore.theaters.isEmpty {
        Text(isKorean ? "아직 작전 구역이 없어요." : "No theaters yet.")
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
      Text(isKorean ? "작전 구역 \(commodore.theaters.count)" : "Theaters \(commodore.theaters.count)")
    }
    Section {
      entrance(
        icon: "rectangle.split.3x1",
        title: isKorean ? "지휘 보드 열기" : "Open the board",
        value: boardSummary,
        action: onBoard,
        id: "commodoreSessionsBoard"
      )
      entrance(
        icon: "archivebox",
        title: isKorean ? "보관한 완료 목표" : "Archived finished objectives",
        action: onArchive,
        id: "commodoreSessionsArchive"
      )
    }
  }

  /// 6272638ac `settledSummary`: not started N · done N.
  private var boardSummary: String? {
    guard case .loaded(let objectives) = store.phase else { return nil }
    let owned = CommodoreSessionsSnapshot(commodoreId: commodore.commodoreId, objectives: objectives, attention: []).objectives
    let fresh = owned.filter { $0.flowColumn == .fresh }.count
    let done = owned.filter { $0.flowColumn == .done }.count
    let parts = [
      fresh > 0 ? (isKorean ? "시작 전 \(fresh)" : "\(fresh) not started") : nil,
      done > 0 ? (isKorean ? "완료 \(done)" : "\(done) done") : nil,
    ].compactMap { $0 }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }

  private func entrance(icon: String, title: String, value: String? = nil, action: @escaping () -> Void, id: String) -> some View {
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
        if let value { Text(value).fleetFont(.subheadline).foregroundStyle(.secondary).lineLimit(1) }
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
        Text(row.title).fleetFont(.body).foregroundStyle(FleetPalette.text).lineLimit(2)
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

  private func objectiveRow(_ item: ObjectiveItem) -> some View {
    let progress = item.missions.isEmpty ? nil : "\(item.missions.filter(\.done).count)/\(item.missions.count)"
    let column = item.flowColumn
    return HStack(spacing: 12) {
      Image(systemName: glyph(for: column))
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(column.tint)
        .frame(width: 30, height: 30)
        .background(column.tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(item.title).fleetFont(.body).foregroundStyle(.primary).lineLimit(2)
        HStack(spacing: 6) {
          Text(strings.flowColumnLabel(column))
          if let progress { Text("· \(progress)") }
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

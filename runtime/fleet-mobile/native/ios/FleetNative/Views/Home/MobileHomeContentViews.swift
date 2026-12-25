import SwiftUI

// MARK: - Phone Home

/// Who needs the person, then everyone they can talk to. Everything else lives in the drawer or behind a row.
struct MobileHomeFeedView<Avatar: View>: View {
  let console: MobileHomeConsoleInfo
  let commodores: [CommodoreSummary]
  let selectedCommodore: CommodoreSummary?
  let isLoading: Bool
  let isRefreshing: Bool
  let errorMessage: String?
  @Binding var scrollAnchorId: String?
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let openDrawer: () -> Void
  let openConsoleManager: () -> Void
  let onSelectCommodore: (CommodoreSummary) -> Void
  let onRefresh: @MainActor () async -> Void
  var attentionRows: [AttentionRow] = []
  var onOpenAllAttention: (() -> Void)? = nil
  var taskForces: [TaskForceSummary] = []
  var taskForceGeneration: UUID = UUID()
  var taskForcePhase: TaskForceDirectoryState.Phase = .hidden
  var taskForceUnavailable: Bool = false
  var avatarBook: [String: MongleLook] = [:]
  var onSelectTaskForce: ((_ id: String, _ generation: UUID) -> Void)? = nil
  var onRetryTaskForces: (() -> Void)? = nil
  var onDismissTaskForceUnavailable: (() -> Void)? = nil
  var onOpenCreate: (() -> Void)? = nil
  var admiralEnabled: Bool = false
  var admiralStore: AdmiralStore? = nil
  var isAdmiralSelected: Bool = false
  var onOpenAdmiral: (() -> Void)? = nil
  let avatar: (CommodoreSummary) -> Avatar

  var body: some View {
    VStack(spacing: 0) {
      topBar
      ScrollView {
        VStack(alignment: .leading, spacing: FleetSpace.xs) {
          ComputerUseStatus()
            .padding(.horizontal, FleetSpace.m)

          if !attentionRows.isEmpty, let onOpenAllAttention {
            HomeAttentionRow(rows: attentionRows, action: onOpenAllAttention)
          }

          MobileHomeRosterNotices(
            // With nothing loaded the list itself says why it is empty.
            errorMessage: commodores.isEmpty ? nil : errorMessage, onRefresh: onRefresh,
            taskForcePhase: taskForcePhase, taskForceUnavailable: taskForceUnavailable,
            onRetryTaskForces: onRetryTaskForces, onDismissTaskForceUnavailable: onDismissTaskForceUnavailable
          )

          if admiralEnabled, let admiralStore, let onOpenAdmiral {
            AdmiralEntryRow(store: admiralStore, isSelected: false, identifier: "mobileHomeAdmiralCard", onOpen: onOpenAdmiral)
          }

          MobileHomeRoster(
            commodores: commodores, taskForces: taskForces, taskForceGeneration: taskForceGeneration,
            selectedCommodoreId: nil, selectedTaskForceId: nil, isLoading: isLoading, errorMessage: errorMessage,
            avatarBook: avatarBook, accessibilityFocus: accessibilityFocus, onSelectCommodore: onSelectCommodore,
            onSelectTaskForce: onSelectTaskForce, onOpenCreate: onOpenCreate, onRefresh: onRefresh, avatar: avatar
          )
        }
        .padding(.horizontal, FleetSpace.s)
        .padding(.top, FleetSpace.s)
        .padding(.bottom, FleetSpace.xl)
      }
      .scrollPosition(id: $scrollAnchorId, anchor: .top)
      .refreshable { await onRefresh() }
    }
    .background(FleetPalette.canvas)
  }

  private var topBar: some View {
    FleetTopBar {
      MobileHomeChromeButton(
        action: openDrawer, identifier: "mobileHomeMenuButton",
        name: FleetAppLanguage.isKorean ? "메뉴 열기" : "Open menu",
        focus: .init(binding: accessibilityFocus, target: .menuButton)
      ) { FleetBarIcon(symbol: "line.3.horizontal") }
        .buttonStyle(.plain)
    } center: {
      MobileHomeConsoleTitle(console: console, action: openConsoleManager)
    } trailing: {
      if let onOpenCreate {
        MobileHomeChromeButton(
          action: onOpenCreate, identifier: "mobileHomeCreateButton",
          name: FleetAppLanguage.isKorean ? "새로 만들기" : "New"
        ) { FleetBarIcon(symbol: "plus") }
          .buttonStyle(.plain)
      } else {
        Color.clear.frame(width: FleetSpace.touch, height: FleetSpace.touch).accessibilityHidden(true)
      }
    }
  }
}

/// One line for everything that waits, with the time left when there is a deadline.
struct HomeAttentionRow: View {
  let rows: [AttentionRow]
  let action: () -> Void
  private var strings: AttentionStrings { .current }

  private var title: String {
    guard rows.count == 1, let row = rows.first else {
      return strings.isKorean ? "확인 필요 \(rows.count)건" : "\(rows.count) items need you"
    }
    return "\(row.kind ?? strings.needsAttention) · \(row.detail)"
  }

  var body: some View {
    let deadline = rows.compactMap(\.expiresAt).min()
    Button(action: action) {
      HStack(spacing: FleetSpace.m) {
        Image(systemName: "bell")
          .font(.system(size: 18))
          .foregroundStyle(FleetPalette.warn)
          .frame(width: 40)
          .accessibilityHidden(true)
        Text(title)
          .fleetText(.body, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(1)
          .frame(maxWidth: .infinity, alignment: .leading)
        if let deadline {
          AttentionClockScope(active: true, overrideNowMs: nil) { now in
            let remaining = AttentionStrings.secondsLeft(expiresAt: deadline, nowMs: now)
            Text(strings.remainingCompact(remaining))
              .fleetText(.aux, weight: .medium)
              .monospacedDigit()
              .foregroundStyle(remaining <= 30 ? FleetPalette.coral : FleetPalette.warn)
          }
        }
      }
      .padding(.horizontal, FleetSpace.m)
      .frame(minHeight: 52)
      .contentShape(Rectangle())
    }
    .buttonStyle(FleetRowPressStyle())
    .accessibilityElement(children: .combine)
    .accessibilityLabel(strings.needsAttention + ", " + title)
    .accessibilityIdentifier("attentionPhoneHomeSummary")
  }
}

// MARK: - Shared roster parts (phone Home and the split list)

struct MobileHomeRosterNotices: View {
  let errorMessage: String?
  let onRefresh: @MainActor () async -> Void
  let taskForcePhase: TaskForceDirectoryState.Phase
  let taskForceUnavailable: Bool
  let onRetryTaskForces: (() -> Void)?
  let onDismissTaskForceUnavailable: (() -> Void)?

  var body: some View {
    if let errorMessage, !errorMessage.isEmpty {
      notice(errorMessage, action: FleetAppLanguage.isKorean ? "다시 시도" : "Retry") { Task { await onRefresh() } }
        .accessibilityIdentifier("mobileHomeErrorBanner")
    }
    if taskForceUnavailable {
      notice(TaskForceStrings().unavailableRoom, action: TaskForceStrings().close) { onDismissTaskForceUnavailable?() }
    } else if taskForcePhase == .failed {
      notice(TaskForceStrings().loadFailed, action: TaskForceStrings().retry) { onRetryTaskForces?() }
    }
  }

  private func notice(_ message: String, action title: String, action: @escaping () -> Void) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: FleetSpace.m) {
      Text(message)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      Button(title, action: action)
        .buttonStyle(.plain)
        .fleetText(.aux, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .frame(minHeight: FleetSpace.touch)
    }
    .padding(.horizontal, FleetSpace.m)
    .accessibilityElement(children: .contain)
  }
}

struct MobileHomeRoster<Avatar: View>: View {
  let commodores: [CommodoreSummary]
  let taskForces: [TaskForceSummary]
  let taskForceGeneration: UUID
  let selectedCommodoreId: String?
  let selectedTaskForceId: String?
  let isLoading: Bool
  let errorMessage: String?
  let avatarBook: [String: MongleLook]
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let onSelectCommodore: (CommodoreSummary) -> Void
  let onSelectTaskForce: ((_ id: String, _ generation: UUID) -> Void)?
  let onOpenCreate: (() -> Void)?
  let onRefresh: @MainActor () async -> Void
  let avatar: (CommodoreSummary) -> Avatar

  @Environment(\.commodoreSidebar) private var sidebar

  var body: some View {
    let faces = sidebar.faces(commodores, taskForces)
    let boundGeneration = taskForceGeneration
    if isLoading && faces.isEmpty {
      ProgressView()
        .accessibilityLabel(FleetAppLanguage.isKorean ? "사령관 목록을 불러오는 중..." : "Loading Commodores...")
        .frame(maxWidth: .infinity)
        .padding(.vertical, FleetSpace.touch)
    } else if faces.isEmpty {
      MobileHomeEmptyRoster(errorMessage: errorMessage, onCreate: onOpenCreate, onRefresh: onRefresh)
        .padding(.horizontal, FleetSpace.l)
        .padding(.vertical, FleetSpace.touch)
    } else {
      LazyVStack(spacing: 0) {
        CommodoreSidebarFailureNotice()
        CommodoreSidebarRows(faces: faces, inset: FleetSpace.m) { face in
          switch face {
          case .commodore(let commodore):
            MobileHomeCommodoreRow(
              commodore: commodore, isSelected: selectedCommodoreId == commodore.commodoreId, avatar: avatar
            ) { onSelectCommodore(commodore) }
              .commodoreRowMenu(commodore.commodoreId, lastAt: commodore.last?.at)
              .accessibilityFocused(accessibilityFocus, equals: .commodoreRow(commodore.commodoreId))
              .id(face.id)
          case .taskForce(let room):
            TaskForceHomeRow(
              room: room, avatarBook: avatarBook, isSelected: selectedTaskForceId == room.id,
              onOpen: { id in onSelectTaskForce?(id, boundGeneration) }
            )
            .commodoreRowMenu(room.id, isCommodore: false, lastAt: Double(room.preview?.at ?? room.createdAt))
            .id(face.id)
          }
        }
      }
      .scrollTargetLayout()
    }
  }
}

// MARK: - Split-Mode Left List Pane

struct MobileHomeSplitListPane<Avatar: View>: View {
  let console: MobileHomeConsoleInfo
  let commodores: [CommodoreSummary]
  let selectedCommodoreId: String?
  let isLoading: Bool
  let isRefreshing: Bool
  let errorMessage: String?
  @Binding var scrollAnchorId: String?
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let openDrawer: () -> Void
  let openConsoleManager: () -> Void
  let onSelectCommodore: (CommodoreSummary) -> Void
  let onRefresh: @MainActor () async -> Void
  var taskForces: [TaskForceSummary] = []
  var taskForceGeneration: UUID = UUID()
  var selectedTaskForceId: String? = nil
  var taskForcePhase: TaskForceDirectoryState.Phase = .hidden
  var taskForceUnavailable: Bool = false
  var avatarBook: [String: MongleLook] = [:]
  var onSelectTaskForce: ((_ id: String, _ generation: UUID) -> Void)? = nil
  var onRetryTaskForces: (() -> Void)? = nil
  var onDismissTaskForceUnavailable: (() -> Void)? = nil
  var onOpenCreate: (() -> Void)? = nil
  var admiralEnabled: Bool = false
  var admiralStore: AdmiralStore? = nil
  var isAdmiralSelected: Bool = false
  var onOpenAdmiral: (() -> Void)? = nil
  let avatar: (CommodoreSummary) -> Avatar

  var body: some View {
    VStack(spacing: 0) {
      FleetTopBar {
        MobileHomeChromeButton(
          action: openDrawer, identifier: "mobileHomeSplitMenuButton",
          name: FleetAppLanguage.isKorean ? "메뉴 열기" : "Open menu",
          focus: .init(binding: accessibilityFocus, target: .menuButton)
        ) { FleetBarIcon(symbol: "line.3.horizontal") }
          .buttonStyle(.plain)
      } center: {
        MobileHomeConsoleTitle(console: console, action: openConsoleManager)
      } trailing: {
        if let onOpenCreate {
          MobileHomeChromeButton(
            action: onOpenCreate, identifier: "mobileHomeSplitCreateButton",
            name: FleetAppLanguage.isKorean ? "새로 만들기" : "New"
          ) { FleetBarIcon(symbol: "plus") }
            .buttonStyle(.plain)
        }
      }

      ScrollView {
        VStack(alignment: .leading, spacing: FleetSpace.xs) {
          MobileHomeRosterNotices(
            errorMessage: commodores.isEmpty ? nil : errorMessage, onRefresh: onRefresh,
            taskForcePhase: taskForcePhase, taskForceUnavailable: taskForceUnavailable,
            onRetryTaskForces: onRetryTaskForces, onDismissTaskForceUnavailable: onDismissTaskForceUnavailable
          )
          if admiralEnabled, let admiralStore, let onOpenAdmiral {
            AdmiralEntryRow(store: admiralStore, isSelected: isAdmiralSelected, identifier: "mobileHomeAdmiralCard", onOpen: onOpenAdmiral)
          }
          MobileHomeRoster(
            commodores: commodores, taskForces: taskForces, taskForceGeneration: taskForceGeneration,
            selectedCommodoreId: selectedTaskForceId == nil && !isAdmiralSelected ? selectedCommodoreId : nil,
            selectedTaskForceId: selectedTaskForceId, isLoading: isLoading, errorMessage: errorMessage,
            avatarBook: avatarBook, accessibilityFocus: accessibilityFocus, onSelectCommodore: onSelectCommodore,
            onSelectTaskForce: onSelectTaskForce, onOpenCreate: onOpenCreate, onRefresh: onRefresh, avatar: avatar
          )
        }
        .padding(.horizontal, FleetSpace.s)
        .padding(.bottom, FleetSpace.l)
      }
      .scrollPosition(id: $scrollAnchorId, anchor: .top)
      .refreshable { await onRefresh() }
    }
    .background(FleetPalette.canvas)
  }
}

/// Console `SideBarStarter`: a list that could not be read is not an empty one, so it only offers another try.
private struct MobileHomeEmptyRoster: View {
  let errorMessage: String?
  let onCreate: (() -> Void)?
  let onRefresh: @MainActor () async -> Void

  var body: some View {
    let ko = FleetAppLanguage.isKorean
    let failure = errorMessage.flatMap { $0.isEmpty ? nil : $0 }
    VStack(spacing: FleetSpace.l) {
      Text(failure ?? (onCreate == nil
        ? (ko ? "아직 사령관이 없어요." : "No commodores yet.")
        : (ko ? "사령관을 만들어 대화를 시작해 보세요." : "Create a commodore to start talking.")))
        .fleetText(.body)
        .foregroundStyle(FleetPalette.secondary)
        .multilineTextAlignment(.center)

      if failure == nil, let onCreate {
        action(ko ? "새 사령관" : "New commodore", id: "mobileHomeEmptyCreateButton", action: onCreate)
      } else {
        action(failure == nil ? (ko ? "새로고침" : "Refresh") : (ko ? "다시 시도" : "Retry"), id: "mobileHomeEmptyRefreshButton") {
          Task { await onRefresh() }
        }
      }
    }
    .frame(maxWidth: .infinity)
  }

  private func action(_ title: String, id: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title)
        .fleetText(.body, weight: .medium)
        .foregroundStyle(FleetPalette.inverse)
        .padding(.horizontal, FleetSpace.xl)
        .frame(minHeight: FleetSpace.touch)
        .background(FleetPalette.text, in: Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier(id)
  }
}

// MARK: - Split-Mode Right Pane Home Overview

/// Beside the list, Home says only what waits for the person and which objectives run.
struct MobileHomeSplitOverviewView: View {
  let session: ConsoleSessionHandle
  @ObservedObject var objectivesStore: MobileHomeObjectivesStore
  let rosterError: String?
  let onRefresh: @MainActor () async -> Void
  let onRetryObjectives: () -> Void
  var onOpenObjectives: (() -> Void)? = nil
  var onOpenObjective: ((MobileHomeActiveObjective) -> Void)? = nil
  var attentionProjection: AttentionProjection?
  var onSelectAttention: ((AttentionRow) -> Void)?
  var onOpenAllAttention: (() -> Void)? = nil
  var avatarBook: [String: MongleLook] = [:]

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: FleetSpace.xl) {
        ComputerUseStatus()
        if let projection = attentionProjection, projection.counts.total > 0,
           let onSelectAttention, let onOpenAllAttention {
          AttentionInlineList(projection: projection, avatarBook: avatarBook, onSelect: onSelectAttention, onOpenAll: onOpenAllAttention)
        }
        objectives
      }
      .frame(maxWidth: 740, alignment: .leading)
      .frame(maxWidth: .infinity)
      .padding(FleetSpace.xl)
    }
    .refreshable { await onRefresh() }
    .background(FleetPalette.canvas)
  }

  private var ko: Bool { FleetAppLanguage.isKorean }

  private var objectives: some View {
    VStack(alignment: .leading, spacing: FleetSpace.s) {
      HStack {
        Text(ko ? "진행 중인 목표" : "Active objectives")
          .fleetText(.title, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .accessibilityAddTraits(.isHeader)
        Spacer(minLength: FleetSpace.s)
        if session.accessGrade == .full, let onOpenObjectives {
          Button(ko ? "플로우" : "Flow", action: onOpenObjectives)
            .buttonStyle(.plain)
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(FleetPalette.secondary)
            .frame(minHeight: FleetSpace.touch)
            .accessibilityLabel(ko ? "전체 목표" : "All objectives")
            .accessibilityIdentifier("mobileHomeSplitAllObjectivesButton")
        }
      }

      switch objectivesStore.state {
      case .unavailable:
        quiet(ko ? "모니터링 세션에서는 진행 중인 목표를 조회할 수 없습니다." : "Active objectives are unavailable in monitoring sessions.",
              id: "mobileHomeSplitObjectivesUnavailable")
      case .loading:
        ProgressView().accessibilityIdentifier("mobileHomeSplitObjectivesLoading")
      case .failed(let message):
        quiet(message, id: "mobileHomeSplitObjectivesError")
        retry { if rosterError != nil { Task { await onRefresh() } } else { onRetryObjectives() } }
      case .loaded(let items):
        if let partialError = objectivesStore.partialError {
          quiet(partialError, id: "mobileHomeSplitObjectivesPartialError")
          retry(onRetryObjectives)
        }
        if items.isEmpty {
          quiet(ko ? "진행 중인 목표가 없습니다." : "No active objectives.", id: "mobileHomeSplitObjectivesEmpty")
        } else {
          ForEach(items) { item in
            Button { onOpenObjective?(item) } label: {
              FleetRow(title: item.title, detail: item.commodoreName, mark: item.needsReview ? .needsReply : nil) { EmptyView() }
            }
            .buttonStyle(FleetRowPressStyle())
            .accessibilityElement(children: .combine)
            .accessibilityLabel([item.title, item.commodoreName, item.statusLabel(ko: ko)].joined(separator: ", "))
            .accessibilityIdentifier("mobileHomeSplitObjectiveRow_\(item.id)")
          }
          .padding(.horizontal, -FleetSpace.m)
        }
      }
    }
  }

  private func quiet(_ text: String, id: String) -> some View {
    Text(text).fleetText(.body).foregroundStyle(FleetPalette.secondary)
      .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(id)
  }

  private func retry(_ action: @escaping () -> Void) -> some View {
    Button(ko ? "다시 시도" : "Retry", action: action)
      .buttonStyle(.plain)
      .fleetText(.body, weight: .medium)
      .foregroundStyle(FleetPalette.text)
      .frame(minHeight: FleetSpace.touch)
      .accessibilityIdentifier("mobileHomeSplitObjectivesRetryButton")
  }
}

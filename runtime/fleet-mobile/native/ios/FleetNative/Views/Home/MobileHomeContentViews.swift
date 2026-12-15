import SwiftUI

// MARK: - Single-Pane Home Screen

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
  var canBrowseObjectives: Bool = false
  var activeObjectives: [MobileHomeActiveObjective] = []
  var onOpenObjectives: (() -> Void)? = nil
  var onOpenObjective: ((MobileHomeActiveObjective) -> Void)? = nil
  var attentionRows: [AttentionRow] = []
  var onSelectAttentionRow: ((AttentionRow) -> Void)? = nil
  var onOpenAllAttention: (() -> Void)? = nil
  var taskForces: [TaskForceSummary] = []
  var taskForceGeneration: UUID = UUID()
  var taskForcePhase: TaskForceDirectoryState.Phase = .hidden
  var taskForceUnavailable: Bool = false
  var avatarBook: [String: MongleLook] = [:]
  var onSelectTaskForce: ((_ id: String, _ generation: UUID) -> Void)? = nil
  var onRetryTaskForces: (() -> Void)? = nil
  var onDismissTaskForceUnavailable: (() -> Void)? = nil
  let avatar: (CommodoreSummary) -> Avatar

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var maxChipsPerCommodore: Int { 3 }
  private var maxSummaryItems: Int { 3 }

  private var activeObjectivesByCommodore: [String: [MobileHomeActiveObjective]] {
    Dictionary(grouping: activeObjectives, by: \.commodoreId)
  }

  var body: some View {
    VStack(spacing: 0) {
      topFloatingBar
      ScrollView {
        VStack(spacing: 0) {
          heroSection
            .padding(.top, selectedCommodore == nil ? 28 : 16)
            .padding(.bottom, 22)

          if !attentionRows.isEmpty,
             let onSelectAttentionRow,
             let onOpenAllAttention {
            AttentionPhoneHomeSummaryView(
              rows: attentionRows,
              onSelectRow: onSelectAttentionRow,
              onOpenAll: onOpenAllAttention
            )
            .padding(.horizontal, 16)
            .padding(.bottom, 20)
          }

          if let selectedCommodore {
            restoredSummaryCard(for: selectedCommodore)
              .padding(.horizontal, 16)
              .padding(.bottom, 22)
          }

          if canBrowseObjectives, !activeObjectives.isEmpty {
            activeObjectivesSummaryCard
              .padding(.horizontal, 16)
              .padding(.bottom, 20)
          }

          if let errorMessage, !errorMessage.isEmpty {
            errorBanner(message: errorMessage)
              .padding(.horizontal, 16)
              .padding(.bottom, 16)
          }

          if taskForceUnavailable {
            taskForceNoticeBanner(
              message: TaskForceStrings().unavailableRoom,
              actionTitle: TaskForceStrings().close,
              action: { onDismissTaskForceUnavailable?() }
            )
            .padding(.horizontal, 16)
            .padding(.bottom, 12)
          } else if taskForcePhase == .failed {
            taskForceNoticeBanner(
              message: TaskForceStrings().loadFailed,
              actionTitle: TaskForceStrings().retry,
              action: { onRetryTaskForces?() }
            )
            .padding(.horizontal, 16)
            .padding(.bottom, 12)
          }

          sectionHeader
            .padding(.horizontal, 20)
            .padding(.bottom, 8)

          rosterBody
        }
        .padding(.bottom, 28)
      }
      .scrollPosition(id: $scrollAnchorId, anchor: .top)
      .refreshable {
        await onRefresh()
      }
    }
    .background(MobileHomePalette.canvas)
  }

  private var topFloatingBar: some View {
    HStack(spacing: 10) {
      MobileHomeFloatingCircleButton(
        accessibilityLabel: "메뉴 열기",
        accessibilityIdentifier: "mobileHomeMenuButton",
        focus: .init(binding: accessibilityFocus, target: .menuButton),
        action: openDrawer
      ) {
        MobileHomeMenuGlyph()
      }

      Spacer(minLength: 4)

      MobileHomeConsolePill(console: console, action: openConsoleManager)

      Spacer(minLength: 4)

      if canBrowseObjectives, let onOpenObjectives {
        let objStrings = ObjectiveStrings.current
        Button(action: onOpenObjectives) {
          HStack(spacing: 5) {
            Image(systemName: "square.stack")
              .font(.system(size: 13, weight: .semibold))
              .accessibilityHidden(true)
            Text(objStrings.isKorean ? "플로우" : "Flow")
              .font(.caption.weight(.semibold))
              .lineLimit(1)
          }
          .foregroundStyle(.primary)
          .padding(.horizontal, 12)
          .frame(height: 44)
          .background(MobileHomePalette.elevatedSurface, in: Capsule())
          .overlay(
            Capsule()
              .strokeBorder(MobileHomePalette.strongHairline, lineWidth: 1)
          )
          .shadow(color: MobileHomePalette.floatingShadow, radius: 10, x: 0, y: 2)
        }
        .buttonStyle(MobileHomePressScaleStyle())
        .accessibilityLabel(objStrings.isKorean ? "전체 목표" : "All objectives")
        .accessibilityIdentifier("mobileHomeFlowButton")
        .accessibilityFocused(accessibilityFocus, equals: .flowButton)
      } else {
        // Balances the floating header without exposing non-existent actions.
        Color.clear
          .frame(width: 44, height: 44)
          .accessibilityHidden(true)
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 8)
    .padding(.bottom, 6)
  }

  @ViewBuilder
  private var heroSection: some View {
    if let selectedCommodore {
      Button {
        onSelectCommodore(selectedCommodore)
      } label: {
        VStack(spacing: 8) {
          avatar(selectedCommodore)
            .frame(width: 44, height: 44)
            .scaleEffect(56.0 / 44.0)
            .frame(width: 56, height: 56)
            .accessibilityHidden(true)

          Text(selectedCommodore.displayName)
            .font(.system(.title2, design: .default, weight: .bold))
            .foregroundStyle(.primary)
            .multilineTextAlignment(.center)
            .lineLimit(2)

          Text(MobileHomeFormatting.previewText(for: selectedCommodore))
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .lineLimit(2)
        }
        .frame(maxWidth: 320)
        .padding(.horizontal, 20)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityElement(children: .combine)
      .accessibilityLabel("\(selectedCommodore.displayName), \(MobileHomeFormatting.previewText(for: selectedCommodore))")
      .accessibilityHint("대화로 돌아갑니다")
      .accessibilityIdentifier("mobileHomeRestoredHero")
    } else {
      VStack(spacing: 6) {
        Text(console.displayLabel)
          .font(.system(.title2, design: .default, weight: .bold))
          .foregroundStyle(.primary)
          .multilineTextAlignment(.center)
          .lineLimit(2)

        Text(isLoading && commodores.isEmpty ? "불러오는 중" : "사령관 · \(commodores.count)")
          .font(.subheadline)
          .foregroundStyle(.secondary)
      }
      .frame(maxWidth: 320)
      .padding(.horizontal, 20)
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isHeader)
      .accessibilityIdentifier("mobileHomeInitialHero")
    }
  }

  private func restoredSummaryCard(for commodore: CommodoreSummary) -> some View {
    let preview = MobileHomeFormatting.previewText(for: commodore)
    return Button {
      onSelectCommodore(commodore)
    } label: {
      HStack(spacing: 14) {
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .fill(MobileHomePalette.chatBadgeBackground)
          .frame(width: 44, height: 44)
          .overlay {
            Image(systemName: "bubble.left")
              .font(.system(size: 18, weight: .medium))
              .foregroundStyle(MobileHomePalette.chatBadgeForeground)
          }
          .accessibilityHidden(true)

        VStack(alignment: .leading, spacing: 3) {
          Text(commodore.displayName)
            .font(.subheadline.weight(.bold))
            .foregroundStyle(.primary)
            .lineLimit(1)

          Text(preview)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        Image(systemName: "chevron.right")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(.tertiary)
          .accessibilityHidden(true)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 14)
      .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 20, style: .continuous)
          .strokeBorder(MobileHomePalette.strongHairline, lineWidth: 1)
      )
    }
    .buttonStyle(MobileHomePressScaleStyle())
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(commodore.displayName) 대화 이어가기, \(preview)")
    .accessibilityIdentifier("mobileHomeReturnCard")
    .accessibilityFocused(accessibilityFocus, equals: .returnCard)
  }

  private var sectionHeader: some View {
    HStack {
      Text("사령관")
        .font(.footnote.weight(.semibold))
        .foregroundStyle(.secondary)
        .accessibilityAddTraits(.isHeader)

      Spacer()

      if isRefreshing && !commodores.isEmpty {
        ProgressView()
          .controlSize(.small)
      }
    }
  }

  @ViewBuilder
  private var rosterBody: some View {
    let faces = TaskForceHomeOrdering.mixedList(
      commodores: commodores,
      taskForces: taskForces,
      order: commodores.map(\.commodoreId)
    )
    let tfStrings = TaskForceStrings()
    let boundGeneration = taskForceGeneration
    if isLoading && faces.isEmpty {
      VStack(spacing: 12) {
        ProgressView()
        Text("사령관 목록을 불러오는 중...")
          .font(.subheadline)
          .foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity)
      .padding(.vertical, 48)
    } else if faces.isEmpty {
      VStack(spacing: 12) {
        Image(systemName: "person.2")
          .font(.system(size: 28, weight: .light))
          .foregroundStyle(.tertiary)

        Text("사령관이 없습니다")
          .font(.headline)
          .foregroundStyle(.primary)

        Text("연결된 콘솔에 등록된 사령관이 아직 없습니다.")
          .font(.subheadline)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)

        Button {
          Task { await onRefresh() }
        } label: {
          Text("새로고침")
            .font(.subheadline.weight(.semibold))
            .padding(.horizontal, 18)
            .padding(.vertical, 9)
            .background(MobileHomePalette.subtleFill, in: Capsule())
        }
        .buttonStyle(.plain)
        .padding(.top, 4)
      }
      .frame(maxWidth: .infinity)
      .padding(.horizontal, 28)
      .padding(.vertical, 48)
    } else {
      let chipsByOwner = activeObjectivesByCommodore
      LazyVStack(spacing: 2) {
        ForEach(faces) { face in
          switch face {
          case .commodore(let commodore):
            VStack(alignment: .leading, spacing: 6) {
              MobileHomeCommodoreRow(
                commodore: commodore,
                isSelected: selectedCommodore?.commodoreId == commodore.commodoreId,
                style: .fullBleed,
                avatar: avatar
              ) {
                onSelectCommodore(commodore)
              }
              .accessibilityFocused(accessibilityFocus, equals: .commodoreRow(commodore.commodoreId))

              if canBrowseObjectives,
                 let ownerChips = chipsByOwner[commodore.commodoreId],
                 !ownerChips.isEmpty {
                commodoreObjectiveChips(Array(ownerChips.prefix(maxChipsPerCommodore)))
              }
            }
            .id(face.id)
          case .taskForce(let room):
            TaskForceHomeRow(
              room: room,
              avatarBook: avatarBook,
              isSelected: false,
              strings: tfStrings,
              onOpen: { id in onSelectTaskForce?(id, boundGeneration) }
            )
            .padding(.horizontal, 16)
            .padding(.vertical, 4)
            .id(face.id)
          }
        }
      }
      .scrollTargetLayout()
    }
  }

  private func taskForceNoticeBanner(message: String, actionTitle: String, action: @escaping () -> Void) -> some View {
    HStack(spacing: 10) {
      Text(message)
        .font(.footnote)
        .foregroundStyle(.primary)
        .frame(maxWidth: .infinity, alignment: .leading)
      Button(actionTitle, action: action)
        .font(.footnote.weight(.semibold))
    }
    .padding(12)
    .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
  }

  private func errorBanner(message: String) -> some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: "exclamationmark.triangle.fill")
        .foregroundStyle(Color(red: 0.86, green: 0.24, blue: 0.24))
        .padding(.top, 2)
        .accessibilityHidden(true)

      VStack(alignment: .leading, spacing: 6) {
        Text(message)
          .font(.subheadline)
          .foregroundStyle(.primary)

        Button("다시 시도") {
          Task { await onRefresh() }
        }
        .font(.subheadline.weight(.semibold))
      }
      Spacer(minLength: 0)
    }
    .padding(14)
    .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
    .accessibilityIdentifier("mobileHomeErrorBanner")
  }

  private var activeObjectivesSummaryCard: some View {
    let objStrings = ObjectiveStrings.current
    let previewItems = Array(activeObjectives.prefix(maxSummaryItems))
    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        Text(objStrings.isKorean ? "진행 중인 목표" : "Active objectives")
          .font(.footnote.weight(.semibold))
          .foregroundStyle(.secondary)
          .accessibilityAddTraits(.isHeader)
        Text("\(activeObjectives.count)")
          .font(.caption2.weight(.semibold).monospacedDigit())
          .foregroundStyle(.secondary)
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .background(MobileHomePalette.subtleFill, in: Capsule())
        Spacer(minLength: 4)
        if let onOpenObjectives {
          Button(objStrings.isKorean ? "플로우" : "Flow", action: onOpenObjectives)
            .font(.caption.weight(.semibold))
            .accessibilityLabel(objStrings.isKorean ? "전체 목표" : "All objectives")
            .accessibilityIdentifier("mobileHomeSummaryAllObjectivesButton")
        }
      }

      VStack(spacing: 6) {
        ForEach(previewItems) { item in
          Button {
            onOpenObjective?(item)
          } label: {
            HStack(spacing: 8) {
              Circle()
                .fill(item.tone.dotColor)
                .frame(width: 7, height: 7)
                .accessibilityHidden(true)
              Text(item.title)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
              Spacer(minLength: 4)
              if let progress = item.progress {
                Text(progress)
                  .font(.caption2.monospacedDigit())
                  .foregroundStyle(.secondary)
              }
              Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(MobileHomePalette.hairline, lineWidth: 0.75)
            )
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityElement(children: .combine)
          .accessibilityLabel("\(item.title), \(item.commodoreName), \(localizedToneStatus(item.tone, isKorean: objStrings.isKorean))")
          .accessibilityIdentifier("mobileHomeSummaryObjective_\(item.id)")
        }
      }
    }
    .padding(12)
    .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
  }

  private func commodoreObjectiveChips(_ chips: [MobileHomeActiveObjective]) -> some View {
    let isKorean = ObjectiveStrings.current.isKorean
    return VStack(spacing: 6) {
      ForEach(chips) { chip in
        Button {
          onOpenObjective?(chip)
        } label: {
          HStack(spacing: 8) {
            Circle()
              .fill(chip.tone.dotColor)
              .frame(width: 6, height: 6)
              .accessibilityHidden(true)
            Text(chip.title)
              .font(.caption.weight(.medium))
              .foregroundStyle(.primary)
              .lineLimit(1)
            Spacer(minLength: 4)
            if let progress = chip.progress {
              Text(progress)
                .font(.caption2.monospacedDigit())
                .foregroundStyle(.secondary)
            }
            Image(systemName: "chevron.right")
              .font(.caption2.weight(.semibold))
              .foregroundStyle(.tertiary)
              .accessibilityHidden(true)
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 7)
          .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(chip.title), \(localizedToneStatus(chip.tone, isKorean: isKorean))")
        .accessibilityIdentifier("mobileHomeObjectiveChip_\(chip.commodoreId)_\(chip.id)")
      }
    }
    .padding(.leading, 72)
    .padding(.trailing, 16)
    .padding(.bottom, 6)
  }

  private func localizedToneStatus(_ tone: MobileHomeObjectiveTone, isKorean: Bool) -> String {
    if isKorean { return tone.koreanAccessibilityStatus }
    switch tone {
    case .awaiting: return "Awaiting review"
    case .running: return "In progress"
    case .idle: return "Idle"
    }
  }
}

// MARK: - Split-Mode Left List Pane

struct MobileHomeSplitListPane<Avatar: View>: View {
  let console: MobileHomeConsoleInfo
  let commodores: [CommodoreSummary]
  let selectedCommodoreId: String?
  let activeTab: MobileHomeTab
  let isLoading: Bool
  let isRefreshing: Bool
  let errorMessage: String?
  @Binding var scrollAnchorId: String?
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let openConsoleManager: () -> Void
  let openSearch: () -> Void
  let onSelectCommodore: (CommodoreSummary) -> Void
  let onSelectTab: (MobileHomeTab) -> Void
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
  let avatar: (CommodoreSummary) -> Avatar

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        MobileHomeConsolePill(console: console, compact: true, action: openConsoleManager)
          .frame(maxWidth: .infinity, alignment: .leading)

        MobileHomeFloatingCircleButton(
          accessibilityLabel: "사령관 검색",
          accessibilityIdentifier: "mobileHomeSplitSearchButton",
          focus: .init(binding: accessibilityFocus, target: .searchButton),
          action: openSearch
        ) {
          Image(systemName: "magnifyingglass")
            .font(.system(size: 16, weight: .medium))
            .foregroundStyle(.primary)
        }
      }
      .padding(.horizontal, 12)
      .padding(.top, 10)
      .padding(.bottom, 10)

      HStack {
        Text("사령관")
          .font(.footnote.weight(.semibold))
          .foregroundStyle(.secondary)
          .accessibilityAddTraits(.isHeader)

        Spacer()

        if isRefreshing {
          ProgressView()
            .controlSize(.small)
        } else {
          Text("\(commodores.count)")
            .font(.caption)
            .foregroundStyle(.tertiary)
        }
      }
      .padding(.horizontal, 16)
      .padding(.bottom, 6)

      ScrollView {
        VStack(spacing: 2) {
          if let errorMessage, !errorMessage.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
              Text(errorMessage)
                .font(.caption)
                .foregroundStyle(.primary)
              Button("다시 시도") {
                Task { await onRefresh() }
              }
              .font(.caption.weight(.semibold))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .padding(.horizontal, 10)
            .padding(.bottom, 8)
          }

          if taskForceUnavailable {
            HStack(spacing: 8) {
              Text(TaskForceStrings().unavailableRoom).font(.caption).foregroundStyle(.primary)
              Spacer(minLength: 4)
              Button(TaskForceStrings().close) { onDismissTaskForceUnavailable?() }.font(.caption.weight(.semibold))
            }
            .padding(10)
            .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .padding(.horizontal, 10)
            .padding(.bottom, 6)
          } else if taskForcePhase == .failed {
            HStack(spacing: 8) {
              Text(TaskForceStrings().loadFailed).font(.caption).foregroundStyle(.primary)
              Spacer(minLength: 4)
              Button(TaskForceStrings().retry) { onRetryTaskForces?() }.font(.caption.weight(.semibold))
            }
            .padding(10)
            .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .padding(.horizontal, 10)
            .padding(.bottom, 6)
          }

          let faces = TaskForceHomeOrdering.mixedList(
            commodores: commodores,
            taskForces: taskForces,
            order: commodores.map(\.commodoreId)
          )
          let tfStrings = TaskForceStrings()
          let boundGeneration = taskForceGeneration
          if isLoading && faces.isEmpty {
            ProgressView()
              .frame(maxWidth: .infinity)
              .padding(.vertical, 36)
          } else if faces.isEmpty {
            VStack(spacing: 8) {
              Text("사령관이 없습니다")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(.secondary)
              Button("새로고침") {
                Task { await onRefresh() }
              }
              .font(.footnote.weight(.semibold))
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 36)
          } else {
            LazyVStack(spacing: 2) {
              ForEach(faces) { face in
                switch face {
                case .commodore(let commodore):
                  MobileHomeCommodoreRow(
                    commodore: commodore,
                    isSelected: selectedTaskForceId == nil && selectedCommodoreId == commodore.commodoreId,
                    style: .splitPane,
                    avatar: avatar
                  ) {
                    onSelectCommodore(commodore)
                  }
                  .id(face.id)
                  .accessibilityFocused(accessibilityFocus, equals: .commodoreRow(commodore.commodoreId))
                case .taskForce(let room):
                  TaskForceHomeRow(
                    room: room,
                    avatarBook: avatarBook,
                    isSelected: selectedTaskForceId == room.id,
                    strings: tfStrings,
                    onOpen: { id in onSelectTaskForce?(id, boundGeneration) }
                  )
                  .padding(.horizontal, 10)
                  .padding(.vertical, 2)
                  .id(face.id)
                }
              }
            }
            .scrollTargetLayout()
          }
        }
        .padding(.bottom, 16)
      }
      .scrollPosition(id: $scrollAnchorId, anchor: .top)
      .refreshable {
        await onRefresh()
      }

      MobileHomeBottomTabBar(
        activeTab: activeTab,
        accessibilityFocus: accessibilityFocus,
        onSelect: onSelectTab
      )
    }
    .background(MobileHomePalette.canvas)
  }
}

// MARK: - Split-Mode Right Pane Home Overview (Real Commodore & Active Objectives Data)

func recentActivityCommodores(_ roster: [CommodoreSummary]) -> [CommodoreSummary] {
  // Swift's stable sort preserves roster order for equal timestamps.
  Array(roster.filter { ($0.last?.at ?? 0) > 0 }
    .sorted { ($0.last?.at ?? 0) > ($1.last?.at ?? 0) }
    .prefix(8))
}

struct MobileHomeSplitOverviewView<Avatar: View>: View {
  let console: MobileHomeConsoleInfo
  let commodores: [CommodoreSummary]
  let session: ConsoleSessionHandle
  @ObservedObject var objectivesStore: MobileHomeObjectivesStore
  let rosterError: String?
  let isRefreshing: Bool
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let openDrawer: () -> Void
  let onSelectCommodore: (CommodoreSummary) -> Void
  let onRefresh: @MainActor () async -> Void
  let onRetryObjectives: () -> Void
  var onOpenObjectives: (() -> Void)? = nil
  var onOpenObjective: ((MobileHomeActiveObjective) -> Void)? = nil
  var attentionRows: [AttentionRow] = []
  var onSelectAttentionRow: ((AttentionRow) -> Void)? = nil
  var onOpenAllAttention: (() -> Void)? = nil
  var taskForces: [TaskForceSummary] = []
  var taskForceGeneration: UUID = UUID()
  var avatarBook: [String: MongleLook] = [:]
  var onSelectTaskForce: ((_ id: String, _ generation: UUID) -> Void)? = nil
  let avatar: (CommodoreSummary) -> Avatar

  private var attentionCommodores: [CommodoreSummary] {
    commodores.filter { item in
      item.run.phase == "error" || item.run.phase == "retrying"
    }
  }

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        MobileHomeFloatingCircleButton(
          accessibilityLabel: "메뉴 열기",
          accessibilityIdentifier: "mobileHomeSplitMenuButton",
          focus: .init(binding: accessibilityFocus, target: .menuButton),
          action: openDrawer
        ) {
          MobileHomeMenuGlyph()
        }

        Spacer()

        MobileHomeFloatingCircleButton(
          accessibilityLabel: "새로고침",
          accessibilityIdentifier: "mobileHomeSplitRefreshButton",
          action: { Task { await onRefresh() } }
        ) {
          if isRefreshing {
            ProgressView()
              .controlSize(.small)
          } else {
            Image(systemName: "arrow.clockwise")
              .font(.system(size: 16, weight: .medium))
              .foregroundStyle(.primary)
          }
        }
        .disabled(isRefreshing)
      }
      .padding(.horizontal, 20)
      .padding(.top, 10)
      .padding(.bottom, 8)

      ScrollView {
        VStack(alignment: .leading, spacing: 28) {
          if !attentionRows.isEmpty,
             let onSelectAttentionRow,
             let onOpenAllAttention {
            AttentionSplitHomeSummaryView(
              rows: attentionRows,
              onSelectRow: onSelectAttentionRow,
              onOpenAll: onOpenAllAttention
            )
          }

          overviewSection(
            title: "확인이 필요한 사령관",
            dotColor: attentionCommodores.isEmpty
              ? .secondary
              : Color(red: 0.86, green: 0.24, blue: 0.24),
            items: attentionCommodores,
            emptyMessage: "확인할 항목이 없습니다."
          )

          activeObjectivesSection

          recentMixedSection
        }
        .padding(.horizontal, 24)
        .padding(.top, 12)
        .padding(.bottom, 32)
      }
      .refreshable {
        await onRefresh()
      }
    }
    .background(MobileHomePalette.canvas)
  }

  private var activeObjectivesSection: some View {
    let loadedItems: [MobileHomeActiveObjective]? = {
      if case .loaded(let items) = objectivesStore.state { return items }
      return nil
    }()

    return VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        Text("진행 중인 목표")
          .font(.subheadline.weight(.bold))
          .foregroundStyle(.primary)
          .accessibilityAddTraits(.isHeader)

        if let loadedItems, !loadedItems.isEmpty {
          Text("\(loadedItems.count)")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(MobileHomePalette.subtleFill, in: Capsule())
        }

        Spacer(minLength: 8)

        if session.accessGrade == .full, let onOpenObjectives {
          let isKorean = ObjectiveStrings.current.isKorean
          Button(isKorean ? "플로우" : "Flow", action: onOpenObjectives)
            .font(.caption.weight(.semibold))
            .accessibilityLabel(isKorean ? "전체 목표" : "All objectives")
            .accessibilityIdentifier("mobileHomeSplitAllObjectivesButton")
        }
      }

      Divider()
        .overlay(MobileHomePalette.hairline)

      switch objectivesStore.state {
      case .unavailable:
        Text("모니터링 세션에서는 진행 중인 목표를 조회할 수 없습니다.")
          .font(.subheadline)
          .foregroundStyle(.secondary)
          .padding(.vertical, 6)
          .accessibilityIdentifier("mobileHomeSplitObjectivesUnavailable")

      case .loading:
        HStack(spacing: 10) {
          ProgressView()
            .controlSize(.small)
          Text("진행 중인 목표를 불러오는 중...")
            .font(.subheadline)
            .foregroundStyle(.secondary)
        }
        .padding(.vertical, 8)
        .accessibilityIdentifier("mobileHomeSplitObjectivesLoading")

      case .failed(let message):
        VStack(alignment: .leading, spacing: 8) {
          Text(message)
            .font(.subheadline)
            .foregroundStyle(.primary)
          Button("다시 시도") {
            if rosterError != nil {
              Task { await onRefresh() }
            } else {
              onRetryObjectives()
            }
          }
          .font(.subheadline.weight(.semibold))
          .accessibilityIdentifier("mobileHomeSplitObjectivesRetryButton")
        }
        .padding(.vertical, 6)
        .accessibilityIdentifier("mobileHomeSplitObjectivesError")

      case .loaded(let items):
        if let partialError = objectivesStore.partialError {
          HStack(spacing: 8) {
            Text(partialError)
              .font(.caption)
              .foregroundStyle(.secondary)
            Spacer(minLength: 4)
            Button("다시 시도") {
              onRetryObjectives()
            }
            .font(.caption.weight(.semibold))
            .accessibilityIdentifier("mobileHomeSplitObjectivesRetryButton")
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }

        if items.isEmpty {
          Text("진행 중인 목표가 없습니다.")
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .padding(.vertical, 6)
            .accessibilityIdentifier("mobileHomeSplitObjectivesEmpty")
        } else {
          VStack(spacing: 6) {
            ForEach(items) { item in
              activeObjectiveRow(item)
            }
          }
        }
      }
    }
  }

  private func activeObjectiveRow(_ item: MobileHomeActiveObjective) -> some View {
    Button {
      onOpenObjective?(item)
    } label: {
      HStack(alignment: .center, spacing: 12) {
        Circle()
          .fill(item.tone.dotColor)
          .frame(width: 8, height: 8)
          .accessibilityHidden(true)

        VStack(alignment: .leading, spacing: 2) {
          Text(item.title)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.primary)
            .lineLimit(2)

          Text(item.commodoreName)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if let progress = item.progress {
          Text(progress)
            .font(.caption.monospacedDigit().weight(.medium))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(MobileHomePalette.subtleFill, in: Capsule())
        }

        Image(systemName: "chevron.right")
          .font(.caption.weight(.semibold))
          .foregroundStyle(.tertiary)
          .accessibilityHidden(true)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 0.75)
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(objectiveAccessibilityLabel(item))
    .accessibilityIdentifier("mobileHomeSplitObjectiveRow_\(item.id)")
  }

  private func objectiveAccessibilityLabel(_ item: MobileHomeActiveObjective) -> String {
    var parts = [item.title, item.commodoreName, item.tone.koreanAccessibilityStatus]
    if let progress = item.progress {
      parts.append("진척 \(progress)")
    }
    return parts.joined(separator: ", ")
  }

  private var recentMixedSection: some View {
    let recent = TaskForceHomeOrdering.recentMixed(commodores: commodores, taskForces: taskForces)
    let tfStrings = TaskForceStrings()
    let boundGeneration = taskForceGeneration
    return VStack(alignment: .leading, spacing: 10) {
      Text("최근 활동")
        .font(.subheadline.weight(.bold))
        .foregroundStyle(.primary)
        .accessibilityAddTraits(.isHeader)

      Divider()
        .overlay(MobileHomePalette.hairline)

      if recent.isEmpty {
        Text("최근 대화가 없습니다.")
          .font(.subheadline)
          .foregroundStyle(.secondary)
          .padding(.vertical, 6)
      } else {
        VStack(spacing: 4) {
          ForEach(recent) { face in
            switch face {
            case .commodore(let commodore):
              MobileHomeCommodoreRow(
                commodore: commodore,
                isSelected: false,
                style: .splitPane,
                avatar: avatar
              ) {
                onSelectCommodore(commodore)
              }
            case .taskForce(let room):
              TaskForceHomeRow(
                room: room,
                avatarBook: avatarBook,
                isSelected: false,
                strings: tfStrings,
                onOpen: { id in onSelectTaskForce?(id, boundGeneration) }
              )
              .padding(.horizontal, 8)
            }
          }
        }
        .padding(.horizontal, -8)
      }
    }
  }

  private func overviewSection(
    title: String,
    dotColor: Color?,
    items: [CommodoreSummary],
    emptyMessage: String
  ) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        if let dotColor {
          Circle()
            .fill(dotColor)
            .frame(width: 7, height: 7)
            .accessibilityHidden(true)
        }
        Text(title)
          .font(.subheadline.weight(.bold))
          .foregroundStyle(.primary)
          .accessibilityAddTraits(.isHeader)
      }

      Divider()
        .overlay(MobileHomePalette.hairline)

      if items.isEmpty {
        Text(emptyMessage)
          .font(.subheadline)
          .foregroundStyle(.secondary)
          .padding(.vertical, 6)
      } else {
        VStack(spacing: 4) {
          ForEach(items) { commodore in
            MobileHomeCommodoreRow(
              commodore: commodore,
              isSelected: false,
              style: .splitPane,
              avatar: avatar
            ) {
              onSelectCommodore(commodore)
            }
          }
        }
        .padding(.horizontal, -8)
      }
    }
  }
}

// MARK: - Conversation Shell (Home Owns Header, Back & Tabs; Body Is Injected)

struct MobileHomeConversationShellView<Avatar: View, ConversationContent: View>: View {
  let consoleId: String
  let commodore: CommodoreSummary
  let isSplit: Bool
  var showBody = true
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let openDrawer: () -> Void
  let onBack: () -> Void
  let avatar: (CommodoreSummary) -> Avatar
  let conversationContent: (_ consoleId: String, _ commodoreId: String, _ onBack: @escaping () -> Void) -> ConversationContent

  var body: some View {
    VStack(spacing: 0) {
      conversationHeader
      if showBody {
        conversationContent(consoleId, commodore.commodoreId, onBack)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        Spacer(minLength: 0)
      }
    }
    .background(MobileHomePalette.canvas)
  }

  private var conversationHeader: some View {
    let status = commodore.statusDisplay
    return HStack(alignment: .top, spacing: 10) {
      MobileHomeFloatingCircleButton(
        accessibilityLabel: isSplit ? "홈 개요로 돌아가기" : "홈으로 돌아가기",
        accessibilityIdentifier: isSplit ? "mobileHomeConversationOverviewButton" : "mobileHomeConversationBackButton",
        action: onBack
      ) {
        Image(systemName: "chevron.left")
          .font(.system(size: 16, weight: .semibold))
          .foregroundStyle(.primary)
      }

      Spacer(minLength: 8)

      VStack(spacing: 4) {
        avatar(commodore)
          .frame(width: 44, height: 44)
          .accessibilityHidden(true)

        HStack(spacing: 5) {
          if status.tone == .working || status.tone == .warning || status.tone == .error {
            Circle()
              .fill(MobileHomeFormatting.toneColor(status.tone))
              .frame(width: 6, height: 6)
              .accessibilityHidden(true)
          }
          Text(commodore.displayName)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.primary)
            .lineLimit(1)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 5)
        .background(MobileHomePalette.elevatedSurface, in: Capsule())
        .overlay(
          Capsule()
            .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
        )
      }
      .accessibilityElement(children: .combine)
      .accessibilityLabel("\(commodore.displayName), \(status.text)")
      .accessibilityAddTraits(.isHeader)
      .accessibilityIdentifier("mobileHomeConversationHeaderTitle")
      .accessibilityFocused(accessibilityFocus, equals: .conversationHeader)
      .accessibilityAction(.escape, onBack)

      Spacer(minLength: 8)

      if isSplit {
        Color.clear
          .frame(width: 44, height: 44)
          .accessibilityHidden(true)
      } else {
        MobileHomeFloatingCircleButton(
          accessibilityLabel: "메뉴 열기",
          accessibilityIdentifier: "mobileHomeConversationMenuButton",
          focus: .init(binding: accessibilityFocus, target: .conversationMenuButton),
          action: openDrawer
        ) {
          MobileHomeMenuGlyph()
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 8)
    .padding(.bottom, 8)
  }
}

// MARK: - More Tools Screen (Real Capabilities Only)

private struct ArchiveMenuRows<Rows: View>: View {
  @ObservedObject var assembler: ArchiveSearchHomeAssembler
  @ViewBuilder let rows: (Int) -> Rows

  var body: some View {
    if !assembler.isRetired, assembler.searchStore.accessContext.canReadAndAct {
      rows(assembler.archiveBadgeCount)
    }
  }
}

struct MobileHomeMoreView: View {
  var archiveSearch: ArchiveSearchHomeAssembler? = nil
  let console: MobileHomeConsoleInfo
  let commodoreCount: Int
  let isSplit: Bool
  let isRefreshing: Bool
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let openDrawer: () -> Void
  let openSearch: () -> Void
  let openConsoleManager: () -> Void
  let onRefresh: @MainActor () async -> Void

  var body: some View {
    VStack(spacing: 0) {
      if !isSplit {
        HStack(spacing: 10) {
          MobileHomeFloatingCircleButton(
            accessibilityLabel: "메뉴 열기",
            accessibilityIdentifier: "mobileHomeMoreMenuButton",
            focus: .init(binding: accessibilityFocus, target: .menuButton),
            action: openDrawer
          ) {
            MobileHomeMenuGlyph()
          }
          Spacer(minLength: 4)
          MobileHomeConsolePill(console: console, action: openConsoleManager)
          Spacer(minLength: 4)
          Color.clear
            .frame(width: 44, height: 44)
            .accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 6)
      }

      ScrollView {
        VStack(alignment: .leading, spacing: 24) {
          Text("더보기")
            .font(.system(.title2, design: .default, weight: .bold))
            .foregroundStyle(.primary)
            .accessibilityAddTraits(.isHeader)
            .padding(.top, isSplit ? 16 : 8)

          // Connected console summary
          VStack(alignment: .leading, spacing: 10) {
            Text("연결된 콘솔")
              .font(.footnote.weight(.semibold))
              .foregroundStyle(.secondary)
              .accessibilityAddTraits(.isHeader)

            VStack(alignment: .leading, spacing: 10) {
              HStack(spacing: 12) {
                Text(console.monogram)
                  .font(.subheadline.weight(.semibold))
                  .foregroundStyle(.white)
                  .frame(width: 36, height: 36)
                  .background(MobileHomePalette.monogramBadge, in: Circle())

                VStack(alignment: .leading, spacing: 2) {
                  HStack(spacing: 6) {
                    Text(console.displayLabel)
                      .font(.body.weight(.semibold))
                      .foregroundStyle(.primary)
                      .lineLimit(1)

                    if let grade = console.accessGrade {
                      Text(grade.koreanLabel)
                        .font(.caption2.weight(.medium))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(MobileHomePalette.subtleFill, in: Capsule())
                        .foregroundStyle(.secondary)
                    }
                  }

                  HStack(spacing: 6) {
                    Circle()
                      .fill(console.status.dotColor)
                      .frame(width: 7, height: 7)
                    Text("\(console.status.koreanLabel) · 사령관 \(commodoreCount)명")
                      .font(.footnote)
                      .foregroundStyle(.secondary)
                  }
                }
                Spacer(minLength: 0)
              }

              if let updatedAt = console.lastUpdatedAt {
                Divider()
                  .overlay(MobileHomePalette.hairline)
                Text("최근 갱신: \(updatedAt.formatted(date: .omitted, time: .standard))")
                  .font(.caption)
                  .foregroundStyle(.tertiary)
              }
            }
            .padding(16)
            .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
            )
          }

          // Real actions
          VStack(alignment: .leading, spacing: 10) {
            Text("도구")
              .font(.footnote.weight(.semibold))
              .foregroundStyle(.secondary)
              .accessibilityAddTraits(.isHeader)

            VStack(spacing: 0) {
              if let archiveSearch {
                ArchiveMenuRows(assembler: archiveSearch) { count in
                  let strings = ArchiveSearchStrings.current
                  moreActionRow(
                    icon: "magnifyingglass",
                    title: strings.isKorean ? "전체 검색" : "Global search",
                    subtitle: strings.isKorean ? "사령관, 태스크포스, 목표 찾기" : "Find Commodores, Task Forces and Objectives",
                    accessibilityIdentifier: "mobileHomeGlobalSearchRow",
                    action: { archiveSearch.presentGlobalSearch(from: .more) }
                  )
                  Divider().padding(.leading, 52)
                  moreActionRow(
                    icon: "archivebox",
                    title: strings.archiveTitle,
                    subtitle: strings.isKorean ? "보관한 목표 보기 및 복원" : "View and restore archived Objectives",
                    badge: count,
                    accessibilityIdentifier: "mobileHomeArchiveRow",
                    action: { archiveSearch.presentArchive(from: .more) }
                  )
                  Divider().padding(.leading, 52)
                }
              }
              moreActionRow(
                icon: "magnifyingglass",
                title: "사령관 검색",
                subtitle: "이름이나 최근 대화 내용으로 빠르게 이동",
                accessibilityIdentifier: "mobileHomeMoreSearchRow",
                action: openSearch
              )
              .accessibilityFocused(accessibilityFocus, equals: .moreSearch)

              Divider()
                .overlay(MobileHomePalette.hairline)
                .padding(.leading, 52)

              moreActionRow(
                icon: "server.rack",
                title: "콘솔 관리",
                subtitle: "연결 전환 및 콘솔 설정",
                accessibilityIdentifier: "mobileHomeMoreConsoleRow",
                action: openConsoleManager
              )

              Divider()
                .overlay(MobileHomePalette.hairline)
                .padding(.leading, 52)

              moreActionRow(
                icon: "arrow.clockwise",
                title: "목록 새로고침",
                subtitle: isRefreshing ? "사령관 상태를 업데이트하는 중..." : "최신 사령관 목록과 상태를 가져옵니다",
                isBusy: isRefreshing,
                accessibilityIdentifier: "mobileHomeMoreRefreshRow",
                action: { Task { await onRefresh() } }
              )
            }
            .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
            )
          }
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 32)
      }
      .refreshable {
        await onRefresh()
      }
    }
    .background(MobileHomePalette.canvas)
  }

  private func moreActionRow(
    icon: String,
    title: String,
    subtitle: String,
    isBusy: Bool = false,
    badge: Int = 0,
    accessibilityIdentifier: String,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 14) {
        Group {
          if isBusy {
            ProgressView()
              .controlSize(.small)
          } else {
            Image(systemName: icon)
              .font(.system(size: 16, weight: .medium))
              .foregroundStyle(.primary)
          }
        }
        .frame(width: 24, height: 24)
        .accessibilityHidden(true)

        VStack(alignment: .leading, spacing: 2) {
          Text(title)
            .font(.body.weight(.medium))
            .foregroundStyle(.primary)
          Text(subtitle)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if badge > 0 {
          Text(badge.formatted())
            .font(.caption.weight(.semibold).monospacedDigit())
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(MobileHomePalette.subtleFill, in: Capsule())
        }
        Image(systemName: "chevron.right")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(.tertiary)
          .accessibilityHidden(true)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 14)
      .contentShape(Rectangle())
    }
    .buttonStyle(MobileHomeRowPressStyle())
    .disabled(isBusy)
    .accessibilityIdentifier(accessibilityIdentifier)
  }
}

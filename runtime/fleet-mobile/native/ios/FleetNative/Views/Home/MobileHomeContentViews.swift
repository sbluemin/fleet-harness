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
  var onOpenAllAttention: (() -> Void)? = nil
  var taskForces: [TaskForceSummary] = []
  var taskForceGeneration: UUID = UUID()
  var taskForcePhase: TaskForceDirectoryState.Phase = .hidden
  var taskForceUnavailable: Bool = false
  var avatarBook: [String: MongleLook] = [:]
  var onSelectTaskForce: ((_ id: String, _ generation: UUID) -> Void)? = nil
  var onRetryTaskForces: (() -> Void)? = nil
  var onDismissTaskForceUnavailable: (() -> Void)? = nil
  var onOpenSearch: (() -> Void)? = nil
  var onOpenCreate: (() -> Void)? = nil
  var admiralEnabled: Bool = false
  var admiralStore: AdmiralStore? = nil
  var isAdmiralSelected: Bool = false
  var onOpenAdmiral: (() -> Void)? = nil
  let avatar: (CommodoreSummary) -> Avatar

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  @Environment(\.commodoreSidebar) private var sidebar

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

          if admiralEnabled, let admiralStore, let onOpenAdmiral {
            AdmiralHomeEntryCardHost(
              store: admiralStore,
              isSelected: isAdmiralSelected,
              onOpen: onOpenAdmiral
            )
            .padding(.horizontal, 16)
            .padding(.bottom, 18)
          }

          ComputerUseStatus()
            .padding(.horizontal, 16)
            .padding(.bottom, 12)

          if !attentionRows.isEmpty,
             let onOpenAllAttention {
            AttentionHomeSummaryView(
              rows: attentionRows,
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

          if canBrowseObjectives, activeObjectives.contains(where: { $0.tone != .idle }) {
            activeObjectivesSummaryCard
              .padding(.horizontal, 16)
              .padding(.bottom, 20)
          }

          // With nothing loaded the list itself says why it is empty.
          if let errorMessage, !errorMessage.isEmpty, !commodores.isEmpty {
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
    VStack(spacing: 6) {
      if dynamicTypeSize.isAccessibilitySize {
        MobileHomeConsolePill(console: console, action: openConsoleManager)
      }
      navigationActions(separateConsole: dynamicTypeSize.isAccessibilitySize)
    }
    .padding(.horizontal, 16)
    .padding(.top, 8)
    .padding(.bottom, 6)
  }

  @ViewBuilder
  private var searchButton: some View {
    if let onOpenSearch {
      MobileHomeFloatingCircleButton(
        accessibilityLabel: FleetAppLanguage.isKorean ? "전체 검색" : "Search",
        accessibilityIdentifier: "mobileHomeSearchButton",
        action: onOpenSearch
      ) {
        Image(systemName: "magnifyingglass")
          .font(.system(size: 17, weight: .semibold))
          .foregroundStyle(FleetPalette.text)
      }
    }
  }

  private func navigationActions(separateConsole: Bool) -> some View {
    let openFlow = canBrowseObjectives ? onOpenObjectives : nil
    return HStack(spacing: onOpenSearch == nil ? 10 : 6) {
      MobileHomeFloatingCircleButton(
        accessibilityLabel: FleetAppLanguage.isKorean ? "메뉴 열기" : "Open menu",
        accessibilityIdentifier: "mobileHomeMenuButton",
        focus: .init(binding: accessibilityFocus, target: .menuButton),
        action: openDrawer
      ) {
        MobileHomeMenuGlyph()
      }

      if separateConsole {
        Spacer(minLength: 4)
      } else {
        MobileHomeConsolePill(console: console, compact: onOpenSearch != nil, action: openConsoleManager)
          .frame(maxWidth: .infinity)
      }

      if let openFlow {
        flowButton(expanded: separateConsole, action: openFlow)
      }
      searchButton
      if let onOpenCreate {
        MobileHomeFloatingCircleButton(
          accessibilityLabel: FleetAppLanguage.isKorean ? "새로 만들기" : "New",
          accessibilityIdentifier: "mobileHomeCreateButton",
          action: onOpenCreate
        ) {
          Image(systemName: "plus")
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(FleetPalette.text)
        }
      } else if onOpenSearch == nil && openFlow == nil {
        // Balances the floating header without exposing non-existent actions.
        Color.clear
          .frame(width: 44, height: 44)
          .accessibilityHidden(true)
      }
    }
  }

  @ViewBuilder
  private func flowButton(expanded: Bool, action: @escaping () -> Void) -> some View {
    let isKorean = ObjectiveStrings.current.isKorean
    let label = isKorean ? "전체 목표" : "All objectives"
    let focus = MobileHomeChromeFocus(binding: accessibilityFocus, target: .flowButton)
    if expanded {
      MobileHomeChromeButton(action: action, identifier: "mobileHomeFlowButton", name: label, focus: focus) {
        HStack(spacing: 5) {
          Image(systemName: "square.stack")
            .font(.system(size: 13, weight: .semibold))
            .accessibilityHidden(true)
          Text(isKorean ? "플로우" : "Flow")
            .fleetFont(.caption1, weight: .semibold)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
        }
        .foregroundStyle(FleetPalette.text)
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(minHeight: 44)
        .background(FleetPalette.capsule, in: Capsule())
        .overlay(Capsule().strokeBorder(MobileHomePalette.strongHairline, lineWidth: 1))
        .shadow(color: MobileHomePalette.floatingShadow, radius: 10, x: 0, y: 2)
      }
      .buttonStyle(MobileHomePressScaleStyle())
    } else {
      MobileHomeFloatingCircleButton(
        accessibilityLabel: label,
        accessibilityIdentifier: "mobileHomeFlowButton",
        focus: focus,
        action: action
      ) {
        Image(systemName: "square.stack")
          .font(.system(size: 17, weight: .semibold))
          .foregroundStyle(FleetPalette.text)
      }
    }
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
            .fleetFont(.title2, weight: .bold)
            .foregroundStyle(FleetPalette.text)
            .multilineTextAlignment(.center)
            .lineLimit(2)

          Text(MobileHomeFormatting.previewText(for: selectedCommodore))
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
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
      .accessibilityHint(FleetAppLanguage.isKorean ? "대화로 돌아갑니다" : "Returns to conversation")
      .accessibilityIdentifier("mobileHomeRestoredHero")
    } else {
      VStack(spacing: 6) {
        Text(console.displayLabel)
          .fleetFont(.title2, weight: .bold)
          .foregroundStyle(FleetPalette.text)
          .multilineTextAlignment(.center)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
          .fixedSize(horizontal: false, vertical: true)

        Text(
          isLoading && commodores.isEmpty
            ? (FleetAppLanguage.isKorean ? "불러오는 중" : "Loading")
            : (FleetAppLanguage.isKorean ? "사령관 · \(commodores.count)" : "Commodores · \(commodores.count)")
        )
        .fleetFont(.subheadline)
        .foregroundStyle(FleetPalette.secondary)
        .lineLimit(1)
        .minimumScaleFactor(0.7)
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
            .fleetFont(.subheadline, weight: .bold)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)

          Text(preview)
            .fleetFont(.footnote)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        Image(systemName: "chevron.right")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(FleetPalette.tertiary)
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
    .accessibilityLabel(
      FleetAppLanguage.isKorean
        ? "\(commodore.displayName) 대화 이어가기, \(preview)"
        : "Resume \(commodore.displayName) conversation, \(preview)"
    )
    .accessibilityIdentifier("mobileHomeReturnCard")
    .accessibilityFocused(accessibilityFocus, equals: .returnCard)
  }

  private var sectionHeader: some View {
    HStack {
      Text(FleetAppLanguage.isKorean ? "사령관" : "Commodores")
        .fleetFont(.footnote, weight: .semibold)
        .foregroundStyle(FleetPalette.secondary)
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
    let faces = sidebar.faces(commodores, taskForces)
    let tfStrings = TaskForceStrings()
    let boundGeneration = taskForceGeneration
    if isLoading && faces.isEmpty {
      VStack(spacing: 12) {
        ProgressView()
        Text(FleetAppLanguage.isKorean ? "사령관 목록을 불러오는 중..." : "Loading Commodores...")
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.secondary)
      }
      .frame(maxWidth: .infinity)
      .padding(.vertical, 48)
    } else if faces.isEmpty {
      MobileHomeEmptyRoster(errorMessage: errorMessage, onCreate: onOpenCreate, onRefresh: onRefresh)
        .padding(.horizontal, 28)
        .padding(.vertical, 48)
    } else {
      let chipsByOwner = activeObjectivesByCommodore
      LazyVStack(spacing: 2) {
        CommodoreSidebarFailureNotice()
        CommodoreSidebarRows(faces: faces) { face in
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
              .commodoreRowMenu(commodore.commodoreId)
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
            .commodoreRowMenu(room.id, isCommodore: false)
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
        .fleetFont(.footnote)
        .foregroundStyle(FleetPalette.text)
        .frame(maxWidth: .infinity, alignment: .leading)
      Button(actionTitle, action: action)
        .fleetFont(.footnote, weight: .semibold)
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
        .foregroundStyle(FleetPalette.coral)
        .padding(.top, 2)
        .accessibilityHidden(true)

      VStack(alignment: .leading, spacing: 6) {
        Text(message)
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.text)

        Button(FleetAppLanguage.isKorean ? "다시 시도" : "Retry") {
          Task { await onRefresh() }
        }
        .fleetFont(.subheadline, weight: .semibold)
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
    let running = activeObjectives.filter { $0.tone == .running }
    let reviews = activeObjectives.filter(\.needsReview)
    let previewItems = Array(running.prefix(maxSummaryItems))
    return VStack(alignment: .leading, spacing: 8) {
      let headerLayout = dynamicTypeSize.isAccessibilitySize
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
        : AnyLayout(HStackLayout(spacing: 6))
      headerLayout {
        Text(objStrings.isKorean ? "진행 중 \(running.count)" : "Active \(running.count)")
          .fleetFont(.footnote, weight: .semibold)
          .foregroundStyle(FleetPalette.aurora)
        HStack(spacing: 6) {
          Text(objStrings.isKorean ? "검토 대기 \(reviews.count)" : "Review \(reviews.count)")
            .fleetFont(.footnote, weight: .semibold)
            .foregroundStyle(FleetPalette.apex)
          Spacer(minLength: 4)
          if let onOpenObjectives {
            Button(objStrings.isKorean ? "플로우" : "Flow", action: onOpenObjectives)
              .tint(FleetPalette.text)
              .fleetFont(.caption1, weight: .semibold)
              .accessibilityLabel(objStrings.isKorean ? "전체 목표" : "All objectives")
              .accessibilityIdentifier("mobileHomeSummaryAllObjectivesButton")
          }
        }
      }

      VStack(spacing: 6) {
        ForEach(previewItems) { item in
          Button {
            onOpenObjective?(item)
          } label: {
            Group {
              if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 6) {
                  HStack(alignment: .top, spacing: 8) {
                    Circle()
                      .fill(item.tone.dotColor)
                      .frame(width: 7, height: 7)
                      .padding(.top, 8)
                      .accessibilityHidden(true)
                    SwarmTitleView(item.title, mode: item.executionMode, textStyle: .footnote)
                      .fleetFont(.footnote, weight: .semibold)
                      .foregroundStyle(FleetPalette.text)
                      .multilineTextAlignment(.leading)
                      .lineLimit(nil)
                      .fixedSize(horizontal: false, vertical: true)
                  }
                  HStack(spacing: 8) {
                    if let progress = item.progress {
                      Text(progress)
                        .fleetFont(.caption2)
                        .monospacedDigit()
                        .foregroundStyle(FleetPalette.secondary)
                    }
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right")
                      .font(.caption2.weight(.semibold))
                      .foregroundStyle(FleetPalette.tertiary)
                      .accessibilityHidden(true)
                  }
                }
              } else {
                HStack(spacing: 8) {
                  Circle()
                    .fill(item.tone.dotColor)
                    .frame(width: 7, height: 7)
                    .accessibilityHidden(true)
                  SwarmTitleView(item.title, mode: item.executionMode, textStyle: .footnote)
                    .fleetFont(.footnote, weight: .semibold)
                    .foregroundStyle(FleetPalette.text)
                    .lineLimit(1)
                  Spacer(minLength: 4)
                  if let progress = item.progress {
                    Text(progress)
                      .fleetFont(.caption2)
                      .monospacedDigit()
                      .foregroundStyle(FleetPalette.secondary)
                  }
                  Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(FleetPalette.tertiary)
                    .accessibilityHidden(true)
                }
              }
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
          .accessibilityLabel(
            (item.isSwarm ? "\(SwarmGlyphStrings.accessibilityLabel(isKorean: objStrings.isKorean)), " : "")
              + "\(item.title), \(item.commodoreName), \(localizedToneStatus(item.tone, isKorean: objStrings.isKorean))"
          )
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
            Text(chip.statusLabel(ko: isKorean))
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(chip.statusColor)
              .padding(.horizontal, 7)
              .padding(.vertical, 3)
              .background(chip.statusColor.opacity(0.12), in: Capsule())
              .fixedSize()
            SwarmTitleView(chip.title, mode: chip.executionMode, textStyle: .caption1)
              .fleetFont(.caption1, weight: .medium)
              .foregroundStyle(FleetPalette.text)
              .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
            Spacer(minLength: 4)
            if let progress = chip.progress {
              if let fraction = chip.missionFraction {
                ObjectiveProgressRing(fraction: fraction, color: chip.statusColor)
              }
              Text(progress)
                .fleetFont(.caption2)
                .monospacedDigit()
                .foregroundStyle(FleetPalette.secondary)
            }
            Image(systemName: "chevron.right")
              .font(.caption2.weight(.semibold))
              .foregroundStyle(FleetPalette.tertiary)
              .accessibilityHidden(true)
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 7)
          .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(
          (chip.isSwarm ? "\(SwarmGlyphStrings.accessibilityLabel(isKorean: isKorean)), " : "")
            + "\(chip.title), \(chip.statusLabel(ko: isKorean))"
        )
        .accessibilityIdentifier("mobileHomeObjectiveChip_\(chip.commodoreId)_\(chip.id)")
      }
    }
    .padding(.leading, dynamicTypeSize.isAccessibilitySize ? 16 : 72)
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
  var onOpenCreate: (() -> Void)? = nil
  var admiralEnabled: Bool = false
  var admiralStore: AdmiralStore? = nil
  var isAdmiralSelected: Bool = false
  var onOpenAdmiral: (() -> Void)? = nil
  let avatar: (CommodoreSummary) -> Avatar

  @Environment(\.commodoreSidebar) private var sidebar

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        MobileHomeConsolePill(console: console, compact: true, action: openConsoleManager)
          .frame(maxWidth: .infinity, alignment: .leading)

        if let onOpenCreate {
          let isKorean = ArchiveSearchStrings.current.isKorean
          MobileHomeFloatingCircleButton(
            accessibilityLabel: isKorean ? "새로 만들기" : "New",
            accessibilityIdentifier: "mobileHomeSplitCreateButton",
            action: onOpenCreate
          ) {
            Image(systemName: "plus")
              .font(.system(size: 16, weight: .semibold))
              .foregroundStyle(FleetPalette.text)
          }
        }

        MobileHomeFloatingCircleButton(
          accessibilityLabel: FleetAppLanguage.isKorean ? "사령관 검색" : "Search Commodores",
          accessibilityIdentifier: "mobileHomeSplitSearchButton",
          focus: .init(binding: accessibilityFocus, target: .searchButton),
          action: openSearch
        ) {
          Image(systemName: "magnifyingglass")
            .font(.system(size: 16, weight: .medium))
            .foregroundStyle(FleetPalette.text)
        }
      }
      .padding(.horizontal, 12)
      .padding(.top, 10)
      .padding(.bottom, 10)

      HStack {
        Text(FleetAppLanguage.isKorean ? "사령관" : "Commodores")
          .fleetFont(.footnote, weight: .semibold)
          .foregroundStyle(FleetPalette.secondary)
          .accessibilityAddTraits(.isHeader)

        Spacer()

        if isRefreshing {
          ProgressView()
            .controlSize(.small)
        } else {
          Text("\(commodores.count)")
            .fleetFont(.caption1)
            .foregroundStyle(FleetPalette.tertiary)
        }
      }
      .padding(.horizontal, 16)
      .padding(.bottom, 6)

      ScrollView {
        VStack(spacing: 2) {
          if admiralEnabled, let admiralStore, let onOpenAdmiral {
            AdmiralDrawerEntryRowHost(
              store: admiralStore,
              isSelected: isAdmiralSelected,
              onOpen: onOpenAdmiral,
              onCloseDrawer: {}
            )
            .padding(.bottom, 8)
          }

          if let errorMessage, !errorMessage.isEmpty, !commodores.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
              Text(errorMessage)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.text)
              Button(FleetAppLanguage.isKorean ? "다시 시도" : "Retry") {
                Task { await onRefresh() }
              }
              .fleetFont(.caption1, weight: .semibold)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .padding(.horizontal, 10)
            .padding(.bottom, 8)
          }

          if taskForceUnavailable {
            HStack(spacing: 8) {
              Text(TaskForceStrings().unavailableRoom).fleetFont(.caption1).foregroundStyle(FleetPalette.text)
              Spacer(minLength: 4)
              Button(TaskForceStrings().close) { onDismissTaskForceUnavailable?() }.fleetFont(.caption1, weight: .semibold)
            }
            .padding(10)
            .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .padding(.horizontal, 10)
            .padding(.bottom, 6)
          } else if taskForcePhase == .failed {
            HStack(spacing: 8) {
              Text(TaskForceStrings().loadFailed).fleetFont(.caption1).foregroundStyle(FleetPalette.text)
              Spacer(minLength: 4)
              Button(TaskForceStrings().retry) { onRetryTaskForces?() }.fleetFont(.caption1, weight: .semibold)
            }
            .padding(10)
            .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .padding(.horizontal, 10)
            .padding(.bottom, 6)
          }

          let faces = sidebar.faces(commodores, taskForces)
          let tfStrings = TaskForceStrings()
          let boundGeneration = taskForceGeneration
          if isLoading && faces.isEmpty {
            ProgressView()
              .frame(maxWidth: .infinity)
              .padding(.vertical, 36)
          } else if faces.isEmpty {
            MobileHomeEmptyRoster(errorMessage: errorMessage, onCreate: onOpenCreate, onRefresh: onRefresh)
              .padding(.horizontal, 14)
              .padding(.vertical, 36)
          } else {
            LazyVStack(spacing: 2) {
              CommodoreSidebarFailureNotice()
              CommodoreSidebarRows(faces: faces, inset: 16) { face in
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
                  .commodoreRowMenu(commodore.commodoreId)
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
                  .commodoreRowMenu(room.id, isCommodore: false)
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

/// Console `SideBarStarter`: a list that could not be read is not an empty one, so it only offers another try.
private struct MobileHomeEmptyRoster: View {
  let errorMessage: String?
  let onCreate: (() -> Void)?
  let onRefresh: @MainActor () async -> Void

  var body: some View {
    let ko = FleetAppLanguage.isKorean
    let failure = errorMessage.flatMap { $0.isEmpty ? nil : $0 }
    VStack(spacing: 12) {
      Image(systemName: failure == nil ? "person.2" : "exclamationmark.triangle")
        .font(.system(size: 28, weight: .light))
        .foregroundStyle(failure == nil ? FleetPalette.tertiary : FleetPalette.coral)
        .accessibilityHidden(true)

      Text(failure != nil
        ? (ko ? "사령관 목록을 불러오지 못했어요" : "Couldn't load the commodore list")
        : onCreate == nil ? (ko ? "아직 사령관이 없어요" : "No commodores yet")
        : (ko ? "첫 사령관을 만들어 보세요" : "Create your first commodore"))
        .fleetFont(.headline)
        .foregroundStyle(FleetPalette.text)
        .multilineTextAlignment(.center)

      if let detail = failure ?? (onCreate == nil ? nil : ko
        ? "사령관이 세션을 묶어 줘요. 만든 뒤에 작전 구역을 추가해 주세요."
        : "A commodore holds your sessions. After you create one, add Theaters to it.") {
        Text(detail)
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.secondary)
          .multilineTextAlignment(.center)
      }

      if failure == nil, let onCreate {
        Button(action: onCreate) {
          Text(ko ? "새 사령관" : "New commodore")
            .fleetFont(.subheadline, weight: .semibold)
            .foregroundStyle(FleetPalette.inverse)
            .padding(.horizontal, 20)
            .frame(minHeight: 44)
            .background(FleetPalette.text, in: Capsule())
        }
        .buttonStyle(MobileHomePressScaleStyle())
        .padding(.top, 4)
        .accessibilityIdentifier("mobileHomeEmptyCreateButton")
      }

      Button {
        Task { await onRefresh() }
      } label: {
        Text(failure == nil ? (ko ? "새로고침" : "Refresh") : (ko ? "다시 시도" : "Retry"))
          .fleetFont(.subheadline, weight: .semibold)
          .padding(.horizontal, 18)
          .frame(minHeight: 44)
          .background(MobileHomePalette.subtleFill, in: Capsule())
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("mobileHomeEmptyRefreshButton")
    }
    .frame(maxWidth: .infinity)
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
  var attentionProjection: AttentionProjection?
  var onSelectAttention: ((AttentionRow) -> Void)?
  var onOpenAllAttention: (() -> Void)? = nil
  var taskForces: [TaskForceSummary] = []
  var taskForceGeneration: UUID = UUID()
  var avatarBook: [String: MongleLook] = [:]
  var onSelectTaskForce: ((_ id: String, _ generation: UUID) -> Void)? = nil
  let avatar: (CommodoreSummary) -> Avatar

  /// Whoever needs the person first, then whoever is working. Same rule as Android.
  private var highlightedCommodores: (attention: [CommodoreSummary], working: [CommodoreSummary]) {
    let attention = commodores.filter { item in
      item.run.phase == "error" || item.run.phase == "retrying" || attentionProjection?.counts.byOwnerId[item.id] != nil
    }
    let ids = Set(attention.map(\.id))
    return (attention, commodores.filter { $0.run.phase == "turn" && !ids.contains($0.id) })
  }

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        MobileHomeFloatingCircleButton(
          accessibilityLabel: FleetAppLanguage.isKorean ? "메뉴 열기" : "Open menu",
          accessibilityIdentifier: "mobileHomeSplitMenuButton",
          focus: .init(binding: accessibilityFocus, target: .menuButton),
          action: openDrawer
        ) {
          MobileHomeMenuGlyph()
        }

        Spacer()

        MobileHomeFloatingCircleButton(
          accessibilityLabel: FleetAppLanguage.isKorean ? "새로고침" : "Refresh",
          accessibilityIdentifier: "mobileHomeSplitRefreshButton",
          action: { Task { await onRefresh() } }
        ) {
          if isRefreshing {
            ProgressView()
              .controlSize(.small)
          } else {
            Image(systemName: "arrow.clockwise")
              .font(.system(size: 16, weight: .medium))
              .foregroundStyle(FleetPalette.text)
          }
        }
        .disabled(isRefreshing)
      }
      .padding(.horizontal, 20)
      .padding(.top, 10)
      .padding(.bottom, 8)

      ScrollView {
        VStack(alignment: .leading, spacing: 28) {
          ComputerUseStatus()

          if let projection = attentionProjection, projection.counts.total > 0,
             let onSelectAttention, let onOpenAllAttention {
            AttentionInlineList(projection: projection, avatarBook: avatarBook,
              onSelect: onSelectAttention, onOpenAll: onOpenAllAttention)
          }

          let highlighted = highlightedCommodores
          overviewSection(
            title: FleetAppLanguage.isKorean ? "확인이 필요한 사령관" : "Commodores needing attention",
            dotColor: highlighted.attention.isEmpty
              ? .secondary
              : FleetPalette.coral,
            items: highlighted.attention,
            emptyMessage: FleetAppLanguage.isKorean ? "확인할 항목이 없습니다." : "Nothing needs attention."
          )

          if !highlighted.working.isEmpty {
            overviewSection(
              title: FleetAppLanguage.isKorean ? "작업 중인 사령관" : "Commodores working",
              dotColor: FleetPalette.aurora,
              items: highlighted.working,
              emptyMessage: ""
            )
          }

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
        if let loadedItems {
          let ko = FleetAppLanguage.isKorean
          let running = loadedItems.filter { $0.tone == .running }.count
          let reviews = loadedItems.filter(\.needsReview).count
          Text(ko ? "진행 중 \(running)" : "Active \(running)")
            .fleetFont(.subheadline, weight: .bold)
            .foregroundStyle(FleetPalette.aurora)
          Text(ko ? "검토 대기 \(reviews)" : "Review \(reviews)")
            .fleetFont(.subheadline, weight: .bold)
            .foregroundStyle(FleetPalette.apex)
        }

        Spacer(minLength: 8)

        if session.accessGrade == .full, let onOpenObjectives {
          let isKorean = ObjectiveStrings.current.isKorean
          Button(isKorean ? "플로우" : "Flow", action: onOpenObjectives)
            .fleetFont(.caption1, weight: .semibold)
            .accessibilityLabel(isKorean ? "전체 목표" : "All objectives")
            .accessibilityIdentifier("mobileHomeSplitAllObjectivesButton")
        }
      }

      Divider()
        .overlay(MobileHomePalette.hairline)

      switch objectivesStore.state {
      case .unavailable:
        Text(FleetAppLanguage.isKorean ? "모니터링 세션에서는 진행 중인 목표를 조회할 수 없습니다." : "Active objectives are unavailable in monitoring sessions.")
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.secondary)
          .padding(.vertical, 6)
          .accessibilityIdentifier("mobileHomeSplitObjectivesUnavailable")

      case .loading:
        HStack(spacing: 10) {
          ProgressView()
            .controlSize(.small)
          Text(FleetAppLanguage.isKorean ? "진행 중인 목표를 불러오는 중..." : "Loading active objectives...")
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
        }
        .padding(.vertical, 8)
        .accessibilityIdentifier("mobileHomeSplitObjectivesLoading")

      case .failed(let message):
        VStack(alignment: .leading, spacing: 8) {
          Text(message)
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.text)
          Button(FleetAppLanguage.isKorean ? "다시 시도" : "Retry") {
            if rosterError != nil {
              Task { await onRefresh() }
            } else {
              onRetryObjectives()
            }
          }
          .fleetFont(.subheadline, weight: .semibold)
          .accessibilityIdentifier("mobileHomeSplitObjectivesRetryButton")
        }
        .padding(.vertical, 6)
        .accessibilityIdentifier("mobileHomeSplitObjectivesError")

      case .loaded(let items):
        if let partialError = objectivesStore.partialError {
          HStack(spacing: 8) {
            Text(partialError)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
            Spacer(minLength: 4)
            Button(FleetAppLanguage.isKorean ? "다시 시도" : "Retry") {
              onRetryObjectives()
            }
            .fleetFont(.caption1, weight: .semibold)
            .accessibilityIdentifier("mobileHomeSplitObjectivesRetryButton")
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }

        if items.isEmpty {
          Text(FleetAppLanguage.isKorean ? "진행 중인 목표가 없습니다." : "No active objectives.")
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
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
        Text(item.statusLabel(ko: FleetAppLanguage.isKorean))
          .fleetFont(.caption2, weight: .semibold)
          .foregroundStyle(item.statusColor)
          .padding(.horizontal, 7)
          .padding(.vertical, 3)
          .background(item.statusColor.opacity(0.12), in: Capsule())

        VStack(alignment: .leading, spacing: 2) {
          SwarmTitleView(item.title, mode: item.executionMode, textStyle: .subheadline)
            .fleetFont(.subheadline, weight: .semibold)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(2)

          Text(item.commodoreName)
            .fleetFont(.footnote)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if let progress = item.progress {
          Text(progress)
            .fleetFont(.caption1, weight: .medium)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(MobileHomePalette.subtleFill, in: Capsule())
        }

        Image(systemName: "chevron.right")
          .font(.caption.weight(.semibold))
          .foregroundStyle(FleetPalette.tertiary)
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
    var parts: [String] = []
    if item.isSwarm {
      parts.append(SwarmGlyphStrings.accessibilityLabel(isKorean: FleetAppLanguage.isKorean))
    }
    parts += [item.title, item.commodoreName, item.statusLabel(ko: FleetAppLanguage.isKorean)]
    if let progress = item.progress {
      parts.append(FleetAppLanguage.isKorean ? "진척 \(progress)" : "Progress \(progress)")
    }
    return parts.joined(separator: ", ")
  }

  private var recentMixedSection: some View {
    let recent = TaskForceHomeOrdering.recentMixed(commodores: commodores, taskForces: taskForces)
    let tfStrings = TaskForceStrings()
    let boundGeneration = taskForceGeneration
    return VStack(alignment: .leading, spacing: 10) {
      Text(FleetAppLanguage.isKorean ? "최근 활동" : "Recent activity")
        .fleetFont(.subheadline, weight: .bold)
        .foregroundStyle(FleetPalette.text)
        .accessibilityAddTraits(.isHeader)

      Divider()
        .overlay(MobileHomePalette.hairline)

      if recent.isEmpty {
        Text(FleetAppLanguage.isKorean ? "최근 대화가 없습니다." : "No recent conversations.")
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.secondary)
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
              .commodoreRowMenu(commodore.commodoreId)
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
          .fleetFont(.subheadline, weight: .bold)
          .foregroundStyle(FleetPalette.text)
          .accessibilityAddTraits(.isHeader)
      }

      Divider()
        .overlay(MobileHomePalette.hairline)

      if items.isEmpty {
        Text(emptyMessage)
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.secondary)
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
            .commodoreRowMenu(commodore.commodoreId)
          }
        }
        .padding(.horizontal, -8)
      }
    }
  }
}

// MARK: - Conversation Shell (Home Owns Header, Back & Tabs; Body Is Injected)

struct MobileHomeConversationShellView<Avatar: View, ConversationContent: View>: View {
  @State private var ownerRequest: OwnerConversationRequest?
  let profileSession: ConsoleSessionHandle?
  let isKorean: Bool
  let consoleId: String
  let commodore: CommodoreSummary
  let isSplit: Bool
  var showBody = true
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let openDrawer: () -> Void
  let onBack: () -> Void
  let avatar: (CommodoreSummary) -> Avatar
  let conversationContent: (_ consoleId: String, _ commodoreId: String, _ onBack: @escaping () -> Void, _ request: Binding<OwnerConversationRequest?>) -> ConversationContent

  /// Depth of the commodore list's top bar below the safe area (top padding, circle
  /// button, bottom padding in `MobileHomeFeedView.topFloatingBar`). Its scroll view
  /// starts right under that opaque bar, so rows turn sharp at this height.
  static var listBarDepth: CGFloat { 8 + 44 + 6 }

  var body: some View {
    // The header floats over the transcript (6272638ac .mobile-frame-head): the
    // history scrolls behind it up through the status bar. Unlike the shared veil,
    // this one stops at the list's bar depth, so messages turn sharp at the same
    // height as roster rows and only the title capsule floats over them.
    Group {
      if showBody {
        conversationContent(consoleId, commodore.commodoreId, onBack, $ownerRequest)
      } else {
        Color.clear
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .safeAreaInset(edge: .top, spacing: 0) {
      conversationHeader.background(alignment: .top) { listDepthVeil }
    }
    .background(ConversationCanvas.color)
  }

  /// Opaque like the list bar from the top of the screen down to `listBarDepth`
  /// below the safe area, with no fade, so text is either hidden or sharp.
  private var listDepthVeil: some View {
    Color.clear
      .frame(height: Self.listBarDepth)
      .background { ConversationCanvas.color.ignoresSafeArea(.container, edges: .top) }
      .allowsHitTesting(false)
      .accessibilityHidden(true)
  }

  private var conversationHeader: some View {
    let status = commodore.statusDisplay
    let title = VStack(spacing: 4) {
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
            .fleetFont(.subheadline, weight: .semibold)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(1)
          if let profileSession, showBody {
            ConversationHeaderContextBadge(session: profileSession, commodoreId: commodore.commodoreId)
          }
          if profileSession != nil { Image(systemName: "chevron.right").font(.caption2) }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 5)
        .background(FleetPalette.capsule, in: Capsule())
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
    return HStack(alignment: .top, spacing: 10) {
      MobileHomeFloatingCircleButton(
        accessibilityLabel: isSplit
          ? (isKorean ? "홈 개요로 돌아가기" : "Back to home overview")
          : (isKorean ? "홈으로 돌아가기" : "Back to home"),
        accessibilityIdentifier: isSplit ? "mobileHomeConversationOverviewButton" : "mobileHomeConversationBackButton",
        action: onBack
      ) {
        Image(systemName: "chevron.left")
          .font(.system(size: 16, weight: .semibold))
          .foregroundStyle(FleetPalette.text)
      }

      Spacer(minLength: 8)

      if let profileSession, showBody {
        CommodoreToolsMenu(session: profileSession, commodore: commodore, isKorean: isKorean, request: $ownerRequest, avatar: { avatar(commodore) }) {
          title
        }
        .id(commodore.commodoreId)
      } else {
        title
      }

      Spacer(minLength: 8)

      if isSplit {
        Color.clear
          .frame(width: 44, height: 44)
          .accessibilityHidden(true)
      } else {
        MobileHomeFloatingCircleButton(
          accessibilityLabel: FleetAppLanguage.isKorean ? "메뉴 열기" : "Open menu",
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

import SwiftUI

// MARK: - Activity Sheet (Operations list, Approvals banner, Persisted collapsible sections, Operation Detail drilldown)

/// Console `.admiral-pane` fade: the entering pane waits for the leaving one, and a leaving pane takes no input.
private struct AdmiralPaneFade: Transition {
  static let enter = Animation.easeInOut(duration: 0.31).delay(0.09)
  static let leave = Animation.easeInOut(duration: 0.23)

  func body(content: Content, phase: TransitionPhase) -> some View {
    content
      .opacity(phase.isIdentity ? 1 : 0)
      .allowsHitTesting(phase != .didDisappear)
      .accessibilityHidden(phase == .didDisappear)
  }
}

struct AdmiralActivitySheetView: View {
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let avatarBook: [String: MongleLook]
  let openUIPorts: OpenUIPorts
  let onFocusApprovals: () -> Void
  let onDecideAsk: (_ delegationId: String, _ askId: String) -> Void
  let onOpenCommodore: (String) -> Void
  let onOpenTaskForce: (String) -> Void
  let onOpenObjective: (_ commodoreId: String, _ objectiveId: String) -> Void
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
  @Environment(\.fleetAppLightMotion) private var appLightMotion
  @FocusState private var isSearchFocused: Bool
  @State private var filter: AdmiralActivityFilter = .all
  @State private var searchQuery: String = ""
  @State private var selectedTaskId: String?

  private var reduceMotion: Bool { systemReduceMotion || appLightMotion }

  private var strings: AdmiralStrings { AdmiralStrings() }

  private var nowMs: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

  private var visibleTasks: [AdmiralTask] {
    let all = store.state?.tasks ?? []
    // Creation order, so a new report never moves a row; the id settles ties.
    return all.filter { $0.isVisibleByDefault(nowMs: nowMs) }
      .sorted { $0.createdAt == $1.createdAt ? $0.id < $1.id : $0.createdAt > $1.createdAt }
  }

  private func matchesQuery(_ task: AdmiralTask) -> Bool {
    let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !q.isEmpty else { return true }
    if task.title.lowercased().contains(q) || task.description.lowercased().contains(q) { return true }
    for id in task.delegationIds {
      if let d = store.delegation(byId: id) {
        if d.displayTargetName.lowercased().contains(q)
          || d.request.lowercased().contains(q)
          || (d.fields?.nonEmptySections.contains(where: { $0.value.lowercased().contains(q) }) ?? false) {
          return true
        }
        if d.allObjectives.contains(where: { $0.title.lowercased().contains(q) }) { return true }
      }
    }
    return false
  }

  private func resolveTask(byId id: String) -> AdmiralTask? {
    store.state?.tasks.first(where: { $0.id == id })
      ?? store.historyTasks.first(where: { $0.id == id })
  }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)

    let selectedTask = selectedTaskId.flatMap(resolveTask(byId:))
    let isDetailOpen = selectedTask != nil
    let canAcknowledge = store.hasUnacknowledgedTasks || store.star.state == .complete

    NavigationStack {
      ZStack {
        // Stays mounted under the detail so returning lands on the same scroll offset.
        activityListBody(accent: accent)
          .opacity(isDetailOpen ? 0 : 1)
          .animation(paneAnimation(entering: !isDetailOpen), value: isDetailOpen)
          .allowsHitTesting(!isDetailOpen)
          .accessibilityHidden(isDetailOpen)

        ZStack {
          if let selectedTask {
            AdmiralOperationDetailView(
              task: selectedTask,
              store: store,
              style: style,
              avatarBook: avatarBook,
              openUIPorts: openUIPorts,
              onDecideAsk: onDecideAsk,
              onOpenCommodore: onOpenCommodore,
              onOpenTaskForce: onOpenTaskForce,
              onOpenObjective: onOpenObjective,
              onRecalled: onDismiss
            )
            .id(selectedTask.id)
            .transition(AdmiralPaneFade())
          }
        }
        .animation(paneAnimation(entering: isDetailOpen), value: selectedTask?.id)
      }
      .background(FleetPalette.canvas)
      .navigationTitle(navigationTitle(for: selectedTask))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if isDetailOpen {
          ToolbarItem(placement: .cancellationAction) {
            Button {
              selectedTaskId = nil
            } label: {
              HStack(spacing: 4) {
                Image(systemName: "chevron.backward")
                  .font(.system(size: 13, weight: .semibold))
                Text(strings.allActivityBack)
                  .lineLimit(1)
              }
              .foregroundStyle(FleetPalette.text)
            }
            .accessibilityIdentifier("admiralOperationBackButton")
          }
        } else {
          ToolbarItem(placement: .cancellationAction) {
            Button(strings.close, action: onDismiss)
              .foregroundStyle(FleetPalette.text)
          }
          ToolbarItem(placement: .primaryAction) {
            Button(strings.acknowledgeAll) {
              Task { await store.acknowledge() }
            }
            .foregroundStyle(canAcknowledge ? accent : FleetPalette.tertiary)
            .disabled(!canAcknowledge)
            .accessibilityIdentifier("admiralAcknowledgeAllButton")
          }
        }
      }
    }
    .tint(accent)
  }

  private func paneAnimation(entering: Bool) -> Animation? {
    guard !reduceMotion else { return nil }
    return entering ? AdmiralPaneFade.enter : AdmiralPaneFade.leave
  }

  private func navigationTitle(for task: AdmiralTask?) -> String {
    guard let task else { return strings.activityTitle }
    return task.title.isEmpty ? strings.operationDetailsTitle : task.title
  }

  private func activityListBody(accent: Color) -> some View {
    let byId = store.delegationsById
    let queried = visibleTasks.filter(matchesQuery)
    let attentionTasks = queried.filter { AdmiralProjections.classifyTaskSection($0, delegationsById: byId) == .attention }
    let activeTasks = queried.filter { AdmiralProjections.classifyTaskSection($0, delegationsById: byId) == .active }
    let recentTasks = queried.filter { AdmiralProjections.classifyTaskSection($0, delegationsById: byId) == .recent }

    let showAttention = (filter == .all || filter == .attention) && !attentionTasks.isEmpty
    let showActive = (filter == .all || filter == .active) && !activeTasks.isEmpty
    let showRecent = (filter == .all || filter == .recent) && !recentTasks.isEmpty
    let isSearching = !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    let historyCount = store.state?.historyCount ?? 0

    // C-A03: Apply current filter to past search results too
    let filteredHistoryTasks = store.historyTasks.filter {
      AdmiralProjections.matchesFilter($0, filter: filter, delegationsById: byId)
    }

    return VStack(spacing: 0) {
      // Search + Filter controls
      VStack(spacing: 10) {
        HStack(spacing: 8) {
          Image(systemName: "magnifyingglass")
            .font(.system(size: 14, weight: .medium))
            .foregroundStyle(FleetPalette.secondary)
          TextField(strings.searchPlaceholder, text: $searchQuery)
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.text)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .focused($isSearchFocused)
            .accessibilityIdentifier("admiralActivitySearchField")
          if !searchQuery.isEmpty {
            Button {
              searchQuery = ""
            } label: {
              Image(systemName: "xmark.circle.fill")
                .foregroundStyle(FleetPalette.tertiary)
            }
            .buttonStyle(.plain)
          }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
        )

        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            filterChip(.all, label: strings.filterAll, count: queried.count, accent: accent)
            filterChip(.attention, label: strings.filterAttention, count: attentionTasks.count, accent: FleetPalette.warn)
            filterChip(.active, label: strings.filterActive, count: activeTasks.count, accent: FleetPalette.aurora)
            filterChip(.recent, label: strings.filterRecent, count: recentTasks.count, accent: FleetPalette.positive)
          }
        }
      }
      .padding(.horizontal, 16)
      .padding(.top, 8)
      .padding(.bottom, 10)

      ScrollView {
        LazyVStack(alignment: .leading, spacing: 14) {
          // Pending approvals shortcut banner connecting header badge count to chat approval card
          if !store.approvals.isEmpty {
            Button(action: onFocusApprovals) {
              HStack(spacing: 10) {
                Circle()
                  .fill(accent)
                  .frame(width: 8, height: 8)
                VStack(alignment: .leading, spacing: 1) {
                  Text(strings.pendingApprovalsBanner(count: store.approvals.count))
                    .fleetFont(.subheadline, weight: .bold)
                    .foregroundStyle(FleetPalette.text)
                    .lineLimit(1)
                  Text(strings.pendingApprovalsBannerHint)
                    .fleetFont(.caption2)
                    .foregroundStyle(FleetPalette.secondary)
                    .lineLimit(1)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                  .font(.system(size: 12, weight: .semibold))
                  .foregroundStyle(accent)
              }
              .padding(.horizontal, 14)
              .padding(.vertical, 11)
              .background(accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                  .strokeBorder(accent.opacity(0.35), lineWidth: 1)
              )
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("admiralActivityApprovalsBanner")
          }

          if showAttention {
            collapsibleSection(
              key: .attention,
              title: strings.sectionAttention,
              tint: FleetPalette.warn,
              tasks: attentionTasks,
              accent: accent
            )
          }
          if showActive {
            collapsibleSection(
              key: .active,
              title: strings.sectionActive,
              tint: FleetPalette.aurora,
              tasks: activeTasks,
              accent: accent
            )
          }
          if showRecent {
            collapsibleSection(
              key: .recent,
              title: strings.sectionRecent,
              tint: FleetPalette.positive,
              tasks: recentTasks,
              accent: accent
            )
          }

          if isSearching {
            if store.historyLoading {
              HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(strings.searchingHistory)
                  .fleetFont(.caption1)
                  .foregroundStyle(FleetPalette.secondary)
              }
              .padding(.vertical, 8)
            } else if !filteredHistoryTasks.isEmpty {
              VStack(alignment: .leading, spacing: 10) {
                Text(strings.sectionHistory)
                  .fleetFont(.footnote, weight: .bold)
                  .foregroundStyle(FleetPalette.secondary)
                ForEach(filteredHistoryTasks) { task in
                  operationSummaryRow(task: task, isArchivedOrHistory: true, accent: accent)
                }
                if store.historyNextOffset != nil {
                  Button {
                    store.searchTaskHistory(query: searchQuery, append: true)
                  } label: {
                    HStack(spacing: 6) {
                      if store.historyLoadingMore { ProgressView().controlSize(.small) }
                      Text(strings.loadMore)
                        .fleetFont(.caption1, weight: .semibold)
                        .foregroundStyle(accent)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 10)
                    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                  }
                  .buttonStyle(.plain)
                  .disabled(store.historyLoadingMore)
                  .accessibilityIdentifier("admiralHistoryLoadMoreButton")
                }
              }
            }
          } else if historyCount > 0 {
            Text(strings.olderHint(count: historyCount))
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.tertiary)
              .frame(maxWidth: .infinity, alignment: .center)
              .padding(.vertical, 8)
          }

          if !showAttention && !showActive && !showRecent && (!isSearching || (filteredHistoryTasks.isEmpty && !store.historyLoading)) {
            VStack(spacing: 10) {
              Image(systemName: "sparkles")
                .font(.system(size: 28))
                .foregroundStyle(FleetPalette.tertiary)
              Text(isSearching || filter != .all ? strings.activityEmptyFiltered : strings.activityEmpty)
                .fleetFont(.subheadline)
                .foregroundStyle(FleetPalette.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 20)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 40)
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
      }
    }
    .onChange(of: searchQuery) { _, next in
      store.searchTaskHistory(query: next, append: false)
    }
  }

  private func filterChip(
    _ value: AdmiralActivityFilter,
    label: String,
    count: Int,
    accent: Color
  ) -> some View {
    let active = filter == value
    return Button {
      filter = value
      MobileHomeHaptics.selection()
    } label: {
      HStack(spacing: 5) {
        Text(label)
          .fleetFont(.caption1, weight: .semibold)
        if count > 0 {
          Text("\(count)")
            .fleetFont(.caption2, weight: .bold)
            .monospacedDigit()
        }
      }
      .foregroundStyle(active ? FleetPalette.inverse : FleetPalette.text)
      .padding(.horizontal, 12)
      .padding(.vertical, 7)
      .background(active ? accent : FleetPalette.panel, in: Capsule())
      .overlay(
        Capsule()
          .strokeBorder(active ? Color.clear : MobileHomePalette.hairline, lineWidth: 1)
      )
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("admiralActivityFilter_\(value.rawValue)")
  }

  private func collapsibleSection(
    key: AdmiralActivitySectionKey,
    title: String,
    tint: Color,
    tasks: [AdmiralTask],
    accent: Color
  ) -> some View {
    let isCollapsed = store.collapsedActivitySections.contains(key)
    return VStack(alignment: .leading, spacing: 10) {
      Button {
        store.toggleActivitySectionCollapsed(key)
        MobileHomeHaptics.selection()
      } label: {
        HStack(spacing: 6) {
          Circle().fill(tint).frame(width: 7, height: 7)
          Text(title)
            .fleetFont(.footnote, weight: .bold)
            .foregroundStyle(FleetPalette.secondary)
          Text("\(tasks.count)")
            .fleetFont(.caption2, weight: .semibold)
            .foregroundStyle(FleetPalette.tertiary)
          Spacer(minLength: 4)
          Image(systemName: isCollapsed ? "chevron.down" : "chevron.up")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(FleetPalette.tertiary)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("admiralActivitySection_\(key.rawValue)")

      if !isCollapsed {
        ForEach(tasks) { task in
          operationSummaryRow(task: task, isArchivedOrHistory: false, accent: accent)
        }
      }
    }
  }

  /// Compact operation row — tapping drills into Operation Detail (`< 전체 작전`).
  private func operationSummaryRow(task: AdmiralTask, isArchivedOrHistory: Bool, accent: Color) -> some View {
    let byId = store.delegationsById
    let isAttention = AdmiralProjections.isTaskAttention(task, delegationsById: byId)
    let delegations = task.delegationIds.compactMap { byId[$0] }
    let taskforces = store.state?.taskforces ?? []

    return Button {
      isSearchFocused = false
      selectedTaskId = task.id
      MobileHomeHaptics.selection()
    } label: {
      VStack(alignment: .leading, spacing: 8) {
        HStack(alignment: .top, spacing: 8) {
          Text(task.emoji.isEmpty ? "✦" : task.emoji)
            .font(.system(size: 18))
          VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
              Text(task.title.isEmpty ? strings.admiralName : task.title)
                .fleetFont(.subheadline, weight: .bold)
                .foregroundStyle(FleetPalette.text)
                .lineLimit(1)
              if isArchivedOrHistory || task.archivedAt != nil {
                Text(strings.archivedTag)
                  .fleetFont(.caption2, weight: .semibold)
                  .foregroundStyle(FleetPalette.secondary)
                  .padding(.horizontal, 6)
                  .padding(.vertical, 2)
                  .background(FleetPalette.raised, in: Capsule())
              }
            }

            if let hold = task.hold {
              Text("\(strings.holdTitle) · \(strings.holdReasonText(hold.reason))")
                .fleetFont(.caption1, weight: .semibold)
                .foregroundStyle(FleetPalette.warn)
                .lineLimit(2)
            } else if !task.description.isEmpty {
              Text(task.description)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)
                .lineLimit(2)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)

          VStack(alignment: .trailing, spacing: 4) {
            Text(strings.relativeTime(ms: task.updatedAt))
              .fleetFont(.caption2)
              .foregroundStyle(FleetPalette.tertiary)
            Image(systemName: "chevron.right")
              .font(.system(size: 11, weight: .semibold))
              .foregroundStyle(FleetPalette.tertiary)
          }
        }

        // Compact footer pills: target Mongle avatars + upcoming wave badge
        HStack(spacing: 6) {
          ForEach(delegations.prefix(4)) { del in
            let state = AdmiralProjections.displayState(for: del) { byId[$0] }
            HStack(spacing: 4) {
              AdmiralTargetAvatarView(
                commodoreId: del.isTaskForce ? nil : del.commodoreId,
                taskforceId: del.taskforceId,
                taskforces: taskforces,
                avatarBook: avatarBook,
                size: 18
              )
              Text(del.displayTargetName)
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(FleetPalette.text)
                .lineLimit(1)
              Text(strings.delegationDisplayStatusLabel(state))
                .fleetFont(.caption2, weight: .medium)
                .foregroundStyle(displayStatusColor(state))
                .lineLimit(1)
            }
            .padding(.horizontal, 7)
            .padding(.vertical, 4)
            .background(FleetPalette.raised.opacity(0.75), in: Capsule())
          }

          if !task.upcoming.isEmpty {
            Text(strings.upcomingBadge(count: task.upcoming.count))
              .fleetFont(.caption2, weight: .bold)
              .foregroundStyle(accent)
              .lineLimit(1)
              .padding(.horizontal, 8)
              .padding(.vertical, 4)
              .background(accent.opacity(0.14), in: Capsule())
          }
          Spacer(minLength: 0)
        }
      }
      .padding(14)
      .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .strokeBorder(
            isAttention ? FleetPalette.warn.opacity(0.45) : MobileHomePalette.hairline,
            lineWidth: 1
          )
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("admiralOperationRow_\(task.id)")
  }

  private func displayStatusColor(_ state: AdmiralDelegationDisplayState) -> Color {
    switch state {
    case .waitingInput: return FleetPalette.warn
    case .working, .queued: return FleetPalette.aurora
    case .completed, .recovered: return FleetPalette.positive
    case .failed: return FleetPalette.coral
    case .cancelled, .excluded, .superseded: return FleetPalette.secondary
    }
  }
}

// MARK: - C-A03 / #3737 Operation Detail Drilldown (`< 전체 작전`)

private struct AdmiralOperationDetailView: View {
  let task: AdmiralTask
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let avatarBook: [String: MongleLook]
  let openUIPorts: OpenUIPorts
  let onDecideAsk: (_ delegationId: String, _ askId: String) -> Void
  let onOpenCommodore: (String) -> Void
  let onOpenTaskForce: (String) -> Void
  let onOpenObjective: (_ commodoreId: String, _ objectiveId: String) -> Void
  let onRecalled: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var advanceError: String?
  @State private var recallError: String?
  @State private var showRecallConfirm = false

  private var strings: AdmiralStrings { AdmiralStrings() }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)
    let byId = store.delegationsById
    let delegations = task.delegationIds.compactMap { byId[$0] }
    let upcomingWaves = AdmiralProjections.groupUpcomingWaves(task.upcoming)
    let reports = store.reports(for: task)
    let isLoadingReports = store.loadingTaskReportIds.contains(task.id)
    let isAdvancing = store.advancingTaskIds.contains(task.id)
    let isRecalling = store.recallingTaskIds.contains(task.id)
    let taskforces = store.state?.taskforces ?? []

    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        // Operation Info card
        VStack(alignment: .leading, spacing: 8) {
          HStack(alignment: .top, spacing: 8) {
            Text(task.emoji.isEmpty ? "✦" : task.emoji)
              .font(.system(size: 22))
            VStack(alignment: .leading, spacing: 3) {
              Text(task.title.isEmpty ? strings.admiralName : task.title)
                .fleetFont(.headline, weight: .bold)
                .foregroundStyle(FleetPalette.text)
                .fixedSize(horizontal: false, vertical: true)
              Text(strings.relativeTime(ms: task.updatedAt))
                .fleetFont(.caption2)
                .foregroundStyle(FleetPalette.tertiary)
            }
            Spacer(minLength: 4)
            if !task.upcoming.isEmpty {
              Text(strings.upcomingBadge(count: task.upcoming.count))
                .fleetFont(.caption2, weight: .bold)
                .foregroundStyle(accent)
                .lineLimit(1)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(accent.opacity(0.14), in: Capsule())
            }
          }

          if !task.description.isEmpty {
            Text(task.description)
              .fleetFont(.subheadline)
              .foregroundStyle(FleetPalette.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        .padding(14)
        .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 16, style: .continuous)
            .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
        )

        // #3737 Hold banner with "Send next wave" button
        if let hold = task.hold {
          VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 8) {
              Image(systemName: "pause.circle.fill")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(FleetPalette.warn)
                .padding(.top, 1)
              VStack(alignment: .leading, spacing: 3) {
                Text(strings.holdTitle)
                  .fleetFont(.subheadline, weight: .bold)
                  .foregroundStyle(FleetPalette.text)
                Text(strings.holdReasonText(hold.reason))
                  .fleetFont(.caption1)
                  .foregroundStyle(FleetPalette.secondary)
                  .fixedSize(horizontal: false, vertical: true)
              }
              Spacer(minLength: 0)
            }

            if let advanceError, !advanceError.isEmpty {
              Text(advanceError)
                .fleetFont(.caption1, weight: .medium)
                .foregroundStyle(FleetPalette.coral)
            }

            Button {
              advanceError = nil
              Task {
                if let err = await store.advanceTask(taskId: task.id) {
                  advanceError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .advance)
                }
              }
            } label: {
              HStack(spacing: 6) {
                if isAdvancing {
                  ProgressView().controlSize(.small).tint(FleetPalette.inverse)
                }
                Text(isAdvancing ? strings.holdAdvancing : strings.holdAdvance)
                  .fleetFont(.footnote, weight: .bold)
              }
              .foregroundStyle(FleetPalette.inverse)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 10)
              .background(accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(isAdvancing)
            .accessibilityIdentifier("admiralOperationAdvanceButton")
          }
          .padding(14)
          .background(FleetPalette.warn.opacity(0.11), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
              .strokeBorder(FleetPalette.warn.opacity(0.38), lineWidth: 1)
          )
          .accessibilityElement(children: .contain)
          .accessibilityIdentifier("admiralOperationHoldBanner")
        }

        // Delegations section (with Mongle avatars, C-A04 recovery/excluded state, and ALL objectives)
        if !delegations.isEmpty {
          VStack(alignment: .leading, spacing: 10) {
            Text(strings.operationDelegationsTitle)
              .fleetFont(.footnote, weight: .bold)
              .foregroundStyle(FleetPalette.secondary)
              .padding(.horizontal, 4)

            ForEach(delegations) { del in
              delegationDetailRow(del, byId: byId, taskforces: taskforces)
            }
          }
        }

        // #3737 Upcoming waves section (`{wave}진`)
        if !upcomingWaves.isEmpty {
          VStack(alignment: .leading, spacing: 10) {
            Text(strings.operationUpcomingTitle)
              .fleetFont(.footnote, weight: .bold)
              .foregroundStyle(FleetPalette.secondary)
              .padding(.horizontal, 4)

            ForEach(upcomingWaves, id: \.wave) { group in
              VStack(alignment: .leading, spacing: 8) {
                Text(strings.waveHeader(group.wave))
                  .fleetFont(.caption1, weight: .bold)
                  .foregroundStyle(accent)
                  .padding(.horizontal, 8)
                  .padding(.vertical, 3)
                  .background(accent.opacity(0.14), in: Capsule())

                ForEach(group.ships) { ship in
                  upcomingShipRow(ship, taskforces: taskforces)
                }
              }
            }
          }
          .accessibilityElement(children: .contain)
          .accessibilityIdentifier("admiralOperationUpcomingSection")
        }

        // C-A01 / C-A03 Linked Auto Reports section
        VStack(alignment: .leading, spacing: 10) {
          Text(strings.operationReportsTitle)
            .fleetFont(.footnote, weight: .bold)
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 4)

          if isLoadingReports && reports.isEmpty {
            HStack(spacing: 8) {
              ProgressView().controlSize(.small)
              Text(strings.operationReportsLoading)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)
            }
            .padding(12)
          } else if reports.isEmpty {
            Text(strings.operationReportsEmpty)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.tertiary)
              .padding(.horizontal, 4)
          } else {
            ForEach(reports) { entry in
              if case .text(let text, _) = entry.kind {
                VStack(alignment: .leading, spacing: 6) {
                  HStack(spacing: 6) {
                    Image(systemName: "sparkles")
                      .font(.system(size: 11, weight: .semibold))
                      .foregroundStyle(accent)
                    Text(strings.reportBadge)
                      .fleetFont(.caption2, weight: .bold)
                      .foregroundStyle(accent)
                    Spacer()
                    if entry.at > 0 {
                      Text(strings.relativeTime(ms: entry.at))
                        .fleetFont(.caption2)
                        .foregroundStyle(FleetPalette.tertiary)
                    }
                  }
                  FleetMessageBodyView(
                    raw: text,
                    isStreaming: false,
                    openui: true,
                    isKorean: strings.isKorean,
                    fontSize: 14,
                    foreground: FleetPalette.text,
                    ports: openUIPorts
                  )
                }
                .padding(12)
                .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(
                  RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
                )
              }
            }
          }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("admiralOperationReportsSection")

        // #3737 Recall action (with explicit confirmation dialog)
        if task.isRecallable {
          VStack(alignment: .leading, spacing: 6) {
            if let recallError, !recallError.isEmpty {
              Text(recallError)
                .fleetFont(.caption1, weight: .medium)
                .foregroundStyle(FleetPalette.coral)
            }

            Button(role: .destructive) {
              recallError = nil
              showRecallConfirm = true
            } label: {
              HStack(spacing: 8) {
                if isRecalling { ProgressView().controlSize(.small).tint(FleetPalette.coral) }
                Image(systemName: "arrow.uturn.backward")
                Text(strings.recallButton)
                  .fleetFont(.subheadline, weight: .semibold)
              }
              .foregroundStyle(FleetPalette.coral)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 12)
              .background(FleetPalette.coral.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(isRecalling)
            .accessibilityIdentifier("admiralOperationRecallButton")
          }
        }
      }
      .padding(16)
    }
    .task(id: task.id) {
      await store.loadTaskReports(taskId: task.id)
    }
    .alert(strings.recallConfirmTitle, isPresented: $showRecallConfirm) {
      Button(strings.recallButton, role: .destructive) {
        Task {
          let result = await store.recallTask(task)
          switch result {
          case .success:
            onRecalled()
          case .failure(let err):
            recallError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .recall)
          }
        }
      }
      .accessibilityIdentifier("admiralRecallConfirmButton")
      Button(strings.cancel, role: .cancel) {}
    } message: {
      Text(strings.recallConfirmMessage(for: task))
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("admiralOperationDetailView")
  }

  private func delegationDetailRow(
    _ del: AdmiralDelegation,
    byId: [String: AdmiralDelegation],
    taskforces: [AdmiralTaskforceInfo]
  ) -> some View {
    let displayState = AdmiralProjections.displayState(for: del) { byId[$0] }
    let color = displayStatusColor(displayState)

    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        AdmiralTargetAvatarView(
          commodoreId: del.isTaskForce ? nil : del.commodoreId,
          taskforceId: del.taskforceId,
          taskforces: taskforces,
          avatarBook: avatarBook,
          state: displayState == .working ? "running" : "idle",
          size: 24
        )

        Text(del.displayTargetName)
          .fleetFont(.footnote, weight: .semibold)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(1)

        Spacer(minLength: 6)

        Text(strings.delegationDisplayStatusLabel(displayState))
          .fleetFont(.caption2, weight: .semibold)
          .foregroundStyle(color)
          .lineLimit(1)
          .fixedSize(horizontal: true, vertical: false)
          .padding(.horizontal, 8)
          .padding(.vertical, 3)
          .background(color.opacity(0.14), in: Capsule())
      }

      if let summary = del.summary?.trimmingCharacters(in: .whitespacesAndNewlines), !summary.isEmpty {
        Text(strings.holdReasonText(summary))
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
          .fixedSize(horizontal: false, vertical: true)
      } else if let reason = del.attentionReason?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty {
        Text(strings.holdReasonText(reason))
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
          .fixedSize(horizontal: false, vertical: true)
      } else {
        let headline = AdmiralProjections.delegationHeadline(request: del.request, fields: del.fields)
        if !headline.isEmpty {
          Text(verbatim: headline)
            .fleetFont(.caption1)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(2)
        }
      }

      HStack(spacing: 8) {
        if !del.isExcluded, let firstAsk = del.openAsks.first {
          Button {
            onDecideAsk(del.id, firstAsk.id)
          } label: {
            Text(strings.decideShort)
              .fleetFont(.caption2, weight: .bold)
              .foregroundStyle(FleetPalette.inverse)
              .lineLimit(1)
              .fixedSize(horizontal: true, vertical: false)
              .padding(.horizontal, 10)
              .padding(.vertical, 5)
              .background(FleetPalette.warn, in: Capsule())
          }
          .buttonStyle(.plain)
        }

        Button {
          if del.isTaskForce, let tfId = del.taskforceId {
            onOpenTaskForce(tfId)
          } else if !del.commodoreId.isEmpty {
            onOpenCommodore(del.commodoreId)
          }
        } label: {
          Text(del.isTaskForce ? strings.openTaskforce : strings.openCommodore)
            .fleetFont(.caption2, weight: .semibold)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(FleetPalette.raised, in: Capsule())
        }
        .buttonStyle(.plain)
        Spacer(minLength: 0)
      }

      // C-A04: All linked objectives (multi-objective accessible)
      ForEach(del.allObjectives) { obj in
        Button {
          let cid = obj.commodoreId ?? del.commodoreId
          guard !cid.isEmpty else { return }
          onOpenObjective(cid, obj.objectiveId)
        } label: {
          VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
              Image(systemName: "flag.fill")
                .font(.system(size: 11))
                .foregroundStyle(FleetPalette.aurora)
              SwarmTitleView(
                obj.title,
                mode: obj.executionMode,
                referenceId: obj.objectiveId,
                textStyle: .caption1
              )
                .fleetFont(.caption1, weight: .semibold)
                .foregroundStyle(FleetPalette.text)
                .lineLimit(1)
              Spacer(minLength: 4)
              if obj.missionsTotal > 0 {
                Text(strings.missionProgress(done: obj.missionsDone, total: obj.missionsTotal))
                  .fleetFont(.caption2, weight: .medium)
                  .foregroundStyle(FleetPalette.secondary)
                  .monospacedDigit()
              }
              Image(systemName: "chevron.right")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(FleetPalette.tertiary)
            }
            if obj.missionsTotal > 0 {
              GeometryReader { geo in
                let ratio = min(1.0, max(0.0, CGFloat(obj.missionsDone) / CGFloat(obj.missionsTotal)))
                ZStack(alignment: .leading) {
                  Capsule().fill(FleetPalette.raised)
                  Capsule()
                    .fill(obj.status == "done" ? FleetPalette.positive : FleetPalette.aurora)
                    .frame(width: geo.size.width * ratio)
                }
              }
              .frame(height: 4)
            }
          }
          .padding(.horizontal, 10)
          .padding(.vertical, 8)
          .background(FleetPalette.raised.opacity(0.65), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
      }
    }
    .padding(12)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
    .opacity(del.isExcluded ? 0.65 : 1)
  }

  private func upcomingShipRow(_ ship: AdmiralPlanShip, taskforces: [AdmiralTaskforceInfo]) -> some View {
    let targetName: String = {
      if let tfId = ship.taskforceId, !tfId.isEmpty {
        return taskforces.first(where: { $0.taskforceId == tfId })?.name ?? strings.openTaskforce
      }
      if let cid = ship.commodoreId, !cid.isEmpty {
        return store.state?.commodores.first(where: { $0.commodoreId == cid })?.displayName
          ?? store.state?.delegations.first(where: { $0.commodoreId == cid })?.commodoreAlias
          ?? strings.openCommodore
      }
      return strings.admiralName
    }()

    return HStack(alignment: .top, spacing: 10) {
      AdmiralTargetAvatarView(
        commodoreId: ship.commodoreId,
        taskforceId: ship.taskforceId,
        taskforces: taskforces,
        avatarBook: avatarBook,
        size: 26
      )

      VStack(alignment: .leading, spacing: 4) {
        Text(targetName)
          .fleetFont(.footnote, weight: .bold)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(1)
        if !ship.goal.isEmpty {
          Text(ship.goal)
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(FleetPalette.text)
            .fixedSize(horizontal: false, vertical: true)
        }
        if !ship.items.isEmpty {
          ForEach(Array(ship.items.enumerated()), id: \.offset) { _, line in
            Text("· \(line)")
              .fleetFont(.caption2)
              .foregroundStyle(FleetPalette.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        if !ship.why.isEmpty {
          Text(ship.why)
            .fleetFont(.caption2)
            .foregroundStyle(FleetPalette.tertiary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(12)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
  }

  private func displayStatusColor(_ state: AdmiralDelegationDisplayState) -> Color {
    switch state {
    case .waitingInput: return FleetPalette.warn
    case .working, .queued: return FleetPalette.aurora
    case .completed, .recovered: return FleetPalette.positive
    case .failed: return FleetPalette.coral
    case .cancelled, .excluded, .superseded: return FleetPalette.secondary
    }
  }
}

// MARK: - Admiral Tools Sheet (Command mode, Look, Context, Report level, Coordinates, Routines, Clear)

struct AdmiralToolsSheetView: View {
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var reportLevelError = false
  @State private var commandError: String?
  @State private var showFullCommandConfirm = false
  @State private var showClearConfirm = false
  @State private var routinePendingDelete: CommodoreRoutine?
  @State private var isLookSheetPresented = false

  private var strings: AdmiralStrings { AdmiralStrings() }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 20) {
          commandModeSection(accent: accent)
          appearanceSection(accent: accent)
          contextSection(accent: accent)
          reportLevelSection(accent: accent)
          coordinatesSection(accent: accent)
          routinesSection(accent: accent)
          clearSection
        }
        .padding(16)
      }
      .background(FleetPalette.canvas)
      .navigationTitle(strings.toolsTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.close, action: onDismiss)
            .foregroundStyle(FleetPalette.text)
        }
      }
      .task {
        await store.loadAgentModelsIfNeeded()
      }
      .sheet(isPresented: $isLookSheetPresented) {
        AdmiralLookSheetView(
          store: store,
          onDismiss: { isLookSheetPresented = false }
        )
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
      }
      // #3737 Explicit confirmation required before switching ask -> full
      .alert(strings.fullCommandConfirmTitle, isPresented: $showFullCommandConfirm) {
        Button(strings.fullCommandConfirmAction) {
          commandError = nil
          Task {
            if let err = await store.setCommandMode(.full) {
              commandError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .command)
            }
          }
        }
        .accessibilityIdentifier("admiralFullCommandConfirmButton")
        Button(strings.cancel, role: .cancel) {}
      } message: {
        Text(strings.fullCommandConfirmMessage)
      }
      // C-A08 Explicit confirmation required before deleting a routine
      .confirmationDialog(
        strings.routineRemoveConfirmTitle,
        isPresented: Binding(
          get: { routinePendingDelete != nil },
          set: { if !$0 { routinePendingDelete = nil } }
        ),
        titleVisibility: .visible,
        presenting: routinePendingDelete
      ) { routine in
        Button(strings.routineRemove, role: .destructive) {
          routinePendingDelete = nil
          Task { await store.removeRoutine(routineId: routine.id) }
        }
        Button(strings.cancel, role: .cancel) {
          routinePendingDelete = nil
        }
      }
      .confirmationDialog(
        strings.clearConfirmTitle,
        isPresented: $showClearConfirm,
        titleVisibility: .visible
      ) {
        Button(strings.clearConfirmAction, role: .destructive) {
          Task {
            if await store.clearConversation() {
              onDismiss()
            }
          }
        }
        Button(strings.cancel, role: .cancel) {}
      } message: {
        Text(strings.clearConfirmDetail)
      }
    }
    .tint(accent)
  }

  private func sectionCard<Content: View>(title: String, subtitle: String? = nil, @ViewBuilder content: () -> Content) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Text(title)
          .fleetFont(.footnote, weight: .bold)
          .foregroundStyle(FleetPalette.secondary)
        if let subtitle {
          Spacer(minLength: 4)
          Text(subtitle)
            .fleetFont(.caption2)
            .foregroundStyle(FleetPalette.tertiary)
        }
      }
      .padding(.horizontal, 4)

      VStack(alignment: .leading, spacing: 0) {
        content()
      }
      .padding(14)
      .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 18, style: .continuous)
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
      )
    }
  }

  // MARK: - #3737 Command Mode Section (ask -> full requires explicit confirmation; full -> ask is 1-tap)

  private func commandModeSection(accent: Color) -> some View {
    let isFull = store.commandMode == .full
    return sectionCard(title: strings.commandSectionTitle) {
      VStack(alignment: .leading, spacing: 10) {
        HStack(spacing: 12) {
          VStack(alignment: .leading, spacing: 2) {
            Text(isFull ? strings.commandModeFull : strings.commandModeAsk)
              .fleetFont(.subheadline, weight: .bold)
              .foregroundStyle(FleetPalette.text)
            Text(isFull ? strings.commandModeFullDetail : strings.commandModeAskDetail)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }
          .frame(maxWidth: .infinity, alignment: .leading)

          Button {
            commandError = nil
            if isFull {
              // full -> ask: immediate 1-tap switch without confirmation
              Task {
                if let err = await store.setCommandMode(.ask) {
                  commandError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .command)
                }
              }
            } else {
              // ask -> full: explicit confirmation required
              showFullCommandConfirm = true
            }
          } label: {
            Text(isFull ? strings.fullCommandSwitchToAsk : strings.fullCommandConfirmAction)
              .fleetFont(.caption1, weight: .bold)
              .foregroundStyle(isFull ? FleetPalette.text : FleetPalette.inverse)
              .lineLimit(1)
              .fixedSize(horizontal: true, vertical: false)
              .padding(.horizontal, 12)
              .padding(.vertical, 8)
              .background(
                isFull ? FleetPalette.raised : accent,
                in: Capsule()
              )
          }
          .buttonStyle(.plain)
          .disabled(store.savingCommandMode)
          .accessibilityIdentifier("admiralCommandToggleButton")
        }

        if let commandError, !commandError.isEmpty {
          Text(commandError)
            .fleetFont(.caption1, weight: .medium)
            .foregroundStyle(FleetPalette.coral)
        }
      }
    }
  }

  private func appearanceSection(accent: Color) -> some View {
    sectionCard(title: strings.lookTitle) {
      Button {
        isLookSheetPresented = true
      } label: {
        HStack(spacing: 12) {
          AdmiralStarAvatarView(
            style: store.style,
            starState: store.star.state,
            activity: store.run.step,
            attentionIsError: store.run.phase == .error || store.star.reason == "admiral_turn_error",
            size: 48
          )
          VStack(alignment: .leading, spacing: 2) {
            Text(strings.lookTitle)
              .fleetFont(.subheadline, weight: .bold)
              .foregroundStyle(FleetPalette.text)
            Text("\(strings.hatName(store.style.hatKind)) · \(strings.capeName(store.style.capeKind)) · \(strings.toneName(store.style.tone))")
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(1)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          Image(systemName: "chevron.right")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(FleetPalette.tertiary)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("admiralToolsLookButton")
    }
  }

  private func contextSection(accent: Color) -> some View {
    sectionCard(title: strings.contextTitle) {
      if let ctx = store.run.context, ctx.window > 0 {
        VStack(alignment: .leading, spacing: 10) {
          HStack {
            Text("\(ctx.usedPercent)%")
              .fleetFont(.title3, weight: .bold)
              .foregroundStyle(FleetPalette.text)
              .monospacedDigit()
            Spacer()
            Text("\(formatTokens(ctx.inputTokens)) / \(formatTokens(ctx.window))")
              .fleetFont(.caption1, weight: .medium)
              .foregroundStyle(FleetPalette.secondary)
              .monospacedDigit()
          }

          GeometryReader { geo in
            ZStack(alignment: .leading) {
              Capsule().fill(FleetPalette.raised)
              Capsule()
                .fill(ctx.usedFraction >= 0.85 ? FleetPalette.warn : accent)
                .frame(width: geo.size.width * CGFloat(ctx.usedFraction))
            }
          }
          .frame(height: 8)

          if let compactPct = ctx.compactPercent {
            Text(strings.contextFootnote(percent: compactPct))
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      } else {
        // C-A08: Do not show "No conversation history" when conversation already exists
        Text(store.hasAnyConversationHistory ? strings.contextPending : strings.contextEmpty)
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.secondary)
      }
    }
  }

  private func reportLevelSection(accent: Color) -> some View {
    sectionCard(title: strings.reportLevelTitle) {
      VStack(spacing: 8) {
        ForEach(AdmiralReportLevel.allCases, id: \.self) { level in
          let active = store.reportLevel == level
          Button {
            reportLevelError = false
            Task {
              let ok = await store.setReportLevel(level)
              if !ok { reportLevelError = true }
            }
          } label: {
            HStack(alignment: .top, spacing: 10) {
              Image(systemName: active ? "checkmark.circle.fill" : "circle")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(active ? accent : FleetPalette.tertiary)
                .padding(.top, 1)
              VStack(alignment: .leading, spacing: 2) {
                Text(strings.reportLevelName(level))
                  .fleetFont(.subheadline, weight: .semibold)
                  .foregroundStyle(FleetPalette.text)
                Text(strings.reportLevelDetail(level))
                  .fleetFont(.caption1)
                  .foregroundStyle(FleetPalette.secondary)
                  .multilineTextAlignment(.leading)
              }
              .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 9)
            .background(
              active ? accent.opacity(0.12) : FleetPalette.raised.opacity(0.55),
              in: RoundedRectangle(cornerRadius: 12, style: .continuous)
            )
          }
          .buttonStyle(.plain)
          .disabled(store.savingReportLevel)
          .accessibilityIdentifier("admiralReportLevel_\(level.rawValue)")
        }
        if reportLevelError {
          Text(strings.reportLevelFailed)
            .fleetFont(.caption1)
            .foregroundStyle(FleetPalette.coral)
        }
      }
    }
  }

  private func coordinatesSection(accent: Color) -> some View {
    let coords = store.effectiveCoordinates
    let allModels = store.agentModels.flatMap(\.rows)
    let matchedRow = allModels.first { $0.id == coords.model || $0.launchModel == coords.model }
    let availableEfforts: [String] = {
      if let list = matchedRow?.efforts, !list.isEmpty { return list }
      return ["low", "medium", "high"]
    }()

    return sectionCard(title: strings.modelTitle, subtitle: strings.modelScopeNote) {
      VStack(alignment: .leading, spacing: 14) {
        HStack {
          VStack(alignment: .leading, spacing: 2) {
            Text(matchedRow?.label ?? coords.model)
              .fleetFont(.subheadline, weight: .bold)
              .foregroundStyle(FleetPalette.text)
            Text("\(coords.effort) · \(speedDisplay(coords.speed ?? .standard))")
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
          }
          Spacer()
          if store.isUsingDefaultCoordinates {
            Text(strings.modelDefaultBadge)
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(FleetPalette.secondary)
              .padding(.horizontal, 8)
              .padding(.vertical, 4)
              .background(FleetPalette.raised, in: Capsule())
          } else {
            Button(strings.modelReset) {
              Task { _ = await store.setCoordinates(nil) }
            }
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(accent)
            .disabled(store.savingCoordinates)
            .accessibilityIdentifier("admiralModelResetButton")
          }
        }

        if store.loadingModels {
          HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text(strings.modelLoading)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
          }
        } else if !allModels.isEmpty {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
              ForEach(allModels) { row in
                let targetId = row.launchModel ?? row.id
                let selected = coords.model == row.id || coords.model == targetId
                Button {
                  let nextEffort = row.efforts.contains(coords.effort)
                    ? coords.effort
                    : (row.efforts.first ?? coords.effort)
                  Task {
                    _ = await store.setCoordinates(
                      AdmiralCoordinates(model: targetId, effort: nextEffort, speed: coords.speed)
                    )
                  }
                } label: {
                  Text(row.label)
                    .fleetFont(.caption1, weight: .semibold)
                    .foregroundStyle(selected ? FleetPalette.inverse : FleetPalette.text)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 7)
                    .background(selected ? accent : FleetPalette.raised, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(store.savingCoordinates)
              }
            }
          }
        }

        VStack(alignment: .leading, spacing: 6) {
          Text(strings.effortLabel)
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(FleetPalette.secondary)
          HStack(spacing: 8) {
            ForEach(availableEfforts, id: \.self) { level in
              let active = coords.effort == level
              Button {
                Task {
                  _ = await store.setCoordinates(
                    AdmiralCoordinates(model: coords.model, effort: level, speed: coords.speed)
                  )
                }
              } label: {
                Text(level)
                  .fleetFont(.caption1, weight: .semibold)
                  .foregroundStyle(active ? FleetPalette.inverse : FleetPalette.text)
                  .padding(.horizontal, 11)
                  .padding(.vertical, 6)
                  .background(active ? accent : FleetPalette.raised, in: Capsule())
              }
              .buttonStyle(.plain)
              .disabled(store.savingCoordinates)
            }
          }
        }

        VStack(alignment: .leading, spacing: 6) {
          Text(strings.speedLabel)
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(FleetPalette.secondary)
          HStack(spacing: 8) {
            ForEach(AdmiralSpeedChoice.allCases, id: \.self) { choice in
              let active = (coords.speed ?? .standard) == choice
              Button {
                Task {
                  _ = await store.setCoordinates(
                    AdmiralCoordinates(
                      model: coords.model,
                      effort: coords.effort,
                      speed: choice == .standard ? nil : choice
                    )
                  )
                }
              } label: {
                Text(speedDisplay(choice))
                  .fleetFont(.caption1, weight: .semibold)
                  .foregroundStyle(active ? FleetPalette.inverse : FleetPalette.text)
                  .padding(.horizontal, 11)
                  .padding(.vertical, 6)
                  .background(active ? accent : FleetPalette.raised, in: Capsule())
              }
              .buttonStyle(.plain)
              .disabled(store.savingCoordinates)
            }
          }
        }
      }
    }
  }

  private func routinesSection(accent: Color) -> some View {
    let routines = store.state?.routines ?? []
    let routinesStrings = RoutinesStrings(isKorean: strings.isKorean)
    let tz = store.run.routineTimeZone
    return sectionCard(title: strings.routinesTitle) {
      if routines.isEmpty {
        VStack(alignment: .leading, spacing: 6) {
          Text(strings.routinesEmpty)
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
          Text(strings.routinesExample)
            .fleetFont(.caption1)
            .foregroundStyle(FleetPalette.tertiary)
        }
      } else {
        VStack(spacing: 10) {
          ForEach(routines) { routine in
            let busy = store.busyRoutineIds.contains(routine.id)
            let nextRunMs = store.run.routineNextRuns[routine.id]
            VStack(alignment: .leading, spacing: 8) {
              HStack(alignment: .center, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                  Text(routine.name)
                    .fleetFont(.subheadline, weight: .semibold)
                    .foregroundStyle(FleetPalette.text)
                  Text(RoutinesFormatter.scheduleWord(routine, strings: routinesStrings, timeZoneIdentifier: tz))
                    .fleetFont(.caption1)
                    .foregroundStyle(FleetPalette.secondary)
                  if routine.enabled, let nextRunMs {
                    Text("\(strings.routineNextRunLabel): \(RoutinesFormatter.timeWord(nextRunMs, strings: routinesStrings, timeZoneIdentifier: tz))")
                      .fleetFont(.caption2)
                      .foregroundStyle(FleetPalette.tertiary)
                  } else if !routine.enabled {
                    Text(strings.routinePausedLabel)
                      .fleetFont(.caption2)
                      .foregroundStyle(FleetPalette.tertiary)
                  }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Toggle(
                  "",
                  isOn: Binding(
                    get: { routine.enabled },
                    set: { next in
                      Task { await store.toggleRoutine(routineId: routine.id, enabled: next) }
                    }
                  )
                )
                .labelsHidden()
                .tint(accent)
                .disabled(busy)
              }

              Text(routine.task)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)
                .lineLimit(2)

              HStack(spacing: 8) {
                Button {
                  Task {
                    if await store.runRoutineNow(routine) {
                      onDismiss()
                    }
                  }
                } label: {
                  Label(strings.routineRunNow, systemImage: "play.fill")
                    .fleetFont(.caption1, weight: .semibold)
                    .foregroundStyle(routine.enabled ? accent : FleetPalette.tertiary)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(
                      (routine.enabled ? accent.opacity(0.14) : FleetPalette.raised),
                      in: Capsule()
                    )
                }
                .buttonStyle(.plain)
                // C-A08: Disable "Run now" for paused routines
                .disabled(busy || !routine.enabled)

                Spacer()

                Button(role: .destructive) {
                  routinePendingDelete = routine
                } label: {
                  Label(strings.routineRemove, systemImage: "trash")
                    .fleetFont(.caption1, weight: .medium)
                    .foregroundStyle(FleetPalette.coral)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(FleetPalette.coral.opacity(0.12), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(busy)
              }
            }
            .padding(12)
            .background(FleetPalette.raised.opacity(0.6), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          }
        }
      }
    }
  }

  private var clearSection: some View {
    Button(role: .destructive) {
      showClearConfirm = true
    } label: {
      HStack(spacing: 8) {
        Image(systemName: "trash")
        Text(strings.clear)
          .fleetFont(.subheadline, weight: .semibold)
      }
      .foregroundStyle(FleetPalette.coral)
      .frame(maxWidth: .infinity)
      .padding(.vertical, 13)
      .background(FleetPalette.coral.opacity(0.12), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("admiralClearConversationButton")
  }

  private func speedDisplay(_ choice: AdmiralSpeedChoice) -> String {
    switch choice {
    case .standard: return strings.speedStandard
    case .fast: return strings.speedFast
    case .ultrafast: return strings.speedUltrafast
    }
  }

  private func formatTokens(_ count: Int) -> String {
    if count >= 1_000_000 { return String(format: "%.1fM", Double(count) / 1_000_000.0) }
    if count >= 1_000 { return String(format: "%.1fk", Double(count) / 1_000.0) }
    return "\(count)"
  }
}

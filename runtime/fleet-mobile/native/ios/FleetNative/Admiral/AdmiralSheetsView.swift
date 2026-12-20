import SwiftUI

// MARK: - Activity Sheet (3 sections, filter, task-history search + load more, acknowledge, drilldowns)

struct AdmiralActivitySheetView: View {
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let onDecideAsk: (_ delegationId: String, _ askId: String) -> Void
  let onOpenCommodore: (String) -> Void
  let onOpenTaskForce: (String) -> Void
  let onOpenObjective: (_ commodoreId: String, _ objectiveId: String) -> Void
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var filter: AdmiralActivityFilter = .all
  @State private var searchQuery: String = ""

  private var strings: AdmiralStrings { AdmiralStrings() }

  private var nowMs: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

  private var visibleTasks: [AdmiralTask] {
    let all = store.state?.tasks ?? []
    return all.filter { $0.isVisibleByDefault(nowMs: nowMs) }
  }

  private func matchesQuery(_ task: AdmiralTask) -> Bool {
    let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !q.isEmpty else { return true }
    if task.title.lowercased().contains(q) || task.description.lowercased().contains(q) { return true }
    for id in task.delegationIds {
      if let d = store.delegation(byId: id) {
        if d.displayTargetName.lowercased().contains(q) || d.request.lowercased().contains(q) { return true }
        if d.allObjectives.contains(where: { $0.title.lowercased().contains(q) }) { return true }
      }
    }
    return false
  }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)
    let queried = visibleTasks.filter(matchesQuery)
    let attentionTasks = queried.filter { $0.status == .attention }
    let activeTasks = queried.filter { $0.status == .active }
    let recentTasks = queried.filter { $0.status == .completed || $0.status == .cancelled || $0.status == .closed }

    let showAttention = (filter == .all || filter == .attention) && !attentionTasks.isEmpty
    let showActive = (filter == .all || filter == .active) && !activeTasks.isEmpty
    let showRecent = (filter == .all || filter == .recent) && !recentTasks.isEmpty
    let isSearching = !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    let historyCount = store.state?.historyCount ?? 0

    NavigationStack {
      VStack(spacing: 0) {
        // Search + Filter controls
        VStack(spacing: 10) {
          HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
              .font(.system(size: 14, weight: .medium))
              .foregroundStyle(FleetPalette.secondary)
            TextField(strings.searchPlaceholder, text: $searchQuery)
              .fleetFont(.subheadline)
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled()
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
          LazyVStack(alignment: .leading, spacing: 18) {
            if showAttention {
              taskSection(
                title: strings.sectionAttention,
                tint: FleetPalette.warn,
                tasks: attentionTasks
              )
            }
            if showActive {
              taskSection(
                title: strings.sectionActive,
                tint: FleetPalette.aurora,
                tasks: activeTasks
              )
            }
            if showRecent {
              taskSection(
                title: strings.sectionRecent,
                tint: FleetPalette.positive,
                tasks: recentTasks
              )
            }

            // Past / archived task history results when searching
            if isSearching {
              VStack(alignment: .leading, spacing: 10) {
                Text(strings.sectionHistory)
                  .fleetFont(.footnote, weight: .semibold)
                  .foregroundStyle(FleetPalette.secondary)

                if store.historyLoading {
                  HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(strings.searchingHistory)
                      .fleetFont(.footnote)
                      .foregroundStyle(FleetPalette.secondary)
                  }
                  .padding(.vertical, 8)
                } else if !store.historyTasks.isEmpty {
                  ForEach(store.historyTasks) { task in
                    taskCard(task: task, isArchivedOrHistory: true)
                  }
                  if store.historyNextOffset != nil {
                    Button {
                      store.searchTaskHistory(query: searchQuery, append: true)
                    } label: {
                      HStack(spacing: 6) {
                        if store.historyLoadingMore { ProgressView().controlSize(.small) }
                        Text(store.historyLoadingMore ? strings.loadingOlder : strings.loadMore)
                          .fleetFont(.subheadline, weight: .semibold)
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
                .foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.vertical, 6)
            }

            if !showAttention && !showActive && !showRecent && (!isSearching || (!store.historyLoading && store.historyTasks.isEmpty)) {
              VStack(spacing: 10) {
                Image(systemName: "tray")
                  .font(.system(size: 28, weight: .light))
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
      .background(FleetPalette.canvas)
      .navigationTitle(strings.activityTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.close, action: onDismiss)
        }
        ToolbarItem(placement: .primaryAction) {
          Button(strings.acknowledgeAll) {
            Task { await store.acknowledge() }
          }
          .disabled(store.star.state != .complete)
          .accessibilityIdentifier("admiralAcknowledgeAllButton")
        }
      }
      .onChange(of: searchQuery) { _, next in
        store.searchTaskHistory(query: next, append: false)
      }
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

  private func taskSection(title: String, tint: Color, tasks: [AdmiralTask]) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 6) {
        Circle().fill(tint).frame(width: 7, height: 7)
        Text(title)
          .fleetFont(.footnote, weight: .bold)
          .foregroundStyle(FleetPalette.secondary)
        Text("\(tasks.count)")
          .fleetFont(.caption2, weight: .semibold)
          .foregroundStyle(FleetPalette.tertiary)
      }

      ForEach(tasks) { task in
        taskCard(task: task, isArchivedOrHistory: false)
      }
    }
  }

  private func taskCard(task: AdmiralTask, isArchivedOrHistory: Bool) -> some View {
    let delegations = task.delegationIds.compactMap { store.delegation(byId: $0) }
    return VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .top, spacing: 8) {
        Text(task.emoji.isEmpty ? "✦" : task.emoji)
          .font(.system(size: 18))
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 6) {
            Text(task.title.isEmpty ? strings.admiralName : task.title)
              .fleetFont(.subheadline, weight: .bold)
              .foregroundStyle(FleetPalette.text)
              .lineLimit(2)
            if isArchivedOrHistory || task.archivedAt != nil {
              Text(strings.archivedTag)
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(FleetPalette.secondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(FleetPalette.raised, in: Capsule())
            }
          }
          if !task.description.isEmpty {
            Text(task.description)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(2)
          }
        }
        Spacer(minLength: 4)
        Text(strings.relativeTime(ms: task.updatedAt))
          .fleetFont(.caption2)
          .foregroundStyle(FleetPalette.tertiary)
      }

      if !delegations.isEmpty {
        VStack(alignment: .leading, spacing: 8) {
          ForEach(delegations) { del in
            delegationBranchRow(del)
          }
        }
      }
    }
    .padding(14)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 18, style: .continuous)
        .strokeBorder(
          task.status == .attention ? FleetPalette.warn.opacity(0.42) : MobileHomePalette.hairline,
          lineWidth: 1
        )
    )
  }

  private func delegationBranchRow(_ del: AdmiralDelegation) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Image(systemName: del.isTaskForce ? "person.3.fill" : "person.fill")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(FleetPalette.secondary)
        Text(del.displayTargetName)
          .fleetFont(.footnote, weight: .semibold)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(1)
        Spacer(minLength: 6)
        Text(strings.delegationStatusLabel(del.status))
          .fleetFont(.caption2, weight: .semibold)
          .foregroundStyle(statusColor(del.status))
          .lineLimit(1)
          .fixedSize(horizontal: true, vertical: false)
          .padding(.horizontal, 8)
          .padding(.vertical, 3)
          .background(statusColor(del.status).opacity(0.14), in: Capsule())
      }

      if let summary = del.summary, !summary.isEmpty {
        Text(summary)
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
          .lineLimit(2)
      }

      HStack(spacing: 8) {
        if let firstAsk = del.openAsks.first {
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

      // Objective progress rows with drilldown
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
              Text(obj.title)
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
    .padding(10)
    .background(FleetPalette.canvas.opacity(0.6), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
  }

  private func statusColor(_ status: AdmiralDelegationStatus) -> Color {
    switch status {
    case .waitingInput: return FleetPalette.warn
    case .working, .queued: return FleetPalette.aurora
    case .completed: return FleetPalette.positive
    case .failed: return FleetPalette.coral
    case .cancelled: return FleetPalette.secondary
    }
  }
}

// MARK: - Admiral Tools Sheet (Report level, Coordinates, Routines, Context Gauge, Clear)

struct AdmiralToolsSheetView: View {
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var reportLevelError = false
  @State private var showClearConfirm = false
  @State private var isLookSheetPresented = false

  private var strings: AdmiralStrings { AdmiralStrings() }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 20) {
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
        Text(strings.contextEmpty)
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

        // Effort chips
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

        // Speed chips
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
            VStack(alignment: .leading, spacing: 8) {
              HStack(alignment: .center, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                  Text(routine.name)
                    .fleetFont(.subheadline, weight: .semibold)
                    .foregroundStyle(FleetPalette.text)
                  Text(formatSchedule(routine.schedule))
                    .fleetFont(.caption1)
                    .foregroundStyle(FleetPalette.secondary)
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
                    .foregroundStyle(accent)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(accent.opacity(0.14), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(busy)

                Spacer()

                Button(role: .destructive) {
                  Task { await store.removeRoutine(routineId: routine.id) }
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

  private func formatSchedule(_ schedule: CommodoreRoutineSchedule) -> String {
    switch schedule {
    case .daily(let time, let days):
      if days.isEmpty || days.count == 7 {
        return strings.isKorean ? "매일 \(time)" : "Daily at \(time)"
      }
      return strings.isKorean ? "지정 요일 \(time)" : "Scheduled \(time)"
    case .every(let minutes):
      return strings.isKorean ? "\(minutes)분마다" : "Every \(minutes)m"
    case .once(let atMs):
      let date = Date(timeIntervalSince1970: Double(atMs) / 1000.0)
      let f = DateFormatter()
      f.dateStyle = .short
      f.timeStyle = .short
      return f.string(from: date)
    }
  }
}

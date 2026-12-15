import SwiftUI

/// Read-only Objective Detail screen.
/// Always looks up the objective live from the current board by `(commodoreId, objectiveId)` pair.
/// Mirrors the mobile info panel layout: flat header (single full title, flow status, affiliation,
/// commander-inclusive crew count, distinct mission/criteria counts), thin hairline dividers,
/// neutral brief (3-line collapse) + single criteria meter, criteria, missions, decisions, results,
/// and retrospective.
struct ObjectiveDetailView: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let target: ObjectiveTargetKey
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let showBackButton: Bool
  let onBack: (() -> Void)?
  var allowChat = false
  var focusMissionId: String? = nil
  var readonlyObjective: ObjectiveItem? = nil
  var onRefreshReadOnly: (() -> Void)? = nil
  var onArchiveStandalone: ((_ objective: ObjectiveItem) async -> Bool)? = nil
  var onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)? = nil
  @State private var showingChat = false
  @State private var isArchivingStandalone = false
  @State private var archiveInstanceToken = UUID()

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var isBriefExpanded = false
  @State private var isRetroExpanded = false

  private var verifiedReadOnlyObjective: ObjectiveItem? {
    guard let item = readonlyObjective,
          item.id == target.objectiveId,
          item.commodoreId == target.commodoreId else { return nil }
    return item
  }

  private var isReadOnlyArchivedMode: Bool { readonlyObjective != nil }

  private var objective: ObjectiveItem? {
    isReadOnlyArchivedMode ? verifiedReadOnlyObjective : store.objective(for: target)
  }

  var body: some View {
    Group {
      if isReadOnlyArchivedMode {
        if let verifiedReadOnlyObjective {
          detailScrollView(verifiedReadOnlyObjective)
        } else {
          ObjectiveBlockedStateView(
            reason: .objectiveRemoved,
            strings: strings,
            onReturn: onBack
          )
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(MobileHomePalette.canvas)
        }
      } else {
        switch store.phase {
      case .idle, .loading:
        VStack(spacing: 12) {
          ProgressView()
          Text(strings.loadingObjectives)
            .fleetFont(.subheadline)
            .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(MobileHomePalette.canvas)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("objectiveDetailLoading")

      case .reconnecting:
        ContentUnavailableView {
          Label(strings.reconnectingTitle, systemImage: "arrow.triangle.2.circlepath")
            .fleetFont(.title2, weight: .semibold)
        } description: {
          Text(strings.reconnectingDescription)
            .fleetFont(.body)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(MobileHomePalette.canvas)
        .accessibilityIdentifier("objectiveDetailReconnecting")

      case .blocked(let reason):
        ObjectiveBlockedStateView(
          reason: reason,
          strings: strings,
          onReturn: onBack
        )
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(MobileHomePalette.canvas)

      case .failed(let message):
        ContentUnavailableView {
          Label(strings.detailUnavailableTitle, systemImage: "exclamationmark.triangle")
            .fleetFont(.title2, weight: .semibold)
        } description: {
          Text(message)
            .fleetFont(.body)
        } actions: {
          Button(strings.retry) {
            store.retry()
          }
          .fleetFont(.body)
          .buttonStyle(.borderedProminent)
          if let onBack {
            Button(showBackButton ? strings.backToOrigin : strings.backToList, action: onBack)
              .fleetFont(.body)
              .buttonStyle(.bordered)
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(MobileHomePalette.canvas)
        .accessibilityIdentifier("objectiveDetailError")

      case .loaded:
        if let objective {
          detailScrollView(objective)
        } else {
          ObjectiveBlockedStateView(
            reason: store.detailUnavailableReason ?? .objectiveRemoved,
            strings: strings,
            onReturn: onBack
          )
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(MobileHomePalette.canvas)
        }
      }
      }
    }
    .navigationTitle(objective == nil ? strings.objectivesTitle : "")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      if showBackButton, let onBack {
        ToolbarItem(placement: .topBarLeading) {
          Button(action: onBack) {
            HStack(spacing: 4) {
              Image(systemName: "chevron.backward")
              Text(strings.backToOrigin)
            }
          }
          .accessibilityIdentifier("objectiveDetailDirectBackButton")
        }
      }
      ToolbarItem(placement: .topBarTrailing) {
        HStack(spacing: 8) {
          if !isReadOnlyArchivedMode,
             !store.isContentHidden,
             let objective,
             !objective.isArchived,
             (objective.isDone || objective.hasSession != true),
             let onArchiveStandalone {
            Menu {
              Button {
                guard !isArchivingStandalone else { return }
                isArchivingStandalone = true
                let instanceToken = archiveInstanceToken
                Task {
                  let ok = await onArchiveStandalone(objective)
                  await MainActor.run {
                    isArchivingStandalone = false
                    guard archiveInstanceToken == instanceToken else { return }
                    if ok {
                      onBack?()
                    }
                  }
                }
              } label: {
                Label(strings.isKorean ? "보관" : "Archive", systemImage: "archivebox")
              }
              .disabled(isArchivingStandalone)
            } label: {
              Image(systemName: "ellipsis.circle")
            }
            .accessibilityLabel(strings.isKorean ? "작업 메뉴" : "Objective menu")
            .accessibilityIdentifier("objectiveDetailOverflowMenu")
          }
          Button {
            if let onRefreshReadOnly {
              onRefreshReadOnly()
            } else if !isReadOnlyArchivedMode {
              store.refresh(reason: .manual)
            }
          } label: {
            if !isReadOnlyArchivedMode && store.isRefreshing {
              ProgressView()
            } else {
              Image(systemName: "arrow.clockwise")
            }
          }
          .disabled(isReadOnlyArchivedMode ? (onRefreshReadOnly == nil) : (store.isRefreshing || store.isContentHidden))
          .accessibilityLabel(strings.refresh)
          .accessibilityIdentifier("objectiveDetailRefreshButton")
        }
      }
    }
    .allowsHitTesting(!showingChat)
    .accessibilityHidden(showingChat)
    .toolbar(showingChat ? .hidden : .visible, for: .navigationBar)
    .overlay {
      if showingChat && !isReadOnlyArchivedMode {
        CommanderChatDestination(
          store: store,
          target: target,
          avatarBook: avatarBook,
          strings: strings,
          onArchiveRootRecord: onArchiveRootRecord
        ) {
          showingChat = false
        }
        .transition(reduceMotion ? .opacity : .move(edge: .trailing))
      }
    }
    .animation(reduceMotion ? .linear(duration: MobileHomeMotionSpec.reducedFadeDuration) : .easeInOut(duration: 0.26), value: showingChat)
    .onChange(of: target) { _, _ in
      archiveInstanceToken = UUID()
      showingChat = false
      isBriefExpanded = false
      isRetroExpanded = false
    }
    .onDisappear {
      archiveInstanceToken = UUID()
    }
  }

  // MARK: - Detail Scroll Body

  private func detailScrollView(_ objective: ObjectiveItem) -> some View {
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          headerSection(objective)

          if !isReadOnlyArchivedMode, let inlineError = store.inlineError {
            sectionDivider
            inlineErrorRow(inlineError)
          }

          if !objective.trimmedNote.isEmpty || !objective.criteria.isEmpty {
            sectionDivider
            briefSection(objective)
          }

          if !objective.criteria.isEmpty || !objective.criteriaProposals.isEmpty {
            sectionDivider
            criteriaSection(objective)
          }

          if !objective.missions.isEmpty {
            sectionDivider
            missionsSection(objective)
          }

          if !objective.decisions.isEmpty {
            sectionDivider
            decisionsSection(objective)
          }

          if !objective.results.isEmpty {
            sectionDivider
            resultsSection(objective)
          }

          if let retrospective = objective.handoff?.retrospective, !retrospective.isEmpty {
            sectionDivider
            retrospectiveSection(retrospective)
          }

          if objective.trimmedNote.isEmpty
              && objective.criteria.isEmpty
              && objective.missions.isEmpty
              && objective.decisions.isEmpty
              && objective.results.isEmpty {
            sectionDivider
            Text(strings.noBriefDetails)
              .fleetFont(.subheadline)
              .foregroundStyle(.secondary)
              .frame(maxWidth: .infinity, alignment: .center)
              .padding(.horizontal, 16)
              .padding(.vertical, 28)
          }
        }
        .padding(.bottom, 24)
      }
      .background(MobileHomePalette.canvas)
      .refreshable {
        if let onRefreshReadOnly {
          onRefreshReadOnly()
        } else if !isReadOnlyArchivedMode {
          store.refresh(reason: .manual)
        }
      }
      .accessibilityIdentifier("objectiveDetailScroll")
      .onAppear {
        if let id = focusMissionId { proxy.scrollTo(id, anchor: .top) }
      }
    }
  }

  // MARK: - Header

  private func headerSection(_ objective: ObjectiveItem) -> some View {
    var statusParts: [String] = [strings.objectiveFlowStatusLabel(objective.flowColumn)]
    if objective.today {
      statusParts.append(strings.todayBadge)
    }
    if let dueDate = objective.dueDate, !dueDate.isEmpty {
      statusParts.append(strings.dueDateLabel(dueDate))
    }
    statusParts.append(strings.readOnlyBadge)

    var affiliationParts: [String] = [
      store.scope?.commodoreName(for: objective.commodoreId),
      store.scope?.theaterLabel(commodoreId: objective.commodoreId, theaterId: objective.theaterId),
    ].compactMap { $0 }.filter { !$0.isEmpty }
    affiliationParts.append(strings.crewCountLabel(memberCount: objective.members.count))

    var metricParts: [String] = []
    if objective.totalMissionCount > 0 {
      metricParts.append(
        strings.missionProgress(done: objective.completedMissionCount, total: objective.totalMissionCount)
      )
    }
    if objective.totalCriteriaCount > 0 {
      metricParts.append(
        strings.criteriaProgress(met: objective.metCriteriaCount, total: objective.totalCriteriaCount)
      )
    }

    return VStack(alignment: .leading, spacing: 8) {
      if allowChat && !isReadOnlyArchivedMode, store.chatSession(for: target) != nil {
        Button {
          guard store.chatSession(for: target) != nil else { return }
          showingChat = true
        } label: {
          Label(strings.isKorean ? "지휘관 대화" : "Commander chat", systemImage: "bubble.left.and.bubble.right")
            .fleetFont(.subheadline, weight: .medium)
        }
        .accessibilityIdentifier("openCommanderChat")
      }
      Text(objective.title)
        .fleetFont(.title3, weight: .semibold)
        .foregroundStyle(.primary)
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityAddTraits(.isHeader)

      Text(statusParts.joined(separator: " · "))
        .fleetFont(.footnote)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)

      HStack(alignment: .center, spacing: 6) {
        MongleAvatarView(
          input: ObjectiveAvatarResolver.commanderInput(for: objective, book: avatarBook, size: 20)
        )
        .accessibilityHidden(true)

        Text(affiliationParts.joined(separator: " · "))
          .fleetFont(.footnote)
          .foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }

      if !metricParts.isEmpty {
        Text(metricParts.joined(separator: " · "))
          .fleetFont(.caption1, weight: .medium)
          .monospacedDigit()
          .foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.top, 2)
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 14)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func inlineErrorRow(_ message: String) -> some View {
    HStack(spacing: 10) {
      Image(systemName: "exclamationmark.triangle")
        .foregroundStyle(.secondary)
        .accessibilityHidden(true)
      Text(message)
        .fleetFont(.footnote)
        .foregroundStyle(.primary)
      Spacer(minLength: 4)
      Button(strings.retry) {
        store.retry()
      }
      .fleetFont(.footnote, weight: .semibold)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(MobileHomePalette.subtleFill)
  }

  // MARK: - Brief & Criteria Progress Meter

  private func briefSection(_ objective: ObjectiveItem) -> some View {
    let brief = objective.trimmedNote
    let shouldAllowToggle = brief.count > 140 || brief.contains("\n")

    return VStack(alignment: .leading, spacing: 10) {
      if !brief.isEmpty {
        Text(strings.briefTitle)
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(.secondary)
          .accessibilityAddTraits(.isHeader)

        Text(brief)
          .fleetFont(.subheadline)
          .foregroundStyle(.primary)
          .lineLimit(shouldAllowToggle && !isBriefExpanded ? 3 : nil)
          .fixedSize(horizontal: false, vertical: true)

        if shouldAllowToggle {
          Button {
            if reduceMotion {
              isBriefExpanded.toggle()
            } else {
              withAnimation(.easeInOut(duration: 0.22)) {
                isBriefExpanded.toggle()
              }
            }
          } label: {
            HStack(spacing: 4) {
              Text(isBriefExpanded ? strings.showLess : strings.showMore)
                .fleetFont(.caption1, weight: .medium)
              Image(systemName: isBriefExpanded ? "chevron.up" : "chevron.down")
                .font(.caption2.weight(.semibold))
            }
            .foregroundStyle(.secondary)
          }
          .accessibilityIdentifier("objectiveBriefToggle")
        }
      }

      if !objective.criteria.isEmpty {
        VStack(alignment: .leading, spacing: 6) {
          Text(strings.criteriaProgress(met: objective.metCriteriaCount, total: objective.totalCriteriaCount))
            .fleetFont(.caption1)
            .monospacedDigit()
            .foregroundStyle(.secondary)
          ProgressView(value: objective.criteriaProgressFraction)
            .progressViewStyle(.linear)
            .tint(.primary)
        }
        .padding(.top, brief.isEmpty ? 0 : 4)
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 14)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  // MARK: - Criteria Section

  private func criteriaSection(_ objective: ObjectiveItem) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      sectionHeader(
        title: strings.criteriaTitle,
        countText: strings.criteriaMetSummary(met: objective.metCriteriaCount, total: objective.totalCriteriaCount)
      )

      if !objective.criteriaProposals.isEmpty {
        HStack(spacing: 8) {
          Image(systemName: "clock")
            .foregroundStyle(.secondary)
            .accessibilityHidden(true)
          Text(strings.pendingProposalsNotice(objective.criteriaProposals.count))
            .fleetFont(.caption1)
            .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MobileHomePalette.subtleFill)
      }

      if !objective.criteria.isEmpty {
        ForEach(Array(objective.criteria.enumerated()), id: \.element.id) { index, criterion in
          HStack(alignment: .top, spacing: 10) {
            Image(systemName: criterion.isMet ? "checkmark.circle.fill" : "circle")
              .font(.body)
              .foregroundStyle(criterion.isMet ? .primary : .secondary)
              .padding(.top, 1)
              .accessibilityLabel(strings.criterionStateAccessibility(isMet: criterion.isMet))

            VStack(alignment: .leading, spacing: 4) {
              Text(criterion.text)
                .fleetFont(.subheadline)
                .foregroundStyle(criterion.isMet ? .secondary : .primary)
                .fixedSize(horizontal: false, vertical: true)

              if let evidence = criterion.trimmedEvidence {
                Text(strings.criterionEvidence(evidence))
                  .fleetFont(.caption1)
                  .foregroundStyle(.secondary)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 11)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityElement(children: .combine)

          if index < objective.criteria.count - 1 {
            rowDivider(leading: 42)
          }
        }
      }
    }
    .padding(.top, 12)
    .padding(.bottom, 4)
  }

  // MARK: - Missions Section

  private func missionsSection(_ objective: ObjectiveItem) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      sectionHeader(
        title: strings.missionsTitle,
        countText: strings.missionsDoneSummary(done: objective.completedMissionCount, total: objective.totalMissionCount)
      )

      ForEach(Array(objective.missions.enumerated()), id: \.element.id) { index, mission in
        let assignedMember = objective.member(for: mission.member)
        let roleName = assignedMember?.role ?? strings.commanderRole

        HStack(alignment: .top, spacing: 10) {
          if let assignedMember {
            MongleAvatarView(
              input: ObjectiveAvatarResolver.memberInput(
                for: assignedMember,
                objectiveDone: objective.isDone,
                book: avatarBook,
                size: 28
              )
            )
          } else {
            MongleAvatarView(
              input: ObjectiveAvatarResolver.commanderInput(
                for: objective,
                book: avatarBook,
                size: 28
              )
            )
          }

          VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
              Text("\(index + 1)")
                .fleetFont(.caption2, weight: .semibold)
                .monospacedDigit()
                .foregroundStyle(.secondary)

              Text(mission.displayTitle)
                .fleetFont(.subheadline, weight: .medium)
                .foregroundStyle(mission.done ? .secondary : .primary)
                .fixedSize(horizontal: false, vertical: true)
            }

            Text(roleName)
              .fleetFont(.caption1)
              .foregroundStyle(.secondary)

            if mission.hasSeparateBody {
              Text(mission.text)
                .fleetFont(.caption1)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }

            if let latestLine = mission.latestRecordLine {
              Text(latestLine)
                .fleetFont(.caption1)
                .foregroundStyle(Color.primary.opacity(0.82))
                .padding(.top, 2)
                .fixedSize(horizontal: false, vertical: true)
            }

            if mission.unplaced == true && !mission.done {
              Text(strings.unplacedMission)
                .fleetFont(.caption2, weight: .medium)
                .foregroundStyle(.secondary)
            }
          }

          Spacer(minLength: 4)

          if mission.done {
            Image(systemName: "checkmark.circle.fill")
              .font(.body)
              .foregroundStyle(Color.primary.opacity(0.75))
              .accessibilityLabel(strings.missionStateAccessibility(done: true))
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .id(mission.id)
        .background(focusMissionId == mission.id ? Color.accentColor.opacity(0.08) : Color.clear)
        .accessibilityElement(children: .combine)

        if index < objective.missions.count - 1 {
          rowDivider(leading: 54)
        }
      }
    }
    .padding(.top, 12)
    .padding(.bottom, 4)
  }

  // MARK: - Decisions Section

  private func decisionsSection(_ objective: ObjectiveItem) -> some View {
    let ordered = Array(objective.decisions.reversed())
    return VStack(alignment: .leading, spacing: 0) {
      sectionHeader(title: strings.decisionsTitle, countText: "\(ordered.count)")

      ForEach(Array(ordered.enumerated()), id: \.element.id) { index, decision in
        let answer = decision.formattedAnswer(declinedLabel: strings.declinedAnswer)

        VStack(alignment: .leading, spacing: 5) {
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            if let header = decision.question.header, !header.isEmpty {
              Text(header)
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            if let time = strings.formatTimestamp(decision.updatedAt ?? decision.at) {
              Text(time)
                .fleetFont(.caption2)
                .foregroundStyle(.tertiary)
            }
          }

          Text(decision.question.text)
            .fleetFont(.subheadline)
            .foregroundStyle(.primary)
            .fixedSize(horizontal: false, vertical: true)

          if !answer.isEmpty {
            Text("→ \(answer)")
              .fleetFont(.subheadline, weight: .medium)
              .foregroundStyle(decision.declined == true ? .secondary : .primary)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)

        if index < ordered.count - 1 {
          rowDivider(leading: 16)
        }
      }
    }
    .padding(.top, 12)
    .padding(.bottom, 4)
  }

  // MARK: - Results Section

  private func resultsSection(_ objective: ObjectiveItem) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      sectionHeader(title: strings.resultsTitle, countText: "\(objective.results.count)")

      ForEach(Array(objective.results.enumerated()), id: \.element.id) { index, entry in
        HStack(alignment: .top, spacing: 10) {
          Image(systemName: resultSymbol(for: entry))
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .frame(width: 28, height: 28)
            .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .accessibilityHidden(true)

          VStack(alignment: .leading, spacing: 3) {
            Text(resultTitle(for: entry))
              .fleetFont(.subheadline, weight: .medium)
              .foregroundStyle(.primary)
              .fixedSize(horizontal: false, vertical: true)

            if let subtitle = resultSubtitle(for: entry) {
              Text(subtitle)
                .fleetFont(.caption1)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }

            if let note = entry.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty {
              Text(note)
                .fleetFont(.caption1)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)

        if index < objective.results.count - 1 {
          rowDivider(leading: 54)
        }
      }
    }
    .padding(.top, 12)
    .padding(.bottom, 4)
  }

  // MARK: - Retrospective Section

  private func retrospectiveSection(_ retrospective: ObjectiveRetrospective) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text(strings.retrospectiveTitle)
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(.secondary)
          .accessibilityAddTraits(.isHeader)
        Spacer()
        Button {
          if reduceMotion {
            isRetroExpanded.toggle()
          } else {
            withAnimation(.easeInOut(duration: 0.22)) {
              isRetroExpanded.toggle()
            }
          }
        } label: {
          HStack(spacing: 4) {
            Text(isRetroExpanded ? strings.showLess : strings.showMore)
              .fleetFont(.caption1, weight: .medium)
            Image(systemName: isRetroExpanded ? "chevron.up" : "chevron.down")
              .font(.caption2.weight(.semibold))
          }
          .foregroundStyle(.secondary)
        }
      }

      if isRetroExpanded {
        if !retrospective.wentWell.isEmpty {
          retrospectiveGroup(title: strings.wentWellTitle, pairs: retrospective.wentWell)
        }
        if !retrospective.fellShort.isEmpty {
          retrospectiveGroup(title: strings.fellShortTitle, pairs: retrospective.fellShort)
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 14)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func retrospectiveGroup(
    title: String,
    pairs: [ObjectiveRetrospectivePair]
  ) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(.secondary)
      ForEach(Array(pairs.enumerated()), id: \.offset) { _, pair in
        VStack(alignment: .leading, spacing: 2) {
          Text(pair.point)
            .fleetFont(.subheadline)
            .foregroundStyle(.primary)
            .fixedSize(horizontal: false, vertical: true)
          if !pair.detail.isEmpty {
            Text(pair.detail)
              .fleetFont(.caption1)
              .foregroundStyle(.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      }
    }
  }

  // MARK: - Helpers

  private var sectionDivider: some View {
    Rectangle()
      .fill(MobileHomePalette.hairline)
      .frame(height: 1)
  }

  private func rowDivider(leading: CGFloat) -> some View {
    Rectangle()
      .fill(MobileHomePalette.hairline)
      .frame(height: 1)
      .padding(.leading, leading)
  }

  private func sectionHeader(title: String, countText: String) -> some View {
    HStack {
      Text(title)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(.secondary)
      Spacer()
      Text(countText)
        .fleetFont(.caption1)
        .monospacedDigit()
        .foregroundStyle(.secondary)
    }
    .padding(.horizontal, 16)
    .padding(.bottom, 6)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }

  private func resultSymbol(for entry: ObjectiveResultItem) -> String {
    switch entry.kind {
    case .pr: return "arrow.triangle.pull"
    case .evidence: return entry.isImageEvidence ? "photo" : "doc.text"
    case .artifact, .unknown: return "link"
    }
  }

  private func resultTitle(for entry: ObjectiveResultItem) -> String {
    if let label = entry.label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
      return label
    }
    switch entry.kind {
    case .pr:
      return entry.observation?.title ?? entry.prReference ?? entry.url ?? strings.untitledArtifact
    case .evidence:
      return entry.name ?? strings.untitledArtifact
    case .artifact, .unknown:
      return entry.url ?? strings.untitledArtifact
    }
  }

  private func resultSubtitle(for entry: ObjectiveResultItem) -> String? {
    switch entry.kind {
    case .pr:
      var parts: [String] = []
      if let ref = entry.prReference { parts.append(ref) }
      if let state = entry.observation?.state { parts.append(strings.prStateLabel(state)) }
      return parts.isEmpty ? nil : parts.joined(separator: " · ")
    case .evidence:
      var parts: [String] = []
      if entry.label != nil, let name = entry.name { parts.append(name) }
      if let bytes = entry.bytes { parts.append(strings.formatBytes(bytes)) }
      return parts.isEmpty ? nil : parts.joined(separator: " · ")
    case .artifact, .unknown:
      return entry.label != nil ? entry.url : nil
    }
  }
}

import SwiftUI

// MARK: - Board Triage List View (B-13)

struct ObjectiveTriageListView: View {
  let snapshot: ObjectiveTriageSnapshot
  let store: ObjectiveBrowserStore
  let searchQuery: String
  let today: String
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let reduceMotion: Bool
  let hasActiveFilter: Bool
  let onStartPacket: (String?) -> Void
  let onSelectObjectiveDetail: (ObjectiveItem) -> Void
  let onOpenCommodoreChat: ((_ commodoreId: String, _ askId: String?) -> Void)?
  let onResetFilters: () -> Void

  @Environment(\.objectiveOwnerPort) private var ownerPort
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    if snapshot.steps.isEmpty {
      emptyState
    } else {
      VStack(alignment: .leading, spacing: 0) {
        startPacketBanner
          .padding(.horizontal, 16)
          .padding(.top, 12)
          .padding(.bottom, 10)

        let hasYourTurn = !snapshot.asks.isEmpty || !snapshot.personHoldObjectives.isEmpty
        if hasYourTurn {
          sectionHeader(
            title: strings.triageYourTurnSection,
            count: snapshot.asks.count + snapshot.personHoldObjectives.count,
            tint: FleetPalette.apex
          )

          ForEach(snapshot.asks) { entry in
            triageAskRow(entry)
            rowDivider
          }

          ForEach(Array(snapshot.personHoldObjectives.enumerated()), id: \.element.targetKey) { index, item in
            triageObjectiveRow(item)
            if index < snapshot.personHoldObjectives.count - 1 {
              rowDivider
            }
          }
        }

        if !snapshot.attentionOnlyObjectives.isEmpty {
          sectionHeader(
            title: strings.triageNeedsAttentionSection,
            count: snapshot.attentionOnlyObjectives.count,
            tint: FleetPalette.secondary
          )
          .padding(.top, hasYourTurn ? 12 : 0)

          ForEach(Array(snapshot.attentionOnlyObjectives.enumerated()), id: \.element.targetKey) { index, item in
            triageObjectiveRow(item)
            if index < snapshot.attentionOnlyObjectives.count - 1 {
              rowDivider
            }
          }
        }
      }
    }
  }

  private var emptyState: some View {
    ContentUnavailableView {
      Label(
        hasActiveFilter ? strings.filterNoMatchesTitle : strings.triageEmptyTitle,
        systemImage: "checkmark.circle"
      )
      .fleetFont(.title2, weight: .semibold)
    } description: {
      Text(
        hasActiveFilter
          ? strings.filterNoMatchesDescription(total: snapshot.unfilteredTotal)
          : strings.triageEmptyDescription
      )
      .fleetFont(.body)
    } actions: {
      if hasActiveFilter {
        Button(strings.filterResetAction, action: onResetFilters)
          .fleetFont(.body)
          .buttonStyle(.bordered)
      }
    }
    .padding(.vertical, 32)
    .accessibilityIdentifier("objectiveTriageEmpty")
  }

  private var startPacketBanner: some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 3) {
        Text(strings.triageBannerTitle(count: snapshot.filteredTotal))
          .fleetFont(.subheadline, weight: .semibold)
          .foregroundStyle(FleetPalette.text)
        Text(strings.triageQueueSummary(asks: snapshot.asks.count, objectives: snapshot.objectives.count))
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
      }
      Spacer(minLength: 8)
      Button {
        onStartPacket(snapshot.steps.first?.key)
      } label: {
        HStack(spacing: 5) {
          Text(strings.triageStartContinuousAction)
          Image(systemName: "arrow.right")
            .font(.system(size: 11, weight: .bold))
        }
      }
      .buttonStyle(ObjectiveNeutralProminentButtonStyle())
      .accessibilityIdentifier("objectiveTriageStartPacketButton")
    }
    .padding(14)
    .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
  }

  private func sectionHeader(title: String, count: Int, tint: Color) -> some View {
    HStack(spacing: 6) {
      Text(title)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(tint)
      Text("\(count)")
        .fleetFont(.caption1, weight: .semibold)
        .monospacedDigit()
        .foregroundStyle(FleetPalette.secondary)
      Spacer()
    }
    .padding(.horizontal, 18)
    .padding(.top, 10)
    .padding(.bottom, 6)
  }

  private var rowDivider: some View {
    Rectangle()
      .fill(MobileHomePalette.hairline)
      .frame(height: 1)
      .padding(.horizontal, 18)
  }

  private func triageAskRow(_ entry: ObjectiveTriageAskEntry) -> some View {
    let owner = store.scope?.commodore(for: entry.ask.commodoreId)
    return Button {
      onStartPacket(entry.ask.stepKey)
    } label: {
      VStack(alignment: .leading, spacing: 6) {
        HStack(spacing: 6) {
          Text(strings.triageAskBadge)
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(FleetPalette.apex)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(FleetPalette.apex.opacity(0.12), in: Capsule())

          if entry.ask.questions.count > 1 {
            Text(strings.triageAskQuestionCount(entry.ask.questions.count))
              .fleetFont(.caption2, weight: .medium)
              .foregroundStyle(FleetPalette.secondary)
          }

          Spacer(minLength: 4)

          if let age = strings.formatTimestamp(entry.ask.at) {
            Text(age)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
          }
        }

        Text(ObjectiveHighlightedText.make(entry.ask.oneLineSummary, query: searchQuery))
          .fleetFont(.body, weight: .semibold)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
          .fixedSize(horizontal: false, vertical: true)

        if let reason = entry.ask.distinctReason {
          Text(ObjectiveHighlightedText.make(reason, query: searchQuery))
            .fleetFont(.footnote)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
        }

        HStack(spacing: 6) {
          if let owner {
            MongleAvatarView(
              input: ObjectiveAvatarResolver.commodoreInput(for: owner, book: avatarBook, size: 18)
            )
          }
          Text(ObjectiveHighlightedText.make(entry.commodoreName, query: searchQuery))
            .fleetFont(.footnote)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(1)

          if let title = entry.objectiveTitle {
            Text("·")
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.secondary)
            SwarmAttributedTitleView(
              ObjectiveHighlightedText.make(title, query: searchQuery),
              plainTitle: title,
              mode: entry.objectiveExecutionMode,
              referenceId: entry.ask.objectiveId,
              textStyle: .footnote
            )
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(1)
          }

          Spacer(minLength: 4)

          if canOpenCommodore(entry.ask.commodoreId) {
            Button(strings.triageAskReplyAction) {
              openCommodore(commodoreId: entry.ask.commodoreId, askId: entry.ask.id)
            }
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(FleetPalette.aurora)
            .buttonStyle(.plain)
          }
        }
        .padding(.top, 2)
      }
      .padding(.horizontal, 18)
      .padding(.vertical, 14)
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(ObjectivePressButtonStyle(reduceMotion: reduceMotion))
    .accessibilityIdentifier("objectiveTriageAskRow_\(entry.ask.commodoreId)_\(entry.ask.id)")
  }

  private func triageObjectiveRow(_ objective: ObjectiveItem) -> some View {
    let owner = store.scope?.commodore(for: objective.commodoreId)
    let ownerName = store.scope?.commodoreName(for: objective.commodoreId) ?? objective.commodoreId
    let overdue = objective.isOverdue(today: today)
    let stepKey = ObjectiveTriageStep.objectiveKey(commodoreId: objective.commodoreId, objectiveId: objective.id)

    return Button {
      onStartPacket(stepKey)
    } label: {
      VStack(alignment: .leading, spacing: 6) {
        HStack(spacing: 6) {
          if let review = objective.pendingReview {
            let label = review.title(ko: strings.isKorean)
            Text(strings.isKorean ? "내 차례 · \(label)" : "Your turn · \(label)")
              .fleetFont(.caption1, weight: .semibold)
              .foregroundStyle(FleetPalette.apex)
              .padding(.horizontal, 8)
              .padding(.vertical, 2)
              .background(FleetPalette.apex.opacity(0.12), in: Capsule())
          }
          if objective.hasDueDate, let due = objective.trimmedDueDate {
            let short = ObjectiveDueDate.shortLabel(due)
            Text(overdue ? strings.dueOverdueBadge(short) : strings.dueShortBadge(short))
              .fleetFont(.caption1, weight: overdue ? .semibold : .medium)
              .foregroundStyle(overdue ? FleetPalette.coral : FleetPalette.secondary)
              .padding(.horizontal, 8)
              .padding(.vertical, 2)
              .background(
                (overdue ? FleetPalette.coral : FleetPalette.secondary).opacity(0.12),
                in: Capsule()
              )
          }
          Spacer(minLength: 4)
          if let age = strings.formatTimestamp(objective.effectiveUpdatedAt) {
            Text(age)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
          }
        }

        SwarmAttributedTitleView(
          ObjectiveHighlightedText.make(objective.title, query: searchQuery),
          plainTitle: objective.title,
          mode: objective.executionMode,
          textStyle: .body
        )
          .fleetFont(.body, weight: .semibold)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
          .fixedSize(horizontal: false, vertical: true)

        if let review = objective.pendingReview {
          Text(review.summary(ko: strings.isKorean))
            .fleetFont(.footnote)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
        }

        HStack(spacing: 6) {
          if let owner {
            MongleAvatarView(
              input: ObjectiveAvatarResolver.commodoreInput(for: owner, book: avatarBook, size: 18)
            )
          }
          Text(ObjectiveHighlightedText.make(ownerName, query: searchQuery))
            .fleetFont(.footnote)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(1)

          if let progressText = objective.missionProgressText {
            ObjectiveProgressRing(
              fraction: objective.missionProgressFraction,
              color: objective.flowColumn.tint
            )
            Text(progressText)
              .fleetFont(.footnote)
              .monospacedDigit()
              .foregroundStyle(FleetPalette.secondary)
          }

          Spacer(minLength: 4)

          Button(strings.triageOpenDetail) {
            onSelectObjectiveDetail(objective)
          }
          .fleetFont(.caption1, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
          .buttonStyle(.plain)
        }
        .padding(.top, 2)
      }
      .padding(.horizontal, 18)
      .padding(.vertical, 14)
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(ObjectivePressButtonStyle(reduceMotion: reduceMotion))
    .accessibilityIdentifier("objectiveTriageObjectiveRow_\(objective.commodoreId)_\(objective.id)")
  }

  private func canOpenCommodore(_ commodoreId: String) -> Bool {
    onOpenCommodoreChat != nil || (ownerPort?.canOpen(commodoreId) ?? false)
  }

  private func openCommodore(commodoreId: String, askId: String?) {
    if let onOpenCommodoreChat {
      onOpenCommodoreChat(commodoreId, askId)
    } else {
      ownerPort?.open(commodoreId)
    }
  }
}

// MARK: - Continuous Decision Packet View (B-13)

struct ObjectiveDecisionPacketView: View {
  @ObservedObject var store: ObjectiveBrowserStore
  @ObservedObject var packetState: ObjectiveDecisionPacketState
  let snapshot: ObjectiveTriageSnapshot
  let filterSignature: String
  let today: String
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let onOpenObjectiveDetail: (ObjectiveItem) -> Void
  let onOpenCommodoreChat: ((_ commodoreId: String, _ askId: String?) -> Void)?
  let onBackToList: () -> Void
  let onBackToBoard: () -> Void

  @Environment(\.objectiveOwnerPort) private var ownerPort

  // Preserved per-objective across failed attempts and cancelled confirmation alerts.
  @State private var selectedFollowupsByTarget: [ObjectiveTargetKey: [String: Int]] = [:]
  @State private var expandedFollowupByTarget: [ObjectiveTargetKey: String] = [:]
  @State private var annotationDraftsByProposal: [String: String] = [:]
  @State private var openAnnotationProposals: Set<String> = []
  @State private var annotationErrorByProposal: [String: String] = [:]
  @State private var adoptBatchKeys: [String: String] = [:]
  @State private var actionErrorByStep: [String: String] = [:]
  @State private var showAllMissions = false
  @State private var showAllDecisions = false
  @State private var pendingConfirmation: PacketConfirmation?

  private enum PacketConfirmation: Identifiable {
    case approveProposal(target: ObjectiveTargetKey, stepKey: String, proposalId: String)
    case approveAllProposals(target: ObjectiveTargetKey, stepKey: String, count: Int)
    case complete(target: ObjectiveTargetKey, stepKey: String, followups: [ObjectiveFollowupSelection])
    case discardFollowup(target: ObjectiveTargetKey, stepKey: String, candidateId: String, title: String)
    case returnHold(target: ObjectiveTargetKey, stepKey: String, holdTarget: String)

    var id: String {
      switch self {
      case .approveProposal(let target, _, let id): return "approve-\(target.id)-\(id)"
      case .approveAllProposals(let target, _, _): return "approveAll-\(target.id)"
      case .complete(let target, _, _): return "complete-\(target.id)"
      case .discardFollowup(let target, _, let id, _): return "discard-\(target.id)-\(id)"
      case .returnHold(let target, _, let hold): return "return-\(target.id)-\(hold)"
      }
    }
  }

  private var actionsLocked: Bool {
    packetState.isSubmitting || store.isMutating || packetState.isTransitionGuardActive
  }

  var body: some View {
    let steps = snapshot.steps
    let currentIndex = packetState.currentIndex(in: steps)
    let currentStep = currentIndex.map { steps[$0] }

    Group {
      if let step = currentStep, let index = currentIndex {
        VStack(alignment: .leading, spacing: 14) {
          queueNavBar(index: index, total: steps.count, currentStep: step)

          if packetState.advancedNotice {
            advancedNoticeBanner
          }

          switch step {
          case .ask(let entry):
            askStepCard(entry)
          case .objective(let item):
            objectiveStepCard(item, stepKey: step.key)
          }
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 28)
      } else {
        allDoneView
      }
    }
    .onChange(of: packetState.activeStepKey) { _, _ in
      showAllMissions = false
      showAllDecisions = false
    }
    .onChange(of: steps) { _, nextSteps in
      packetState.sync(steps: nextSteps, filterSignature: filterSignature)
    }
    .onChange(of: filterSignature) { _, nextSig in
      packetState.sync(steps: steps, filterSignature: nextSig)
    }
    .alert(item: $pendingConfirmation) { confirmation in
      confirmationAlert(for: confirmation)
    }
  }

  // MARK: - Queue Navigation Bar

  private func queueNavBar(index: Int, total: Int, currentStep: ObjectiveTriageStep) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Button {
          onBackToList()
        } label: {
          HStack(spacing: 4) {
            Image(systemName: "list.bullet")
              .font(.system(size: 13, weight: .medium))
            Text(strings.triageBackToList)
              .fleetFont(.footnote, weight: .medium)
          }
          .foregroundStyle(FleetPalette.text)
          .padding(.horizontal, 10)
          .padding(.vertical, 6)
          .background(MobileHomePalette.subtleFill, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("objectivePacketBackToListButton")

        Spacer(minLength: 4)

        HStack(spacing: 4) {
          Button {
            packetState.go(delta: -1, in: snapshot.steps, filterSignature: filterSignature)
          } label: {
            Image(systemName: "chevron.left")
              .font(.system(size: 13, weight: .semibold))
              .frame(width: 30, height: 30)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(total < 2 || packetState.isSubmitting)
          .accessibilityLabel(strings.triagePrevStep)
          .accessibilityIdentifier("objectivePacketPrevButton")

          Text(strings.triageProgressLabel(current: index + 1, total: total))
            .fleetFont(.footnote, weight: .semibold)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.text)
            .padding(.horizontal, 4)
            .accessibilityIdentifier("objectivePacketProgress")

          Button {
            packetState.go(delta: 1, in: snapshot.steps, filterSignature: filterSignature)
          } label: {
            Image(systemName: "chevron.right")
              .font(.system(size: 13, weight: .semibold))
              .frame(width: 30, height: 30)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(total < 2 || packetState.isSubmitting)
          .accessibilityLabel(strings.triageNextStep)
          .accessibilityIdentifier("objectivePacketNextButton")
        }
        .foregroundStyle(total < 2 ? FleetPalette.secondary : FleetPalette.text)
        .padding(.horizontal, 4)
        .background(MobileHomePalette.subtleFill, in: Capsule())
      }

      HStack(spacing: 8) {
        if !snapshot.asks.isEmpty && !snapshot.objectives.isEmpty {
          Text(strings.triageQueueSummary(asks: snapshot.asks.count, objectives: snapshot.objectives.count))
            .fleetFont(.caption1)
            .foregroundStyle(FleetPalette.secondary)
        }
        Spacer(minLength: 4)
        if case .objective(let item) = currentStep {
          Button {
            onOpenObjectiveDetail(item)
          } label: {
            HStack(spacing: 4) {
              Text(strings.triageOpenDetail)
              Image(systemName: "arrow.up.right")
                .font(.system(size: 11, weight: .semibold))
            }
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(FleetPalette.aurora)
          }
          .buttonStyle(.plain)
          .accessibilityIdentifier("objectivePacketOpenDetailButton")
        }
      }
    }
  }

  private var advancedNoticeBanner: some View {
    HStack(spacing: 8) {
      Image(systemName: "checkmark.circle.fill")
        .foregroundStyle(FleetPalette.positive)
        .font(.system(size: 14))
      Text(strings.triageAdvancedNotice)
        .fleetFont(.caption1, weight: .medium)
        .foregroundStyle(FleetPalette.text)
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 9)
    .background(FleetPalette.positive.opacity(0.11), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .accessibilityIdentifier("objectivePacketAdvancedNotice")
  }

  // MARK: - Ask Step Card (1-line summary + Commodore conversation deep link, Attention/* untouched)

  private func askStepCard(_ entry: ObjectiveTriageAskEntry) -> some View {
    let owner = store.scope?.commodore(for: entry.ask.commodoreId)
    let linkedObjective = entry.ask.objectiveId.flatMap { oid in
      store.objective(for: ObjectiveTargetKey(commodoreId: entry.ask.commodoreId, objectiveId: oid))
    }
    let canReply = canOpenCommodore(entry.ask.commodoreId)

    return VStack(alignment: .leading, spacing: 14) {
      HStack(spacing: 8) {
        Text(strings.triageAskBadge)
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.apex)
          .padding(.horizontal, 8)
          .padding(.vertical, 3)
          .background(FleetPalette.apex.opacity(0.12), in: Capsule())

        if let owner {
          MongleAvatarView(
            input: ObjectiveAvatarResolver.commodoreInput(for: owner, book: avatarBook, size: 20)
          )
        }
        Text(entry.commodoreName)
          .fleetFont(.footnote, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
          .lineLimit(1)

        if entry.ask.questions.count > 1 {
          Text(strings.triageAskQuestionCount(entry.ask.questions.count))
            .fleetFont(.caption2, weight: .medium)
            .foregroundStyle(FleetPalette.secondary)
        }

        Spacer(minLength: 4)

        if let age = strings.formatTimestamp(entry.ask.at) {
          Text(age)
            .fleetFont(.caption1)
            .foregroundStyle(FleetPalette.secondary)
        }
      }

      Text(strings.triageAskHeading)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.secondary)

      Text(entry.ask.oneLineSummary)
        .fleetFont(.headline, weight: .semibold)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)

      if let reason = entry.ask.distinctReason {
        Text(reason)
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }

      if let linkedObjective {
        Button {
          onOpenObjectiveDetail(linkedObjective)
        } label: {
          HStack(spacing: 6) {
            Image(systemName: "target")
              .font(.system(size: 12, weight: .medium))
            SwarmTitleView(linkedObjective.title, mode: linkedObjective.executionMode, textStyle: .footnote)
              .lineLimit(1)
            Image(systemName: "chevron.right")
              .font(.system(size: 11, weight: .semibold))
          }
          .fleetFont(.footnote, weight: .medium)
          .foregroundStyle(FleetPalette.aurora)
        }
        .buttonStyle(.plain)
      }

      Divider()

      if canReply {
        Button {
          openCommodore(commodoreId: entry.ask.commodoreId, askId: entry.ask.id)
        } label: {
          HStack(spacing: 6) {
            Text(strings.triageAskReplyAction)
              .fleetFont(.subheadline, weight: .semibold)
            Image(systemName: "arrow.up.right")
              .font(.system(size: 12, weight: .semibold))
          }
          .frame(maxWidth: .infinity)
        }
        .buttonStyle(ObjectiveNeutralProminentButtonStyle(compact: false))
        .accessibilityIdentifier("objectivePacketAskReplyButton")
      } else {
        Text(strings.triageAskUnavailableHint)
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.secondary)
      }
    }
    .padding(16)
    .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
    .accessibilityIdentifier("objectivePacketAskCard_\(entry.ask.id)")
  }

  // MARK: - Objective Step Card (4-section vertical mobile flow)

  private func objectiveStepCard(_ objective: ObjectiveItem, stepKey: String) -> some View {
    let owner = store.scope?.commodore(for: objective.commodoreId)
    let ownerName = store.scope?.commodoreName(for: objective.commodoreId) ?? objective.commodoreId
    let overdue = objective.isOverdue(today: today)
    let activeHolds = livePersonHoldEntries(for: objective)
    let linkedAsks = snapshot.asks.filter { $0.ask.objectiveId == objective.id && $0.ask.commodoreId == objective.commodoreId }

    return VStack(alignment: .leading, spacing: 14) {
      // Header
      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 6) {
          if let owner {
            MongleAvatarView(
              input: ObjectiveAvatarResolver.commodoreInput(for: owner, book: avatarBook, size: 20)
            )
          }
          Text(ownerName)
            .fleetFont(.footnote, weight: .medium)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(1)

          if objective.hasDueDate, let due = objective.trimmedDueDate {
            let short = ObjectiveDueDate.shortLabel(due)
            Text(overdue ? strings.dueOverdueBadge(short) : strings.dueShortBadge(short))
              .fleetFont(.caption1, weight: overdue ? .semibold : .medium)
              .foregroundStyle(overdue ? FleetPalette.coral : FleetPalette.secondary)
              .padding(.horizontal, 8)
              .padding(.vertical, 2)
              .background(
                (overdue ? FleetPalette.coral : FleetPalette.secondary).opacity(0.12),
                in: Capsule()
              )
          }

          Spacer(minLength: 4)

          if let age = strings.formatTimestamp(objective.effectiveUpdatedAt) {
            Text(age)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
          }
        }

        SwarmTitleView(objective.title, mode: objective.executionMode, textStyle: .title3)
          .fleetFont(.title3, weight: .semibold)
          .foregroundStyle(FleetPalette.text)
          .fixedSize(horizontal: false, vertical: true)

        if !objective.trimmedNote.isEmpty {
          Text(objective.trimmedNote)
            .fleetFont(.footnote)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(4)
        }
      }

      // 1. Reason section
      packetSection(title: strings.triageReasonSection) {
        VStack(alignment: .leading, spacing: 8) {
          if !activeHolds.isEmpty {
            ForEach(Array(activeHolds.enumerated()), id: \.offset) { _, hold in
              VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                  Text(strings.personHoldTargetLabel(hold.target))
                    .fleetFont(.caption1, weight: .semibold)
                    .foregroundStyle(FleetPalette.apex)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .background(FleetPalette.apex.opacity(0.12), in: Capsule())
                  Spacer()
                  if let age = strings.formatTimestamp(hold.at) {
                    Text(age)
                      .fleetFont(.caption2)
                      .foregroundStyle(FleetPalette.secondary)
                  }
                }
                if !hold.reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                  Text(hold.reason)
                    .fleetFont(.subheadline)
                    .foregroundStyle(FleetPalette.text)
                }
              }
            }
          } else {
            let fallbackText: String = {
              if let review = objective.pendingReview {
                return review.summary(ko: strings.isKorean)
              }
              if overdue, let due = objective.trimmedDueDate {
                return strings.dueOverdueBadge(ObjectiveDueDate.shortLabel(due))
              }
              return strings.triageAttentionKind
            }()
            Text(fallbackText)
              .fleetFont(.subheadline)
              .foregroundStyle(FleetPalette.text)
          }

          ForEach(linkedAsks) { linked in
            HStack(spacing: 8) {
              Text(strings.triageAskLinkedBadge)
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(FleetPalette.apex)
              Text(linked.ask.oneLineSummary)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.text)
                .lineLimit(1)
              Spacer(minLength: 4)
              if canOpenCommodore(linked.ask.commodoreId) {
                Button(strings.triageAskReplyAction) {
                  openCommodore(commodoreId: linked.ask.commodoreId, askId: linked.ask.id)
                }
                .fleetFont(.caption1, weight: .semibold)
                .foregroundStyle(FleetPalette.aurora)
                .buttonStyle(.plain)
              }
            }
            .padding(10)
            .background(FleetPalette.apex.opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          }
        }
      }

      // 2. Context section (missions, criteria, sealed results)
      packetSection(title: strings.triageContextSection) {
        VStack(alignment: .leading, spacing: 12) {
          missionsSummaryBlock(objective)
          Divider()
          criteriaSummaryBlock(objective)
          Divider()
          resultsSummaryBlock(objective)
        }
      }

      // 3. Retrospective & Decisions section (when present)
      if objective.handoff != nil || !objective.decisions.isEmpty {
        packetSection(title: strings.triageRetroSection) {
          VStack(alignment: .leading, spacing: 10) {
            if let retro = objective.handoff?.retrospective, !retro.isEmpty {
              retrospectiveSummaryBlock(retro)
            }
            if !objective.decisions.isEmpty {
              decisionsSummaryBlock(objective.decisions)
            }
          }
        }
      }

      // 4. In-place Decision Actions section
      packetSection(title: strings.triageActionSection) {
        decisionActionsBlock(objective, stepKey: stepKey)
      }
    }
    .padding(16)
    .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
    .accessibilityIdentifier("objectivePacketCard_\(objective.commodoreId)_\(objective.id)")
  }

  private func packetSection<Content: View>(
    title: String,
    @ViewBuilder content: () -> Content
  ) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.secondary)
      content()
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(MobileHomePalette.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
  }

  // MARK: - Context Sub-blocks

  private func missionsSummaryBlock(_ objective: ObjectiveItem) -> some View {
    let ordered = objective.missions.filter { !$0.done } + objective.missions.filter(\.done)
    let visible = showAllMissions ? ordered : Array(ordered.prefix(4))
    return VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(strings.missionsTitle)
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.text)
        Spacer()
        if !objective.missions.isEmpty {
          Text(strings.missionsDoneSummary(done: objective.completedMissionCount, total: objective.totalMissionCount))
            .fleetFont(.caption1)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.secondary)
        }
      }
      if visible.isEmpty {
        Text(strings.triageNoMissions)
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
      } else {
        ForEach(visible) { mission in
          HStack(alignment: .top, spacing: 8) {
            Image(systemName: mission.done ? "checkmark.circle.fill" : "circle")
              .font(.system(size: 13))
              .foregroundStyle(mission.done ? FleetPalette.positive : FleetPalette.secondary)
              .padding(.top, 2)
            VStack(alignment: .leading, spacing: 2) {
              Text(mission.displayTitle)
                .fleetFont(.footnote, weight: .medium)
                .foregroundStyle(mission.done ? FleetPalette.secondary : FleetPalette.text)
              if let latest = mission.latestRecordLine {
                Text(latest)
                  .fleetFont(.caption2)
                  .foregroundStyle(FleetPalette.secondary)
                  .lineLimit(1)
              }
            }
          }
        }
        if ordered.count > 4 {
          Button(showAllMissions ? strings.showLess : strings.triageShowAllMissions(ordered.count)) {
            showAllMissions.toggle()
          }
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.aurora)
          .buttonStyle(.plain)
        }
      }
    }
  }

  private func criteriaSummaryBlock(_ objective: ObjectiveItem) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(strings.criteriaTitle)
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.text)
        Spacer()
        if !objective.criteria.isEmpty {
          Text(strings.criteriaMetSummary(met: objective.metCriteriaCount, total: objective.totalCriteriaCount))
            .fleetFont(.caption1)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.secondary)
        }
      }
      if objective.criteria.isEmpty {
        Text(strings.triageNoCriteria)
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
      } else {
        ForEach(Array(objective.criteria.enumerated()), id: \.element.id) { idx, criterion in
          HStack(alignment: .top, spacing: 8) {
            Text("\(idx + 1)")
              .fleetFont(.caption2, weight: .semibold)
              .monospacedDigit()
              .foregroundStyle(criterion.isMet ? FleetPalette.positive : FleetPalette.secondary)
              .frame(width: 16, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
              Text(criterion.text)
                .fleetFont(.footnote)
                .foregroundStyle(FleetPalette.text)
              if let evidence = criterion.trimmedEvidence {
                Text(strings.criterionEvidence(evidence))
                  .fleetFont(.caption2)
                  .foregroundStyle(FleetPalette.secondary)
                  .lineLimit(2)
              }
            }
          }
        }
      }
    }
  }

  private func resultsSummaryBlock(_ objective: ObjectiveItem) -> some View {
    HStack {
      Text(strings.resultsTitle)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.text)
      Spacer()
      if objective.results.isEmpty {
        Text(strings.triageNoResults)
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
      } else {
        Button {
          onOpenObjectiveDetail(objective)
        } label: {
          HStack(spacing: 4) {
            Text("\(objective.results.count)")
              .monospacedDigit()
            Text(strings.triageOpenDetail)
            Image(systemName: "chevron.right")
              .font(.system(size: 10, weight: .semibold))
          }
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.aurora)
        }
        .buttonStyle(.plain)
      }
    }
  }

  private func retrospectiveSummaryBlock(_ retro: ObjectiveRetrospective) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(strings.retrospectiveTitle)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.text)
      ForEach(Array(retro.wentWell.prefix(2).enumerated()), id: \.offset) { _, pair in
        Text("+ \(pair.point)")
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.positive)
      }
      ForEach(Array(retro.fellShort.prefix(2).enumerated()), id: \.offset) { _, pair in
        Text("− \(pair.point)")
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.coral)
      }
    }
  }

  private func decisionsSummaryBlock(_ decisions: [ObjectiveDecision]) -> some View {
    let visible = showAllDecisions ? decisions : Array(decisions.suffix(3))
    return VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(strings.decisionsTitle)
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.text)
        Spacer()
        Text("\(decisions.count)")
          .fleetFont(.caption1)
          .monospacedDigit()
          .foregroundStyle(FleetPalette.secondary)
      }
      ForEach(visible) { decision in
        VStack(alignment: .leading, spacing: 2) {
          Text(decision.question.text)
            .fleetFont(.footnote, weight: .medium)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(2)
          let answer = decision.formattedAnswer(declinedLabel: strings.declinedAnswer)
          if !answer.isEmpty {
            Text(answer)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(2)
          }
        }
      }
      if decisions.count > 3 {
        Button(showAllDecisions ? strings.showLess : strings.triageShowAllDecisions(decisions.count)) {
          showAllDecisions.toggle()
        }
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.aurora)
        .buttonStyle(.plain)
      }
    }
  }

  // MARK: - Section 4: In-place Decision Actions

  @ViewBuilder
  private func decisionActionsBlock(_ objective: ObjectiveItem, stepKey: String) -> some View {
    let canWrite = store.canWriteToSession && !objective.isArchived
    let touchable = canWrite && !objective.isDone
    let hasCriteriaHold = objective.livePersonHoldTargets.contains("criteria")
    let hasReviewHold = objective.livePersonHoldTargets.contains("review")
    let hasFollowupHold = objective.livePersonHoldTargets.contains("followup")
    let showCriteriaBlock = !objective.isDone && !objective.criteriaProposals.isEmpty
    let showReviewBlock = !objective.isDone && objective.awaitingReview
    let showFollowupOnlyBlock = (hasFollowupHold || objective.isDone) && objective.followups.contains { $0.state == "open" }
    let hasInlineAction = showCriteriaBlock || showReviewBlock || showFollowupOnlyBlock

    VStack(alignment: .leading, spacing: 12) {
      if packetState.isTransitionGuardActive && hasInlineAction && canWrite {
        Text(strings.triageGuardHint)
          .fleetFont(.caption2)
          .foregroundStyle(FleetPalette.secondary)
          .accessibilityIdentifier("objectivePacketTransitionGuardActive")
      }

      if let error = actionErrorByStep[stepKey] {
        Label(error, systemImage: "exclamationmark.triangle.fill")
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.coral)
          .accessibilityIdentifier("objectivePacketActionError")
      }

      if !canWrite {
        Text(strings.readOnlyBadge)
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.secondary)
      }

      if showCriteriaBlock {
        criteriaActionBlock(
          objective: objective,
          stepKey: stepKey,
          canAct: touchable,
          hasHold: hasCriteriaHold
        )
      }

      if showReviewBlock {
        reviewCompleteActionBlock(
          objective: objective,
          stepKey: stepKey,
          canAct: touchable,
          hasHold: hasReviewHold
        )
      }

      if showFollowupOnlyBlock && !showReviewBlock {
        followupAdoptionActionBlock(
          objective: objective,
          stepKey: stepKey,
          canAct: canWrite && (objective.awaitingReview || objective.isDone),
          hasHold: hasFollowupHold
        )
      }

      if !hasInlineAction {
        VStack(alignment: .leading, spacing: 10) {
          Text(strings.triageNonHoldHint)
            .fleetFont(.footnote)
            .foregroundStyle(FleetPalette.secondary)
          HStack(spacing: 8) {
            Button(strings.triageOpenDetail) {
              onOpenObjectiveDetail(objective)
            }
            .buttonStyle(ObjectiveNeutralProminentButtonStyle(compact: true))

            if snapshot.steps.count > 1 {
              Button(strings.triageSkipNext) {
                packetState.go(delta: 1, in: snapshot.steps, filterSignature: filterSignature)
              }
              .buttonStyle(.bordered)
              .tint(.primary)
              .controlSize(.small)
            }
          }
        }
      }
    }
  }

  private func criteriaActionBlock(
    objective: ObjectiveItem,
    stepKey: String,
    canAct: Bool,
    hasHold: Bool
  ) -> some View {
    let proposals = objective.criteriaProposals
    return VStack(alignment: .leading, spacing: 10) {
      ForEach(proposals) { proposal in
        let targetCriterion = proposal.target.flatMap { tid in objective.criteria.first { $0.id == tid } }
        let draftKey = "\(objective.targetKey.id):\(proposal.id)"
        let draftBinding = Binding<String>(
          get: { annotationDraftsByProposal[draftKey] ?? proposal.trimmedAnnotation ?? "" },
          set: { annotationDraftsByProposal[draftKey] = $0 }
        )
        let editorOpenBinding = Binding<Bool>(
          get: { openAnnotationProposals.contains(draftKey) },
          set: { isOpen in
            if isOpen {
              openAnnotationProposals.insert(draftKey)
            } else {
              openAnnotationProposals.remove(draftKey)
            }
          }
        )
        ObjectiveCriterionProposalCard(
          proposal: proposal,
          targetCriterion: targetCriterion,
          canAct: canAct,
          isBusy: actionsLocked,
          pairedConsoleOrigin: store.detailSession?.consoleOrigin,
          strings: strings,
          annotationDraft: draftBinding,
          isAnnotationEditorOpen: editorOpenBinding,
          annotationError: annotationErrorByProposal[draftKey],
          onSaveAnnotation: { text in
            saveProposalAnnotation(
              target: objective.targetKey,
              stepKey: stepKey,
              proposalId: proposal.id,
              draftKey: draftKey,
              annotation: text
            )
          },
          onReject: {
            runPacketMutation(stepKey: stepKey) {
              try await store.rejectCriterionProposal(target: objective.targetKey, proposalId: proposal.id)
            }
          },
          onApprove: {
            pendingConfirmation = .approveProposal(
              target: objective.targetKey,
              stepKey: stepKey,
              proposalId: proposal.id
            )
          }
        )
      }

      if canAct {
        HStack(spacing: 8) {
          if hasHold {
            Button(strings.returnToCommodoreAction) {
              pendingConfirmation = .returnHold(target: objective.targetKey, stepKey: stepKey, holdTarget: "criteria")
            }
            .buttonStyle(ObjectiveSecondaryActionButtonStyle())
            .disabled(actionsLocked)
          }
          Spacer(minLength: 4)
          if proposals.count > 1 {
            Button(strings.approveAllProposals) {
              pendingConfirmation = .approveAllProposals(
                target: objective.targetKey,
                stepKey: stepKey,
                count: proposals.count
              )
            }
            .buttonStyle(ObjectiveNeutralProminentButtonStyle())
            .disabled(actionsLocked)
            .accessibilityIdentifier("objectivePacketApproveAllProposals")
          }
        }
      }
    }
  }

  private func reviewCompleteActionBlock(
    objective: ObjectiveItem,
    stepKey: String,
    canAct: Bool,
    hasHold: Bool
  ) -> some View {
    let openCandidates = objective.followups.filter { $0.state == "open" }
    let blockedByProposals = !objective.criteriaProposals.isEmpty
    let blockedByEdits = objective.hasPendingEdits
    let completeBlocked = blockedByProposals || blockedByEdits
    let chosenSelections = selectedFollowups(for: objective, candidates: openCandidates)

    return VStack(alignment: .leading, spacing: 10) {
      Text(strings.triageDirectReviewHint)
        .fleetFont(.caption1)
        .foregroundStyle(FleetPalette.secondary)

      if !openCandidates.isEmpty {
        followupSelectableRows(
          objective: objective,
          candidates: openCandidates,
          stepKey: stepKey,
          canAct: canAct,
          allowDiscard: true
        )
      }

      if blockedByProposals {
        Text(strings.criteriaPendingReason)
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.apex)
      } else if blockedByEdits {
        Text(strings.steerRequiredReason)
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.apex)
      }

      if canAct {
        HStack(spacing: 8) {
          if hasHold {
            Button(strings.returnToCommodoreAction) {
              pendingConfirmation = .returnHold(target: objective.targetKey, stepKey: stepKey, holdTarget: "review")
            }
            .buttonStyle(ObjectiveSecondaryActionButtonStyle())
            .disabled(actionsLocked)
          }

          Spacer(minLength: 4)

          let buttonLabel = chosenSelections.isEmpty
            ? strings.completeAction
            : strings.triageCompleteWithFollowupsAction(chosenSelections.count)
          Button(buttonLabel) {
            pendingConfirmation = .complete(
              target: objective.targetKey,
              stepKey: stepKey,
              followups: chosenSelections
            )
          }
          .buttonStyle(ObjectiveNeutralProminentButtonStyle())
          .disabled(actionsLocked || completeBlocked)
          .accessibilityIdentifier("objectivePacketCompleteButton")
        }
      }
    }
  }

  private func followupAdoptionActionBlock(
    objective: ObjectiveItem,
    stepKey: String,
    canAct: Bool,
    hasHold: Bool
  ) -> some View {
    let openCandidates = objective.followups.filter { $0.state == "open" }
    let chosenSelections = selectedFollowups(for: objective, candidates: openCandidates)

    return VStack(alignment: .leading, spacing: 10) {
      followupSelectableRows(
        objective: objective,
        candidates: openCandidates,
        stepKey: stepKey,
        canAct: canAct,
        allowDiscard: true
      )

      if canAct {
        HStack(spacing: 8) {
          if hasHold {
            Button(strings.returnToCommodoreAction) {
              pendingConfirmation = .returnHold(target: objective.targetKey, stepKey: stepKey, holdTarget: "followup")
            }
            .buttonStyle(ObjectiveSecondaryActionButtonStyle())
            .disabled(actionsLocked)
          }

          Spacer(minLength: 4)

          Button(strings.triageAdoptSelectedAction) {
            let selectionKey = adoptKey(for: objective.targetKey, selections: chosenSelections)
            let batchId = adoptBatchKeys[selectionKey] ?? UUID().uuidString
            adoptBatchKeys[selectionKey] = batchId
            runPacketMutation(stepKey: stepKey) {
              do {
                try await store.adoptFollowups(
                  target: objective.targetKey,
                  batchId: batchId,
                  followups: chosenSelections
                )
                adoptBatchKeys.removeValue(forKey: selectionKey)
                selectedFollowupsByTarget.removeValue(forKey: objective.targetKey)
              } catch let error as ObjectiveActionError {
                if case .serverCode("followup_changed") = error {
                  adoptBatchKeys.removeValue(forKey: selectionKey)
                }
                throw error
              }
            }
          }
          .buttonStyle(ObjectiveNeutralProminentButtonStyle())
          .disabled(actionsLocked || chosenSelections.isEmpty)
          .accessibilityIdentifier("objectivePacketAdoptFollowupsButton")
        }
      }
    }
  }

  private func followupSelectableRows(
    objective: ObjectiveItem,
    candidates: [ObjectiveFollowupSummary],
    stepKey: String,
    canAct: Bool,
    allowDiscard: Bool
  ) -> some View {
    let picks = selectedFollowupsByTarget[objective.targetKey] ?? [:]
    let expandedId = expandedFollowupByTarget[objective.targetKey]
    return VStack(alignment: .leading, spacing: 8) {
      ForEach(Array(candidates.enumerated()), id: \.offset) { index, candidate in
        let title = (candidate.title?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
          ?? (strings.isKorean ? "후속 후보 \(index + 1)" : "Follow-up \(index + 1)")
        let candidateId = candidate.id
        let rev = candidate.rev
        let isChecked = candidateId.flatMap { cid in rev.map { picks[cid] == $0 } } ?? false
        let expandKey = candidateId ?? "idx-\(index)"

        ObjectiveFollowupCandidateRow(
          candidate: candidate,
          fallbackIndex: index,
          selectable: canAct && candidateId != nil && rev != nil,
          isSelected: isChecked,
          isExpanded: expandedId == expandKey,
          allowDiscard: canAct && allowDiscard && candidateId != nil,
          isBusy: actionsLocked,
          pairedConsoleOrigin: store.detailSession?.consoleOrigin,
          strings: strings,
          onToggleSelect: {
            guard let candidateId, let rev else { return }
            toggleFollowupPick(target: objective.targetKey, candidateId: candidateId, rev: rev)
          },
          onToggleExpand: {
            if expandedId == expandKey {
              expandedFollowupByTarget.removeValue(forKey: objective.targetKey)
            } else {
              expandedFollowupByTarget[objective.targetKey] = expandKey
            }
          },
          onDiscard: candidateId.map { cid in
            {
              pendingConfirmation = .discardFollowup(
                target: objective.targetKey,
                stepKey: stepKey,
                candidateId: cid,
                title: title
              )
            }
          }
        )
      }
    }
  }

  // MARK: - All Done State

  private var allDoneView: some View {
    ContentUnavailableView {
      Label(strings.triageAllDoneTitle, systemImage: "checkmark.seal.fill")
        .fleetFont(.title2, weight: .semibold)
    } description: {
      VStack(spacing: 6) {
        Text(strings.triageAllDoneDescription)
          .fleetFont(.body)
        if packetState.resolvedCount > 0 {
          Text(strings.triageResolvedCountLabel(packetState.resolvedCount))
            .fleetFont(.footnote, weight: .medium)
            .foregroundStyle(FleetPalette.positive)
        }
      }
    } actions: {
      Button(strings.triageBackToList, action: onBackToList)
        .fleetFont(.body)
        .buttonStyle(.bordered)
      Button(strings.triageBackToBoard, action: onBackToBoard)
        .fleetFont(.body)
        .buttonStyle(.borderedProminent)
    }
    .padding(.vertical, 36)
    .accessibilityIdentifier("objectivePacketAllDone")
  }

  // MARK: - Confirmations & Mutations

  private func confirmationAlert(for confirmation: PacketConfirmation) -> Alert {
    switch confirmation {
    case .approveProposal(let target, let stepKey, let proposalId):
      return Alert(
        title: Text(strings.approveProposalConfirmTitle),
        message: Text(strings.approveProposalConfirmMessage),
        primaryButton: .default(Text(strings.approveProposal)) {
          runPacketMutation(stepKey: stepKey) {
            try await store.approveCriterionProposal(target: target, proposalId: proposalId)
          }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .approveAllProposals(let target, let stepKey, let count):
      return Alert(
        title: Text(strings.approveAllProposalsConfirmTitle),
        message: Text(strings.approveAllProposalsConfirmMessage(count)),
        primaryButton: .default(Text(strings.approveAllProposals)) {
          runPacketMutation(stepKey: stepKey) {
            try await store.approveAllCriterionProposals(target: target)
          }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .complete(let target, let stepKey, let followups):
      let message = followups.isEmpty
        ? strings.completeConfirmMessage
        : strings.triageCompleteWithFollowupsMessage(followups.count)
      return Alert(
        title: Text(strings.completeConfirmTitle),
        message: Text(message),
        primaryButton: .default(Text(strings.completeAction)) {
          let selectionKey = adoptKey(for: target, selections: followups)
          let batchId: String?
          if followups.isEmpty {
            batchId = nil
          } else {
            let existing = adoptBatchKeys[selectionKey] ?? UUID().uuidString
            adoptBatchKeys[selectionKey] = existing
            batchId = existing
          }
          runPacketMutation(stepKey: stepKey) {
            do {
              try await store.completeObjective(
                target: target,
                batchId: batchId,
                followups: followups.isEmpty ? nil : followups
              )
              if !followups.isEmpty {
                adoptBatchKeys.removeValue(forKey: selectionKey)
              }
              selectedFollowupsByTarget.removeValue(forKey: target)
            } catch let error as ObjectiveActionError {
              if case .serverCode("followup_changed") = error, !followups.isEmpty {
                adoptBatchKeys.removeValue(forKey: selectionKey)
              }
              throw error
            }
          }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .discardFollowup(let target, let stepKey, let candidateId, let title):
      return Alert(
        title: Text(strings.discardFollowupConfirmTitle),
        message: Text("\(title)\n\(strings.discardFollowupConfirmMessage)"),
        primaryButton: .destructive(Text(strings.triageDiscardFollowupAction)) {
          runPacketMutation(stepKey: stepKey) {
            try await store.discardFollowup(target: target, candidateId: candidateId)
            selectedFollowupsByTarget[target]?.removeValue(forKey: candidateId)
          }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .returnHold(let target, let stepKey, let holdTarget):
      return Alert(
        title: Text(strings.returnHoldConfirmTitle),
        message: Text(strings.returnHoldConfirmMessage),
        primaryButton: .default(Text(strings.returnToCommodoreAction)) {
          runPacketMutation(stepKey: stepKey) {
            try await store.returnPersonHold(target: target, holdTarget: holdTarget)
          }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    }
  }

  private func saveProposalAnnotation(
    target: ObjectiveTargetKey,
    stepKey: String,
    proposalId: String,
    draftKey: String,
    annotation: String
  ) {
    guard !actionsLocked else { return }
    annotationErrorByProposal.removeValue(forKey: draftKey)
    packetState.isSubmitting = true
    Task {
      do {
        try await store.annotateCriterionProposal(
          target: target,
          proposalId: proposalId,
          annotation: annotation
        )
        await MainActor.run {
          packetState.isSubmitting = false
          let trimmed = annotation.trimmingCharacters(in: .whitespacesAndNewlines)
          if trimmed.isEmpty {
            annotationDraftsByProposal.removeValue(forKey: draftKey)
          } else {
            annotationDraftsByProposal[draftKey] = String(trimmed.prefix(ObjectiveCriterionAnnotateRequest.maxAnnotationLength))
          }
          openAnnotationProposals.remove(draftKey)
        }
      } catch let actionError as ObjectiveActionError {
        await MainActor.run {
          packetState.isSubmitting = false
          if ObjectiveTriageQueue.isAlreadyResolvedError(actionError) {
            annotationErrorByProposal.removeValue(forKey: draftKey)
            store.refresh(reason: .manual)
            packetState.skipStaleStep(in: snapshot.steps, filterSignature: filterSignature)
          } else {
            // Preserve the user's annotation draft on failure.
            annotationErrorByProposal[draftKey] = strings.describeActionError(actionError)
          }
        }
      } catch is CancellationError {
        await MainActor.run { packetState.isSubmitting = false }
      } catch {
        await MainActor.run {
          packetState.isSubmitting = false
          annotationErrorByProposal[draftKey] = strings.describeTransientError(.client(.unreachable))
        }
      }
    }
  }

  private func runPacketMutation(stepKey: String, _ work: @escaping () async throws -> Void) {
    guard !actionsLocked else { return }
    actionErrorByStep.removeValue(forKey: stepKey)
    packetState.isSubmitting = true
    Task {
      do {
        try await work()
        await MainActor.run {
          packetState.isSubmitting = false
          packetState.sync(steps: snapshot.steps, filterSignature: filterSignature)
        }
      } catch let actionError as ObjectiveActionError {
        await MainActor.run {
          packetState.isSubmitting = false
          if ObjectiveTriageQueue.isAlreadyResolvedError(actionError) {
            actionErrorByStep.removeValue(forKey: stepKey)
            store.refresh(reason: .manual)
            packetState.skipStaleStep(in: snapshot.steps, filterSignature: filterSignature)
          } else {
            // Stay on the exact same step and preserve all selections/text on failure.
            actionErrorByStep[stepKey] = strings.describeActionError(actionError)
          }
        }
      } catch is CancellationError {
        await MainActor.run {
          packetState.isSubmitting = false
        }
      } catch {
        await MainActor.run {
          packetState.isSubmitting = false
          actionErrorByStep[stepKey] = strings.describeTransientError(.client(.unreachable))
        }
      }
    }
  }

  // MARK: - Helpers

  private func livePersonHoldEntries(for objective: ObjectiveItem) -> [ObjectivePersonHold] {
    let liveTargets = Set(objective.livePersonHoldTargets)
    var seen = Set<String>()
    return objective.personHolds.filter { hold in
      hold.isUnsettled && liveTargets.contains(hold.target) && seen.insert(hold.target).inserted
    }
  }

  private func toggleFollowupPick(target: ObjectiveTargetKey, candidateId: String, rev: Int) {
    var picks = selectedFollowupsByTarget[target] ?? [:]
    if picks[candidateId] == rev {
      picks.removeValue(forKey: candidateId)
    } else {
      picks[candidateId] = rev
    }
    selectedFollowupsByTarget[target] = picks
  }

  private func selectedFollowups(
    for objective: ObjectiveItem,
    candidates: [ObjectiveFollowupSummary]
  ) -> [ObjectiveFollowupSelection] {
    let picks = selectedFollowupsByTarget[objective.targetKey] ?? [:]
    return candidates.compactMap { candidate in
      guard let cid = candidate.id, let rev = candidate.rev, picks[cid] == rev else { return nil }
      return ObjectiveFollowupSelection(id: cid, rev: rev)
    }
  }

  private func adoptKey(for target: ObjectiveTargetKey, selections: [ObjectiveFollowupSelection]) -> String {
    let joined = selections.map { "\($0.id):\($0.rev)" }.sorted().joined(separator: ",")
    return "\(target.id)|\(joined)"
  }

  private func canOpenCommodore(_ commodoreId: String) -> Bool {
    onOpenCommodoreChat != nil || (ownerPort?.canOpen(commodoreId) ?? false)
  }

  private func openCommodore(commodoreId: String, askId: String?) {
    if let onOpenCommodoreChat {
      onOpenCommodoreChat(commodoreId, askId)
    } else {
      ownerPort?.open(commodoreId)
    }
  }
}

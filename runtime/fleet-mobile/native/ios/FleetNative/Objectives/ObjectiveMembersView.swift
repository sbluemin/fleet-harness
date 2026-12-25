import SwiftUI

// MARK: - Objective Members Roster Section (B-18, inside Objective Detail only)

enum ObjectiveModelSheetTarget: Identifiable, Equatable {
  case commander
  case member(ObjectiveMember)

  var id: String {
    switch self {
    case .commander: return "commander"
    case .member(let member): return "member-\(member.id)"
    }
  }
}

enum ObjectiveMemberEditorMode: Identifiable, Equatable {
  case add
  case edit(ObjectiveMember)

  var id: String {
    switch self {
    case .add: return "add"
    case .edit(let member): return "edit-\(member.id)"
    }
  }
}

struct ObjectiveMembersSectionView: View {
  let objective: ObjectiveItem
  let participantActivities: [String: String]
  let roster: [ObjectiveLaunchModelGroup]
  let touchable: Bool
  let isMutating: Bool
  let pairedConsoleOrigin: String?
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  /// Opens the commander chat, addressed to a member when one is given.
  let onOpenChat: ((_ memberId: String?) -> Void)?
  let onOpenModelSheet: (ObjectiveModelSheetTarget) -> Void
  let onAddMember: () -> Void
  let onEditMember: (ObjectiveMember) -> Void
  let onRemoveMember: (ObjectiveMember) -> Void
  let onCancelCommanderNext: () -> Void
  let onCancelMemberNext: (ObjectiveMember) -> Void

  @State private var expandedFailureIds: Set<String> = []
  @State private var expandedSwitchCauseIds: Set<String> = []
  @State private var opened: MemberSheetTarget?
  /// A second sheet can only follow once the first has gone.
  @State private var afterSheet: (() -> Void)?

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      commanderRow

      ForEach(objective.members) { member in
        memberRow(member)
      }

      if touchable && !objective.isSolo {
        Button {
          onAddMember()
        } label: {
          Label(strings.addMemberAction, systemImage: "person.badge.plus")
            .fleetFont(.footnote, weight: .semibold)
        }
        .buttonStyle(ObjectiveSecondaryActionButtonStyle())
        .disabled(isMutating)
        .padding(.top, FleetSpace.s)
        .padding(.leading, FleetSpace.m)
        .accessibilityIdentifier("objectiveAddMemberButton")
      }
    }
    .padding(.horizontal, FleetSpace.s)
    .padding(.bottom, FleetSpace.m)
    .frame(maxWidth: .infinity, alignment: .leading)
    .sheet(item: $opened, onDismiss: { afterSheet?(); afterSheet = nil }) { target in
      memberSheet(target).presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("objectiveMembersSection")
  }

  // MARK: - Commander Row

  private var commanderRow: some View {
    let rawState = ObjectiveMissionStates.shownActivity(participantActivities[objective.id] ?? "closed")
    let hasSession = objective.commander.started || objective.hasSession == true
    let statusInfo = statusDisplay(state: rawState, outcome: objective.commander.outcome, failure: nil, assignedCount: nil)
    let modelLabel = ObjectiveLaunchRosterParser.displayLabel(
      model: objective.commander.model,
      effort: objective.commander.effort,
      roster: roster,
      defaultModelLabel: strings.modelDefaultLabel,
      autoEffortLabel: strings.modelEffortAutoLabel
    )
    let next = hasSession ? objective.commander.next : nil

    return VStack(alignment: .leading, spacing: FleetSpace.s) {
      Button { opened = MemberSheetTarget(member: nil, model: hasSession ? modelLabel : nil) } label: {
        FleetRow(title: strings.commanderRole, detail: statusInfo?.text, mark: statusInfo?.isFailed == true ? .failed : rawState == "awaiting" ? .needsReply : nil) {
          MongleAvatarView(input: ObjectiveAvatarResolver.commanderInput(for: objective, book: avatarBook, size: 32))
            .environment(\.fleetStillAvatars, rawState != "running")
        }
      }
      .buttonStyle(FleetRowPressStyle())
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("objectiveCommanderRow")

      if let next {
        nextBubbleView(
          id: "__commander__",
          next: next,
          onCancel: onCancelCommanderNext
        )
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  // MARK: - Member Row

  private func memberRow(_ member: ObjectiveMember) -> some View {
    let rawState = member.sessionName != nil
      ? ObjectiveMissionStates.shownActivity(participantActivities[member.id] ?? "closed")
      : "closed"
    let launched = member.sessionName != nil && rawState != "closed"
    let assignedCount = objective.missions.filter { $0.member == member.id }.count
    let statusInfo = statusDisplay(
      state: rawState,
      outcome: member.outcome,
      failure: member.failure,
      assignedCount: assignedCount
    )
    let modelLabel: String = {
      if launched {
        return ObjectiveLaunchRosterParser.displayLabel(
          model: member.model,
          effort: member.effort,
          roster: roster,
          defaultModelLabel: strings.modelDefaultLabel,
          autoEffortLabel: strings.modelEffortAutoLabel
        )
      }
      if let picked = member.launch {
        return ObjectiveLaunchRosterParser.displayLabel(
          model: picked.model,
          effort: picked.effort,
          roster: roster,
          defaultModelLabel: strings.modelDefaultLabel,
          autoEffortLabel: strings.modelEffortAutoLabel
        )
      }
      return strings.modelRoutingLabel
    }()
    let next = launched ? member.next : nil

    return VStack(alignment: .leading, spacing: FleetSpace.s) {
      Button { opened = MemberSheetTarget(member: member, model: modelLabel) } label: {
        FleetRow(title: member.role, detail: statusInfo?.text, mark: statusInfo?.isFailed == true ? .failed : rawState == "awaiting" ? .needsReply : nil) {
          MongleAvatarView(input: ObjectiveAvatarResolver.memberInput(for: member, objectiveDone: objective.isDone, book: avatarBook, size: 32))
            .environment(\.fleetStillAvatars, rawState != "running")
        }
      }
      .buttonStyle(FleetRowPressStyle())
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("objectiveMemberRow_\(member.id)")

      if let next {
        nextBubbleView(
          id: member.id,
          next: next,
          onCancel: { onCancelMemberNext(member) }
        )
      }

      if let failure = member.failure {
        memberFailureDiagnosticBox(memberId: member.id, failure: failure)
      }

      if member.noReportTool == true {
        HStack(alignment: .top, spacing: 6) {
          Image(systemName: "exclamationmark.triangle.fill")
            .font(.system(size: 11))
            .foregroundStyle(FleetPalette.warn)
            .padding(.top, 2)
          Text(strings.memberNoReportToolNotice)
            .fleetFont(.caption2)
            .foregroundStyle(FleetPalette.text)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
        .accessibilityIdentifier("objectiveMemberNoReportTool_\(member.id)")
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  // MARK: - Subcomponents

  private struct MemberSheetTarget: Identifiable {
    let member: ObjectiveMember?
    /// Nil while there is no session whose model could change.
    let model: String?
    var id: String { member?.id ?? "commander" }
  }

  private func leaveSheet(then action: @escaping () -> Void) {
    afterSheet = action
    opened = nil
  }

  private func memberSheet(_ target: MemberSheetTarget) -> some View {
    let member = target.member
    let name = member?.role ?? strings.commanderRole
    let brief = member.map { $0.brief?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
      ?? (objective.isSolo ? strings.soloCommanderBrief : strings.commanderBrief)
    let canChat = onOpenChat != nil && (member == nil || member?.sessionName != nil)
    let id = member?.id ?? "commander"
    return NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: FleetSpace.s) {
          Text(brief.isEmpty ? AttributedString(strings.memberNoBrief) : ObjectiveLinkText.attributed(brief, pairedConsoleOrigin: pairedConsoleOrigin))
            .fleetText(.body)
            .foregroundStyle(brief.isEmpty ? FleetPalette.secondary : FleetPalette.text)
            .fixedSize(horizontal: false, vertical: true)
          if case .commander = member?.by {
            Text(strings.memberProposedByCommander).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
          }
          VStack(spacing: 0) {
            if canChat {
              sheetRow(strings.isKorean ? "대화" : "Chat", id: "objectiveOpenChat_\(id)") { leaveSheet { onOpenChat?(member?.id) } }
            }
            if let model = target.model {
              sheetRow(strings.isKorean ? "모델" : "Model", value: model, enabled: touchable && !isMutating,
                       id: member == nil ? "objectiveCommanderModelButton" : "objectiveMemberModelButton_\(id)") {
                leaveSheet { onOpenModelSheet(member.map { .member($0) } ?? .commander) }
              }
            }
            if let member, touchable {
              sheetRow(strings.editObjectiveAction, enabled: !isMutating, id: "objectiveMemberEdit_\(id)") { leaveSheet { onEditMember(member) } }
              sheetRow(strings.memberRemoveAction, enabled: !isMutating, isDestructive: true, id: "objectiveMemberRemove_\(id)") {
                leaveSheet { onRemoveMember(member) }
              }
            }
          }
          .padding(.top, FleetSpace.s)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(FleetSpace.screen)
      }
      .background(FleetPalette.panel)
      .navigationTitle(name)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.isKorean ? "닫기" : "Close") { opened = nil }.accessibilityIdentifier("objectiveMemberSheetClose")
        }
      }
    }
    .tint(FleetPalette.text)
  }

  private func sheetRow(_ title: String, value: String? = nil, enabled: Bool = true, isDestructive: Bool = false,
                        id: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack(spacing: FleetSpace.m) {
        Text(title).foregroundStyle(isDestructive ? FleetPalette.coral : FleetPalette.text)
        Spacer(minLength: FleetSpace.s)
        if let value { Text(value).foregroundStyle(FleetPalette.secondary).lineLimit(1) }
      }
      .fleetText(.body)
      .frame(minHeight: 52)
      .contentShape(Rectangle())
      .opacity(enabled ? 1 : 0.5)
    }
    .buttonStyle(.plain)
    .disabled(!enabled)
    .accessibilityIdentifier(id)
  }

  @ViewBuilder
  private func nextBubbleView(
    id: String,
    next: ObjectiveLaunchNext,
    onCancel: @escaping () -> Void
  ) -> some View {
    let targetLabel = ObjectiveLaunchRosterParser.displayLabel(
      model: next.model,
      effort: next.effort,
      roster: roster,
      defaultModelLabel: strings.modelDefaultLabel,
      autoEffortLabel: strings.modelEffortAutoLabel
    )
    if next.isReserved {
      HStack(spacing: 8) {
        Text("\(strings.modelNextTurnBadge) → \(targetLabel)")
          .fleetFont(.caption2, weight: .medium)
          .foregroundStyle(FleetPalette.text)
        Spacer(minLength: 4)
        if touchable {
          Button(strings.modelCancelReservationAction, action: onCancel)
            .fleetFont(.caption2, weight: .semibold)
            .foregroundStyle(FleetPalette.secondary)
            .buttonStyle(.plain)
            .disabled(isMutating)
            .accessibilityIdentifier("objectiveNextCancel_\(id)")
        }
      }
      .padding(8)
      .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
    } else if next.isFailed {
      let isCauseExpanded = expandedSwitchCauseIds.contains(id)
      VStack(alignment: .leading, spacing: 6) {
        HStack(spacing: 8) {
          Label("\(strings.modelNextFailedBadge) · \(targetLabel)", systemImage: "exclamationmark.triangle.fill")
            .fleetFont(.caption2, weight: .semibold)
            .foregroundStyle(FleetPalette.coral)
          Spacer(minLength: 4)
          if touchable {
            Button(strings.modelDismissFailureAction, action: onCancel)
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(FleetPalette.secondary)
              .buttonStyle(.plain)
              .disabled(isMutating)
              .accessibilityIdentifier("objectiveNextDismiss_\(id)")
          }
        }
        if let cause = next.cause {
          Button {
            if isCauseExpanded { expandedSwitchCauseIds.remove(id) } else { expandedSwitchCauseIds.insert(id) }
          } label: {
            HStack(spacing: 4) {
              Text(strings.memberNextCauseTitle)
              Image(systemName: isCauseExpanded ? "chevron.up" : "chevron.down")
                .font(.system(size: 10, weight: .semibold))
            }
            .fleetFont(.caption2, weight: .semibold)
            .foregroundStyle(FleetPalette.coral)
          }
          .buttonStyle(.plain)

          if isCauseExpanded {
            VStack(alignment: .leading, spacing: 4) {
              Text(cause.message)
                .font(.system(.caption2, design: .monospaced))
                .foregroundStyle(FleetPalette.text)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
              if let meta = cause.metadataSummary {
                Text(meta)
                  .fleetFont(.caption2)
                  .foregroundStyle(FleetPalette.secondary)
              }
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MobileHomePalette.canvas, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
          }
        }
      }
      .padding(8)
      .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
    }
  }

  private func memberFailureDiagnosticBox(memberId: String, failure: ObjectiveMemberFailure) -> some View {
    let isExpanded = expandedFailureIds.contains(memberId)
    let rawText = failure.rawDiagnosticText
    return VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        Image(systemName: "exclamationmark.octagon.fill")
          .font(.system(size: 12))
          .foregroundStyle(FleetPalette.coral)
        Text(strings.memberFailureSummary(count: failure.consecutiveFailures))
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.coral)
        Spacer(minLength: 4)
        if !rawText.isEmpty {
          Button {
            if isExpanded { expandedFailureIds.remove(memberId) } else { expandedFailureIds.insert(memberId) }
          } label: {
            HStack(spacing: 3) {
              Text(strings.memberFailureDetailsTitle)
              Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                .font(.system(size: 10, weight: .semibold))
            }
            .fleetFont(.caption2, weight: .semibold)
            .foregroundStyle(FleetPalette.coral)
          }
          .buttonStyle(.plain)
          .accessibilityIdentifier("objectiveMemberFailureToggle_\(memberId)")
        }
      }

      if isExpanded && !rawText.isEmpty {
        Text(rawText)
          .font(.system(.caption2, design: .monospaced))
          .foregroundStyle(FleetPalette.text)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
          .padding(8)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(MobileHomePalette.canvas, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
          .accessibilityIdentifier("objectiveMemberFailureRaw_\(memberId)")
      }
    }
    .padding(8)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
  }

  private func statusDisplay(
    state: String,
    outcome: String?,
    failure: ObjectiveMemberFailure?,
    assignedCount: Int?
  ) -> (text: String, isFailed: Bool)? {
    let isWorkingOrAwaiting = (state == "running" || state == "awaiting")
    if (outcome == "failed" || failure != nil) && !isWorkingOrAwaiting {
      return (strings.memberStatusFailed, true)
    }
    switch state {
    case "archived": return (strings.memberStatusArchived, false)
    case "ended": return (strings.memberStatusDormant, false)
    case "running": return (strings.memberStatusWorking, false)
    case "awaiting": return (strings.memberStatusAwaiting, false)
    case "idle": return (strings.memberStatusIdle, false)
    case "closed":
      if let assignedCount {
        return (strings.memberAssignedMissionsCount(assignedCount), false)
      }
      return nil
    default:
      return (strings.memberStatusIdle, false)
    }
  }
}

// MARK: - Model & Effort Bottom Sheet (B-18, .sheet + detents)

struct ObjectiveModelLaunchSheet: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let objectiveTarget: ObjectiveTargetKey
  let objective: ObjectiveItem
  let target: ObjectiveModelSheetTarget
  let liveActivity: String
  let initialRoster: [ObjectiveLaunchModelGroup]
  let strings: ObjectiveStrings
  let onApplied: () -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var roster: [ObjectiveLaunchModelGroup]
  @State private var isLoadingRoster = false
  @State private var loadError: String?
  @State private var useRouting: Bool
  @State private var selectedModelId: String
  @State private var selectedEffort: String
  @State private var isSubmitting = false
  @State private var submitError: String?

  init(
    store: ObjectiveBrowserStore,
    objectiveTarget: ObjectiveTargetKey,
    objective: ObjectiveItem,
    target: ObjectiveModelSheetTarget,
    liveActivity: String,
    initialRoster: [ObjectiveLaunchModelGroup],
    strings: ObjectiveStrings,
    onApplied: @escaping () -> Void
  ) {
    self.store = store
    self.objectiveTarget = objectiveTarget
    self.objective = objective
    self.target = target
    self.liveActivity = liveActivity
    self.initialRoster = initialRoster
    self.strings = strings
    self.onApplied = onApplied
    _roster = State(initialValue: initialRoster)

    switch target {
    case .commander:
      let reserved = objective.commander.next.flatMap { $0.isReserved ? $0 : nil }
      _useRouting = State(initialValue: false)
      _selectedModelId = State(initialValue: reserved?.model ?? objective.commander.model ?? "")
      _selectedEffort = State(initialValue: reserved?.effort ?? objective.commander.effort ?? "")
    case .member(let member):
      let launched = member.sessionName != nil && liveActivity != "closed"
      if launched {
        let reserved = member.next.flatMap { $0.isReserved ? $0 : nil }
        _useRouting = State(initialValue: false)
        _selectedModelId = State(initialValue: reserved?.model ?? member.model ?? member.launch?.model ?? "")
        _selectedEffort = State(initialValue: reserved?.effort ?? member.effort ?? member.launch?.effort ?? "")
      } else if let picked = member.launch {
        _useRouting = State(initialValue: false)
        _selectedModelId = State(initialValue: picked.model)
        _selectedEffort = State(initialValue: picked.effort ?? "")
      } else {
        _useRouting = State(initialValue: true)
        _selectedModelId = State(initialValue: "")
        _selectedEffort = State(initialValue: "")
      }
    }
  }

  private var isMemberTarget: Bool {
    if case .member = target { return true }
    return false
  }

  private var titleText: String {
    switch target {
    case .commander: return "\(strings.commanderRole) · \(strings.modelSheetTitle)"
    case .member(let member): return "\(member.role) · \(strings.modelSheetTitle)"
    }
  }

  private var isWorking: Bool {
    let shown = ObjectiveMissionStates.shownActivity(liveActivity)
    return shown == "running" || shown == "awaiting"
  }

  private var isLaunched: Bool {
    switch target {
    case .commander:
      return objective.commander.started || objective.hasSession == true
    case .member(let member):
      return member.sessionName != nil && liveActivity != "closed"
    }
  }

  private var selectedRow: ObjectiveLaunchModelRow? {
    guard !selectedModelId.isEmpty else { return nil }
    let targetCanonical = ObjectiveLaunchRosterParser.canonicalModelId(selectedModelId)
    return roster.flatMap(\.rows).first { row in
      ObjectiveLaunchRosterParser.canonicalModelId(row.modelId) == targetCanonical
        || ObjectiveLaunchRosterParser.canonicalModelId(row.id) == targetCanonical
    }
  }

  private var canApply: Bool {
    guard !isSubmitting && !store.isMutating else { return false }
    if isMemberTarget && useRouting { return true }
    return !selectedModelId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          if isLaunched {
            Text(isWorking ? strings.modelSwitchNextTurnHint : strings.modelSwitchImmediateHint)
              .fleetFont(.footnote)
              .foregroundStyle(isWorking ? FleetPalette.text : FleetPalette.secondary)
              .padding(10)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          }

          if isMemberTarget {
            routingOptionCard
          }

          if isLoadingRoster && roster.isEmpty {
            HStack(spacing: 10) {
              ProgressView()
              Text(strings.modelRosterLoading)
                .fleetFont(.footnote)
                .foregroundStyle(FleetPalette.secondary)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 24)
          } else if let loadError, roster.isEmpty {
            VStack(spacing: 10) {
              Text(loadError)
                .fleetFont(.footnote)
                .foregroundStyle(FleetPalette.coral)
              Button(strings.retry) {
                Task { await loadRoster() }
              }
              .buttonStyle(.bordered)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 16)
          } else if roster.isEmpty {
            Text(strings.modelRosterEmpty)
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.secondary)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 16)
          } else {
            ForEach(roster) { group in
              VStack(alignment: .leading, spacing: 6) {
                Text(group.label)
                  .fleetFont(.caption1, weight: .semibold)
                  .foregroundStyle(FleetPalette.secondary)

                VStack(spacing: 0) {
                  ForEach(Array(group.rows.enumerated()), id: \.element.id) { index, row in
                    let isSelected = !useRouting && isSameModel(row.modelId, selectedModelId)
                    Button {
                      useRouting = false
                      selectedModelId = row.modelId
                      if let validEfforts = row.chips.isEmpty ? nil : Set(row.chips.map(\.effort)),
                         !selectedEffort.isEmpty,
                         !validEfforts.contains(selectedEffort) {
                        selectedEffort = row.defaultEffort ?? ""
                      }
                      submitError = nil
                    } label: {
                      HStack(spacing: 10) {
                        Image(systemName: isSelected ? "largecircle.fill.circle" : "circle")
                          .foregroundStyle(isSelected ? FleetPalette.text : FleetPalette.secondary)
                        Text(row.label)
                          .fleetFont(.subheadline, weight: isSelected ? .semibold : .regular)
                          .foregroundStyle(FleetPalette.text)
                        Spacer()
                      }
                      .padding(.horizontal, 12)
                      .padding(.vertical, 11)
                      .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("objectiveModelOption_\(row.id)")

                    if index < group.rows.count - 1 {
                      Divider().padding(.leading, 38)
                    }
                  }
                }
                .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                  RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
                )
              }
            }
          }

          if !useRouting, let row = selectedRow, !row.chips.isEmpty {
            effortSection(chips: row.chips)
          }

          if let submitError {
            Label(submitError, systemImage: "exclamationmark.triangle.fill")
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.coral)
              .padding(10)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
              .accessibilityIdentifier("objectiveModelSheetError")
          }
        }
        .padding(16)
      }
      .background(MobileHomePalette.canvas)
      .navigationTitle(titleText)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.cancelButton) { dismiss() }
            .disabled(isSubmitting)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(isSubmitting ? strings.workingStatus : strings.modelApplyAction) {
            applySelection()
          }
          .disabled(!canApply)
          .accessibilityIdentifier("objectiveModelSheetApplyButton")
        }
      }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
    .interactiveDismissDisabled(isSubmitting)
    .task {
      if roster.isEmpty {
        await loadRoster()
      }
    }
  }

  private var routingOptionCard: some View {
    Button {
      useRouting = true
      submitError = nil
    } label: {
      HStack(alignment: .top, spacing: 10) {
        Image(systemName: useRouting ? "largecircle.fill.circle" : "circle")
          .foregroundStyle(useRouting ? FleetPalette.text : FleetPalette.secondary)
          .padding(.top, 2)
        VStack(alignment: .leading, spacing: 2) {
          Text(strings.modelRoutingLabel)
            .fleetFont(.subheadline, weight: useRouting ? .semibold : .medium)
            .foregroundStyle(FleetPalette.text)
          Text(strings.modelRoutingHint)
            .fleetFont(.caption1)
            .foregroundStyle(FleetPalette.secondary)
        }
        Spacer(minLength: 4)
      }
      .padding(12)
      .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .strokeBorder(useRouting ? FleetPalette.text : MobileHomePalette.hairline, lineWidth: 1)
      )
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("objectiveModelOption_routing")
  }

  private func effortSection(chips: [ObjectiveLaunchModelChip]) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(strings.modelEffortSectionTitle)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.secondary)

      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          effortChip(label: strings.modelEffortAutoLabel, effortValue: "")
          ForEach(chips) { chip in
            effortChip(label: chip.label, effortValue: chip.effort)
          }
        }
      }
    }
  }

  private func effortChip(label: String, effortValue: String) -> some View {
    let isSelected = selectedEffort.lowercased() == effortValue.lowercased()
    return Button {
      selectedEffort = effortValue
      submitError = nil
    } label: {
      Text(label)
        .fleetFont(.caption1, weight: isSelected ? .semibold : .medium)
        .foregroundStyle(isSelected ? FleetPalette.canvas : FleetPalette.text)
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(isSelected ? FleetPalette.text : MobileHomePalette.subtleFill, in: Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("objectiveEffortChip_\(effortValue.isEmpty ? "auto" : effortValue)")
  }

  private func isSameModel(_ lhs: String, _ rhs: String) -> Bool {
    guard !lhs.isEmpty && !rhs.isEmpty else { return false }
    return ObjectiveLaunchRosterParser.canonicalModelId(lhs) == ObjectiveLaunchRosterParser.canonicalModelId(rhs)
  }

  private func loadRoster() async {
    isLoadingRoster = true
    loadError = nil
    do {
      let groups = try await store.fetchLaunchModelRoster()
      await MainActor.run {
        roster = groups
        isLoadingRoster = false
      }
    } catch let err as ObjectiveActionError {
      await MainActor.run {
        isLoadingRoster = false
        loadError = strings.describeActionError(err)
      }
    } catch is CancellationError {
      await MainActor.run { isLoadingRoster = false }
    } catch {
      await MainActor.run {
        isLoadingRoster = false
        loadError = strings.describeTransientError(.client(.unreachable))
      }
    }
  }

  private func applySelection() {
    guard canApply else { return }
    isSubmitting = true
    submitError = nil
    let effortPayload: String? = selectedEffort.isEmpty ? nil : selectedEffort

    Task {
      do {
        switch target {
        case .commander:
          try await store.patchCommanderLaunch(
            target: objectiveTarget,
            model: selectedModelId,
            effort: selectedEffort
          )
        case .member(let member):
          if useRouting {
            try await store.patchMember(
              target: objectiveTarget,
              memberId: member.id,
              launch: .clear
            )
          } else {
            try await store.patchMember(
              target: objectiveTarget,
              memberId: member.id,
              launch: .set(ObjectiveMemberLaunch(model: selectedModelId, effort: effortPayload))
            )
          }
        }
        await MainActor.run {
          isSubmitting = false
          onApplied()
          dismiss()
        }
      } catch let err as ObjectiveActionError {
        await MainActor.run {
          isSubmitting = false
          // Preserve selected model/effort on failure so the user can retry or adjust.
          submitError = strings.describeActionError(err)
        }
      } catch is CancellationError {
        await MainActor.run { isSubmitting = false }
      } catch {
        await MainActor.run {
          isSubmitting = false
          submitError = strings.describeTransientError(.client(.unreachable))
        }
      }
    }
  }
}

// MARK: - Member Add / Edit Sheet (B-18)

struct ObjectiveMemberEditorSheet: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let objectiveTarget: ObjectiveTargetKey
  let mode: ObjectiveMemberEditorMode
  let strings: ObjectiveStrings
  let onSaved: () -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var role: String
  @State private var brief: String
  @State private var isSubmitting = false
  @State private var errorMessage: String?

  init(
    store: ObjectiveBrowserStore,
    objectiveTarget: ObjectiveTargetKey,
    mode: ObjectiveMemberEditorMode,
    strings: ObjectiveStrings,
    onSaved: @escaping () -> Void
  ) {
    self.store = store
    self.objectiveTarget = objectiveTarget
    self.mode = mode
    self.strings = strings
    self.onSaved = onSaved
    switch mode {
    case .add:
      _role = State(initialValue: "")
      _brief = State(initialValue: "")
    case .edit(let member):
      _role = State(initialValue: member.role)
      _brief = State(initialValue: member.brief ?? "")
    }
  }

  private var canSubmit: Bool {
    !isSubmitting && !store.isMutating && !role.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    NavigationStack {
      Form {
        Section(strings.memberRoleLabel) {
          TextField(strings.memberRolePlaceholder, text: $role)
            .disabled(isSubmitting)
            .onChange(of: role) { _, _ in errorMessage = nil }
            .accessibilityIdentifier("objectiveMemberRoleInput")
        }

        Section(strings.memberBriefLabel) {
          TextField(strings.memberBriefPlaceholder, text: $brief, axis: .vertical)
            .lineLimit(3...6)
            .disabled(isSubmitting)
            .onChange(of: brief) { _, next in
              if next.count > 300 {
                brief = String(next.prefix(300))
              }
              errorMessage = nil
            }
            .accessibilityIdentifier("objectiveMemberBriefInput")
        }

        if let errorMessage {
          Section {
            Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.coral)
              .accessibilityIdentifier("objectiveMemberEditorError")
          }
        }
      }
      .navigationTitle(mode == .add ? strings.addMemberAction : strings.editMemberTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.cancelButton) { dismiss() }
            .disabled(isSubmitting)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(isSubmitting ? strings.workingStatus : strings.saveButton) {
            submit()
          }
          .disabled(!canSubmit)
          .accessibilityIdentifier("objectiveMemberEditorSaveButton")
        }
      }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
    .interactiveDismissDisabled(isSubmitting)
  }

  private func submit() {
    guard canSubmit else { return }
    let cleanRole = role.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanBrief = brief.trimmingCharacters(in: .whitespacesAndNewlines)
    isSubmitting = true
    errorMessage = nil

    Task {
      do {
        switch mode {
        case .add:
          try await store.addMember(
            target: objectiveTarget,
            role: cleanRole,
            brief: cleanBrief.isEmpty ? nil : cleanBrief
          )
        case .edit(let member):
          try await store.patchMember(
            target: objectiveTarget,
            memberId: member.id,
            role: cleanRole != member.role ? cleanRole : nil,
            brief: cleanBrief != (member.brief ?? "") ? (cleanBrief.isEmpty ? .clear : .set(cleanBrief)) : .omit
          )
        }
        await MainActor.run {
          isSubmitting = false
          onSaved()
          dismiss()
        }
      } catch let err as ObjectiveActionError {
        await MainActor.run {
          isSubmitting = false
          // Preserve typed role & brief on failure.
          errorMessage = strings.describeActionError(err)
        }
      } catch is CancellationError {
        await MainActor.run { isSubmitting = false }
      } catch {
        await MainActor.run {
          isSubmitting = false
          errorMessage = strings.describeTransientError(.client(.unreachable))
        }
      }
    }
  }
}

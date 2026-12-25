import SwiftUI

// MARK: - Objective Missions Section with 5+1 States, Prerequisites #N, Unplaced & Full Records (B-19)

struct ObjectiveMissionsListView: View {
  let objective: ObjectiveItem
  let participantActivities: [String: String]
  let pairedConsoleOrigin: String?
  let strings: ObjectiveStrings
  @Binding var expandedRecordMissionIds: Set<String>

  var body: some View {
    let states = ObjectiveMissionStates.resolveDockStates(for: objective) { ownerId in
      participantActivities[ownerId] ?? "closed"
    }
    let indexById = Dictionary(
      uniqueKeysWithValues: objective.missions.enumerated().map { ($0.element.id, $0.offset + 1) }
    )
    let missionById = Dictionary(uniqueKeysWithValues: objective.missions.map { ($0.id, $0) })

    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(objective.missions.enumerated()), id: \.element.id) { index, mission in
        let state = states[mission.id] ?? (mission.done ? .done : .blocked)
        let assignedMember = objective.member(for: mission.member)
        let roleName = assignedMember?.role ?? strings.commanderRole
        let isExpanded = expandedRecordMissionIds.contains(mission.id)
        let isLoose = ObjectiveMissionStates.isLoose(mission)
        let hasMore = isLoose || mission.hasSeparateBody || !mission.prerequisites.isEmpty || !mission.records.isEmpty
        let unseen = mission.unseenRecordCount > 0 ? (strings.isKorean ? "새 기록 \(mission.unseenRecordCount)" : "\(mission.unseenRecordCount) new") : nil

        VStack(alignment: .leading, spacing: FleetSpace.s) {
          Button { toggleRecords(mission.id) } label: {
            HStack(alignment: .firstTextBaseline, spacing: FleetSpace.m) {
              Text("\(index + 1)")
                .fleetText(.aux)
                .monospacedDigit()
                .foregroundStyle(FleetPalette.secondary)
              VStack(alignment: .leading, spacing: 2) {
                Text(mission.displayTitle)
                  .fleetText(.body)
                  .foregroundStyle(mission.done ? FleetPalette.secondary : FleetPalette.text)
                  .fixedSize(horizontal: false, vertical: true)
                Text([roleName, unseen].compactMap { $0 }.joined(separator: " · "))
                  .fleetText(.aux)
                  .foregroundStyle(FleetPalette.secondary)
              }
              .multilineTextAlignment(.leading)
              Spacer(minLength: FleetSpace.s)
              missionStateBadge(state)
            }
            .frame(minHeight: FleetSpace.touch)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(!hasMore)
          .accessibilityElement(children: .combine)
          .accessibilityValue(hasMore ? (isExpanded ? (strings.isKorean ? "펼침" : "Expanded") : (strings.isKorean ? "접힘" : "Collapsed")) : "")
          .accessibilityIdentifier("objectiveMissionRecordsToggle_\(mission.id)")

          if isExpanded {
            VStack(alignment: .leading, spacing: FleetSpace.s) {
              if isLoose {
                Text(strings.unplacedMissionHint)
                  .fleetText(.aux)
                  .foregroundStyle(FleetPalette.secondary)
                  .accessibilityIdentifier("objectiveMissionUnplaced_\(mission.id)")
              }
              if mission.hasSeparateBody {
                Text(ObjectiveLinkText.attributed(mission.text, pairedConsoleOrigin: pairedConsoleOrigin))
                  .fleetText(.aux)
                  .foregroundStyle(FleetPalette.text)
              }
              ForEach(mission.prerequisites, id: \.self) { prerequisite(mission: mission, id: $0, indexById: indexById, missionById: missionById) }
              if !mission.records.isEmpty { missionRecords(mission) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.leading, FleetSpace.xl)
          }
        }
        .padding(.horizontal, FleetSpace.screen)
        .padding(.vertical, FleetSpace.xs)
        .frame(maxWidth: .infinity, alignment: .leading)
        .id(mission.id)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("objectiveMissionRow_\(mission.id)")
      }
    }
    .padding(.bottom, FleetSpace.s)
  }

  private func missionStateBadge(_ state: ObjectiveMissionState) -> some View {
    let tint = Self.tint(for: state)
    return Text(strings.missionStateLabel(state))
      .fleetText(.aux)
      .foregroundStyle(tint)
      .accessibilityIdentifier("objectiveMissionState_\(state.rawValue)")
  }

  private static func tint(for state: ObjectiveMissionState) -> Color {
    switch state {
    case .done: return FleetPalette.secondary
    case .running: return FleetPalette.secondary
    case .awaiting: return FleetPalette.warn
    case .ready: return FleetPalette.secondary
    case .blocked: return FleetPalette.secondary
    case .unplaced: return FleetPalette.secondary
    case .error: return FleetPalette.coral
    }
  }

  /// What has to come first, and why.
  private func prerequisite(mission: ObjectiveMission, id: String, indexById: [String: Int], missionById: [String: ObjectiveMission]) -> some View {
    let label = indexById[id].map { strings.missionPrerequisiteChip($0) } ?? id
    let done = missionById[id]?.done ?? true ? strings.missionStateLabel(.done) : nil
    let reason = mission.why[id]?.trimmingCharacters(in: .whitespacesAndNewlines)
    let line = [label, done, reason?.isEmpty == false ? reason : nil].compactMap { $0 }.joined(separator: " · ")
    return Text(ObjectiveLinkText.attributed(line, pairedConsoleOrigin: pairedConsoleOrigin))
      .fleetText(.aux)
      .foregroundStyle(FleetPalette.secondary)
      .accessibilityIdentifier("objectiveMissionPrereq_\(mission.id)_\(id)")
  }

  private func missionRecords(_ mission: ObjectiveMission) -> some View {
    VStack(alignment: .leading, spacing: FleetSpace.m) {
      ForEach(mission.records) { record in
        VStack(alignment: .leading, spacing: 2) {
          if let age = strings.formatTimestamp(record.at) {
            Text(age).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
          }
          ForEach(Array(record.lines.enumerated()), id: \.offset) { _, line in
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
              Text(ObjectiveLinkText.attributed(trimmed, pairedConsoleOrigin: pairedConsoleOrigin))
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.text)
            }
          }
        }
      }
    }
    .accessibilityIdentifier("objectiveMissionRecordsExpanded_\(mission.id)")
  }

  private func toggleRecords(_ missionId: String) {
    if expandedRecordMissionIds.contains(missionId) {
      expandedRecordMissionIds.remove(missionId)
    } else {
      expandedRecordMissionIds.insert(missionId)
    }
  }
}

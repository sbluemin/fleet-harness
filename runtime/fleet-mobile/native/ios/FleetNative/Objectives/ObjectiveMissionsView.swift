import SwiftUI

// MARK: - Objective Missions Section with 5+1 States, Prerequisites #N, Unplaced & Full Records (B-19)

struct ObjectiveMissionsListView: View {
  let objective: ObjectiveItem
  let participantActivities: [String: String]
  let pairedConsoleOrigin: String?
  let avatarBook: [String: MongleLook]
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

        VStack(alignment: .leading, spacing: 8) {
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

            VStack(alignment: .leading, spacing: 4) {
              HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("#\(index + 1)")
                  .fleetFont(.caption2, weight: .semibold)
                  .monospacedDigit()
                  .foregroundStyle(FleetPalette.secondary)

                Text(mission.displayTitle)
                  .fleetFont(.subheadline, weight: .medium)
                  .foregroundStyle(mission.done ? .secondary : .primary)
                  .fixedSize(horizontal: false, vertical: true)

                Spacer(minLength: 4)

                missionStateBadge(state)
              }

              Text(roleName)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)

              if isLoose {
                HStack(spacing: 5) {
                  Image(systemName: "questionmark.diamond")
                    .font(.system(size: 11, weight: .semibold))
                  Text(strings.unplacedMissionHint)
                }
                .fleetFont(.caption2, weight: .medium)
                .foregroundStyle(FleetPalette.warn)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(FleetPalette.warn.opacity(0.12), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .accessibilityIdentifier("objectiveMissionUnplaced_\(mission.id)")
              }

              if !mission.prerequisites.isEmpty {
                prerequisitesStrip(
                  mission: mission,
                  indexById: indexById,
                  missionById: missionById
                )
              }

              if mission.hasSeparateBody {
                Text(ObjectiveLinkText.attributed(mission.text, pairedConsoleOrigin: pairedConsoleOrigin))
                  .fleetFont(.caption1)
                  .foregroundStyle(FleetPalette.secondary)
                  .fixedSize(horizontal: false, vertical: true)
              }

              if !mission.records.isEmpty {
                missionRecordsBlock(mission: mission, isExpanded: isExpanded)
              }
            }
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .onTapGesture {
          guard !mission.records.isEmpty else { return }
          toggleRecords(mission.id)
        }
        .id(mission.id)
        .accessibilityIdentifier("objectiveMissionRow_\(mission.id)")

        if index < objective.missions.count - 1 {
          Rectangle()
            .fill(MobileHomePalette.hairline)
            .frame(height: 1)
            .padding(.leading, 54)
            .padding(.trailing, 16)
        }
      }
    }
    .padding(.bottom, 4)
  }

  private func missionStateBadge(_ state: ObjectiveMissionState) -> some View {
    let tint = Self.tint(for: state)
    return Text(strings.missionStateLabel(state))
      .fleetFont(.caption2, weight: .semibold)
      .foregroundStyle(tint)
      .padding(.horizontal, 7)
      .padding(.vertical, 2)
      .background(tint.opacity(0.12), in: Capsule())
      .accessibilityIdentifier("objectiveMissionState_\(state.rawValue)")
  }

  private static func tint(for state: ObjectiveMissionState) -> Color {
    switch state {
    case .done: return FleetPalette.positive
    case .running: return FleetPalette.aurora
    case .awaiting: return FleetPalette.apex
    case .ready: return FleetPalette.text
    case .blocked: return FleetPalette.secondary
    case .unplaced: return FleetPalette.warn
    case .error: return FleetPalette.coral
    }
  }

  private func prerequisitesStrip(
    mission: ObjectiveMission,
    indexById: [String: Int],
    missionById: [String: ObjectiveMission]
  ) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 6) {
          ForEach(mission.prerequisites, id: \.self) { prereqId in
            let number = indexById[prereqId]
            let isDone = missionById[prereqId]?.done ?? true
            let label = number.map { strings.missionPrerequisiteChip($0) } ?? prereqId
            HStack(spacing: 3) {
              Image(systemName: isDone ? "checkmark.circle.fill" : "arrow.turn.down.right")
                .font(.system(size: 10, weight: .semibold))
              Text(label)
                .fleetFont(.caption2, weight: .medium)
                .monospacedDigit()
            }
            .foregroundStyle(isDone ? FleetPalette.positive : FleetPalette.secondary)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(
              (isDone ? FleetPalette.positive : FleetPalette.secondary).opacity(0.11),
              in: Capsule()
            )
            .accessibilityIdentifier("objectiveMissionPrereq_\(mission.id)_\(prereqId)")
          }
        }
      }

      let reasons: [(Int?, String)] = mission.prerequisites.compactMap { prereqId in
        guard let reason = mission.why[prereqId]?.trimmingCharacters(in: .whitespacesAndNewlines),
              !reason.isEmpty else { return nil }
        return (indexById[prereqId], reason)
      }
      ForEach(Array(reasons.enumerated()), id: \.offset) { _, entry in
        let prefix = entry.0.map { "#\($0) · " } ?? ""
        Text(ObjectiveLinkText.attributed("\(prefix)\(entry.1)", pairedConsoleOrigin: pairedConsoleOrigin))
          .fleetFont(.caption2)
          .foregroundStyle(FleetPalette.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(.top, 2)
  }

  private func missionRecordsBlock(mission: ObjectiveMission, isExpanded: Bool) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Button {
        toggleRecords(mission.id)
      } label: {
        HStack(spacing: 6) {
          Text(strings.missionRecordsCountLabel(mission.records.count))
            .fleetFont(.caption2, weight: .semibold)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.aurora)

          if mission.unseenRecordCount > 0 {
            Text("+\(mission.unseenRecordCount)")
              .fleetFont(.caption2, weight: .bold)
              .monospacedDigit()
              .foregroundStyle(FleetPalette.canvas)
              .padding(.horizontal, 5)
              .padding(.vertical, 1)
              .background(FleetPalette.apex, in: Capsule())
          }

          Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(FleetPalette.aurora)
        }
        .padding(.top, 2)
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("objectiveMissionRecordsToggle_\(mission.id)")

      if isExpanded {
        VStack(alignment: .leading, spacing: 8) {
          ForEach(Array(mission.records.enumerated()), id: \.element.id) { recIdx, record in
            VStack(alignment: .leading, spacing: 3) {
              HStack(spacing: 6) {
                Text("#\(recIdx + 1)")
                  .fleetFont(.caption2, weight: .semibold)
                  .monospacedDigit()
                  .foregroundStyle(FleetPalette.secondary)
                if let age = strings.formatTimestamp(record.at) {
                  Text(age)
                    .fleetFont(.caption2)
                    .foregroundStyle(FleetPalette.secondary)
                }
              }
              ForEach(Array(record.lines.enumerated()), id: \.offset) { _, line in
                let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                  Text(ObjectiveLinkText.attributed(trimmed, pairedConsoleOrigin: pairedConsoleOrigin))
                    .fleetFont(.caption1)
                    .foregroundStyle(FleetPalette.text)
                    .fixedSize(horizontal: false, vertical: true)
                }
              }
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          }
        }
        .accessibilityIdentifier("objectiveMissionRecordsExpanded_\(mission.id)")
      } else if let latestLine = mission.latestRecordLine {
        Text(ObjectiveLinkText.attributed(latestLine, pairedConsoleOrigin: pairedConsoleOrigin))
          .fleetFont(.caption1)
          .foregroundStyle(Color.primary.opacity(0.82))
          .lineLimit(2)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  private func toggleRecords(_ missionId: String) {
    if expandedRecordMissionIds.contains(missionId) {
      expandedRecordMissionIds.remove(missionId)
    } else {
      expandedRecordMissionIds.insert(missionId)
    }
  }
}

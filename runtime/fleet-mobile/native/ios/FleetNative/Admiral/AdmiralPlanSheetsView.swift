import SwiftUI

// MARK: - 1. Ship Detail Sheet (One Decision: Inspect & Edit One Ship)

struct AdmiralPlanShipDetailSheet: View {
  let shipId: String
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let avatarBook: [String: MongleLook]
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var localError: String?

  private var strings: AdmiralStrings { AdmiralStrings() }

  private struct ReassignCandidate: Identifiable {
    let id: String
    let isTaskForce: Bool
    let name: String
  }

  private func reassignCandidates(excluding ship: AdmiralPlanShip) -> [ReassignCandidate] {
    var list: [ReassignCandidate] = []
    for c in store.state?.commodores ?? [] {
      if ship.commodoreId == c.commodoreId && !ship.isTaskForce { continue }
      list.append(ReassignCandidate(id: c.commodoreId, isTaskForce: false, name: c.displayName))
    }
    for tf in store.state?.taskforces ?? [] {
      if ship.taskforceId == tf.taskforceId { continue }
      list.append(ReassignCandidate(id: tf.taskforceId, isTaskForce: true, name: tf.name))
    }
    return list
  }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)
    let taskforces = store.state?.taskforces ?? []

    Group {
      if let plan = store.planning,
         let ship = plan.ships.first(where: { $0.id == shipId }) {
        let crewName = AdmiralProjections.resolveCrewName(
          commodoreId: ship.commodoreId,
          taskforceId: ship.taskforceId,
          state: store.state
        )
        let candidates = reassignCandidates(excluding: ship)
        let canEarlier = AdmiralProjections.canMoveShipEarlier(ship)
        let canLater = AdmiralProjections.canMoveShipLater(ship, in: plan)
        let canDrop = AdmiralProjections.canDropShip(in: plan)

        VStack(spacing: 0) {
          // Header
          HStack(alignment: .top, spacing: 12) {
            AdmiralTargetAvatarView(
              commodoreId: ship.commodoreId,
              taskforceId: ship.taskforceId,
              taskforces: taskforces,
              avatarBook: avatarBook,
              size: 46
            )
            VStack(alignment: .leading, spacing: 3) {
              Text(ship.goal)
                .fleetFont(.headline, weight: .bold)
                .foregroundStyle(FleetPalette.text)
                .fixedSize(horizontal: false, vertical: true)
              Text(strings.planShipCardSub(name: crewName, wave: ship.wave))
                .fleetFont(.caption1, weight: .medium)
                .foregroundStyle(FleetPalette.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Button(action: onDismiss) {
              Image(systemName: "xmark")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(FleetPalette.secondary)
                .frame(width: 30, height: 30)
                .background(FleetPalette.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.close)
            .accessibilityIdentifier("admiralPlanShipDetailCloseButton")
          }
          .padding(.horizontal, 16)
          .padding(.top, 16)
          .padding(.bottom, 12)

          Divider().overlay(MobileHomePalette.hairline)

          // Scrollable content (safe on compact landscape & long copy)
          ScrollView {
            VStack(alignment: .leading, spacing: 16) {
              if let localError, !localError.isEmpty {
                planInlineErrorBanner(localError)
              }

              // Why
              if !ship.why.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                  Text(strings.planCardWhy(name: crewName))
                    .fleetFont(.caption1, weight: .bold)
                    .foregroundStyle(accent)
                  let lines = ship.why
                    .components(separatedBy: .newlines)
                    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                    .filter { !$0.isEmpty }
                  ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Text(line)
                      .fleetFont(.subheadline)
                      .foregroundStyle(FleetPalette.text)
                      .fixedSize(horizontal: false, vertical: true)
                  }
                }
              }

              // Assigned items
              if !ship.items.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                  Text(strings.planCardItems)
                    .fleetFont(.caption1, weight: .bold)
                    .foregroundStyle(FleetPalette.secondary)
                  VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(ship.items.enumerated()), id: \.offset) { _, item in
                      HStack(alignment: .top, spacing: 8) {
                        Circle()
                          .fill(accent)
                          .frame(width: 5, height: 5)
                          .padding(.top, 7)
                        Text(item)
                          .fleetFont(.subheadline)
                          .foregroundStyle(FleetPalette.text)
                          .fixedSize(horizontal: false, vertical: true)
                          .frame(maxWidth: .infinity, alignment: .leading)
                      }
                    }
                  }
                }
              }

              // Person's words
              if let personWords = ship.personWords?.trimmingCharacters(in: .whitespacesAndNewlines),
                 !personWords.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                  Text(strings.delegationFieldTitle(.personWords))
                    .fleetFont(.caption1, weight: .bold)
                    .foregroundStyle(FleetPalette.secondary)
                  Text(verbatim: personWords)
                    .fleetFont(.subheadline)
                    .foregroundStyle(FleetPalette.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                }
              }

              // Constraints
              if let constraints = ship.constraints?.trimmingCharacters(in: .whitespacesAndNewlines),
                 !constraints.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                  Text(strings.delegationFieldTitle(.constraints))
                    .fleetFont(.caption1, weight: .bold)
                    .foregroundStyle(FleetPalette.secondary)
                  Text(verbatim: constraints)
                    .fleetFont(.subheadline)
                    .foregroundStyle(FleetPalette.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                }
              }

              // Fallback plan
              if let fallback = ship.fallback?.trimmingCharacters(in: .whitespacesAndNewlines),
                 !fallback.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                  Text(strings.planCardFallback)
                    .fleetFont(.caption1, weight: .bold)
                    .foregroundStyle(FleetPalette.warn)
                  Text(fallback)
                    .fleetFont(.subheadline)
                    .foregroundStyle(FleetPalette.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(FleetPalette.warn.opacity(0.1), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
              }

              // Reassign Mongle chips
              if !candidates.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                  Text(strings.planCardSwap)
                    .fleetFont(.caption1, weight: .bold)
                    .foregroundStyle(FleetPalette.secondary)
                  LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: 120), spacing: 8, alignment: .leading)],
                    alignment: .leading,
                    spacing: 8
                  ) {
                    ForEach(candidates) { candidate in
                      Button {
                        performEdit(
                          plan: plan,
                          edit: .assign(
                            shipId: ship.id,
                            commodoreId: candidate.isTaskForce ? nil : candidate.id,
                            taskforceId: candidate.isTaskForce ? candidate.id : nil
                          )
                        )
                      } label: {
                        HStack(spacing: 8) {
                          AdmiralTargetAvatarView(
                            commodoreId: candidate.isTaskForce ? nil : candidate.id,
                            taskforceId: candidate.isTaskForce ? candidate.id : nil,
                            taskforces: taskforces,
                            avatarBook: avatarBook,
                            size: 26
                          )
                          Text(candidate.name)
                            .fleetFont(.caption1, weight: .semibold)
                            .foregroundStyle(FleetPalette.text)
                            .lineLimit(1)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                          RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
                        )
                      }
                      .buttonStyle(.plain)
                      .disabled(store.savingPlanEdit)
                      .accessibilityIdentifier("admiralPlanAssignChip_\(candidate.id)")
                    }
                  }
                }
              }
            }
            .padding(16)
          }

          Divider().overlay(MobileHomePalette.hairline)

          // Fixed bottom 4 edit buttons (matching Console disable rules exactly)
          VStack(spacing: 8) {
            HStack(spacing: 8) {
              shipActionButton(
                title: strings.planCardEarlier,
                icon: "arrow.up.to.line",
                enabled: canEarlier && !store.savingPlanEdit,
                destructive: false,
                identifier: "admiralPlanShipEarlierButton"
              ) {
                performEdit(plan: plan, edit: .wave(shipId: ship.id, wave: ship.wave - 1))
              }
              shipActionButton(
                title: strings.planCardLater,
                icon: "arrow.down.to.line",
                enabled: canLater && !store.savingPlanEdit,
                destructive: false,
                identifier: "admiralPlanShipLaterButton"
              ) {
                performEdit(plan: plan, edit: .wave(shipId: ship.id, wave: ship.wave + 1))
              }
            }
            HStack(spacing: 8) {
              shipActionButton(
                title: strings.planCardHold,
                icon: "pause.circle",
                enabled: !store.savingPlanEdit,
                destructive: false,
                identifier: "admiralPlanShipHoldButton"
              ) {
                performEdit(plan: plan, edit: .hold(shipId: ship.id))
              }
              shipActionButton(
                title: strings.planCardDrop,
                icon: "minus.circle",
                enabled: canDrop && !store.savingPlanEdit,
                destructive: true,
                identifier: "admiralPlanShipDropButton"
              ) {
                performEdit(plan: plan, edit: .drop(shipId: ship.id))
              }
            }
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
          .background(FleetPalette.canvas)
        }
        .background(FleetPalette.canvas)
        .tint(accent)
        .accessibilityIdentifier("admiralPlanShipDetailSheet")
      } else {
        Color.clear.onAppear { onDismiss() }
      }
    }
    .onChange(of: store.planning?.id) { _, newId in
      if newId == nil { onDismiss() }
    }
  }

  private func shipActionButton(
    title: String,
    icon: String,
    enabled: Bool,
    destructive: Bool,
    identifier: String,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 6) {
        Image(systemName: icon)
          .font(.system(size: 12, weight: .semibold))
        Text(title)
          .fleetFont(.caption1, weight: .semibold)
          .lineLimit(1)
          .minimumScaleFactor(0.85)
      }
      .foregroundStyle(
        !enabled
          ? FleetPalette.tertiary
          : (destructive ? FleetPalette.coral : FleetPalette.text)
      )
      .frame(maxWidth: .infinity)
      .padding(.vertical, 10)
      .padding(.horizontal, 10)
      .background(
        !enabled
          ? FleetPalette.raised.opacity(0.5)
          : (destructive ? FleetPalette.coral.opacity(0.12) : FleetPalette.panel),
        in: RoundedRectangle(cornerRadius: 12, style: .continuous)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .strokeBorder(
            !enabled
              ? MobileHomePalette.hairline.opacity(0.5)
              : (destructive ? FleetPalette.coral.opacity(0.32) : MobileHomePalette.hairline),
            lineWidth: 1
          )
      )
    }
    .buttonStyle(.plain)
    .disabled(!enabled)
    .accessibilityIdentifier(identifier)
  }

  private func performEdit(plan: AdmiralPlan, edit: AdmiralPlanEdit) {
    localError = nil
    MobileHomeHaptics.selection()
    Task {
      if let err = await store.editPlan(planId: plan.id, rev: plan.rev, edit: edit) {
        if err.code == "unknown_plan" {
          onDismiss()
        } else {
          localError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .plan)
        }
      } else {
        onDismiss()
      }
    }
  }
}

// MARK: - 2. Proposal Preview Sheet (2-Step Safe Preview -> Apply)

struct AdmiralPlanProposalPreviewSheet: View {
  let proposalId: String
  let option: AdmiralPlanOption
  let isRecommended: Bool
  let seenRev: Int
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let avatarBook: [String: MongleLook]
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var localError: String?

  private var strings: AdmiralStrings { AdmiralStrings() }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)
    let taskforces = store.state?.taskforces ?? []

    Group {
      if let plan = store.planning {
        let diffs: [AdmiralPlanShipDiffItem] = {
          guard let proposed = option.ships else { return [] }
          return AdmiralProjections.computeProposalDiff(current: plan.ships, proposed: proposed)
        }()

        VStack(spacing: 0) {
          // Header
          HStack(spacing: 10) {
            Text(strings.planPreviewTitle)
              .fleetFont(.headline, weight: .bold)
              .foregroundStyle(FleetPalette.text)
            Spacer(minLength: 0)
            Button(action: onDismiss) {
              Image(systemName: "xmark")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(FleetPalette.secondary)
                .frame(width: 30, height: 30)
                .background(FleetPalette.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.close)
          }
          .padding(.horizontal, 16)
          .padding(.top, 16)
          .padding(.bottom, 12)

          Divider().overlay(MobileHomePalette.hairline)

          // Scrollable preview body
          ScrollView {
            VStack(alignment: .leading, spacing: 14) {
              if let localError, !localError.isEmpty {
                planInlineErrorBanner(localError)
              }

              VStack(alignment: .leading, spacing: 6) {
                if isRecommended {
                  Text(strings.planRecommendedPrefix.trimmingCharacters(in: .whitespaces))
                    .fleetFont(.caption2, weight: .bold)
                    .foregroundStyle(accent)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(accent.opacity(0.16), in: Capsule())
                }
                Text(option.label)
                  .fleetFont(.headline, weight: .bold)
                  .foregroundStyle(FleetPalette.text)
                  .fixedSize(horizontal: false, vertical: true)
                if let detail = option.detail?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !detail.isEmpty {
                  Text(detail)
                    .fleetFont(.subheadline)
                    .foregroundStyle(FleetPalette.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                }
              }
              .padding(14)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                  .strokeBorder(isRecommended ? accent.opacity(0.45) : MobileHomePalette.hairline, lineWidth: 1)
              )

              if !diffs.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                  Text(strings.planPreviewChangesHeading)
                    .fleetFont(.caption1, weight: .bold)
                    .foregroundStyle(FleetPalette.secondary)

                  ForEach(diffs) { item in
                    let crewName = AdmiralProjections.resolveCrewName(
                      commodoreId: item.ship.commodoreId,
                      taskforceId: item.ship.taskforceId,
                      state: store.state
                    )
                    let badge = diffBadgeInfo(kind: item.kind, crewName: crewName, accent: accent)

                    HStack(alignment: .top, spacing: 10) {
                      AdmiralTargetAvatarView(
                        commodoreId: item.ship.commodoreId,
                        taskforceId: item.ship.taskforceId,
                        taskforces: taskforces,
                        avatarBook: avatarBook,
                        size: 32
                      )
                      VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .center, spacing: 6) {
                          Text(badge.text)
                            .fleetFont(.caption2, weight: .bold)
                            .foregroundStyle(badge.color)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(badge.color.opacity(0.15), in: Capsule())
                          Spacer(minLength: 0)
                        }
                        Text(item.ship.goal)
                          .fleetFont(.subheadline, weight: .semibold)
                          .foregroundStyle(item.kind == .dropped ? FleetPalette.secondary : FleetPalette.text)
                          .strikethrough(item.kind == .dropped)
                          .fixedSize(horizontal: false, vertical: true)
                        Text(strings.planShipCardSub(name: crewName, wave: item.ship.wave))
                          .fleetFont(.caption2)
                          .foregroundStyle(FleetPalette.secondary)
                      }
                    }
                    .padding(12)
                    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                      RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(
                          item.kind == .unchanged ? MobileHomePalette.hairline : badge.color.opacity(0.35),
                          lineWidth: 1
                        )
                    )
                    .opacity(item.kind == .dropped ? 0.72 : 1)
                  }
                }
              }
            }
            .padding(16)
          }

          Divider().overlay(MobileHomePalette.hairline)

          // Pinned footer
          HStack(spacing: 10) {
            Button(action: onDismiss) {
              Text(strings.cancel)
                .fleetFont(.subheadline, weight: .semibold)
                .foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("admiralPlanPreviewCancelButton")

            Button {
              localError = nil
              MobileHomeHaptics.selection()
              Task {
                if let err = await store.editPlan(
                  planId: plan.id,
                  rev: seenRev,
                  edit: .option(proposalId: proposalId, optionId: option.id)
                ) {
                  if err.code == "unknown_plan" {
                    onDismiss()
                  } else {
                    localError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .plan)
                  }
                } else {
                  onDismiss()
                }
              }
            } label: {
              HStack(spacing: 6) {
                if store.savingPlanEdit {
                  ProgressView().tint(FleetPalette.inverse).controlSize(.small)
                }
                Text(strings.planApplyOption)
                  .fleetFont(.subheadline, weight: .bold)
              }
              .foregroundStyle(FleetPalette.inverse)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 12)
              .background(accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(store.savingPlanEdit)
            .accessibilityIdentifier("admiralPlanPreviewApplyButton")
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
          .background(FleetPalette.canvas)
        }
        .background(FleetPalette.canvas)
        .tint(accent)
        .accessibilityIdentifier("admiralPlanProposalPreviewSheet")
      } else {
        Color.clear.onAppear { onDismiss() }
      }
    }
    .onChange(of: store.planning?.id) { _, newId in
      if newId == nil { onDismiss() }
    }
  }

  private func diffBadgeInfo(
    kind: AdmiralPlanShipDiffKind,
    crewName: String,
    accent: Color
  ) -> (text: String, color: Color) {
    switch kind {
    case .dropped:
      return (strings.planGhostDropped, FleetPalette.coral)
    case .moved(_, let toWave):
      return (strings.planGhostMoved(name: crewName, wave: toWave), accent)
    case .changed:
      return (strings.planGhostChanged, FleetPalette.warn)
    case .joined:
      return (strings.planGhostJoined(name: crewName), FleetPalette.positive)
    case .unchanged:
      return (strings.planPreviewUnchangedBadge, FleetPalette.secondary)
    }
  }
}

// MARK: - 3. Planning Journal Sheet (Aside Recall, Reversed Moves + Undo, Weak Close Plan)

struct AdmiralPlanJournalSheet: View {
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let avatarBook: [String: MongleLook]
  let onRequestCloseConfirm: () -> Void
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var localError: String?

  private var strings: AdmiralStrings { AdmiralStrings() }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)
    let taskforces = store.state?.taskforces ?? []

    Group {
      if let plan = store.planning {
        VStack(spacing: 0) {
          // Header
          HStack(spacing: 10) {
            Text(strings.planJournalTitle)
              .fleetFont(.headline, weight: .bold)
              .foregroundStyle(FleetPalette.text)
            Spacer(minLength: 0)
            Button(action: onDismiss) {
              Image(systemName: "xmark")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(FleetPalette.secondary)
                .frame(width: 30, height: 30)
                .background(FleetPalette.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.close)
          }
          .padding(.horizontal, 16)
          .padding(.top, 16)
          .padding(.bottom, 12)

          Divider().overlay(MobileHomePalette.hairline)

          ScrollView {
            VStack(alignment: .leading, spacing: 18) {
              if let localError, !localError.isEmpty {
                planInlineErrorBanner(localError)
              }

              // Held or dropped ships (`aside`)
              if !plan.aside.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                  Text(strings.planJournalAsideHeading)
                    .fleetFont(.caption1, weight: .bold)
                    .foregroundStyle(FleetPalette.secondary)

                  ForEach(plan.aside) { ship in
                    let crewName = AdmiralProjections.resolveCrewName(
                      commodoreId: ship.commodoreId,
                      taskforceId: ship.taskforceId,
                      state: store.state
                    )
                    HStack(alignment: .center, spacing: 10) {
                      AdmiralTargetAvatarView(
                        commodoreId: ship.commodoreId,
                        taskforceId: ship.taskforceId,
                        taskforces: taskforces,
                        avatarBook: avatarBook,
                        size: 32
                      )
                      VStack(alignment: .leading, spacing: 2) {
                        Text(ship.goal)
                          .fleetFont(.subheadline, weight: .semibold)
                          .foregroundStyle(FleetPalette.text)
                          .fixedSize(horizontal: false, vertical: true)
                        Text(crewName)
                          .fleetFont(.caption2)
                          .foregroundStyle(FleetPalette.secondary)
                      }
                      .frame(maxWidth: .infinity, alignment: .leading)

                      Button {
                        localError = nil
                        Task {
                          if let err = await store.editPlan(
                            planId: plan.id,
                            rev: plan.rev,
                            edit: .recall(shipId: ship.id)
                          ) {
                            if err.code == "unknown_plan" {
                              onDismiss()
                            } else {
                              localError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .plan)
                            }
                          }
                        }
                      } label: {
                        Text(strings.planJournalRecall)
                          .fleetFont(.caption1, weight: .semibold)
                          .foregroundStyle(accent)
                          .padding(.horizontal, 10)
                          .padding(.vertical, 6)
                          .background(accent.opacity(0.14), in: Capsule())
                      }
                      .buttonStyle(.plain)
                      .disabled(store.savingPlanEdit)
                      .accessibilityIdentifier("admiralPlanRecallButton_\(ship.id)")
                    }
                    .padding(12)
                    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                      RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
                    )
                  }
                }
              }

              // Reversed moves list
              VStack(alignment: .leading, spacing: 8) {
                Text(strings.planJournalMovesHeading)
                  .fleetFont(.caption1, weight: .bold)
                  .foregroundStyle(FleetPalette.secondary)

                if plan.moves.isEmpty {
                  Text(strings.planJournalEmpty)
                    .fleetFont(.subheadline)
                    .foregroundStyle(FleetPalette.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                } else {
                  ForEach(Array(plan.moves.reversed())) { move in
                    let trimmed = move.text.trimmingCharacters(in: .whitespacesAndNewlines)
                    let displayText = trimmed.isEmpty ? strings.planMoveFallbackText : trimmed
                    let actorLabel = move.by == .person
                      ? strings.planJournalByPerson
                      : strings.planJournalByAdmiral

                    VStack(alignment: .leading, spacing: 8) {
                      Text(displayText)
                        .fleetFont(.subheadline, weight: .semibold)
                        .foregroundStyle(FleetPalette.text)
                        .fixedSize(horizontal: false, vertical: true)

                      HStack(spacing: 8) {
                        Text(actorLabel)
                          .fleetFont(.caption2, weight: .semibold)
                          .foregroundStyle(move.by == .person ? accent : FleetPalette.secondary)
                        if move.at > 0 {
                          Text("· \(strings.relativeTime(ms: move.at))")
                            .fleetFont(.caption2)
                            .foregroundStyle(FleetPalette.tertiary)
                        }
                        Spacer(minLength: 4)
                        Button {
                          localError = nil
                          Task {
                            if let err = await store.undoPlan(planId: plan.id, moveId: move.id) {
                              if err.code == "unknown_plan" {
                                onDismiss()
                              } else {
                                localError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .plan)
                              }
                            }
                          }
                        } label: {
                          Text(strings.planJournalUndo)
                            .fleetFont(.caption2, weight: .semibold)
                            .foregroundStyle(FleetPalette.secondary)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 5)
                            .background(FleetPalette.raised, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .disabled(store.savingPlanEdit)
                        .accessibilityIdentifier("admiralPlanUndoButton_\(move.id)")
                      }
                    }
                    .padding(12)
                    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                      RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
                    )
                  }
                }
              }
            }
            .padding(16)
          }

          Divider().overlay(MobileHomePalette.hairline)

          // Weak destructive bottom action: Close plan
          HStack {
            Button {
              if plan.ships.isEmpty {
                localError = nil
                Task {
                  if let err = await store.closePlan(planId: plan.id) {
                    localError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .plan)
                  } else {
                    onDismiss()
                  }
                }
              } else {
                onRequestCloseConfirm()
              }
            } label: {
              HStack(spacing: 6) {
                if store.closingPlan {
                  ProgressView().controlSize(.small)
                }
                Text(strings.planCloseAction)
                  .fleetFont(.subheadline, weight: .medium)
              }
              .foregroundStyle(FleetPalette.coral)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 11)
              .background(FleetPalette.coral.opacity(0.09), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(store.closingPlan)
            .accessibilityIdentifier("admiralPlanJournalClosePlanButton")
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
          .background(FleetPalette.canvas)
        }
        .background(FleetPalette.canvas)
        .tint(accent)
        .accessibilityIdentifier("admiralPlanJournalSheet")
      } else {
        Color.clear.onAppear { onDismiss() }
      }
    }
    .onChange(of: store.planning?.id) { _, newId in
      if newId == nil { onDismiss() }
    }
  }
}

// MARK: - 4A. Launch Confirmation Sheet (seenRev Guard + Live SSE Rev Change + 500ms Lock)

struct AdmiralPlanLaunchConfirmSheet: View {
  let initialRev: Int
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let avatarBook: [String: MongleLook]
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var revisionGuard: AdmiralLaunchRevisionGuard
  @State private var isLockActive: Bool = false
  @State private var lockTask: Task<Void, Never>?

  private var strings: AdmiralStrings { AdmiralStrings() }

  init(
    initialRev: Int,
    store: AdmiralStore,
    style: AdmiralStyle,
    avatarBook: [String: MongleLook],
    onDismiss: @escaping () -> Void
  ) {
    self.initialRev = initialRev
    self.store = store
    self.style = style
    self.avatarBook = avatarBook
    self.onDismiss = onDismiss
    _revisionGuard = State(initialValue: AdmiralLaunchRevisionGuard(seenRev: initialRev))
  }

  private static func nowMs() -> Int64 {
    Int64(Date().timeIntervalSince1970 * 1000)
  }

  private func armDoubleTapLock() {
    lockTask?.cancel()
    isLockActive = true
    lockTask = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(500))
      guard !Task.isCancelled else { return }
      isLockActive = false
    }
  }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)
    let taskforces = store.state?.taskforces ?? []

    Group {
      if let plan = store.planning {
        let waveGroups = AdmiralProjections.groupUpcomingWaves(plan.ships)
        let titleDisplay = resolvedOperationName(plan: plan, fallback: strings.planDefaultTitle)
        let canLaunch = !store.launchingPlan
          && !isLockActive
          && revisionGuard.canConfirmLaunch(plan: plan, nowMs: Self.nowMs())

        VStack(spacing: 0) {
          // Header
          HStack(spacing: 10) {
            Text(strings.planLaunchConfirmTitle)
              .fleetFont(.headline, weight: .bold)
              .foregroundStyle(FleetPalette.text)
            Spacer(minLength: 0)
            Button(action: onDismiss) {
              Image(systemName: "xmark")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(FleetPalette.secondary)
                .frame(width: 30, height: 30)
                .background(FleetPalette.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.close)
          }
          .padding(.horizontal, 16)
          .padding(.top, 16)
          .padding(.bottom, 12)

          Divider().overlay(MobileHomePalette.hairline)

          // Scrollable fleet confirmation body (always scrollable on compact landscape)
          ScrollView {
            VStack(alignment: .leading, spacing: 14) {
              if let warningCode = revisionGuard.warningCode {
                planInlineErrorBanner(strings.errorMessage(code: warningCode, context: .plan))
                  .accessibilityIdentifier("admiralPlanLaunchRevChangedWarning")
              }

              // Operation name + aim summary
              VStack(alignment: .leading, spacing: 5) {
                Text(titleDisplay)
                  .fleetFont(.headline, weight: .bold)
                  .foregroundStyle(FleetPalette.text)
                  .fixedSize(horizontal: false, vertical: true)
                let aimTrimmed = plan.aim.trimmingCharacters(in: .whitespacesAndNewlines)
                if !aimTrimmed.isEmpty && aimTrimmed != titleDisplay {
                  Text(aimTrimmed)
                    .fleetFont(.subheadline)
                    .foregroundStyle(FleetPalette.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                }
                Text(strings.planLaunchConfirmDetail)
                  .fleetFont(.caption1, weight: .medium)
                  .foregroundStyle(FleetPalette.warn)
                  .fixedSize(horizontal: false, vertical: true)
                  .padding(.top, 2)
              }
              .padding(14)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                  .strokeBorder(accent.opacity(0.35), lineWidth: 1)
              )

              // Full departing ships list
              if plan.ships.isEmpty {
                planInlineErrorBanner(strings.errorMessage(code: "plan_empty", context: .plan))
              } else {
                VStack(alignment: .leading, spacing: 10) {
                  Text("\(strings.planLaunchDepartingHeading) · \(plan.ships.count)")
                    .fleetFont(.caption1, weight: .bold)
                    .foregroundStyle(FleetPalette.secondary)

                  ForEach(waveGroups, id: \.wave) { group in
                    VStack(alignment: .leading, spacing: 6) {
                      Text(strings.planWaveSectionHeader(wave: group.wave, totalWaves: waveGroups.count))
                        .fleetFont(.caption2, weight: .bold)
                        .foregroundStyle(accent)
                      ForEach(group.ships) { ship in
                        planConfirmShipRow(
                          ship: ship,
                          state: store.state,
                          taskforces: taskforces,
                          avatarBook: avatarBook,
                          strings: strings
                        )
                      }
                    }
                  }
                }
              }
            }
            .padding(16)
          }

          Divider().overlay(MobileHomePalette.hairline)

          // Pinned footer: primary Launch + secondary Cancel
          HStack(spacing: 10) {
            Button(action: onDismiss) {
              Text(strings.cancel)
                .fleetFont(.subheadline, weight: .semibold)
                .foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("admiralPlanLaunchCancelButton")

            Button {
              guard canLaunch else { return }
              let revToSend = revisionGuard.seenRev
              MobileHomeHaptics.selection()
              Task {
                let result = await store.launchPlan(planId: plan.id, rev: revToSend)
                switch result {
                case .success:
                  onDismiss()
                case .failure(let err):
                  if err.code == "unknown_plan" || store.planning == nil {
                    onDismiss()
                  } else {
                    // NEVER auto-relaunch! Update seenRev to latest fleet + 500ms double-tap lock.
                    revisionGuard.recordLaunchFailure(
                      errorCode: err.code,
                      latestPlan: store.planning,
                      nowMs: Self.nowMs()
                    )
                    armDoubleTapLock()
                  }
                }
              }
            } label: {
              HStack(spacing: 6) {
                if store.launchingPlan {
                  ProgressView().tint(FleetPalette.inverse).controlSize(.small)
                }
                Text(strings.planLaunchButton)
                  .fleetFont(.subheadline, weight: .bold)
              }
              .foregroundStyle(canLaunch ? FleetPalette.inverse : FleetPalette.tertiary)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 12)
              .background(
                canLaunch ? accent : FleetPalette.raised,
                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
              )
            }
            .buttonStyle(.plain)
            .disabled(!canLaunch)
            .accessibilityIdentifier("admiralPlanLaunchConfirmButton")
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
          .background(FleetPalette.canvas)
        }
        .background(FleetPalette.canvas)
        .tint(accent)
        .accessibilityIdentifier("admiralPlanLaunchConfirmSheet")
      } else {
        Color.clear.onAppear { onDismiss() }
      }
    }
    .onChange(of: store.planning) { _, latest in
      let prevRev = revisionGuard.seenRev
      let stillOpen = revisionGuard.observePlan(latest, nowMs: Self.nowMs())
      if !stillOpen {
        onDismiss()
      } else if let latest, latest.rev != prevRev {
        armDoubleTapLock()
      }
    }
    .onDisappear {
      lockTask?.cancel()
    }
  }
}

// MARK: - 4B. Close Plan Confirmation Sheet (Shared by Journal & Chat Resume Banner)

struct AdmiralPlanCloseConfirmSheet: View {
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let avatarBook: [String: MongleLook]
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var localError: String?

  private var strings: AdmiralStrings { AdmiralStrings() }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)
    let taskforces = store.state?.taskforces ?? []

    Group {
      if let plan = store.planning {
        let waveGroups = AdmiralProjections.groupUpcomingWaves(plan.ships)
        let titleDisplay = resolvedOperationName(plan: plan, fallback: strings.planDefaultTitle)

        VStack(spacing: 0) {
          HStack(spacing: 10) {
            Text(strings.planCloseConfirmTitle)
              .fleetFont(.headline, weight: .bold)
              .foregroundStyle(FleetPalette.text)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button(action: onDismiss) {
              Image(systemName: "xmark")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(FleetPalette.secondary)
                .frame(width: 30, height: 30)
                .background(FleetPalette.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.close)
          }
          .padding(.horizontal, 16)
          .padding(.top, 16)
          .padding(.bottom, 12)

          Divider().overlay(MobileHomePalette.hairline)

          ScrollView {
            VStack(alignment: .leading, spacing: 14) {
              if let localError, !localError.isEmpty {
                planInlineErrorBanner(localError)
              }

              VStack(alignment: .leading, spacing: 4) {
                Text(titleDisplay)
                  .fleetFont(.headline, weight: .bold)
                  .foregroundStyle(FleetPalette.text)
                  .fixedSize(horizontal: false, vertical: true)
                let aimTrimmed = plan.aim.trimmingCharacters(in: .whitespacesAndNewlines)
                if !aimTrimmed.isEmpty && aimTrimmed != titleDisplay {
                  Text(aimTrimmed)
                    .fleetFont(.subheadline)
                    .foregroundStyle(FleetPalette.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                }
              }
              .padding(14)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                  .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
              )

              if !plan.ships.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                  Text("\(strings.planLaunchDepartingHeading) · \(plan.ships.count)")
                    .fleetFont(.caption1, weight: .bold)
                    .foregroundStyle(FleetPalette.secondary)

                  ForEach(waveGroups, id: \.wave) { group in
                    VStack(alignment: .leading, spacing: 6) {
                      Text(strings.planWaveSectionHeader(wave: group.wave, totalWaves: waveGroups.count))
                        .fleetFont(.caption2, weight: .bold)
                        .foregroundStyle(FleetPalette.secondary)
                      ForEach(group.ships) { ship in
                        planConfirmShipRow(
                          ship: ship,
                          state: store.state,
                          taskforces: taskforces,
                          avatarBook: avatarBook,
                          strings: strings
                        )
                      }
                    }
                  }
                }
              }
            }
            .padding(16)
          }

          Divider().overlay(MobileHomePalette.hairline)

          HStack(spacing: 10) {
            Button(action: onDismiss) {
              Text(strings.planCloseKeepAction)
                .fleetFont(.subheadline, weight: .semibold)
                .foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("admiralPlanCloseCancelButton")

            Button {
              localError = nil
              Task {
                if let err = await store.closePlan(planId: plan.id) {
                  localError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .plan)
                } else {
                  onDismiss()
                }
              }
            } label: {
              HStack(spacing: 6) {
                if store.closingPlan {
                  ProgressView().tint(FleetPalette.inverse).controlSize(.small)
                }
                Text(strings.planCloseConfirmAction)
                  .fleetFont(.subheadline, weight: .bold)
              }
              .foregroundStyle(FleetPalette.inverse)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 12)
              .background(FleetPalette.coral, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(store.closingPlan)
            .accessibilityIdentifier("admiralPlanCloseConfirmButton")
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
          .background(FleetPalette.canvas)
        }
        .background(FleetPalette.canvas)
        .tint(accent)
        .accessibilityIdentifier("admiralPlanCloseConfirmSheet")
      } else {
        Color.clear.onAppear { onDismiss() }
      }
    }
    .onChange(of: store.planning?.id) { _, newId in
      if newId == nil { onDismiss() }
    }
  }
}

// MARK: - Shared Helpers

private func resolvedOperationName(plan: AdmiralPlan, fallback: String) -> String {
  let name = plan.name.trimmingCharacters(in: .whitespacesAndNewlines)
  if !name.isEmpty { return "〈\(name)〉" }
  let aim = plan.aim.trimmingCharacters(in: .whitespacesAndNewlines)
  if !aim.isEmpty { return aim }
  return fallback
}

private func planInlineErrorBanner(_ text: String) -> some View {
  HStack(alignment: .top, spacing: 8) {
    Image(systemName: "exclamationmark.triangle.fill")
      .font(.system(size: 13, weight: .semibold))
      .foregroundStyle(FleetPalette.coral)
      .padding(.top, 1)
    Text(text)
      .fleetFont(.caption1, weight: .medium)
      .foregroundStyle(FleetPalette.coral)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
  .padding(12)
  .background(FleetPalette.coral.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
  .overlay(
    RoundedRectangle(cornerRadius: 12, style: .continuous)
      .strokeBorder(FleetPalette.coral.opacity(0.32), lineWidth: 1)
  )
}

private func planConfirmShipRow(
  ship: AdmiralPlanShip,
  state: AdmiralStateView?,
  taskforces: [AdmiralTaskforceInfo],
  avatarBook: [String: MongleLook],
  strings: AdmiralStrings
) -> some View {
  let crewName = AdmiralProjections.resolveCrewName(
    commodoreId: ship.commodoreId,
    taskforceId: ship.taskforceId,
    state: state
  )
  return HStack(alignment: .top, spacing: 10) {
    AdmiralTargetAvatarView(
      commodoreId: ship.commodoreId,
      taskforceId: ship.taskforceId,
      taskforces: taskforces,
      avatarBook: avatarBook,
      size: 32
    )
    VStack(alignment: .leading, spacing: 3) {
      Text(ship.goal)
        .fleetFont(.subheadline, weight: .semibold)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)
      Text(strings.planShipSub(name: crewName, itemCount: ship.items.count))
        .fleetFont(.caption2)
        .foregroundStyle(FleetPalette.secondary)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
  .padding(11)
  .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
  .overlay(
    RoundedRectangle(cornerRadius: 12, style: .continuous)
      .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
  )
}

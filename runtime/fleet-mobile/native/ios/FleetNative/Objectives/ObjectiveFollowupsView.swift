import Foundation
import SwiftUI

// MARK: - Safe Linkified Text (B-20 / B-22)

enum ObjectiveLinkText {
  /// Builds an `AttributedString` whose http/https URLs are validated through
  /// `ObjectiveFilesContract.safeExternalResultURL` (rejecting unsafe schemes, credentials, and paired console origin).
  static func attributed(
    _ text: String,
    pairedConsoleOrigin: String?
  ) -> AttributedString {
    var result = AttributedString(text)
    guard !text.isEmpty,
          let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else {
      return result
    }
    let nsRange = NSRange(text.startIndex..<text.endIndex, in: text)
    let matches = detector.matches(in: text, options: [], range: nsRange)
    for match in matches {
      guard let swiftRange = Range(match.range, in: text) else { continue }
      let raw = String(text[swiftRange])
      guard let safeURL = ObjectiveFilesContract.safeExternalResultURL(
        raw,
        pairedConsoleOrigin: pairedConsoleOrigin
      ) else { continue }
      if let attrRange = Range(swiftRange, in: result) {
        result[attrRange].link = safeURL
        result[attrRange].underlineStyle = .single
        result[attrRange].foregroundColor = FleetPalette.aurora
      }
    }
    return result
  }
}

// MARK: - Child Objective Follow-up Origin Banner (B-22)

struct ObjectiveFollowupOriginBanner: View {
  let origin: ObjectiveFollowupOrigin
  let resolvedLiveTitle: String?
  var resolvedLiveMode: String? = nil
  let pairedConsoleOrigin: String?
  let strings: ObjectiveStrings
  let onOpenOrigin: (() -> Void)?

  var body: some View {
    let displayTitle = resolvedLiveTitle ?? origin.trimmedTitle
    VStack(alignment: .leading, spacing: 4) {
      if let displayTitle, let onOpenOrigin {
        Button(action: onOpenOrigin) {
          HStack(spacing: 5) {
            Image(systemName: "arrow.turn.up.left")
              .font(.system(size: 11, weight: .semibold))
            SwarmTitleView(
              displayTitle,
              mode: resolvedLiveMode,
              referenceId: origin.objectiveId,
              textStyle: .caption1,
              prefix: "\(strings.followupOriginLabel) · "
            )
              .lineLimit(2)
              .multilineTextAlignment(.leading)
            Image(systemName: "arrow.up.right")
              .font(.system(size: 10, weight: .semibold))
          }
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.aurora)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("objectiveOriginOpenButton")
      } else {
        HStack(spacing: 5) {
          Image(systemName: "arrow.turn.up.left")
            .font(.system(size: 11, weight: .semibold))
          Text("\(strings.followupOriginLabel) · \(strings.followupOriginDeleted)")
        }
        .fleetFont(.caption1, weight: .medium)
        .foregroundStyle(FleetPalette.secondary)
        .accessibilityIdentifier("objectiveOriginDeletedLabel")
      }

      if let impact = origin.trimmedUserImpact {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
          Text(strings.followupUserImpactLabel)
            .fleetFont(.caption2, weight: .semibold)
            .foregroundStyle(FleetPalette.secondary)
          Text(ObjectiveLinkText.attributed(impact, pairedConsoleOrigin: pairedConsoleOrigin))
            .fleetFont(.caption2)
            .foregroundStyle(FleetPalette.text)
        }
      }
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .accessibilityIdentifier("objectiveFollowupOriginBanner")
  }
}

// MARK: - Expandable Follow-up Candidate Row (B-22)

struct ObjectiveFollowupCandidateRow: View {
  let candidate: ObjectiveFollowupSummary
  let fallbackIndex: Int
  let selectable: Bool
  let isSelected: Bool
  let isExpanded: Bool
  let allowDiscard: Bool
  let isBusy: Bool
  var cardBackground: Color = FleetPalette.panel
  let pairedConsoleOrigin: String?
  let strings: ObjectiveStrings
  let onToggleSelect: () -> Void
  let onToggleExpand: () -> Void
  let onDiscard: (() -> Void)?

  var body: some View {
    let title = (candidate.title?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
      ?? (strings.isKorean ? "후속 후보 \(fallbackIndex + 1)" : "Follow-up \(fallbackIndex + 1)")
    let hasDetails = candidate.trimmedBrief != nil || !candidate.evidence.isEmpty

    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .top, spacing: 10) {
        if selectable {
          Button(action: onToggleSelect) {
            Image(systemName: isSelected ? "checkmark.square.fill" : "square")
              .font(.system(size: 19))
              .foregroundStyle(isSelected ? FleetPalette.text : FleetPalette.secondary)
              .frame(width: 24, height: 24)
          }
          .buttonStyle(.plain)
          .disabled(isBusy)
          .accessibilityLabel(title)
          .accessibilityAddTraits(isSelected ? .isSelected : [])
          .accessibilityIdentifier("objectiveFollowupSelect_\(candidate.id ?? "\(fallbackIndex)")")
        }

        VStack(alignment: .leading, spacing: 4) {
          Text(ObjectiveLinkText.attributed(title, pairedConsoleOrigin: pairedConsoleOrigin))
            .fleetFont(.subheadline, weight: .semibold)
            .foregroundStyle(FleetPalette.text)
            .fixedSize(horizontal: false, vertical: true)

          if let summary = candidate.trimmedSummary {
            Text(ObjectiveLinkText.attributed(summary, pairedConsoleOrigin: pairedConsoleOrigin))
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }

          if let impact = candidate.trimmedUserImpact {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
              Text(strings.followupUserImpactLabel)
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(FleetPalette.apex)
              Text(ObjectiveLinkText.attributed(impact, pairedConsoleOrigin: pairedConsoleOrigin))
                .fleetFont(.caption2)
                .foregroundStyle(FleetPalette.text)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .onTapGesture {
          if hasDetails { onToggleExpand() }
        }
      }

      HStack(spacing: 10) {
        if hasDetails {
          Button(action: onToggleExpand) {
            HStack(spacing: 4) {
              Text(strings.followupEvidenceCountLabel(candidate.evidence.count))
                .fleetFont(.caption1, weight: .medium)
              Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                .font(.system(size: 10, weight: .semibold))
            }
            .foregroundStyle(FleetPalette.aurora)
          }
          .buttonStyle(.plain)
          .accessibilityIdentifier("objectiveFollowupExpand_\(candidate.id ?? "\(fallbackIndex)")")
        }

        Spacer(minLength: 4)

        if allowDiscard, let onDiscard {
          Button(strings.triageDiscardFollowupAction, action: onDiscard)
            .fleetFont(.caption1, weight: .medium)
            .foregroundStyle(FleetPalette.secondary)
            .buttonStyle(.plain)
            .disabled(isBusy)
            .accessibilityIdentifier("objectiveFollowupDiscard_\(candidate.id ?? "\(fallbackIndex)")")
        }
      }

      if isExpanded && hasDetails {
        VStack(alignment: .leading, spacing: 8) {
          Divider()

          if let brief = candidate.trimmedBrief {
            VStack(alignment: .leading, spacing: 4) {
              Text(strings.followupBriefLabel)
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(FleetPalette.secondary)
              Text(ObjectiveLinkText.attributed(brief, pairedConsoleOrigin: pairedConsoleOrigin))
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.text)
                .fixedSize(horizontal: false, vertical: true)
            }
          }

          if !candidate.evidence.isEmpty {
            VStack(alignment: .leading, spacing: 5) {
              Text(strings.followupEvidenceCountLabel(candidate.evidence.count))
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(FleetPalette.secondary)

              ForEach(Array(candidate.evidence.enumerated()), id: \.offset) { _, entry in
                VStack(alignment: .leading, spacing: 2) {
                  HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(strings.followupEvidenceKindLabel(entry.kind))
                      .fleetFont(.caption2, weight: .semibold)
                      .foregroundStyle(FleetPalette.secondary)
                    Text(entry.displayCode)
                      .font(.system(.caption2, design: .monospaced))
                      .foregroundStyle(FleetPalette.text)
                      .fixedSize(horizontal: false, vertical: true)
                  }
                  if let note = entry.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty {
                    Text(ObjectiveLinkText.attributed(note, pairedConsoleOrigin: pairedConsoleOrigin))
                      .fleetFont(.caption2)
                      .foregroundStyle(FleetPalette.secondary)
                      .fixedSize(horizontal: false, vertical: true)
                  }
                }
              }
            }
          }

          Text(strings.followupNoEditHint)
            .fleetFont(.caption2)
            .foregroundStyle(FleetPalette.secondary)
        }
        .padding(.top, 2)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(cardBackground, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .accessibilityIdentifier("objectiveFollowupCard_\(candidate.id ?? "\(fallbackIndex)")")
  }
}

// MARK: - Complete Confirmation Sheet with Follow-up Multi-Selection (B-22)

struct ObjectiveCompleteConfirmationSheet: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let objective: ObjectiveItem
  let target: ObjectiveTargetKey
  @Binding var selectedFollowups: [String: Int]
  @Binding var adoptBatchKeys: [String: String]
  let strings: ObjectiveStrings
  let onCompleted: () -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var expandedCandidateId: String?
  @State private var isSubmitting = false
  @State private var errorMessage: String?

  private var openCandidates: [ObjectiveFollowupSummary] {
    objective.followups.filter { $0.state == "open" }
  }

  private var selectable: Bool {
    objective.isFollowupSelectableForComplete && !openCandidates.isEmpty
  }

  private var chosenSelections: [ObjectiveFollowupSelection] {
    openCandidates.compactMap { candidate in
      guard let cid = candidate.id, let rev = candidate.rev, selectedFollowups[cid] == rev else { return nil }
      return ObjectiveFollowupSelection(id: cid, rev: rev)
    }
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          Text(strings.completeConfirmMessage)
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.text)

          if selectable {
            Text(strings.completeSheetSubtitle)
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.secondary)

            ForEach(Array(openCandidates.enumerated()), id: \.offset) { index, candidate in
              let cid = candidate.id
              let rev = candidate.rev
              let isChecked = cid.flatMap { id in rev.map { selectedFollowups[id] == $0 } } ?? false
              let expandKey = cid ?? "idx-\(index)"
              ObjectiveFollowupCandidateRow(
                candidate: candidate,
                fallbackIndex: index,
                selectable: cid != nil && rev != nil,
                isSelected: isChecked,
                isExpanded: expandedCandidateId == expandKey,
                allowDiscard: false,
                isBusy: isSubmitting || store.isMutating,
                pairedConsoleOrigin: store.detailSession?.consoleOrigin,
                strings: strings,
                onToggleSelect: {
                  guard let cid, let rev else { return }
                  if selectedFollowups[cid] == rev {
                    selectedFollowups.removeValue(forKey: cid)
                  } else {
                    selectedFollowups[cid] = rev
                  }
                  errorMessage = nil
                },
                onToggleExpand: {
                  expandedCandidateId = (expandedCandidateId == expandKey) ? nil : expandKey
                },
                onDiscard: nil
              )
            }
          }

          if let errorMessage {
            Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.coral)
              .padding(10)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(FleetPalette.coral.opacity(0.1), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
              .accessibilityIdentifier("objectiveCompleteSheetError")
          }
        }
        .padding(16)
      }
      .background(MobileHomePalette.canvas)
      .navigationTitle(strings.completeConfirmTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.cancelButton) {
            dismiss()
          }
          .disabled(isSubmitting)
        }
        ToolbarItem(placement: .confirmationAction) {
          let label = isSubmitting
            ? strings.workingStatus
            : (chosenSelections.isEmpty
                ? strings.completeAction
                : strings.triageCompleteWithFollowupsAction(chosenSelections.count))
          Button(label) {
            submitComplete()
          }
          .disabled(isSubmitting || store.isMutating || !objective.criteriaProposals.isEmpty || objective.hasPendingEdits)
          .accessibilityIdentifier("objectiveCompleteSheetConfirmButton")
        }
      }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
    .interactiveDismissDisabled(isSubmitting)
  }

  private func submitComplete() {
    guard !isSubmitting, !store.isMutating else { return }
    let selections = selectable ? chosenSelections : []
    let selectionKey = Self.batchKey(target: target, selections: selections)
    let batchId: String?
    if selections.isEmpty {
      batchId = nil
    } else {
      let existing = adoptBatchKeys[selectionKey] ?? UUID().uuidString
      adoptBatchKeys[selectionKey] = existing
      batchId = existing
    }

    isSubmitting = true
    errorMessage = nil
    Task {
      do {
        try await store.completeObjective(
          target: target,
          batchId: batchId,
          followups: selections.isEmpty ? nil : selections
        )
        await MainActor.run {
          isSubmitting = false
          if !selections.isEmpty {
            adoptBatchKeys.removeValue(forKey: selectionKey)
          }
          selectedFollowups = [:]
          onCompleted()
          dismiss()
        }
      } catch let actionError as ObjectiveActionError {
        await MainActor.run {
          isSubmitting = false
          if case .serverCode("followup_changed") = actionError, !selections.isEmpty {
            adoptBatchKeys.removeValue(forKey: selectionKey)
          }
          // Preserve all selectedFollowups checkboxes on failure so the user can retry cleanly.
          errorMessage = strings.describeActionError(actionError)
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

  static func batchKey(target: ObjectiveTargetKey, selections: [ObjectiveFollowupSelection]) -> String {
    let joined = selections.map { "\($0.id):\($0.rev)" }.sorted().joined(separator: ",")
    return "\(target.id)|\(joined)"
  }
}

// MARK: - Shared Criterion Proposal Card with 300-char Annotation (B-20)

struct ObjectiveCriterionProposalCard: View {
  let proposal: ObjectiveCriterionProposal
  let targetCriterion: ObjectiveCriterion?
  let canAct: Bool
  let isBusy: Bool
  let pairedConsoleOrigin: String?
  let strings: ObjectiveStrings
  @Binding var annotationDraft: String
  @Binding var isAnnotationEditorOpen: Bool
  let annotationError: String?
  let onSaveAnnotation: (String) -> Void
  let onReject: () -> Void
  let onApprove: () -> Void

  private var remainingLimitText: String {
    "\(annotationDraft.count) / \(ObjectiveCriterionAnnotateRequest.maxAnnotationLength)"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(strings.proposalKindLabel(proposal.kind))
        .fleetFont(.caption2, weight: .semibold)
        .foregroundStyle(FleetPalette.apex)

      if proposal.kind == "revise", let oldText = targetCriterion?.text {
        Text(ObjectiveLinkText.attributed(oldText, pairedConsoleOrigin: pairedConsoleOrigin))
          .fleetFont(.caption1)
          .strikethrough()
          .foregroundStyle(FleetPalette.secondary)
      }

      if proposal.kind == "retire" {
        Text(ObjectiveLinkText.attributed(targetCriterion?.text ?? proposal.text ?? "", pairedConsoleOrigin: pairedConsoleOrigin))
          .fleetFont(.subheadline)
          .strikethrough()
          .foregroundStyle(FleetPalette.text)
      } else if proposal.kind == "recheck" {
        Text(ObjectiveLinkText.attributed(targetCriterion?.text ?? proposal.text ?? "", pairedConsoleOrigin: pairedConsoleOrigin))
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.text)
      } else if let text = proposal.text, !text.isEmpty {
        Text(ObjectiveLinkText.attributed(text, pairedConsoleOrigin: pairedConsoleOrigin))
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.text)
      }

      if let reason = proposal.reason?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty {
        Text(ObjectiveLinkText.attributed(reason, pairedConsoleOrigin: pairedConsoleOrigin))
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
      }

      if let savedNote = proposal.trimmedAnnotation, !isAnnotationEditorOpen {
        HStack(alignment: .top, spacing: 6) {
          Image(systemName: "note.text")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(FleetPalette.aurora)
            .padding(.top, 2)
          Text(ObjectiveLinkText.attributed(savedNote, pairedConsoleOrigin: pairedConsoleOrigin))
            .fleetFont(.caption1)
            .foregroundStyle(FleetPalette.text)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(FleetPalette.aurora.opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .accessibilityIdentifier("objectiveProposalSavedAnnotation_\(proposal.id)")
      }

      if canAct {
        HStack(spacing: 8) {
          Button(strings.rejectProposal, action: onReject)
            .buttonStyle(ObjectiveSecondaryActionButtonStyle())
            .disabled(isBusy)
            .accessibilityIdentifier("objectiveProposalReject_\(proposal.id)")

          Button(strings.approveProposal, action: onApprove)
            .buttonStyle(ObjectiveNeutralProminentButtonStyle())
            .disabled(isBusy)
            .accessibilityIdentifier("objectiveProposalApprove_\(proposal.id)")

          Button {
            if !isAnnotationEditorOpen && annotationDraft.isEmpty {
              annotationDraft = proposal.trimmedAnnotation ?? ""
            }
            isAnnotationEditorOpen.toggle()
          } label: {
            Text(proposal.trimmedAnnotation != nil ? strings.annotateProposalEditAction : strings.annotateProposalAction)
          }
          .buttonStyle(ObjectiveSecondaryActionButtonStyle())
          .disabled(isBusy)
          .accessibilityIdentifier("objectiveProposalAnnotateToggle_\(proposal.id)")
        }
        .padding(.top, 2)
      }

      if canAct && isAnnotationEditorOpen {
        VStack(alignment: .leading, spacing: 6) {
          TextField(
            strings.annotateProposalPlaceholder,
            text: $annotationDraft,
            axis: .vertical
          )
          .lineLimit(2...5)
          .fleetFont(.footnote)
          .padding(8)
          .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          .disabled(isBusy)
          .onChange(of: annotationDraft) { _, next in
            if next.count > ObjectiveCriterionAnnotateRequest.maxAnnotationLength {
              annotationDraft = String(next.prefix(ObjectiveCriterionAnnotateRequest.maxAnnotationLength))
            }
          }
          .accessibilityIdentifier("objectiveProposalAnnotationInput_\(proposal.id)")

          HStack(spacing: 8) {
            Text(remainingLimitText)
              .fleetFont(.caption2)
              .monospacedDigit()
              .foregroundStyle(FleetPalette.secondary)

            Spacer(minLength: 4)

            if proposal.trimmedAnnotation != nil {
              Button(strings.annotateProposalDeleteAction) {
                onSaveAnnotation("")
              }
              .buttonStyle(ObjectiveDestructiveActionButtonStyle())
              .disabled(isBusy)
              .accessibilityIdentifier("objectiveProposalAnnotationDelete_\(proposal.id)")
            }

            Button(strings.saveButton) {
              onSaveAnnotation(annotationDraft)
            }
            .buttonStyle(ObjectiveNeutralProminentButtonStyle())
            .disabled(isBusy)
            .accessibilityIdentifier("objectiveProposalAnnotationSave_\(proposal.id)")
          }

          if let annotationError {
            Label(annotationError, systemImage: "exclamationmark.triangle.fill")
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.coral)
              .accessibilityIdentifier("objectiveProposalAnnotationError_\(proposal.id)")
          }
        }
        .padding(.top, 4)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(MobileHomePalette.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
  }
}

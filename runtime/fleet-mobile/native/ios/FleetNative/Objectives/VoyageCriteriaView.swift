import SwiftUI

/// A Voyage's criteria. Each row holds the wording and where it stands; the rest opens on tap.
/// A returned criterion also shows why, because that is what the Commander has to act on.
struct VoyageCriteriaView: View {
  let objective: ObjectiveItem
  let pairedConsoleOrigin: String?
  let strings: ObjectiveStrings
  let onOpenEvidence: (ObjectiveViewerTarget, [ObjectiveViewerTarget]) -> Void

  @State private var expanded: Set<String> = []
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(objective.criteria) { criterion in
        row(criterion)
      }
    }
    .padding(.bottom, 4)
  }

  private func row(_ criterion: ObjectiveCriterion) -> some View {
    let isOpen = expanded.contains(criterion.id)
    let state = criterion.voyageState
    return VStack(alignment: .leading, spacing: 0) {
      Button {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) {
          if isOpen { expanded.remove(criterion.id) } else { expanded.insert(criterion.id) }
        }
      } label: {
        HStack(alignment: .top, spacing: 10) {
          Image(systemName: Self.symbol(state))
            .font(.body)
            .foregroundStyle(state == .returned ? FleetPalette.warn : FleetPalette.secondary)
            .frame(width: 22)
            .padding(.top, 1)
            .accessibilityHidden(true)

          VStack(alignment: .leading, spacing: 4) {
            Text(criterion.text)
              .fleetText(.body)
              .foregroundStyle(FleetPalette.text)
            Text(strings.voyageCriterionState(state))
              .fleetText(.aux, weight: .medium)
              .foregroundStyle(state == .returned ? FleetPalette.warn : FleetPalette.secondary)
            if let reason = criterion.returned?.reason, !reason.isEmpty {
              Text(reason)
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.text)
            }
          }
          .multilineTextAlignment(.leading)
          .fixedSize(horizontal: false, vertical: true)

          Spacer(minLength: 4)

          Image(systemName: isOpen ? "chevron.up" : "chevron.down")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(FleetPalette.tertiary)
            .padding(.top, 5)
            .accessibilityHidden(true)
        }
        .padding(.horizontal, FleetSpace.screen)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
      }
      .buttonStyle(.plain)
      .accessibilityValue(isOpen ? strings.showLess : strings.showMore)
      .accessibilityIdentifier("voyageCriterion_\(criterion.id)")

      if isOpen {
        detail(criterion)
          .padding(.leading, FleetSpace.screen + 32)
          .padding(.trailing, FleetSpace.screen)
          .padding(.bottom, 14)
      }
    }
  }

  private static func symbol(_ state: ObjectiveCriterionState) -> String {
    switch state {
    case .waiting: return "circle"
    case .sealed: return "checkmark.seal.fill"
    case .returned: return "arrow.uturn.backward.circle"
    }
  }

  private func detail(_ criterion: ObjectiveCriterion) -> some View {
    let evidence = evidenceTargets(criterion.seal)
    let isReturned = criterion.voyageState == .returned
    return VStack(alignment: .leading, spacing: 12) {
      if let need = criterion.evidence {
        field(strings.voyageEvidenceNeeded, strings.voyageEvidenceNeed(need))
      }
      if let summary = criterion.seal?.summary, !summary.isEmpty {
        field(isReturned ? strings.voyagePreviousFinding : strings.voyageFinding, summary)
      }
      if !evidence.isEmpty {
        VStack(alignment: .leading, spacing: 2) {
          Text(isReturned ? strings.voyagePreviousEvidence : strings.voyageEvidence)
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(FleetPalette.secondary)
          ForEach(evidence) { target in
            evidenceButton(target, siblings: evidence)
          }
        }
      }
      if let revised = criterion.revised {
        if !revised.reason.isEmpty { field(strings.voyageRevisionReason, revised.reason) }
        if !revised.text.isEmpty { field(strings.voyagePreviousWording, revised.text) }
        if let need = revised.evidence { field(strings.voyagePreviousNeed, strings.voyageEvidenceNeed(need)) }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func field(_ label: String, _ value: String) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(label)
        .fleetText(.aux, weight: .medium)
        .foregroundStyle(FleetPalette.secondary)
      Text(ObjectiveLinkText.attributed(value, pairedConsoleOrigin: pairedConsoleOrigin))
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)
    }
    .accessibilityElement(children: .combine)
  }

  private func evidenceTargets(_ seal: ObjectiveCriterionSeal?) -> [ObjectiveViewerTarget] {
    guard let seal else { return [] }
    let results = seal.resultIds.compactMap { id in objective.results.first { $0.id == id } }
    return results.map { .result($0) } + seal.videos.map { .video($0) }
  }

  private func evidenceButton(_ target: ObjectiveViewerTarget, siblings: [ObjectiveViewerTarget]) -> some View {
    let title: String, subtitle: String?, symbol: String
    switch target {
    case .result(let entry):
      (title, subtitle, symbol) = (strings.resultTitle(for: entry), strings.resultSubtitle(for: entry), entry.symbolName)
    case .video(let video):
      (title, subtitle, symbol) = (video.displayTitle, strings.formatBytes(video.bytes), "play.rectangle")
    case .sharedFile, .attachment:
      (title, subtitle, symbol) = ("", nil, "doc")
    }
    return Button {
      onOpenEvidence(target, siblings)
    } label: {
      HStack(spacing: 10) {
        Image(systemName: symbol)
          .font(.subheadline)
          .foregroundStyle(FleetPalette.secondary)
          .frame(width: 24)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text(title).fleetText(.body, weight: .medium).foregroundStyle(FleetPalette.text)
          if let subtitle, !subtitle.isEmpty {
            Text(subtitle).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
          }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 4)
        Image(systemName: "chevron.right")
          .font(.caption.weight(.semibold))
          .foregroundStyle(FleetPalette.tertiary)
          .accessibilityHidden(true)
      }
      .frame(minHeight: FleetSpace.touch)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(strings.fileViewerOpenAccessibility(title))
    .accessibilityIdentifier("voyageEvidence:\(target.id)")
  }
}

extension ObjectiveSealVideo {
  var displayTitle: String {
    let trimmed = label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? name : trimmed
  }
}

extension ObjectiveStrings {
  func voyageCriterionState(_ state: ObjectiveCriterionState) -> String {
    switch state {
    case .waiting: return isKorean ? "기다림" : "Waiting"
    case .sealed: return isKorean ? "봉인됨" : "Sealed"
    case .returned: return isKorean ? "돌려보냄" : "Returned"
    }
  }

  func voyageSealedSummary(sealed: Int, total: Int) -> String {
    isKorean ? "\(total)개 중 \(sealed)개 봉인" : "\(sealed) of \(total) sealed"
  }

  /// Kinds this app has no name for keep their description.
  func voyageEvidenceNeed(_ need: ObjectiveEvidenceNeed) -> String {
    let kind: String?
    switch need.type {
    case "image": kind = isKorean ? "이미지" : "Image"
    case "video": kind = isKorean ? "동영상" : "Video"
    case "text": kind = isKorean ? "텍스트 파일" : "Text file"
    case "pr": kind = "PR"
    case "artifact": kind = "Artifact"
    default: kind = nil
    }
    return [kind, need.what].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
  }

  var voyageEvidenceNeeded: String { isKorean ? "필요한 증거" : "Evidence needed" }
  var voyageFinding: String { isKorean ? "확인 내용" : "What was confirmed" }
  var voyageEvidence: String { isKorean ? "증거" : "Evidence" }
  var voyagePreviousFinding: String { isKorean ? "앞선 확인 내용" : "Previously confirmed" }
  var voyagePreviousEvidence: String { isKorean ? "앞선 증거" : "Previous evidence" }
  var voyageRevisionReason: String { isKorean ? "바뀐 이유" : "Why it changed" }
  var voyagePreviousWording: String { isKorean ? "앞 문구" : "Previous wording" }
  var voyagePreviousNeed: String { isKorean ? "앞서 필요했던 증거" : "Evidence needed before" }
}

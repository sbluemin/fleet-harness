import SwiftUI

/// Docked Open Asks bar pinned cleanly above the Admiral composer, with 2–3 inline quick-select
/// answers for single-question asks and an expandable sheet for multi-select, free text, and multi-question forms.
struct AdmiralDecisionDockView: View {
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let onOpenCommodore: (String) -> Void
  let onOpenTaskForce: (String) -> Void
  let onOpenObjective: (_ commodoreId: String, _ objectiveId: String) -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var currentIndex: Int = 0
  @State private var expandedAskItem: AdmiralAskItem?
  @State private var submittingKey: String?
  @State private var feedbackMessage: String?
  @State private var feedbackIsError: Bool = false

  private var strings: AdmiralStrings { AdmiralStrings() }

  var body: some View {
    let items = store.openAskItems
    if !items.isEmpty {
      let safeIndex = min(max(0, currentIndex), items.count - 1)
      let current = items[safeIndex]
      let isBusy = submittingKey == current.key
      let accent = style.tone.color(for: colorScheme)

      VStack(alignment: .leading, spacing: 10) {
        // Header row: status indicator, speaker/question summary, ‹ 1/N › stepper, Expand button
        HStack(spacing: 8) {
          Circle()
            .fill(FleetPalette.warn)
            .frame(width: 8, height: 8)
            .accessibilityHidden(true)

          VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 6) {
              Text(current.speakerLabel)
                .fleetFont(.caption1, weight: .bold)
                .foregroundStyle(FleetPalette.text)
                .lineLimit(1)
              if let title = current.objectiveTitle, !title.isEmpty {
                Text("· \(title)")
                  .fleetFont(.caption2)
                  .foregroundStyle(FleetPalette.secondary)
                  .lineLimit(1)
              }
            }
            Text(current.ask.questions.first?.text ?? current.ask.reason)
              .fleetFont(.footnote, weight: .medium)
              .foregroundStyle(FleetPalette.text)
              .lineLimit(2)
              .fixedSize(horizontal: false, vertical: true)
          }
          .frame(maxWidth: .infinity, alignment: .leading)

          if items.count > 1 {
            HStack(spacing: 4) {
              Button {
                currentIndex = (safeIndex - 1 + items.count) % items.count
                feedbackMessage = nil
              } label: {
                Image(systemName: "chevron.left")
                  .font(.system(size: 11, weight: .semibold))
                  .frame(width: 26, height: 26)
                  .background(FleetPalette.raised, in: Circle())
              }
              .buttonStyle(.plain)
              .accessibilityLabel(strings.isKorean ? "이전 질문" : "Previous question")

              Text("\(safeIndex + 1)/\(items.count)")
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(FleetPalette.secondary)
                .monospacedDigit()

              Button {
                currentIndex = (safeIndex + 1) % items.count
                feedbackMessage = nil
              } label: {
                Image(systemName: "chevron.right")
                  .font(.system(size: 11, weight: .semibold))
                  .frame(width: 26, height: 26)
                  .background(FleetPalette.raised, in: Circle())
              }
              .buttonStyle(.plain)
              .accessibilityLabel(strings.isKorean ? "다음 질문" : "Next question")
            }
          }

          Button {
            feedbackMessage = nil
            expandedAskItem = current
          } label: {
            Text(strings.decisionExpand)
              .fleetFont(.caption1, weight: .semibold)
              .foregroundStyle(accent)
              .padding(.horizontal, 10)
              .padding(.vertical, 6)
              .background(accent.opacity(0.14), in: Capsule())
          }
          .buttonStyle(.plain)
          .accessibilityIdentifier("admiralDecisionExpandButton")
        }

        // Quick 2–3 single-select answer chips inline
        if let quick = current.quickSingleQuestion {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
              ForEach(quick.options) { option in
                Button {
                  submitQuickAnswer(item: current, question: quick, option: option)
                } label: {
                  Text(option.label)
                    .fleetFont(.footnote, weight: .semibold)
                    .foregroundStyle(FleetPalette.text)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(FleetPalette.raised, in: Capsule())
                    .overlay(
                      Capsule()
                        .strokeBorder(MobileHomePalette.strongHairline, lineWidth: 0.8)
                    )
                }
                .buttonStyle(MobileHomePressScaleStyle())
                .disabled(isBusy)
                .accessibilityIdentifier("admiralQuickOption_\(option.id)")
              }
            }
          }
        }

        if let feedbackMessage {
          Text(feedbackMessage)
            .fleetFont(.caption1, weight: .medium)
            .foregroundStyle(feedbackIsError ? FleetPalette.coral : FleetPalette.secondary)
        }
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 18, style: .continuous)
          .strokeBorder(FleetPalette.warn.opacity(0.38), lineWidth: 1)
      )
      .padding(.horizontal, 12)
      .padding(.bottom, 6)
      .accessibilityIdentifier("admiralDecisionDock")
      .onChange(of: store.focusedAskKey) { _, key in
        guard let key else { return }
        if let idx = items.firstIndex(where: { $0.key == key }) {
          currentIndex = idx
          expandedAskItem = items[idx]
        }
        store.focusedAskKey = nil
      }
      .onChange(of: items.count) { _, newCount in
        if currentIndex >= newCount {
          currentIndex = max(0, newCount - 1)
        }
      }
      .sheet(item: $expandedAskItem) { item in
        AdmiralDecisionDetailSheet(
          item: item,
          store: store,
          style: style,
          onOpenCommodore: { id in
            expandedAskItem = nil
            onOpenCommodore(id)
          },
          onOpenTaskForce: { id in
            expandedAskItem = nil
            onOpenTaskForce(id)
          },
          onOpenObjective: { cid, oid in
            expandedAskItem = nil
            onOpenObjective(cid, oid)
          },
          onDismiss: { expandedAskItem = nil }
        )
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
      }
    }
  }

  private func submitQuickAnswer(
    item: AdmiralAskItem,
    question: AdmiralAskQuestion,
    option: AdmiralAskOption
  ) {
    guard submittingKey == nil else { return }
    submittingKey = item.key
    feedbackMessage = nil
    MobileHomeHaptics.selection()
    Task {
      let err = await store.answerAsk(
        delegationId: item.delegation.id,
        askId: item.ask.id,
        answers: [
          AdmiralAskAnswerEntry(
            questionId: question.id,
            selectedOptionIds: [option.id],
            text: ""
          ),
        ]
      )
      submittingKey = nil
      if let err {
        if AdmiralProjections.endedAskCodes.contains(err) {
          feedbackIsError = false
          feedbackMessage = strings.askEnded
        } else {
          feedbackIsError = true
          feedbackMessage = strings.askFailed
        }
      }
    }
  }
}

/// Full decision sheet supporting single-select, multi-select, free text, and multi-question asks.
private struct AdmiralDecisionDetailSheet: View {
  let item: AdmiralAskItem
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let onOpenCommodore: (String) -> Void
  let onOpenTaskForce: (String) -> Void
  let onOpenObjective: (_ commodoreId: String, _ objectiveId: String) -> Void
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var selectedByQuestion: [String: Set<String>] = [:]
  @State private var textByQuestion: [String: String] = [:]
  @State private var submitting = false
  @State private var errorMessage: String?

  private var strings: AdmiralStrings { AdmiralStrings() }

  private var canSubmit: Bool {
    guard !submitting, !item.ask.questions.isEmpty else { return false }
    return item.ask.questions.allSatisfy { q in
      let chosen = selectedByQuestion[q.id] ?? []
      let text = (textByQuestion[q.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      return !chosen.isEmpty || !text.isEmpty
    }
  }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          // Context header & drilldown links
          VStack(alignment: .leading, spacing: 8) {
            Text(item.speakerLabel)
              .fleetFont(.headline, weight: .bold)
              .foregroundStyle(FleetPalette.text)

            if !item.ask.reason.isEmpty {
              Text(item.ask.reason)
                .fleetFont(.subheadline)
                .foregroundStyle(FleetPalette.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: 8) {
              if let oid = item.objectiveId, !oid.isEmpty,
                 let cid = item.ask.commodoreId ?? (item.delegation.commodoreId.isEmpty ? nil : item.delegation.commodoreId) {
                Button {
                  onOpenObjective(cid, oid)
                } label: {
                  Label(item.objectiveTitle ?? strings.openObjective, systemImage: "flag")
                    .fleetFont(.caption1, weight: .semibold)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(FleetPalette.raised, in: Capsule())
                }
                .buttonStyle(.plain)
              }

              if item.delegation.isTaskForce, let tfId = item.ask.taskforceId ?? item.delegation.taskforceId {
                Button {
                  onOpenTaskForce(tfId)
                } label: {
                  Label(strings.openTaskforce, systemImage: "person.3")
                    .fleetFont(.caption1, weight: .semibold)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(FleetPalette.raised, in: Capsule())
                }
                .buttonStyle(.plain)
              } else {
                let cid = item.ask.commodoreId ?? item.delegation.commodoreId
                if !cid.isEmpty {
                  Button {
                    onOpenCommodore(cid)
                  } label: {
                    Label(strings.openCommodore, systemImage: "bubble.left")
                      .fleetFont(.caption1, weight: .semibold)
                      .padding(.horizontal, 10)
                      .padding(.vertical, 6)
                      .background(FleetPalette.raised, in: Capsule())
                  }
                  .buttonStyle(.plain)
                }
              }
            }
          }

          ForEach(Array(item.ask.questions.enumerated()), id: \.element.id) { idx, question in
            questionCard(index: idx, total: item.ask.questions.count, question: question, accent: accent)
          }

          if let errorMessage {
            Text(errorMessage)
              .fleetFont(.footnote, weight: .medium)
              .foregroundStyle(FleetPalette.coral)
          }
        }
        .padding(16)
      }
      .background(FleetPalette.canvas)
      .navigationTitle(strings.decisionDockTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.close, action: onDismiss)
        }
      }
      .safeAreaInset(edge: .bottom) {
        VStack(spacing: 0) {
          Divider()
          Button(action: submitAll) {
            HStack(spacing: 8) {
              if submitting { ProgressView().tint(FleetPalette.inverse) }
              Text(submitting ? strings.decisionSubmitting : strings.decisionSubmit)
                .fleetFont(.body, weight: .semibold)
            }
            .foregroundStyle(canSubmit ? FleetPalette.inverse : FleetPalette.secondary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)
            .background(
              canSubmit ? FleetPalette.text : FleetPalette.raised,
              in: RoundedRectangle(cornerRadius: 16, style: .continuous)
            )
          }
          .buttonStyle(.plain)
          .disabled(!canSubmit)
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
          .background(FleetPalette.canvas)
          .accessibilityIdentifier("admiralDecisionSubmitButton")
        }
      }
    }
  }

  private func questionCard(
    index: Int,
    total: Int,
    question: AdmiralAskQuestion,
    accent: Color
  ) -> some View {
    let selected = selectedByQuestion[question.id] ?? []
    return VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 6) {
        if let header = question.header, !header.isEmpty {
          Text(header)
            .fleetFont(.caption2, weight: .bold)
            .foregroundStyle(accent)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(accent.opacity(0.14), in: Capsule())
        }
        if total > 1 {
          Text("\(index + 1)/\(total)")
            .fleetFont(.caption2, weight: .semibold)
            .foregroundStyle(FleetPalette.secondary)
        }
        if question.multiSelect {
          Text(strings.multiSelectHint)
            .fleetFont(.caption2)
            .foregroundStyle(FleetPalette.secondary)
        }
      }

      Text(question.text)
        .fleetFont(.body, weight: .semibold)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)

      if !question.options.isEmpty {
        VStack(spacing: 8) {
          ForEach(question.options) { opt in
            let isSelected = selected.contains(opt.id)
            Button {
              toggleOption(question: question, optionId: opt.id)
            } label: {
              HStack(alignment: .top, spacing: 10) {
                Image(
                  systemName: question.multiSelect
                    ? (isSelected ? "checkmark.square.fill" : "square")
                    : (isSelected ? "checkmark.circle.fill" : "circle")
                )
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(isSelected ? accent : FleetPalette.tertiary)
                .padding(.top, 1)

                VStack(alignment: .leading, spacing: 2) {
                  Text(opt.label)
                    .fleetFont(.subheadline, weight: .semibold)
                    .foregroundStyle(FleetPalette.text)
                    .multilineTextAlignment(.leading)
                  if let desc = opt.description, !desc.isEmpty {
                    Text(desc)
                      .fleetFont(.caption1)
                      .foregroundStyle(FleetPalette.secondary)
                      .multilineTextAlignment(.leading)
                  }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
              }
              .padding(.horizontal, 12)
              .padding(.vertical, 11)
              .background(
                isSelected ? accent.opacity(0.12) : FleetPalette.raised,
                in: RoundedRectangle(cornerRadius: 14, style: .continuous)
              )
              .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                  .strokeBorder(isSelected ? accent : Color.clear, lineWidth: 1.2)
              )
            }
            .buttonStyle(.plain)
          }
        }
      }

      TextField(
        question.options.isEmpty ? strings.decisionFreeTextOnlyPlaceholder : strings.decisionFreeTextPlaceholder,
        text: Binding(
          get: { textByQuestion[question.id] ?? "" },
          set: { textByQuestion[question.id] = $0 }
        ),
        axis: .vertical
      )
      .lineLimit(1...4)
      .fleetFont(.subheadline)
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .accessibilityIdentifier("admiralDecisionFreeText_\(question.id)")
    }
    .padding(14)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 18, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
  }

  private func toggleOption(question: AdmiralAskQuestion, optionId: String) {
    var set = selectedByQuestion[question.id] ?? []
    if question.multiSelect {
      if set.contains(optionId) { set.remove(optionId) } else { set.insert(optionId) }
    } else {
      set = set.contains(optionId) ? [] : [optionId]
    }
    selectedByQuestion[question.id] = set
    MobileHomeHaptics.selection()
  }

  private func submitAll() {
    guard canSubmit else { return }
    submitting = true
    errorMessage = nil
    let answers = item.ask.questions.map { q in
      AdmiralAskAnswerEntry(
        questionId: q.id,
        selectedOptionIds: Array(selectedByQuestion[q.id] ?? []),
        text: (textByQuestion[q.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      )
    }
    Task {
      let err = await store.answerAsk(
        delegationId: item.delegation.id,
        askId: item.ask.id,
        answers: answers
      )
      submitting = false
      if let err {
        if AdmiralProjections.endedAskCodes.contains(err) {
          onDismiss()
        } else {
          errorMessage = strings.askFailed
        }
      } else {
        onDismiss()
      }
    }
  }
}

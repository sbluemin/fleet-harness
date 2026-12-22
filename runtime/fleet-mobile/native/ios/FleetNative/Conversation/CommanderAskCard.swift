import SwiftUI

/// What the person has chosen or typed for one waiting question, kept while the card is folded.
struct CommanderAskDraft: Equatable {
  var picks: [Int: [String]] = [:]
  var typed: [Int: String] = [:]
  var revision = ""

  /// One value per question: typed words win over choices, and several choices join with a comma.
  func values(for questions: [AgentChatQuestion]) -> [String] {
    questions.indices.map { index in
      let own = (typed[index] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      return own.isEmpty ? (picks[index] ?? []).joined(separator: ", ") : own
    }
  }

  func isComplete(for questions: [AgentChatQuestion]) -> Bool {
    !questions.isEmpty && values(for: questions).allSatisfy { !$0.isEmpty }
  }

  mutating func toggle(_ label: String, at index: Int, multiple: Bool) {
    let current = picks[index] ?? []
    if current.contains(label) { picks[index] = current.filter { $0 != label } }
    else { picks[index] = multiple ? current + [label] : [label] }
  }
}

/// Answers a question or reviews a plan in place of the composer. The full original scrolls, and the
/// deciding buttons stay below it, above the keyboard.
struct CommanderAskCard: View {
  let pending: CommanderPendingAsk
  let speaker: String
  let strings: CommanderChatStrings
  let isBusy: Bool
  /// Height the scrolling part may take.
  let maxBodyHeight: CGFloat
  let ports: OpenUIPorts
  @Binding var draft: CommanderAskDraft
  let submit: (AgentChatReply.Choice) async -> String?

  @State private var bodyHeight: CGFloat = 0
  @State private var error: String?
  @State private var confirmsSkip = false
  @FocusState private var focus: Int?
  @Environment(\.fleetFontScale) private var fontScale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var ask: AgentChatAsk { pending.ask }
  private var fontSize: CGFloat { fontScale.preferredFont(for: .subheadline, dynamicTypeSize: dynamicTypeSize).pointSize }

  private func send(_ choice: AgentChatReply.Choice) {
    guard !isBusy else { return }
    focus = nil
    error = nil
    Task { error = await submit(choice) }
  }

  var body: some View {
    VStack(spacing: 0) {
      ScrollViewReader { proxy in
        ScrollView {
          Group { if ask.isPlan { plan } else { questions } }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { bodyHeight = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        .frame(height: min(max(bodyHeight, 1), max(72, maxBodyHeight)))
        .onChange(of: focus) { _, index in
          guard let index, index >= 0 else { return }
          withAnimation { proxy.scrollTo("own:\(index)", anchor: .bottom) }
        }
      }
      Rectangle().fill(FleetPalette.hairline).frame(height: 1)
      actions.padding(12)
    }
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(FleetPalette.hairline, lineWidth: 1))
    .tint(FleetPalette.aurora)
    .alert(strings.skipTitle, isPresented: $confirmsSkip) {
      Button(strings.cancel, role: .cancel) {}
      Button(strings.skipConfirm, role: .destructive) { send(.dismiss) }
    } message: { Text(strings.skipMessage) }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier(ask.isPlan ? "commanderPlanCard" : "commanderQuestionCard")
  }

  // MARK: Question

  private var questions: some View {
    VStack(alignment: .leading, spacing: 18) {
      ForEach(Array(ask.questions.enumerated()), id: \.offset) { index, question in
        VStack(alignment: .leading, spacing: 8) {
          HStack(spacing: 8) {
            badge(strings.question)
            Text(speaker).foregroundStyle(FleetPalette.secondary).lineLimit(1)
            Spacer(minLength: 4)
            Text(strings.counter(index + 1, of: ask.questions.count))
              .monospacedDigit().foregroundStyle(FleetPalette.secondary).fixedSize()
          }
          .fleetFont(.caption1, weight: .medium)
          VStack(alignment: .leading, spacing: 4) {
            if !question.header.isEmpty {
              Text(verbatim: question.header).fleetFont(.footnote, weight: .semibold).foregroundStyle(FleetPalette.apex)
            }
            Text(verbatim: question.question)
              .fleetFont(.subheadline, weight: .semibold)
              .foregroundStyle(FleetPalette.text)
              .textSelection(.enabled)
              .accessibilityAddTraits(.isHeader)
            if question.multiSelect {
              Text(strings.multiple).fleetFont(.caption1).foregroundStyle(FleetPalette.secondary)
            }
          }
          .fixedSize(horizontal: false, vertical: true)
          ForEach(Array(question.options.enumerated()), id: \.offset) { at, option in
            choice(option, question: index, option: at, multiple: question.multiSelect)
          }
          field(strings.ownAnswer, text: Binding(
            get: { draft.typed[index] ?? "" }, set: { draft.typed[index] = $0 }
          ), tag: index)
          .id("own:\(index)")
          .accessibilityIdentifier("commanderAskOwn:\(index)")
        }
      }
      if ask.questions.isEmpty { badge(strings.question) }
    }
  }

  private func choice(_ option: AgentChatOption, question: Int, option at: Int, multiple: Bool) -> some View {
    let isOn = draft.picks[question]?.contains(option.label) == true
    // Typed words replace the choices, so a choice under them must not look like the answer.
    let isOverruled = !(draft.typed[question] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    return Button { draft.toggle(option.label, at: question, multiple: multiple) } label: {
      HStack(alignment: .firstTextBaseline, spacing: 10) {
        Image(systemName: isOn ? (multiple ? "checkmark.square.fill" : "largecircle.fill.circle") : (multiple ? "square" : "circle"))
          .foregroundStyle(isOn && !isOverruled ? FleetPalette.aurora : FleetPalette.tertiary)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: option.label).fleetFont(.subheadline, weight: .medium).foregroundStyle(FleetPalette.text)
          if let description = option.description, !description.isEmpty {
            Text(verbatim: description).fleetFont(.footnote).foregroundStyle(FleetPalette.secondary)
          }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
      .background(isOn && !isOverruled ? FleetPalette.aurora.opacity(0.1) : FleetPalette.raised,
                  in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(isOn && !isOverruled ? FleetPalette.aurora : .clear, lineWidth: 1))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(isBusy)
    .accessibilityAddTraits(isOn && !isOverruled ? .isSelected : [])
    .accessibilityIdentifier("commanderAskOption:\(question):\(at)")
  }

  // MARK: Plan

  private var plan: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        badge(strings.planReview)
        Text(speaker).foregroundStyle(FleetPalette.secondary).lineLimit(1)
      }
      .fleetFont(.caption1, weight: .medium)
      FleetMessageBodyView(raw: ask.plan, isStreaming: false, openui: false, isKorean: strings.isKorean,
                           fontSize: fontSize, foreground: FleetPalette.text, ports: ports)
        .accessibilityIdentifier("commanderPlanText")
    }
  }

  // MARK: Actions

  private var actions: some View {
    VStack(alignment: .leading, spacing: 8) {
      if ask.isPlan {
        field(strings.revisePlaceholder, text: $draft.revision, tag: -1)
          .accessibilityIdentifier("commanderPlanRevision")
      }
      if let error {
        Label(error, systemImage: "exclamationmark.circle.fill")
          .fleetFont(.footnote).foregroundStyle(FleetPalette.coral)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("commanderAskError")
      }
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 8) { buttons }
        VStack(spacing: 8) { buttons }
      }
      Text(ask.isPlan ? (ask.canApprove ? strings.approveHint : strings.planTruncated) : strings.waits)
        .fleetFont(.caption1)
        .foregroundStyle(ask.isPlan && !ask.canApprove ? FleetPalette.warn : FleetPalette.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder
  private var buttons: some View {
    if ask.isPlan {
      let note = draft.revision.trimmingCharacters(in: .whitespacesAndNewlines)
      button(strings.revise, primary: false, enabled: !note.isEmpty, id: "commanderPlanRevise") { send(.revise(note)) }
      button(strings.approve, primary: true, enabled: ask.canApprove, id: "commanderPlanApprove") { send(.approve) }
    } else {
      button(strings.skipQuestion, primary: false, enabled: true, id: "commanderAskSkip") { confirmsSkip = true }
      button(strings.sendAnswer, primary: true, enabled: draft.isComplete(for: ask.questions), id: "commanderAskSend") {
        send(.answers(draft.values(for: ask.questions)))
      }
    }
  }

  private func button(_ title: String, primary: Bool, enabled: Bool, id: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title)
        .fleetFont(.subheadline, weight: .semibold)
        .lineLimit(1)
        .frame(maxWidth: .infinity, minHeight: 44)
        .padding(.horizontal, 10)
        .foregroundStyle(primary ? FleetPalette.inverse : FleetPalette.text)
        .background(primary ? FleetPalette.text : FleetPalette.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(!enabled || isBusy)
    .opacity(enabled && !isBusy ? 1 : 0.42)
    .accessibilityIdentifier(id)
  }

  private func field(_ prompt: String, text: Binding<String>, tag: Int) -> some View {
    TextField("", text: Binding(
      get: { text.wrappedValue },
      // The server cuts longer words silently.
      set: { text.wrappedValue = String($0.prefix(CommanderConversationStore.messageLimit)) }
    ), prompt: Text(prompt).foregroundStyle(FleetPalette.secondary), axis: .vertical)
      .lineLimit(1...3)
      .fleetFont(.subheadline)
      .foregroundStyle(FleetPalette.text)
      .focused($focus, equals: tag)
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .background(FleetPalette.canvas, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(focus == tag ? FleetPalette.aurora : FleetPalette.hairline, lineWidth: 1))
      .disabled(isBusy)
      .accessibilityLabel(prompt)
  }

  private func badge(_ text: String) -> some View {
    Text(text)
      .fleetFont(.caption1, weight: .semibold)
      .foregroundStyle(FleetPalette.apex)
      .padding(.horizontal, 8)
      .padding(.vertical, 3)
      .background(FleetPalette.apex.opacity(0.12), in: Capsule())
      .fixedSize()
  }
}

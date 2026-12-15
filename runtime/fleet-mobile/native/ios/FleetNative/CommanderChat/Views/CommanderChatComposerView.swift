import PhotosUI
import SwiftUI
import UIKit

/// Group conversation composer with `@` recipient selector, per-target send/stop feedback,
/// pre-session / read-only gating, and Korean IME-safe multiline text input.
struct CommanderChatComposerView: View {
  @ObservedObject var model: CommanderChatModel
  let objective: ObjectiveItem
  let canSend: Bool
  let strings: CommanderChatStrings
  @Binding var showRecipientPicker: Bool

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  @State private var commitToken: UInt64 = 0
  @State private var composerGeneration: UInt64 = 0
  @State private var isPreparingSend = false
  @StateObject private var attachmentStore = AttachmentComposerStore()
  @State private var pickedPhotoItems: [PhotosPickerItem] = []

  private var isSendBusy: Bool {
    isPreparingSend || model.isSending
  }

  private var isBroadcastRecipient: Bool {
    if case .all = model.selectedRecipient { return true }
    return false
  }

  private var effectiveSendAvailability: CommanderChatSendAvailability {
    model.sendAvailability(for: model.selectedRecipient, hasAttachments: !attachmentStore.isEmpty)
  }

  private var isPreSession: Bool {
    !objective.commander.started && objective.hasSession != true
  }

  private var isInputAllowed: Bool {
    canSend && !model.isSessionUnavailable && !isPreSession && !objective.isDone && !objective.isArchived
  }

  private var isSendArmed: Bool {
    let hasText = !model.draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    let hasAttachments = !attachmentStore.isEmpty
    return isInputAllowed
      && !isSendBusy
      && effectiveSendAvailability.isAvailable
      && !attachmentStore.isUploading
      && (hasText || hasAttachments)
  }

  private var hasWorkingSpeakers: Bool {
    !model.workingSpeakers.isEmpty
  }

  private var draftBinding: Binding<String> {
    Binding(
      get: { model.draftText },
      set: { newValue in
        if newValue != model.draftText {
          model.updateDraft(newValue)
          if newValue.hasSuffix("@") && !showRecipientPicker && model.availableRecipients.count > 1 {
            withAnimation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion)) {
              showRecipientPicker = true
            }
          }
        }
      }
    )
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let sendResult = model.lastSendResult {
        sendResultBanner(sendResult)
      }

      if let stopResult = model.lastStopResult {
        stopResultBanner(stopResult)
      }

      if showRecipientPicker && isInputAllowed {
        recipientPickerBar
          .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
      }

      if model.isSessionUnavailable {
        statusCapsule(strings.sessionUnavailableBanner, identifier: "commanderComposerUnavailable")
      } else if isPreSession {
        statusCapsule(strings.preSessionNotice, identifier: "commanderComposerPreSession")
      } else if !canSend || objective.isDone || objective.isArchived {
        statusCapsule(strings.readOnlyHint, identifier: "commanderComposerReadOnly")
      } else {
        activeComposerRow
      }
    }
    .padding(.horizontal, 12)
    .padding(.top, 4)
    .padding(.bottom, 8)
    .animation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion), value: showRecipientPicker)
    .animation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion), value: model.lastSendResult)
    .animation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion), value: model.lastStopResult)
    .onAppear {
      attachmentStore.setTransport(model.attachmentTransport)
    }
    .onChange(of: objective.id) { _, _ in
      composerGeneration &+= 1
      pickedPhotoItems = []
      attachmentStore.discardAll()
      attachmentStore.setTransport(model.attachmentTransport)
    }
    .onChange(of: model.isSessionUnavailable) { _, unavailable in
      if unavailable {
        composerGeneration &+= 1
        pickedPhotoItems = []
        attachmentStore.clearAfterSend()
      }
    }
    .onChange(of: model.selectedRecipient) { _, _ in
      composerGeneration &+= 1
    }
    .onChange(of: pickedPhotoItems) { _, newItems in
      guard !newItems.isEmpty else { return }
      let itemsToLoad = newItems
      let startObjectiveId = objective.id
      let startRecipient = model.selectedRecipient
      let startGeneration = composerGeneration
      pickedPhotoItems = []
      Task {
        var loaded: [(data: Data, fileName: String?)] = []
        for item in itemsToLoad {
          if let data = try? await item.loadTransferable(type: Data.self) {
            loaded.append((data: data, fileName: nil))
          }
        }
        await MainActor.run {
          guard objective.id == startObjectiveId,
                composerGeneration == startGeneration,
                !model.isSessionUnavailable,
                !isBroadcastRecipient,
                model.selectedRecipient == startRecipient else { return }
          attachmentStore.setTransport(model.attachmentTransport)
          attachmentStore.addRawImages(loaded)
        }
      }
    }
  }

  struct PreparedSendSnapshot: Equatable {
    let context: CommanderChatModel.ActiveSendContext
    let recipient: CommanderChatRecipient
    let recipientGeneration: UInt64
    let draftGeneration: UInt64
    let orderedItemIds: [UUID]

    @MainActor
    func matchesPreSendState(
      model: CommanderChatModel,
      attachmentStore: AttachmentComposerStore
    ) -> Bool {
      model.activeSendContext == context
        && model.selectedRecipient == recipient
        && model.recipientGeneration == recipientGeneration
        && model.draftGeneration == draftGeneration
        && attachmentStore.items.map(\.id) == orderedItemIds
    }
  }

  /// Synchronously commits `finalized` into `model` and captures the pre-send snapshot
  /// before any async suspension begins.
  @MainActor
  static func captureSendSnapshot(
    finalized: String,
    model: CommanderChatModel,
    attachmentStore: AttachmentComposerStore
  ) -> PreparedSendSnapshot? {
    if finalized != model.draftText {
      model.updateDraft(finalized)
    }
    guard let context = model.activeSendContext else { return nil }
    return PreparedSendSnapshot(
      context: context,
      recipient: model.selectedRecipient,
      recipientGeneration: model.recipientGeneration,
      draftGeneration: model.draftGeneration,
      orderedItemIds: attachmentStore.items.map(\.id)
    )
  }

  @MainActor
  @discardableResult
  static func performPreparedSend(
    snapshot: PreparedSendSnapshot,
    model: CommanderChatModel,
    attachmentStore: AttachmentComposerStore
  ) async -> Bool {
    guard snapshot.matchesPreSendState(model: model, attachmentStore: attachmentStore) else {
      return false
    }
    if case .all = snapshot.recipient, !snapshot.orderedItemIds.isEmpty {
      return false
    }
    do {
      let ids = snapshot.orderedItemIds.isEmpty
        ? []
        : try await attachmentStore.prepareAttachmentIdsForSend()
      guard snapshot.matchesPreSendState(model: model, attachmentStore: attachmentStore) else {
        return false
      }
      let didSucceed = await model.sendDraft(attachmentIds: ids)
      if didSucceed, model.activeSendContext == snapshot.context {
        attachmentStore.clearSentItems(ids: Set(snapshot.orderedItemIds))
      }
      return didSucceed
    } catch {
      return false
    }
  }

  // MARK: - Active Composer Row

  private var activeComposerRow: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        recipientChip

        if let reason = effectiveSendAvailability.blockReason,
           reason != .sending, reason != .stopping {
          Text(strings.blockLabel(reason))
            .fleetFont(.caption1)
            .foregroundStyle(reason == .broadcastAttachmentsNotAllowed ? CommanderChatPalette.accentError : Color.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }

        Spacer(minLength: 4)

        if hasWorkingSpeakers {
          Button {
            Task { await model.stopAll() }
          } label: {
            Label(strings.stopAllButtonLabel, systemImage: "stop.fill")
              .fleetFont(.caption1, weight: .semibold)
              .foregroundStyle(CommanderChatPalette.accentError)
              .padding(.horizontal, 10)
              .padding(.vertical, 5)
              .background(CommanderChatPalette.accentError.opacity(0.12), in: Capsule())
          }
          .buttonStyle(.plain)
          .disabled(!model.canWrite || model.isStopping || model.isSending)
          .accessibilityIdentifier("commanderStopAllButton")
        }
      }

      if let err = attachmentStore.errorMessage, !err.isEmpty {
        Text(err)
          .fleetFont(.caption1)
          .foregroundStyle(CommanderChatPalette.accentError)
          .accessibilityIdentifier("commanderAttachmentError")
      }

      if !attachmentStore.isEmpty {
        attachmentStripView
      }

      HStack(alignment: .bottom, spacing: 6) {
        if !isBroadcastRecipient && model.attachmentTransport != nil {
          PhotosPicker(
            selection: $pickedPhotoItems,
            maxSelectionCount: max(1, attachmentStore.remainingSlots),
            matching: .images
          ) {
            Image(systemName: "photo.badge.plus")
              .font(.system(size: 15, weight: .semibold))
              .foregroundStyle(.secondary)
              .frame(width: 34, height: 34)
              .frame(minWidth: 38, minHeight: 40)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(!isInputAllowed || !attachmentStore.canAddMore || isSendBusy)
          .accessibilityLabel(AttachmentStrings(isKorean: FleetAppLanguage.isKorean).addImageLabel)
          .accessibilityIdentifier("commanderAttachButton")
        }

        Button {
          withAnimation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion)) {
            showRecipientPicker.toggle()
          }
        } label: {
          Text("@")
            .font(.system(size: 16, weight: .semibold, design: .rounded))
            .foregroundStyle(showRecipientPicker ? CommanderChatPalette.accentIndigo : .secondary)
            .frame(width: 34, height: 34)
            .background(
              showRecipientPicker ? CommanderChatPalette.accentIndigo.opacity(0.14) : Color.clear,
              in: Circle()
            )
            .frame(minWidth: 40, minHeight: 40)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.pickRecipientLabel)
        .accessibilityIdentifier("commanderRecipientPickerToggle")

        ConversationComposerInput(
          text: draftBinding,
          placeholder: strings.composerPlaceholder(for: model.selectedRecipient),
          commitToken: commitToken,
          isEditable: isInputAllowed,
          accessibilityLabel: strings.composerAccessibilityLabel(for: model.selectedRecipient),
          inputAccessibilityIdentifier: "commanderComposerInput",
          dismissAccessibilityIdentifier: "commanderDismissKeyboard",
          onSend: { finalized in
            guard !isSendBusy,
                  let snapshot = Self.captureSendSnapshot(
                    finalized: finalized,
                    model: model,
                    attachmentStore: attachmentStore
                  ) else {
              return
            }
            showRecipientPicker = false
            isPreparingSend = true
            Task {
              defer { isPreparingSend = false }
              _ = await Self.performPreparedSend(
                snapshot: snapshot,
                model: model,
                attachmentStore: attachmentStore
              )
            }
          }
        )
        .frame(maxWidth: .infinity)
        .padding(.vertical, 2)

        Button {
          commitToken &+= 1
        } label: {
          ZStack {
            Circle()
              .fill(CommanderChatPalette.sendButtonFill)
              .frame(width: 34, height: 34)
            if model.isSending {
              ProgressView()
                .controlSize(.small)
                .tint(CommanderChatPalette.sendButtonIcon)
            } else {
              Image(systemName: "arrow.up")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(CommanderChatPalette.sendButtonIcon)
            }
          }
          .opacity(isSendArmed || model.isSending ? 1.0 : 0.45)
          .frame(minWidth: 42, minHeight: 42)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!isSendArmed)
        .accessibilityLabel(strings.sendButtonLabel)
        .accessibilityIdentifier("commanderSendButton")
      }
      .padding(.leading, 4)
      .padding(.trailing, 3)
      .padding(.vertical, 2)
      .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 24, style: .continuous)
          .strokeBorder(capsuleBorder, lineWidth: 1)
      )
    }
  }

  private var attachmentStripView: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        ForEach(attachmentStore.items) { item in
          ZStack(alignment: .topTrailing) {
            if let uiImage = UIImage(data: item.data) {
              Image(uiImage: uiImage)
                .resizable()
                .scaledToFill()
                .frame(width: 52, height: 52)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay {
                  if item.state.isUploading {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                      .fill(Color.black.opacity(0.35))
                    ProgressView().tint(.white).controlSize(.small)
                  } else if item.state.failure != nil {
                    Button {
                      attachmentStore.retryUpload(id: item.id)
                    } label: {
                      RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(Color.red.opacity(0.45))
                        .overlay(Image(systemName: "arrow.clockwise").foregroundStyle(.white))
                    }
                    .buttonStyle(.plain)
                    .disabled(isSendBusy)
                  }
                }
            }
            Button {
              attachmentStore.remove(id: item.id)
            } label: {
              Image(systemName: "xmark.circle.fill")
                .font(.system(size: 16))
                .foregroundStyle(.white, Color.black.opacity(0.65))
            }
            .disabled(isSendBusy)
            .offset(x: 4, y: -4)
            .accessibilityLabel(FleetAppLanguage.isKorean ? "첨부 제거" : "Remove attachment")
          }
        }
      }
      .padding(.vertical, 2)
    }
    .accessibilityIdentifier("commanderAttachmentStrip")
  }

  private var recipientChip: some View {
    Button {
      withAnimation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion)) {
        showRecipientPicker.toggle()
      }
    } label: {
      HStack(spacing: 5) {
        Image(systemName: recipientIcon(model.selectedRecipient))
          .fleetFont(.caption2, weight: .semibold)
        Text(strings.recipientDisplayName(model.selectedRecipient))
          .fleetFont(.caption1, weight: .semibold)
          .lineLimit(1)
        Image(systemName: showRecipientPicker ? "chevron.up" : "chevron.down")
          .font(.system(size: 9, weight: .bold))
      }
      .foregroundStyle(recipientAccentColor(model.selectedRecipient))
      .padding(.horizontal, 10)
      .padding(.vertical, 5)
      .background(recipientAccentColor(model.selectedRecipient).opacity(0.12), in: Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("\(strings.pickRecipientLabel): \(strings.recipientDisplayName(model.selectedRecipient))")
    .accessibilityIdentifier("commanderSelectedRecipientChip")
  }

  private var recipientPickerBar: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 6) {
        ForEach(model.availableRecipients, id: \.self) { recipient in
          let selected = recipient == model.selectedRecipient
          Button {
            model.selectRecipient(recipient)
            withAnimation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion)) {
              showRecipientPicker = false
            }
          } label: {
            HStack(spacing: 4) {
              Image(systemName: recipientIcon(recipient))
                .fleetFont(.caption2)
              Text(strings.recipientDisplayName(recipient))
                .fleetFont(.caption1, weight: selected ? .semibold : .medium)
                .lineLimit(1)
            }
            .foregroundStyle(selected ? .white : .primary)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(
              selected ? CommanderChatPalette.accentIndigo : CommanderChatPalette.elevatedSurface,
              in: Capsule()
            )
            .overlay(
              Capsule().strokeBorder(
                selected ? Color.clear : CommanderChatPalette.hairline,
                lineWidth: 1
              )
            )
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(selected ? .isSelected : [])
          .accessibilityIdentifier("commanderRecipientOption_\(recipientIdentifier(recipient))")
        }
      }
      .padding(.horizontal, 2)
      .padding(.vertical, 2)
    }
    .accessibilityIdentifier("commanderRecipientPicker")
  }

  // MARK: - Per-Target Send & Stop Result Banners

  private func sendResultBanner(_ result: CommanderChatSendResult) -> some View {
    let isWarning = result.allFailed
      || result.commanderNotified == false
      || result.targets.contains { $0.outcome == .failed || $0.outcome == .skipped }
    let tint: Color = result.allFailed
      ? CommanderChatPalette.accentError
      : (isWarning ? CommanderChatPalette.accentAwait : CommanderChatPalette.accentLive)

    return VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .top, spacing: 6) {
        Image(systemName: result.allFailed ? "exclamationmark.circle.fill" : (isWarning ? "exclamationmark.triangle.fill" : "checkmark.circle.fill"))
          .fleetFont(.footnote)
          .foregroundStyle(tint)
          .accessibilityHidden(true)

        VStack(alignment: .leading, spacing: 3) {
          if result.errorMessage != nil {
            Text(result.blockReason.map(strings.blockLabel) ?? strings.deliveryUnconfirmed)
              .fleetFont(.footnote, weight: .medium)
              .foregroundStyle(tint)
              .fixedSize(horizontal: false, vertical: true)
          } else if case .commodore = result.recipient, result.hasAnySuccess {
            Text(strings.sentToCommodoreNotice)
              .fleetFont(.footnote, weight: .medium)
              .foregroundStyle(tint)
          }

          if result.commanderNotified == false {
            Text(strings.commanderNotifiedWarning)
              .fleetFont(.footnote, weight: .medium)
              .foregroundStyle(CommanderChatPalette.accentAwait)
              .fixedSize(horizontal: false, vertical: true)
          }

          if !result.targets.isEmpty {
            targetOutcomesList(result.targets)
          }
        }

        Spacer(minLength: 4)

        Button {
          model.clearSendFeedback()
        } label: {
          Image(systemName: "xmark")
            .font(.caption2.weight(.bold))
            .foregroundStyle(.secondary)
            .frame(width: 24, height: 24)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.dismissFeedback)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(tint.opacity(0.10), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(tint.opacity(0.28), lineWidth: 1)
    )
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("commanderSendResultBanner")
  }

  private func stopResultBanner(_ result: CommanderChatStopResult) -> some View {
    let hasFailure = result.errorMessage != nil || result.targets.contains { $0.outcome == .failed }
    let tint: Color = hasFailure ? CommanderChatPalette.accentError : CommanderChatPalette.accentIndigo

    return HStack(alignment: .top, spacing: 6) {
      Image(systemName: "stop.circle.fill")
        .fleetFont(.footnote)
        .foregroundStyle(tint)
        .accessibilityHidden(true)

      VStack(alignment: .leading, spacing: 3) {
        if result.errorMessage != nil {
          Text(strings.stopUnconfirmed)
            .fleetFont(.footnote, weight: .medium)
            .foregroundStyle(tint)
            .fixedSize(horizontal: false, vertical: true)
        }
        if !result.targets.isEmpty {
          targetOutcomesList(result.targets)
        }
      }

      Spacer(minLength: 4)

      Button {
        model.clearSendFeedback()
      } label: {
        Image(systemName: "xmark")
          .font(.caption2.weight(.bold))
          .foregroundStyle(.secondary)
          .frame(width: 24, height: 24)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(strings.dismissFeedback)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(tint.opacity(0.10), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(tint.opacity(0.28), lineWidth: 1)
    )
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("commanderStopResultBanner")
  }

  private func targetOutcomesList(_ targets: [CommanderChatTargetResult]) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      ForEach(targets) { target in
        let name = displayNameForTarget(target.targetId)
        let outcomeText = strings.targetOutcomeLabel(target.outcome)
        let detail = strings.targetReason(target.reason).map { " (\($0))" } ?? ""
        HStack(spacing: 4) {
          Circle()
            .fill(outcomeColor(target.outcome))
            .frame(width: 6, height: 6)
            .accessibilityHidden(true)
          Text("\(name): \(outcomeText)\(detail)")
            .fleetFont(.caption1)
            .foregroundStyle(.primary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
  }

  private func displayNameForTarget(_ targetId: String) -> String {
    if targetId == objective.id { return strings.commanderRole }
    if let member = objective.members.first(where: { $0.id == targetId }) {
      return member.role
    }
    if targetId == objective.commodoreId { return strings.commodoreRole }
    return strings.unknownRecipient
  }

  private func outcomeColor(_ outcome: CommanderChatTargetOutcome) -> Color {
    switch outcome {
    case .sent, .stopped: return CommanderChatPalette.accentLive
    case .skipped: return .secondary
    case .failed: return CommanderChatPalette.accentError
    }
  }

  private func statusCapsule(_ message: String, identifier: String) -> some View {
    Text(message)
      .fleetFont(.footnote)
      .foregroundStyle(.secondary)
      .multilineTextAlignment(.center)
      .frame(maxWidth: .infinity)
      .padding(.vertical, 10)
      .padding(.horizontal, 14)
      .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(capsuleBorder, lineWidth: 1))
      .accessibilityIdentifier(identifier)
  }

  private func recipientIcon(_ recipient: CommanderChatRecipient) -> String {
    switch recipient {
    case .commander: return "person.fill"
    case .member: return "person"
    case .all: return "person.2.fill"
    case .commodore: return "star.fill"
    }
  }

  private func recipientAccentColor(_ recipient: CommanderChatRecipient) -> Color {
    switch recipient {
    case .commodore: return CommanderChatPalette.accentAwait
    case .all: return CommanderChatPalette.accentLive
    default: return CommanderChatPalette.accentIndigo
    }
  }

  private func recipientIdentifier(_ recipient: CommanderChatRecipient) -> String {
    switch recipient {
    case .commander: return "commander"
    case let .member(id, _): return "member_\(id)"
    case .all: return "all"
    case let .commodore(id, _): return "commodore_\(id)"
    }
  }

  private var capsuleBackground: Color {
    Color(white: colorScheme == .dark ? 44.0 / 255.0 : 1.0)
  }

  private var capsuleBorder: Color {
    Color(white: colorScheme == .dark ? 61.0 / 255.0 : 211.0 / 255.0)
  }
}

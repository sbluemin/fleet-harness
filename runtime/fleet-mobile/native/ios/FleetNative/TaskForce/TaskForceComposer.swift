import SwiftUI

struct TaskForceComposerView: View {
  @ObservedObject var viewModel: TaskForceRoomViewModel
  let memberNames: [String: String]
  let avatarBook: [String: MongleLook]
  let strings: TaskForceStrings
  @ObservedObject var editor: ReferenceEditorState
  let jumpToUnread: () -> Void
  let onDidSend: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  @State private var expandFailedOriginal = false
  private var shared: ConversationStrings { ConversationStrings(language: strings.isKorean ? .ko : .en) }
  private var slots: Int { max(0, AttachmentLimits.default.maxCount - viewModel.draftImages.count) }
  @State private var noText = false
  @State private var pickingImage = false
  @State private var preview: AttachmentDraftItem?
  private var attachmentStrings: AttachmentStrings { AttachmentStrings(isKorean: strings.isKorean) }
  @ScaledMetric(relativeTo: .body) private var fontSize: CGFloat = 16
  @Environment(\.fleetFontScale) private var fleetFontScale

  private var candidates: [ComposerCandidate] {
    members.map { id in
      ComposerCandidate(id: id, name: TaskForceStrings.resolvedName(
        for: id, directory: memberNames, fallback: strings.commodoreFallback), label: disambiguatedName(id))
    }
  }

  private var names: [String: String] {
    Dictionary(uniqueKeysWithValues: candidates.map { ($0.id, $0.name) })
  }

  private func submit() {
    if let final = editor.finalizeForSend() { viewModel.document = final }
    guard viewModel.canSubmitDraft else { return }
    Task { await viewModel.send(names: names); onDidSend() }
  }

  private var members: [String] { viewModel.currentMemberIds }
  private var accent: ConversationAccent { ConversationAccent(tone: nil, dark: colorScheme == .dark) }
  private var capsuleBackground: Color {
    FleetPalette.capsule
      .opacity(colorScheme == .dark ? 0.92 : 0.94)
  }
  private var capsuleBorder: Color {
    FleetPalette.capsuleRim
  }

  private func disambiguatedName(_ id: String) -> String {
    TaskForceStrings.disambiguatedLabel(
      for: id, memberIds: members, directory: memberNames, fallback: strings.commodoreFallback
    )
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let failed = viewModel.failedSend, !viewModel.hasStaleMentions {
        failedBanner(failed)
      } else if viewModel.canSendPermission, let errorText = currentErrorText {
        HStack(alignment: .top, spacing: 6) {
          Image(systemName: "exclamationmark.circle.fill").font(.footnote).foregroundStyle(FleetPalette.coral)
          Text(errorText).fleetFont(.footnote).foregroundStyle(FleetPalette.coral).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 4)
        .accessibilityIdentifier("taskforceSendError")
      }

      if !viewModel.canSendPermission {
        Text(strings.readOnlyHint)
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.secondary)
          .frame(maxWidth: .infinity, alignment: .center)
          .padding(.vertical, 10)
          .padding(.horizontal, 14)
          .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 25, style: .continuous))
          .overlay(RoundedRectangle(cornerRadius: 25, style: .continuous).strokeBorder(capsuleBorder, lineWidth: 1))
      } else {
        ReferenceSuggestions(state: editor, candidates: candidates, excluded: viewModel.document.ids) { id in
          TaskForceMemberAvatar(commodoreId: id, avatarBook: avatarBook, size: 28)
        }
        inputRow
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 6)
    .padding(.bottom, 6)
  }

  private var currentErrorText: String? {
    guard let error = viewModel.sendError else { return nil }
    switch error {
    case .staleRecipients(let ids): return strings.staleRecipientBlocked(names: ids.map(disambiguatedName))
    case .uncertain: return strings.unconfirmedSend
    case .failed, .invalid: return strings.sendFailedPreserved
    case .readOnly: return strings.readOnlyHint
    case .unavailable: return strings.unavailableRoom
    }
  }

  private func failedBanner(_ failed: TaskForceRoomViewModel.FailedSend) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(failed.uncertain ? strings.unconfirmedSend : strings.sendFailedPreserved)
          .fleetFont(.footnote).foregroundStyle(FleetPalette.coral)
        Spacer(minLength: 8)
        Button(expandFailedOriginal ? strings.close : strings.viewOriginal) {
          expandFailedOriginal.toggle()
        }
        .fleetFont(.footnote, weight: .medium)
      }
      if expandFailedOriginal {
        ConversationQuoteList(quotes: failed.content.quotes, strings: shared, ink: FleetPalette.text)
        Text(verbatim: failed.text)
          .fleetFont(.footnote).textSelection(.enabled).padding(8)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
          .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(MobileHomePalette.hairline, lineWidth: 1))
        HStack(spacing: 12) {
          Button(strings.sendAgain) {
            expandFailedOriginal = false
            Task { await viewModel.retryFailedSend(names: names); onDidSend() }
          }
          .fleetFont(.footnote, weight: .semibold)
          .disabled(viewModel.pendingSend != nil || !Set(failed.mentions).isSubset(of: members))
          Button(strings.discardOriginal, role: .destructive) {
            expandFailedOriginal = false
            viewModel.discardFailedSend()
          }
          .fleetFont(.footnote)
        }
      }
    }
    .padding(.horizontal, 4)
  }

  private var inputRow: some View {
    VStack(alignment: .leading, spacing: 6) {
      ConversationQuoteTray(quotes: viewModel.quotes, strings: shared, save: {
        viewModel.quotes.editQuote(id: $0, kind: $1, note: $2)
      }, remove: { id in viewModel.quotes.removeAll { $0.id == id } })
      if let imgErr = viewModel.imageError, !imgErr.isEmpty {
        Text(imgErr)
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.coral)
          .padding(.horizontal, 4)
          .accessibilityIdentifier("taskforceImageError")
      }
      if !viewModel.draftImages.isEmpty {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            ForEach(viewModel.draftImages) { item in
              ZStack(alignment: .topTrailing) {
                if let uiImage = AttachmentWire.decodeDownsampledImage(from: item.data, maxPixelSize: 240) {
                  Image(uiImage: uiImage)
                    .resizable()
                    .scaledToFill()
                    .frame(width: 56, height: 56)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .onTapGesture { preview = item }
                    .accessibilityAddTraits(.isButton)
                    .accessibilityLabel(attachmentStrings.imagePreviewTitle)
                } else {
                  RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(FleetPalette.panel)
                    .frame(width: 56, height: 56)
                    .overlay(Image(systemName: "photo").foregroundStyle(FleetPalette.secondary))
                }
                Button {
                  viewModel.removeDraftImage(id: item.id)
                } label: {
                  Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 18))
                    .foregroundStyle(.white, Color.black.opacity(0.65))
                }
                .offset(x: 4, y: -4)
                .accessibilityLabel(FleetAppLanguage.isKorean ? "이미지 제거" : "Remove image")
              }
            }
          }
          .padding(.horizontal, 2)
          .padding(.top, 4)
        }
        .accessibilityIdentifier("taskforceDraftImagesStrip")
      }

      let isArmed = viewModel.canSubmitDraft

      VStack(spacing: 0) {
        TaskforceComposerTray(viewModel: viewModel, strings: strings, name: disambiguatedName, jump: jumpToUnread)
        HStack(alignment: .bottom, spacing: 0) {
          if viewModel.canSendPermission {
            Menu {
              Button { pickingImage = true } label: { Label(shared.attachImage, systemImage: "photo") }
                .disabled(slots == 0)
              Button {
                if let text = UIPasteboard.general.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                  viewModel.quotes.attach(ConversationQuote(excerpt: text, sourceLabel: shared.clipboardLabel))
                } else { noText = true }
              } label: { Label(shared.attachQuote, systemImage: "text.quote") }
            } label: {
              Image(systemName: "plus")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(Color.primary)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel(shared.composerMenuLabel)
            .accessibilityIdentifier("taskforceAttachButton")
          }

          Button { editor.startReference() } label: {
            Image(systemName: "at")
              .font(.system(size: 18, weight: .medium))
              .frame(width: 40, height: 44).contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(members.isEmpty)
          .accessibilityLabel(strings.mentionPickerTitle)
          .accessibilityIdentifier("taskforceMentionButton")

          ReferenceTextView(
            document: $viewModel.document, state: editor, candidates: candidates,
            avatar: { id in AnyView(TaskForceMemberAvatar(commodoreId: id, avatarBook: avatarBook, size: 17)) },
            fontSize: fleetFontScale.scaledSize(fontSize), staleLabel: strings.departedBadge,
            identifier: "taskforceComposerField", label: strings.composerAccessibilityLabel, onSend: submit
          )
          .frame(maxWidth: .infinity, minHeight: 44)
          .overlay(alignment: .leading) {
            if viewModel.document.text.isEmpty {
              Text(strings.composerPlaceholder(memberNames: candidates.map(\.name)))
                .font(.system(size: fleetFontScale.scaledSize(fontSize)))
                .foregroundStyle(.secondary).lineLimit(2).minimumScaleFactor(0.82)
                .allowsHitTesting(false)
            }
          }

          if let previous = viewModel.latestPerson {
            let active = viewModel.supersedesSeq != nil
            Button { viewModel.supersedesSeq = active ? nil : previous.seq } label: {
              Image(systemName: "arrow.left.arrow.right")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(active ? Color.accentColor : FleetPalette.secondary)
                .frame(width: 32, height: 32)
                .background(Color.accentColor.opacity(active ? 0.14 : 0), in: Circle())
                .frame(width: 40, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(active ? strings.cancelReplacement : strings.replace)
            .accessibilityIdentifier("taskforceReplaceButton")
          }

          Button(action: submit) {
            ZStack {
              Circle()
                .fill(accent.button)
                .frame(width: 34, height: 34)
              if viewModel.pendingSend != nil {
                ProgressView()
                  .controlSize(.small)
                  .tint(accent.icon)
              } else {
                Image(systemName: "arrow.up")
                  .font(.system(size: 15, weight: .semibold))
                  .foregroundStyle(accent.icon)
              }
            }
            .opacity(isArmed || viewModel.pendingSend != nil ? 1 : 0.5)
            .animation(reduceMotion ? .easeOut(duration: 0.06) : .spring(duration: 0.22, bounce: 0.0), value: isArmed)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(!isArmed)
          .accessibilityLabel(strings.send)
          .accessibilityIdentifier("taskforceSendButton")
        }
      }
      .padding(.leading, viewModel.canSendPermission ? 4 : 14)
      .padding(.trailing, 2)
      .padding(.vertical, 2)
      .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(capsuleBorder, lineWidth: 1))
    }
    .alert(shared.nothingCopied, isPresented: $noText) { Button(strings.close) {} }
    .modifier(AttachmentInput(isPresented: $pickingImage, slots: slots,
                              strings: attachmentStrings, add: viewModel.addDraftImages))
    .fullScreenCover(item: $preview) { item in
      AttachmentDraftGallery(items: viewModel.draftImages, selected: item,
                             strings: attachmentStrings, replace: viewModel.replaceDraftImage)
    }
  }
}

private struct TaskforceComposerTray: View {
  @ObservedObject var viewModel: TaskForceRoomViewModel
  let strings: TaskForceStrings
  let name: (String) -> String
  let jump: () -> Void

  var body: some View {
    // Delivery queues and silent endings are bookkeeping; only who is at work and what failed is said.
    let statuses = viewModel.memberStatuses.filter { $0.key == .reviewing || $0.key == .failed }
    let unread = viewModel.unreadCount
    if !statuses.isEmpty || viewModel.supersedesSeq != nil || unread > 0 {
      HStack(spacing: 6) {
        if !statuses.isEmpty {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 12) {
              ForEach(TaskForceMemberStatus.allCases, id: \.self) { kind in
                if let ids = statuses[kind] {
                  Text("\(strings.status(kind)) · \(ids.map(name).joined(separator: ", "))")
                    .foregroundStyle(kind == .failed ? FleetPalette.coral : FleetPalette.secondary)
                }
              }
            }
          }
          .scrollBounceBehavior(.basedOnSize)
          .frame(minWidth: 60)
        } else {
          Spacer(minLength: 0)
        }
        if let seq = viewModel.supersedesSeq {
          let excerpt = viewModel.bySeq[seq].map { extractTaskforceExcerpt($0.text, maxChars: 24) } ?? ""
          Button { viewModel.supersedesSeq = nil } label: {
            HStack(spacing: 5) {
              Text(strings.replacing(excerpt.isEmpty ? "#\(seq)" : excerpt)).lineLimit(1)
              Image(systemName: "xmark").font(.caption2.bold())
            }
            .frame(minWidth: 72)
            .padding(.horizontal, 9).padding(.vertical, 6)
            .background(Color.accentColor.opacity(0.12), in: Capsule())
          }
          .accessibilityHint(strings.cancelReplacement)
        }
        if unread > 0 {
          Button(action: jump) {
            Label(strings.unread(unread), systemImage: "arrow.down").fixedSize()
              .padding(.horizontal, 8).padding(.vertical, 6)
              .background(Color.accentColor.opacity(0.12), in: Capsule())
          }
          .accessibilityIdentifier("taskforceJumpUnread")
        }
      }
      .fleetFont(.caption1, weight: .medium)
      .padding(.horizontal, 14).padding(.top, 8)
      .accessibilityIdentifier("taskforceTray")
    }
  }
}

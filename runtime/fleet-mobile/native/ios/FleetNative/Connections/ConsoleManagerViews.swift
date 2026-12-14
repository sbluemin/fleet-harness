import SwiftUI

struct ConsoleMonogramBadge: View {
  let monogram: String
  let toneIndex: Int

  private static let tones: [Color] = [
    Color(red: 0.24, green: 0.49, blue: 0.85),
    Color(red: 0.16, green: 0.58, blue: 0.47),
    Color(red: 0.78, green: 0.43, blue: 0.18),
    Color(red: 0.56, green: 0.35, blue: 0.78),
    Color(red: 0.74, green: 0.26, blue: 0.38),
    Color(red: 0.20, green: 0.54, blue: 0.65),
    Color(red: 0.60, green: 0.50, blue: 0.18),
    Color(red: 0.36, green: 0.42, blue: 0.52),
  ]

  var body: some View {
    let color = Self.tones[abs(toneIndex) % Self.tones.count]
    Text(monogram)
      .font(.system(size: 14, weight: .semibold, design: .rounded))
      .foregroundStyle(.white)
      .frame(width: 38, height: 38)
      .background(color.gradient, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
      .accessibilityHidden(true)
  }
}

struct ConsoleRowView: View {
  let console: ConsoleEntry
  let isActive: Bool
  let isBusy: Bool
  let strings: ConnectionStrings
  let onPrimaryTap: () -> Void
  let onManageTap: () -> Void
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    Group {
      if typeSize.isAccessibilitySize {
        VStack(alignment: .leading, spacing: 6) {
          HStack {
            ConsoleMonogramBadge(monogram: console.monogram, toneIndex: console.toneIndex)
            if isActive {
              Label(strings.currentBadge, systemImage: "checkmark.circle.fill")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Color.accentColor)
            }
            Spacer(minLength: 0)
            manageButton
          }
          Button(action: onPrimaryTap) {
            VStack(alignment: .leading, spacing: 4) {
              Text(console.label).font(.body.weight(.semibold))
              Text(strings.stateLabel(console.state)).font(.caption).foregroundStyle(.secondary)
              if let grade = console.accessGrade, console.state == .ready {
                Text(strings.accessGradeLabel(grade)).font(.caption).foregroundStyle(.secondary)
              }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(isBusy)
          .accessibilityAddTraits(isActive ? .isSelected : [])
        }
      } else {
        compactRow
      }
    }
    .padding(.vertical, 3)
  }

  private var compactRow: some View {
    HStack(spacing: 12) {
      Button(action: onPrimaryTap) {
        HStack(spacing: 12) {
          ConsoleMonogramBadge(monogram: console.monogram, toneIndex: console.toneIndex)

          VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
              Text(console.label)
                .font(.body.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)

              if isActive {
                Text(strings.currentBadge)
                  .font(.caption2.weight(.semibold))
                  .padding(.horizontal, 6)
                  .padding(.vertical, 2)
                  .background(Color.accentColor.opacity(0.14), in: Capsule())
                  .foregroundStyle(Color.accentColor)
              }
            }

            HStack(spacing: 6) {
              Circle()
                .fill(stateColor)
                .frame(width: 7, height: 7)
              Text(strings.stateLabel(console.state))
                .font(.caption)
                .foregroundStyle(.secondary)

              if let grade = console.accessGrade, console.state == .ready {
                Text("·")
                  .font(.caption)
                  .foregroundStyle(.tertiary)
                Text(strings.accessGradeLabel(grade))
                  .font(.caption)
                  .foregroundStyle(.secondary)
              }
            }
          }

          Spacer(minLength: 4)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(isBusy)

      manageButton
    }
  }

  private var manageButton: some View {
    Button(action: onManageTap) {
      Image(systemName: "ellipsis.circle")
        .font(.title3)
        .foregroundStyle(.secondary)
        .frame(minWidth: 44, minHeight: 44)
    }
    .buttonStyle(.plain)
    .disabled(isBusy)
    .accessibilityLabel(strings.moreActions)
    .accessibilityIdentifier("manageConsole_\(console.id)")
  }

  private var stateColor: Color {
    switch console.state {
    case .ready: return .green
    case .closed: return .secondary
    case .unpaired: return .orange
    }
  }
}

/// Action sheet for a saved console, modeled on `ServerActionsSheet` & `ConsoleManagementSurface`.
struct ConsoleActionsSheet: View {
  let console: ConsoleEntry
  let isActive: Bool
  let strings: ConnectionStrings
  @ObservedObject var viewModel: ConsoleSessionViewModel
  let onRequestRepair: () -> Void
  let onDismiss: () -> Void

  @State private var isRenaming = false
  @State private var draftName: String = ""
  @State private var showForgetConfirmation = false

  var body: some View {
    NavigationStack {
      Form {
        Section {
          HStack(spacing: 12) {
            ConsoleMonogramBadge(monogram: console.monogram, toneIndex: console.toneIndex)
            VStack(alignment: .leading, spacing: 3) {
              Text(console.label)
                .font(.headline)
              Text(strings.stateLabel(console.state))
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
          }
          .padding(.vertical, 2)

          if console.state == .closed {
            Text(strings.closedHint)
              .font(.footnote)
              .foregroundStyle(.secondary)
          } else if console.state == .unpaired {
            Text(strings.unpairedHint)
              .font(.footnote)
              .foregroundStyle(.orange)
          }
        }

        if isRenaming {
          Section(strings.renameLabel) {
            TextField(strings.renameLabel, text: $draftName)
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled(true)
              .submitLabel(.done)
              .onSubmit { commitRename() }
              .accessibilityIdentifier("renameConsoleInput")

            HStack {
              Button(strings.cancel) {
                isRenaming = false
              }
              .foregroundStyle(.secondary)

              Spacer()

              Button(strings.save) {
                commitRename()
              }
              .fontWeight(.semibold)
              .disabled(ConsoleLabelSanitizer.sanitize(draftName).isEmpty)
              .accessibilityIdentifier("saveRenameButton")
            }
          }
        } else {
          Section {
            if console.state == .ready {
              if !isActive {
                Button {
                  viewModel.selectConsole(console.id)
                  onDismiss()
                } label: {
                  Label(strings.switchHere, systemImage: "arrow.right.circle")
                }
                .disabled(viewModel.isConnecting)
              }

              Button {
                viewModel.closeConsole(console.id)
                onDismiss()
              } label: {
                Label(strings.closeConnection, systemImage: "pause.circle")
              }
              .disabled(viewModel.isConnecting)
            } else if console.state == .closed {
              Button {
                Task {
                  await viewModel.reopenConsole(console.id)
                }
                onDismiss()
              } label: {
                Label(strings.reconnect, systemImage: "arrow.clockwise.circle")
              }
              .disabled(viewModel.isConnecting)
            }

            if console.state == .unpaired {
              Button {
                onDismiss()
                onRequestRepair()
              } label: {
                Label(strings.repair, systemImage: "qrcode")
              }
            }

            Button {
              draftName = console.label
              isRenaming = true
            } label: {
              Label(strings.rename, systemImage: "pencil")
            }
          }

          Section {
            Button(role: .destructive) {
              showForgetConfirmation = true
            } label: {
              Label(strings.forget, systemImage: "trash")
            }
            .accessibilityIdentifier("forgetConsoleButton")
          }
        }
      }
      .navigationTitle(strings.manageConsole)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.close) {
            onDismiss()
          }
        }
      }
      .alert(
        strings.forgetConfirmTitle(name: console.label),
        isPresented: $showForgetConfirmation
      ) {
        Button(strings.cancel, role: .cancel) {}
        Button(strings.forget, role: .destructive) {
          viewModel.forgetConsole(console.id)
          onDismiss()
        }
      } message: {
        Text(strings.forgetConfirmBody(name: console.label))
      }
    }
  }

  private func commitRename() {
    let cleaned = ConsoleLabelSanitizer.sanitize(draftName)
    guard !cleaned.isEmpty else { return }
    viewModel.renameConsole(console.id, to: cleaned)
    isRenaming = false
  }
}

/// Sheet for adding a new console or re-pairing an unpaired console,
/// modeled on `MobileAddServerSheet`.
struct AddConsoleSheet: View {
  @ObservedObject var viewModel: ConsoleSessionViewModel
  let strings: ConnectionStrings
  let isRepair: Bool
  let onDismiss: () -> Void

  @FocusState private var isInputFocused: Bool
  @State private var showScanner = false

  var body: some View {
    NavigationStack {
      Form {
        Section {
          HStack(spacing: 8) {
            SecureField(
              isRepair ? strings.repairPlaceholder : strings.linkPlaceholder,
              text: $viewModel.linkInput
            )
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled(true)
            .textContentType(.none)
            .submitLabel(.go)
            .focused($isInputFocused)
            .disabled(viewModel.isConnecting)
            .accessibilityIdentifier("sheetJoinLinkInput")
            .onSubmit {
              submit()
            }

            if !viewModel.linkInput.isEmpty && !viewModel.isConnecting {
              Button {
                viewModel.linkInput = ""
                viewModel.connectError = nil
              } label: {
                Image(systemName: "xmark.circle.fill")
                  .foregroundStyle(.secondary)
              }
              .buttonStyle(.plain)
              .accessibilityLabel(strings.clearInput)
            }
          }

          HStack(spacing: 10) {
            PasteButton(payloadType: String.self) { items in
              if let first = items.first?.trimmingCharacters(in: .whitespacesAndNewlines), !first.isEmpty {
                viewModel.linkInput = first
                viewModel.connectError = nil
              }
            }
            .buttonBorderShape(.capsule)
            .disabled(viewModel.isConnecting)

            Button {
              isInputFocused = false
              viewModel.connectError = nil
              showScanner = true
            } label: {
              Label(strings.scanQR, systemImage: "qrcode.viewfinder")
                .font(.subheadline.weight(.medium))
            }
            .buttonStyle(.bordered)
            .buttonBorderShape(.capsule)
            .disabled(viewModel.isConnecting)
            .accessibilityIdentifier("sheetScanQRButton")

            Spacer()
          }
        } footer: {
          Text(strings.pasteFooter)
        }

        if let error = viewModel.connectError {
          Section {
            HStack(alignment: .top, spacing: 10) {
              Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
                .padding(.top, 2)
              Text(error)
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.vertical, 2)
          }
        }

        Section {
          Button {
            submit()
          } label: {
            HStack {
              Spacer()
              if viewModel.isConnecting {
                ProgressView()
                  .padding(.trailing, 6)
                Text(strings.connecting)
                  .fontWeight(.semibold)
              } else {
                Text(isRepair ? strings.repair : strings.addConsole)
                  .fontWeight(.semibold)
              }
              Spacer()
            }
            .padding(.vertical, 4)
          }
          .disabled(!viewModel.canSubmitLink)
          .accessibilityIdentifier("sheetSubmitConnectButton")
        }
      }
      .navigationTitle(isRepair ? strings.repair : strings.addConsole)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.cancel) {
            onDismiss()
          }
        }
      }
      .fullScreenCover(isPresented: $showScanner) {
        QRScannerView(
          strings: strings,
          onScanned: { link in
            showScanner = false
            Task {
              await viewModel.connect(withRawLink: link)
              if viewModel.isConnected {
                onDismiss()
              }
            }
          },
          onCancel: {
            showScanner = false
          }
        )
      }
    }
  }

  private func submit() {
    isInputFocused = false
    Task {
      await viewModel.connect()
      if viewModel.isConnected {
        onDismiss()
      }
    }
  }
}

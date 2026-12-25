import SwiftUI

struct ConsoleMonogramBadge: View {
  let monogram: String

  var body: some View {
    Text(monogram)
      .font(.system(size: 14, weight: .semibold, design: .rounded))
      .foregroundStyle(FleetPalette.inverse)
      .frame(width: 38, height: 38)
      .background(FleetPalette.text, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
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
            ConsoleMonogramBadge(monogram: console.monogram)
            if isActive {
              Label(strings.currentBadge, systemImage: "checkmark.circle.fill")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(FleetPalette.positive)
            }
            Spacer(minLength: 0)
            manageButton
          }
          Button(action: onPrimaryTap) {
            VStack(alignment: .leading, spacing: 4) {
              Text(console.label).font(.body.weight(.semibold))
              Text(strings.stateLabel(console.state)).font(.caption).foregroundStyle(FleetPalette.secondary)
              if let grade = console.accessGrade, console.state == .ready {
                Text(strings.accessGradeLabel(grade)).font(.caption).foregroundStyle(FleetPalette.secondary)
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
          ConsoleMonogramBadge(monogram: console.monogram)

          VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
              Text(console.label)
                .font(.body.weight(.semibold))
                .foregroundStyle(FleetPalette.text)
                .lineLimit(1)

              if isActive {
                Text(strings.currentBadge)
                  .font(.caption2.weight(.semibold))
                  .padding(.horizontal, 6)
                  .padding(.vertical, 2)
                  .background(FleetPalette.positive.opacity(0.14), in: Capsule())
                  .foregroundStyle(FleetPalette.positive)
              }
            }

            HStack(spacing: 6) {
              Circle()
                .fill(stateColor)
                .frame(width: 7, height: 7)
              Text(strings.stateLabel(console.state))
                .font(.caption)
                .foregroundStyle(FleetPalette.secondary)

              if let grade = console.accessGrade, console.state == .ready {
                Text("·")
                  .font(.caption)
                  .foregroundStyle(FleetPalette.tertiary)
                Text(strings.accessGradeLabel(grade))
                  .font(.caption)
                  .foregroundStyle(FleetPalette.secondary)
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
        .foregroundStyle(FleetPalette.secondary)
        .frame(minWidth: 44, minHeight: 44)
    }
    .buttonStyle(.plain)
    .disabled(isBusy)
    .accessibilityLabel(strings.moreActions)
    .accessibilityIdentifier("manageConsole_\(console.id)")
  }

  private var stateColor: Color {
    switch console.state {
    case .ready: return FleetPalette.positive
    case .closed: return .secondary
    case .unpaired: return FleetPalette.warn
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
            ConsoleMonogramBadge(monogram: console.monogram)
            VStack(alignment: .leading, spacing: 3) {
              Text(console.label)
                .font(.headline)
              Text(strings.stateLabel(console.state))
                .font(.footnote)
                .foregroundStyle(FleetPalette.secondary)
            }
          }
          .padding(.vertical, 2)

          if console.state == .closed {
            Text(strings.closedHint)
              .font(.footnote)
              .foregroundStyle(FleetPalette.secondary)
          } else if console.state == .unpaired {
            Text(strings.unpairedHint)
              .font(.footnote)
              .foregroundStyle(FleetPalette.warn)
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
              .foregroundStyle(FleetPalette.secondary)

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
      .scrollContentBackground(.hidden)
      .background(FleetPalette.canvas)
      .tint(FleetPalette.text)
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
        Text(strings.forgetConfirmBody(name: console.label, isActive: isActive))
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
                  .foregroundStyle(FleetPalette.secondary)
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
                .foregroundStyle(FleetPalette.coral)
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
      .scrollContentBackground(.hidden)
      .background(FleetPalette.canvas)
      .tint(FleetPalette.text)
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

/// Devices signed in to the current console. The row appears only when the console reports them.
struct ConsoleDevicesRow: View {
  @ObservedObject var tracker: PresenceDeviceListTracker
  let strings: ConnectionStrings

  var body: some View {
    if let list = tracker.current {
      NavigationLink {
        ConsoleDevicesView(tracker: tracker, strings: strings)
      } label: {
        Text(strings.devicesCount(list.devices.count))
          .fleetText(.body)
          .foregroundStyle(FleetPalette.text)
          .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
      }
      .accessibilityIdentifier("consoleDevicesRow")
    }
  }
}

struct ConsoleDevicesView: View {
  @ObservedObject var tracker: PresenceDeviceListTracker
  let strings: ConnectionStrings
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    List {
      if let list = tracker.current {
        ForEach(list.devices) { device in
          FleetRow(
            title: device.name,
            detail: strings.deviceDetail(isThisDevice: device.id == list.selfId, isOnline: device.state == .online)
          ) {
            Image(systemName: device.kind.symbol)
              .font(.system(size: 18))
              .foregroundStyle(FleetPalette.text)
              .frame(width: 28)
          }
          .listRowInsets(EdgeInsets(top: 0, leading: FleetSpace.s, bottom: 0, trailing: FleetSpace.s))
          .listRowSeparator(.hidden)
          .listRowBackground(Color.clear)
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(device.name)
          .accessibilityValue(
            device.kind.label + ", " + strings.deviceDetail(isThisDevice: device.id == list.selfId, isOnline: device.state == .online)
          )
        }
      }
    }
    .listStyle(.plain)
    .scrollContentBackground(.hidden)
    .background(FleetPalette.canvas)
    .navigationTitle(strings.devicesTitle)
    .navigationBarTitleDisplayMode(.inline)
    .onChange(of: tracker.supported) { _, supported in
      if !supported { dismiss() }
    }
  }
}

private extension PresenceDevice.Kind {
  var symbol: String {
    switch self {
    case .desktop: "desktopcomputer"
    case .browser: "globe"
    case .ios: "iphone"
    case .android: "smartphone"
    }
  }

  var label: String {
    switch self {
    case .desktop: FleetAppLanguage.isKorean ? "데스크톱" : "Desktop"
    case .browser: FleetAppLanguage.isKorean ? "브라우저" : "Browser"
    case .ios: "iOS"
    case .android: "Android"
    }
  }
}

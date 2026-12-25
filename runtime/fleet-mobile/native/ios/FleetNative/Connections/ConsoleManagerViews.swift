import SwiftUI

struct ConsoleRowView: View {
  let console: ConsoleEntry
  let isActive: Bool
  let isBusy: Bool
  let strings: ConnectionStrings
  let onPrimaryTap: () -> Void
  let onManageTap: () -> Void

  /// Ready with full control is the normal state, so only a lost or limited connection is spelled out.
  private var detail: String? {
    if console.state != .ready { return strings.stateLabel(console.state) }
    return console.accessGrade == .monitoring ? strings.accessGradeLabel(.monitoring) : nil
  }

  private var spokenState: String {
    [isActive ? strings.currentBadge : nil, strings.stateLabel(console.state),
     console.state == .ready ? console.accessGrade.map(strings.accessGradeLabel) : nil]
      .compactMap { $0 }.joined(separator: ", ")
  }

  var body: some View {
    HStack(spacing: 0) {
      Button(action: onPrimaryTap) {
        HStack(spacing: FleetSpace.s) {
          VStack(alignment: .leading, spacing: 2) {
            Text(console.label)
              .fleetText(.body, weight: isActive ? .medium : .regular)
              .foregroundStyle(FleetPalette.text)
            if let detail {
              Text(detail)
                .fleetText(.aux)
                .foregroundStyle(console.state == .unpaired ? FleetPalette.warn : FleetPalette.secondary)
            }
          }
          .multilineTextAlignment(.leading)
          Spacer(minLength: 0)
          if isActive {
            Image(systemName: "checkmark")
              .font(.system(size: 16, weight: .medium))
              .foregroundStyle(FleetPalette.text)
          }
        }
        .frame(minHeight: FleetSpace.touch)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(isBusy)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(console.label)
      .accessibilityValue(spokenState)
      .accessibilityAddTraits(isActive ? [.isButton, .isSelected] : .isButton)

      manageButton
    }
  }

  private var manageButton: some View {
    Button(action: onManageTap) {
      Image(systemName: "ellipsis")
        .font(.system(size: 18))
        .foregroundStyle(FleetPalette.secondary)
        .frame(width: FleetSpace.touch, height: FleetSpace.touch)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(isBusy)
    .accessibilityLabel(strings.moreActions)
    .accessibilityIdentifier("manageConsole_\(console.id)")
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
        Group {
        Section {
          VStack(alignment: .leading, spacing: 2) {
            Text(console.label).fleetText(.body, weight: .medium)
            Text(strings.stateLabel(console.state)).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
          }

          if console.state == .closed {
            Text(strings.closedHint)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          } else if console.state == .unpaired {
            Text(strings.unpairedHint)
              .fleetText(.aux)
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
              .fontWeight(.medium)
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
        .listRowBackground(FleetPalette.card)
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
        Group {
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
            .tint(ConsoleSheetIcon.pasteFill)
            .disabled(viewModel.isConnecting)

            Button {
              isInputFocused = false
              viewModel.connectError = nil
              showScanner = true
            } label: {
              Label(strings.scanQR, systemImage: "qrcode.viewfinder")
                .fleetText(.aux, weight: .medium)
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
                .fleetText(.aux)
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
                  .fontWeight(.medium)
              } else {
                Text(isRepair ? strings.repair : strings.addConsole)
                  .fontWeight(.medium)
              }
              Spacer()
            }
            .padding(.vertical, 4)
          }
          .disabled(!viewModel.canSubmitLink)
          .accessibilityIdentifier("sheetSubmitConnectButton")
        }
        }
        .listRowBackground(FleetPalette.card)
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

/// Symbols differ in width, so the rows of the console sheet share one box.
struct ConsoleSheetIcon: View {
  /// The system paste button always writes in white, so its fill stays dark enough in both modes.
  static let pasteFill = Color(white: 0.4)

  let symbol: String

  var body: some View {
    Image(systemName: symbol)
      .resizable()
      .scaledToFit()
      .fontWeight(.medium)
      .frame(width: 20, height: 16)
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
        Label { Text(strings.devicesCount(list.devices.count)).fleetText(.body) } icon: {
          ConsoleSheetIcon(symbol: "laptopcomputer.and.iphone")
        }
        .foregroundStyle(FleetPalette.text)
        .frame(minHeight: 40)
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
    .background(FleetPalette.panel)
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

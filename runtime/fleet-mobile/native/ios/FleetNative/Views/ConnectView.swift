import SwiftUI

struct ConnectView: View {
  @ObservedObject var viewModel: ConsoleSessionViewModel
  var isManagerSheet = false
  @FocusState private var isInputFocused: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.locale) private var locale

  @State private var showScanner = false
  @State private var showAddSheet = false
  @State private var isRepairMode = false
  @State private var managedConsoleId: String? = nil
  @State private var cardAppeared = false

  private var strings: ConnectionStrings { ConnectionStrings(locale: locale.identifier) }

  var body: some View {
    Group {
      if viewModel.consoles.isEmpty {
        emptyPairingView
      } else if !isManagerSheet && (viewModel.isConnecting || viewModel.isConnected) {
        // The root can change while the picker is still animating away. Do not stack two pickers.
        ProgressView(strings.connecting)
      } else {
        consoleManagerNavigationView
      }
    }
    .task {
      await viewModel.restoreOnLaunch()
    }
    .fullScreenCover(isPresented: $showScanner) {
      QRScannerView(
        strings: strings,
        onScanned: { link in
          showScanner = false
          Task { await viewModel.connect(withRawLink: link) }
        },
        onCancel: {
          showScanner = false
        }
      )
    }
    .sheet(isPresented: $showAddSheet, onDismiss: { viewModel.linkInput = "" }) {
      AddConsoleSheet(
        viewModel: viewModel,
        strings: strings,
        isRepair: isRepairMode,
        onDismiss: { showAddSheet = false }
      )
    }
    .sheet(item: Binding(
      get: {
        managedConsoleId.flatMap { id in
          viewModel.consoles.first { $0.id == id }
        }
      },
      set: { managedConsoleId = $0?.id }
    )) { entry in
      ConsoleActionsSheet(
        console: entry,
        isActive: viewModel.activeConsoleId == entry.id && viewModel.isConnected,
        strings: strings,
        viewModel: viewModel,
        onRequestRepair: {
          viewModel.connectError = nil
          isRepairMode = true
          showAddSheet = true
        },
        onDismiss: {
          managedConsoleId = nil
        }
      )
    }
  }

  // MARK: - First-Run Empty View

  private var emptyPairingView: some View {
    GeometryReader { geo in
      ScrollView {
        VStack {
          Spacer(minLength: 24)

          VStack(spacing: 0) {
            Image("FleetIcon")
              .resizable()
              .frame(width: 44, height: 44)
              .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
              .accessibilityHidden(true)

            Text(strings.emptyTitle)
              .fleetText(.title, weight: .medium)
              .foregroundStyle(FleetPalette.text)
              .multilineTextAlignment(.center)
              .fixedSize(horizontal: false, vertical: true)
              .accessibilityAddTraits(.isHeader)
              .padding(.top, FleetSpace.l)

            Text(strings.emptyBody)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
              .multilineTextAlignment(.center)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.top, FleetSpace.s)

            // Access link SecureField
            HStack(spacing: 8) {
              SecureField(strings.linkPlaceholder, text: $viewModel.linkInput)
                .fleetText(.body)
                .foregroundStyle(FleetPalette.text)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled(true)
                .textContentType(.none)
                .submitLabel(.go)
                .focused($isInputFocused)
                .disabled(viewModel.isConnecting)
                .accessibilityIdentifier("joinLinkInput")
                .onSubmit {
                  isInputFocused = false
                  Task { await viewModel.connect() }
                }

              if !viewModel.linkInput.isEmpty && !viewModel.isConnecting {
                Button {
                  viewModel.linkInput = ""
                  viewModel.connectError = nil
                } label: {
                  Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 16))
                    .foregroundStyle(FleetPalette.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(strings.clearInput)
              }
            }
            .padding(.horizontal, FleetSpace.l)
            .frame(minHeight: 52)
            .fleetComposerSurface()
            .padding(.top, FleetSpace.xl)

            PasteButton(payloadType: String.self) { items in
              guard let link = items.first?.trimmingCharacters(in: .whitespacesAndNewlines),
                    !link.isEmpty else { return }
              viewModel.linkInput = link
              viewModel.connectError = nil
              isInputFocused = false
            }
            .buttonBorderShape(.capsule)
            .tint(ConsoleSheetIcon.pasteFill)
            .disabled(viewModel.isConnecting)
            .padding(.top, FleetSpace.m)

            if let error = viewModel.connectError {
              Text(error)
                .fleetText(.aux, weight: .medium)
                .foregroundStyle(FleetPalette.coral)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, FleetSpace.m)
                .accessibilityIdentifier("connectErrorBanner")
            }

            VStack(spacing: FleetSpace.xs) {
              Button {
                isInputFocused = false
                Task { await viewModel.connect() }
              } label: {
                SettingsPrimaryLabel(
                  title: viewModel.isConnecting ? strings.connecting : strings.addConsole,
                  isBusy: viewModel.isConnecting, fills: true
                )
              }
              .buttonStyle(FleetPressButtonStyle(reduceMotion: reduceMotion))
              .disabled(!viewModel.canSubmitLink)
              .accessibilityIdentifier("connectButton")

              Button {
                isInputFocused = false
                viewModel.connectError = nil
                showScanner = true
              } label: {
                Text(strings.scanQR)
                  .fleetText(.body)
                  .foregroundStyle(FleetPalette.text)
                  .frame(maxWidth: .infinity, minHeight: FleetSpace.touch)
                  .contentShape(Rectangle())
              }
              .buttonStyle(FleetPressButtonStyle(reduceMotion: reduceMotion))
              .disabled(viewModel.isConnecting)
              .accessibilityIdentifier("scanQRButton")
            }
            .padding(.top, FleetSpace.xl)
          }
          .padding(.horizontal, FleetSpace.screen)
          .frame(maxWidth: 420)
          .opacity(reduceMotion || cardAppeared ? 1 : 0)

          Spacer(minLength: 24)
        }
        .frame(minWidth: geo.size.width, minHeight: geo.size.height)
      }
      .scrollDismissesKeyboard(.interactively)
    }
    .background(FleetPalette.canvas.ignoresSafeArea())
    .onAppear {
      if reduceMotion {
        cardAppeared = true
      } else if !cardAppeared {
        withAnimation(FleetMotion.appear(false)) {
          cardAppeared = true
        }
      }
    }
  }

  // MARK: - Saved Consoles Manager View

  private var consoleManagerNavigationView: some View {
    NavigationStack {
      List {
        if let error = viewModel.connectError {
          Section {
            HStack(alignment: .top, spacing: 10) {
              Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(FleetPalette.coral)
                .padding(.top, 2)
              Text(error)
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.text)
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.vertical, 2)
            .accessibilityIdentifier("connectErrorBanner")
          }
          .listRowBackground(Color.clear)
          .listRowSeparator(.hidden)
        }

        Section {
          ForEach(viewModel.consoles) { entry in
            ConsoleRowView(
              console: entry,
              isActive: viewModel.activeConsoleId == entry.id && viewModel.isConnected,
              isBusy: viewModel.isConnecting,
              strings: strings,
              onPrimaryTap: {
                handlePrimaryTap(entry)
              },
              onManageTap: {
                managedConsoleId = entry.id
              }
            )
          }
          // A row, not a footer: a plain list paints its footers in the system background.
          if !viewModel.isConnected {
            Text(strings.pasteFooter).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
          }
        }
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)

        Section {
          Button {
            viewModel.connectError = nil
            isRepairMode = false
            showAddSheet = true
          } label: {
            Label { Text(strings.addConsole).fleetText(.body) } icon: { ConsoleSheetIcon(symbol: "plus") }
              .foregroundStyle(FleetPalette.text)
              .frame(minHeight: 40)
          }
          .disabled(viewModel.isConnecting)
          .accessibilityIdentifier("addConsoleButton")

          if isManagerSheet, let session = viewModel.session, session.isValid {
            ConsoleDevicesRow(tracker: session.conversationEvents.presence, strings: strings)
              .id(ObjectIdentifier(session))
          }
        }
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden, edges: .bottom)
      }
      .listStyle(.plain)
      .listSectionSpacing(0)
      .scrollContentBackground(.hidden)
      .background(isManagerSheet ? FleetPalette.panel : FleetPalette.canvas)
      .tint(FleetPalette.text)
      .navigationTitle(strings.consolesTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if viewModel.isConnected {
          ToolbarItem(placement: .topBarTrailing) {
            Button { viewModel.isConsoleManagerPresented = false } label: { Image(systemName: "xmark") }
              .accessibilityLabel(strings.cancel)
          }
        }
      }
    }
  }

  private func handlePrimaryTap(_ entry: ConsoleEntry) {
    switch entry.state {
    case .ready:
      viewModel.selectConsole(entry.id)
    case .closed:
      Task { await viewModel.reopenConsole(entry.id) }
    case .unpaired:
      viewModel.connectError = nil
      isRepairMode = true
      showAddSheet = true
    }
  }
}

private struct FleetPressButtonStyle: ButtonStyle {
  let reduceMotion: Bool

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .opacity(configuration.isPressed ? 0.84 : 1.0)
      .scaleEffect(reduceMotion ? 1.0 : (configuration.isPressed ? 0.98 : 1.0))
      .animation(reduceMotion ? nil : .easeOut(duration: 0.15), value: configuration.isPressed)
  }
}

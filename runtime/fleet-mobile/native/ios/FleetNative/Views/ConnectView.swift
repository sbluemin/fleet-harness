import SwiftUI

struct ConnectView: View {
  @ObservedObject var viewModel: ConsoleSessionViewModel
  var isManagerSheet = false
  @FocusState private var isInputFocused: Bool
  @Environment(\.colorScheme) private var colorScheme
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
        isActive: viewModel.activeConsoleId == entry.id,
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

  // MARK: - First-Run Empty View (Matches 6272638ac ios-before-empty.png)

  private var emptyPairingView: some View {
    GeometryReader { geo in
      ScrollView {
        VStack {
          Spacer(minLength: 24)

          VStack(spacing: 0) {
            // F monogram badge
            Text("F")
              .font(.system(size: 16, weight: .semibold))
              .foregroundStyle(inkColor)
              .frame(width: 44, height: 44)
              .background(monogramFill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
              .accessibilityHidden(true)

            // Large centered title
            Text(strings.emptyTitle)
              .font(.system(size: 28, weight: .bold))
              .foregroundStyle(inkColor)
              .multilineTextAlignment(.center)
              .lineSpacing(3)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.top, 20)

            // Centered guidance copy
            Text(strings.emptyBody)
              .font(.system(size: 15))
              .foregroundStyle(secondaryInkColor)
              .multilineTextAlignment(.center)
              .lineSpacing(3)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.top, 16)

            // Access link SecureField
            HStack(spacing: 8) {
              SecureField(strings.linkPlaceholder, text: $viewModel.linkInput)
                .font(.system(size: 15))
                .foregroundStyle(inkColor)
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
                    .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(strings.clearInput)
              }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 46)
            .background(fieldFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(fieldBorder, lineWidth: 1)
            )
            .padding(.top, 22)

            if let error = viewModel.connectError {
              Text(error)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(dangerColor)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 10)
                .accessibilityIdentifier("connectErrorBanner")
            }

            // Side-by-side Add console & QR buttons
            HStack(spacing: 10) {
              Button {
                isInputFocused = false
                Task { await viewModel.connect() }
              } label: {
                HStack(spacing: 6) {
                  if viewModel.isConnecting {
                    ProgressView()
                      .controlSize(.small)
                      .tint(inverseInkColor)
                  }
                  Text(viewModel.isConnecting ? strings.connecting : strings.addConsole)
                    .font(.system(size: 14, weight: .semibold))
                }
                .foregroundStyle(inverseInkColor)
                .padding(.horizontal, 18)
                .frame(minHeight: 40)
                .background(inverseFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
              }
              .buttonStyle(FleetPressButtonStyle(reduceMotion: reduceMotion))
              .disabled(!viewModel.canSubmitLink)
              .opacity(viewModel.canSubmitLink || viewModel.isConnecting ? 1.0 : 0.45)
              .accessibilityIdentifier("connectButton")

              Button {
                isInputFocused = false
                viewModel.connectError = nil
                showScanner = true
              } label: {
                Text(strings.qrShort)
                  .font(.system(size: 14, weight: .medium))
                  .foregroundStyle(inkColor)
                  .padding(.horizontal, 16)
                  .frame(minHeight: 40)
                  .background(cardFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                  .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                      .stroke(fieldBorder, lineWidth: 1)
                  )
              }
              .buttonStyle(FleetPressButtonStyle(reduceMotion: reduceMotion))
              .disabled(viewModel.isConnecting)
              .accessibilityIdentifier("scanQRButton")
            }
            .padding(.top, 14)
          }
          .padding(.horizontal, 22)
          .padding(.vertical, 28)
          .frame(maxWidth: 420)
          .background(cardFill, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
              .stroke(cardBorder, lineWidth: 1)
          )
          .padding(.horizontal, 18)
          .opacity(reduceMotion || cardAppeared ? 1 : 0)
          .offset(y: reduceMotion || cardAppeared ? 0 : 8)

          Spacer(minLength: 24)
        }
        .frame(minWidth: geo.size.width, minHeight: geo.size.height)
      }
      .scrollDismissesKeyboard(.interactively)
    }
    .background(pageBackground.ignoresSafeArea())
    .onAppear {
      if reduceMotion {
        cardAppeared = true
      } else if !cardAppeared {
        withAnimation(.easeOut(duration: 0.22)) {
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
                .foregroundStyle(dangerColor)
                .padding(.top, 2)
              Text(error)
                .font(.subheadline)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.vertical, 2)
            .accessibilityIdentifier("connectErrorBanner")
          }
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
        } footer: {
          if !viewModel.isConnected { Text(strings.pasteFooter) }
        }

        Section {
          Button {
            viewModel.connectError = nil
            isRepairMode = false
            showAddSheet = true
          } label: {
            Label(strings.addConsole, systemImage: "plus.circle.fill")
              .fontWeight(.medium)
          }
          .disabled(viewModel.isConnecting)
          .accessibilityIdentifier("addConsoleButton")

          Button {
            viewModel.connectError = nil
            showScanner = true
          } label: {
            Label(strings.scanQR, systemImage: "qrcode.viewfinder")
              .fontWeight(.medium)
          }
          .disabled(viewModel.isConnecting)
          .accessibilityIdentifier("scanQRManagerButton")
        }
      }
      .listStyle(.plain)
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

  // MARK: - Palette Tokens (Matching 6272638ac shell/palette.ts)

  private var pageBackground: Color {
    colorScheme == .dark
      ? Color(red: 5 / 255, green: 5 / 255, blue: 5 / 255)
      : Color(red: 245 / 255, green: 245 / 255, blue: 245 / 255)
  }

  private var cardFill: Color {
    colorScheme == .dark
      ? Color(red: 24 / 255, green: 24 / 255, blue: 24 / 255)
      : Color(red: 252 / 255, green: 252 / 255, blue: 252 / 255)
  }

  private var cardBorder: Color {
    colorScheme == .dark ? Color.white.opacity(0.12) : Color.black.opacity(0.10)
  }

  private var monogramFill: Color {
    colorScheme == .dark ? Color.white.opacity(0.12) : Color.black.opacity(0.07)
  }

  private var fieldFill: Color {
    colorScheme == .dark ? Color.white.opacity(0.06) : Color.black.opacity(0.03)
  }

  private var fieldBorder: Color {
    colorScheme == .dark ? Color.white.opacity(0.16) : Color.black.opacity(0.16)
  }

  private var inkColor: Color {
    colorScheme == .dark
      ? Color(red: 245 / 255, green: 245 / 255, blue: 245 / 255)
      : Color(red: 28 / 255, green: 28 / 255, blue: 28 / 255)
  }

  private var secondaryInkColor: Color {
    colorScheme == .dark ? Color.white.opacity(0.62) : Color.black.opacity(0.68)
  }

  private var inverseFill: Color {
    inkColor
  }

  private var inverseInkColor: Color {
    colorScheme == .dark
      ? Color(red: 40 / 255, green: 40 / 255, blue: 40 / 255)
      : .white
  }

  private var dangerColor: Color {
    colorScheme == .dark
      ? Color(red: 230 / 255, green: 103 / 255, blue: 103 / 255)
      : Color(red: 184 / 255, green: 53 / 255, blue: 47 / 255)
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

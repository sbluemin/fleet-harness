import SwiftUI

struct ConnectView: View {
  @ObservedObject var viewModel: ConsoleSessionViewModel
  @FocusState private var isInputFocused: Bool

  var body: some View {
    NavigationStack {
      Form {
        Section {
          VStack(alignment: .leading, spacing: 6) {
            Text("콘솔 연결")
              .font(.title3.weight(.semibold))
            Text("콘솔에서 발급한 일회용 연결 링크를 붙여넣으세요.")
              .font(.footnote)
              .foregroundStyle(.secondary)
          }
          .padding(.vertical, 4)

          HStack(spacing: 8) {
            SecureField("연결 링크 (fleet://join...)", text: $viewModel.linkInput)
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled(true)
              .textContentType(.none)
              .submitLabel(.go)
              .focused($isInputFocused)
              .disabled(viewModel.isConnecting)
              .accessibilityIdentifier("joinLinkInput")
              .onSubmit {
                Task { await viewModel.connect() }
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
              .accessibilityLabel("입력 지우기")
            }
          }

          HStack {
            PasteButton(payloadType: String.self) { strings in
              if let first = strings.first?.trimmingCharacters(in: .whitespacesAndNewlines), !first.isEmpty {
                viewModel.linkInput = first
                viewModel.connectError = nil
              }
            }
            .buttonBorderShape(.capsule)
            .disabled(viewModel.isConnecting)
            .accessibilityIdentifier("pasteLinkButton")

            Spacer()
          }
        } footer: {
          Text("연결 정보는 메모리에만 보관되며 연결을 해제하면 즉시 지워집니다.")
        }

        if let error = viewModel.connectError {
          Section {
            HStack(alignment: .top, spacing: 10) {
              Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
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
          Button {
            isInputFocused = false
            Task { await viewModel.connect() }
          } label: {
            HStack {
              Spacer()
              if viewModel.isConnecting {
                ProgressView()
                  .padding(.trailing, 6)
                Text("연결 중...")
                  .fontWeight(.semibold)
              } else {
                Text("연결")
                  .fontWeight(.semibold)
              }
              Spacer()
            }
            .padding(.vertical, 4)
          }
          .disabled(!viewModel.canSubmitLink)
          .accessibilityIdentifier("connectButton")
        }
      }
      .navigationTitle("Fleet")
      .navigationBarTitleDisplayMode(.large)
    }
  }
}

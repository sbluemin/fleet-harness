import SwiftUI

struct CommodoreListView: View {
  @ObservedObject var viewModel: ConsoleSessionViewModel
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    NavigationStack {
      List {
        if let endpoint = viewModel.connectedEndpoint {
          Section {
            HStack(spacing: 12) {
              Image(systemName: "lock.shield.fill")
                .font(.title3)
                .foregroundStyle(.green)

              VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                  Text(endpoint.label)
                    .font(.headline)
                    .lineLimit(1)

                  if let grade = viewModel.accessGrade {
                    Text(grade.koreanLabel)
                      .font(.caption2.weight(.medium))
                      .padding(.horizontal, 6)
                      .padding(.vertical, 2)
                      .background(Color.accentColor.opacity(0.14), in: Capsule())
                      .foregroundStyle(Color.accentColor)
                  }
                }
              }

              Spacer()
            }
            .padding(.vertical, 2)
          } header: {
            Text("연결된 콘솔")
          }
        }

        if let error = viewModel.listError {
          Section {
            HStack(alignment: .top, spacing: 10) {
              Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
                .padding(.top, 2)
              VStack(alignment: .leading, spacing: 6) {
                Text(error)
                  .font(.subheadline)
                Button("다시 시도") {
                  Task { await viewModel.refresh() }
                }
                .font(.subheadline.weight(.medium))
              }
            }
            .padding(.vertical, 2)
          }
        }

        Section {
          if !viewModel.isConnected || (viewModel.isRefreshing && viewModel.commodores.isEmpty) {
            ProgressView(ConnectionStrings.current.connecting)
              .frame(maxWidth: .infinity)
              .listRowBackground(Color.clear)
          } else if viewModel.commodores.isEmpty {
            ContentUnavailableView {
              Label("사령관이 없습니다", systemImage: "person.2.slash")
            } description: {
              Text("연결된 콘솔에 등록된 사령관이 아직 없습니다.")
            } actions: {
              Button("새로고침") {
                Task { await viewModel.refresh() }
              }
            }
            .listRowBackground(Color.clear)
          } else {
            ForEach(viewModel.commodores) { commodore in
              CommodoreRow(commodore: commodore, avatarBook: viewModel.avatarBook)
            }
          }
        } header: {
          HStack {
            Text("목록")
            Spacer()
            Text("\(viewModel.commodores.count)")
              .font(.caption)
              .foregroundStyle(.secondary)
          }
        } footer: {
          if let updatedAt = viewModel.lastUpdatedAt {
            Text("최근 갱신: \(updatedAt.formatted(date: .omitted, time: .standard))")
          }
        }
      }
      .listStyle(.insetGrouped)
      .navigationTitle("사령관")
      .navigationBarTitleDisplayMode(.large)
      .refreshable {
        await viewModel.refresh()
      }
      .sheet(isPresented: $viewModel.isConsoleManagerPresented) {
        ConnectView(viewModel: viewModel, isManagerSheet: true)
          .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.height(360), .large])
          .presentationDragIndicator(.visible)
      }
      .toolbar {
        ToolbarItem(placement: .principal) {
          Button(action: viewModel.openConsoleManager) {
            HStack(spacing: 5) {
              Text(viewModel.connectedEndpoint?.label ?? ConnectionStrings.current.consolesTitle)
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
              Image(systemName: "chevron.down").font(.caption2)
            }
          }
          .accessibilityIdentifier("consolePicker")
        }
        ToolbarItem(placement: .topBarLeading) {
          Button("연결 해제", role: .destructive) {
            viewModel.disconnect()
          }
          .accessibilityIdentifier("disconnectButton")
        }
        ToolbarItem(placement: .topBarTrailing) {
          Button {
            Task { await viewModel.refresh() }
          } label: {
            if viewModel.isRefreshing {
              ProgressView()
            } else {
              Image(systemName: "arrow.clockwise")
            }
          }
          .disabled(viewModel.isRefreshing)
          .accessibilityLabel("새로고침")
          .accessibilityIdentifier("refreshButton")
        }
      }
    }
  }
}

private struct CommodoreRow: View {
  let commodore: CommodoreSummary
  let avatarBook: [String: MongleLook]

  private var avatarInput: MongleAvatarInput {
    let role = "commodore"
    if let spec = MongleSpec.shared {
      let look = spec.resolveLook(forCommodoreId: commodore.commodoreId, in: avatarBook)
      let preset = spec.preset(forBase: look.base)
      let state = spec.stateName(for: commodore.run.phase)
      let activity = spec.activityName(for: commodore.run, isQuaker: preset.morph > 0)
      return MongleAvatarInput(
        baseId: look.base,
        tone: look.tone,
        role: role,
        state: state,
        activity: activity,
        size: 44
      )
    }
    return MongleAvatarInput(
      baseId: 1,
      tone: nil,
      role: role,
      state: commodore.run.phase == "turn" ? "running" : (commodore.run.phase == "error" || commodore.run.phase == "retrying" ? "error" : "idle"),
      activity: nil,
      size: 44
    )
  }

  var body: some View {
    let status = commodore.statusDisplay
    HStack(alignment: .top, spacing: 12) {
      MongleAvatarView(input: avatarInput)

      VStack(alignment: .leading, spacing: 6) {
        HStack(alignment: .center, spacing: 8) {
          Text(commodore.displayName)
            .font(.body.weight(.semibold))
            .lineLimit(1)

          Spacer(minLength: 8)

          Text(status.text)
            .font(.caption.weight(.medium))
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(toneColor(status.tone).opacity(0.14), in: Capsule())
            .foregroundStyle(toneColor(status.tone))
        }

        if !commodore.theaters.isEmpty {
          HStack(spacing: 4) {
            Image(systemName: "folder")
              .font(.caption2)
            Text("작전 구역 \(commodore.availableTheaterCount)/\(commodore.theaters.count)")
              .font(.caption)
          }
          .foregroundStyle(.secondary)
        }

        if let lastText = commodore.last?.text.trimmingCharacters(in: .whitespacesAndNewlines), !lastText.isEmpty {
          Text(lastText)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .lineLimit(2)
        }
      }
    }
    .padding(.vertical, 4)
  }

  private func toneColor(_ tone: CommodoreSummary.StatusTone) -> Color {
    switch tone {
    case .active: return .green
    case .working: return .blue
    case .warning: return .orange
    case .error: return .red
    case .inactive: return .secondary
    }
  }
}

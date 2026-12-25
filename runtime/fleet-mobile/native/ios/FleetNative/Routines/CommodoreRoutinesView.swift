import SwiftUI

struct CommodoreRoutinesView: View {
  @StateObject private var store: CommodoreRoutinesStore
  @State private var selectedRoutineId: String?
  private let ownsStore: Bool

  init(session: ConsoleSessionHandle, commodoreId: String) {
    _store = StateObject(
      wrappedValue: CommodoreRoutinesStore(session: session, commodoreId: commodoreId)
    )
    ownsStore = true
  }

  /// The Commodore detail screen owns the store so its row shows the enabled count after a toggle here.
  init(store: CommodoreRoutinesStore) {
    _store = StateObject(wrappedValue: store)
    ownsStore = false
  }

  private var selectedRoutine: CommodoreRoutine? {
    guard let selectedRoutineId else { return nil }
    return store.routines.first { $0.id == selectedRoutineId }
  }

  var body: some View {
    Group {
      if store.isLoading && store.snapshot == nil {
        loadingView
      } else if store.snapshot == nil, let errorMessage = store.errorMessage {
        initialErrorView(errorMessage)
      } else {
        contentList
      }
    }
    .navigationTitle(store.strings.title)
    .navigationBarTitleDisplayMode(.inline)
    .onAppear { if ownsStore { store.start() } }
    .onDisappear { if ownsStore { store.stop() } }
    .task {
      if store.snapshot == nil {
        await store.load()
      }
    }
    .sheet(
      isPresented: Binding(
        get: { selectedRoutine != nil },
        set: { presented in
          if !presented { selectedRoutineId = nil }
        }
      )
    ) {
      if let routine = selectedRoutine {
        RoutineDetailSheet(
          routine: routine,
          nextRunAtMs: store.snapshot?.nextRunAtMs(for: routine.id),
          timeZoneIdentifier: store.snapshot?.routineTimeZone,
          isBusy: store.isBusy,
          strings: store.strings,
          onToggle: { enabled in
            let ok = await store.toggle(routine, enabled: enabled)
            if ok { selectedRoutineId = nil }
          },
          onRunNow: {
            let ok = await store.runNow(routine)
            if ok { selectedRoutineId = nil }
          },
          onRemove: {
            let ok = await store.remove(routine)
            if ok { selectedRoutineId = nil }
          }
        )
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
      }
    }
  }

  private var loadingView: some View {
    VStack(spacing: 12) {
      ProgressView()
      Text(store.strings.loading)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private func initialErrorView(_ message: String) -> some View {
    VStack(spacing: 12) {
      Image(systemName: "exclamationmark.triangle")
        .font(.system(size: 28))
        .foregroundStyle(FleetPalette.secondary)
      Text(message)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)
        .multilineTextAlignment(.center)
      Button { Task { await store.load() } } label: { SettingsPrimaryLabel(title: store.strings.retry) }
        .buttonStyle(.plain)
    }
    .padding(24)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private var contentList: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: FleetSpace.xl) {
        if let errorMessage = store.errorMessage {
          banner(errorMessage, color: FleetPalette.coral) { store.errorMessage = nil }
        }
        if let notice = store.notice {
          banner(notice, color: FleetPalette.secondary) { store.notice = nil }
        }

        if store.routines.isEmpty {
          VStack(alignment: .leading, spacing: FleetSpace.s) {
            Text(store.strings.emptyTitle)
              .fleetText(.body)
              .foregroundStyle(FleetPalette.text)
            Text(store.strings.emptyExample)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          }
          .padding(.horizontal, FleetSpace.l)
        } else {
          CardSection {
            ForEach(Array(store.routines.enumerated()), id: \.element.id) { index, routine in
              if index > 0 { SettingsRowLine() }
              RoutineRowView(
                routine: routine,
                scheduleText: RoutinesFormatter.scheduleWord(
                  routine,
                  strings: store.strings,
                  timeZoneIdentifier: store.snapshot?.routineTimeZone
                ),
                isBusy: store.isBusy,
                strings: store.strings,
                onSelect: { selectedRoutineId = routine.id },
                onToggle: { enabled in
                  Task { _ = await store.toggle(routine, enabled: enabled) }
                }
              )
            }
          }
        }
      }
      .padding(.horizontal, FleetSpace.screen)
      .padding(.vertical, FleetSpace.s)
      .frame(maxWidth: 560)
      .frame(maxWidth: .infinity)
    }
    .background(FleetPalette.canvas.ignoresSafeArea())
    .refreshable {
      await store.load(showLoadingIndicator: false)
    }
  }

  private func banner(_ text: String, color: Color, onClose: @escaping () -> Void) -> some View {
    HStack(spacing: FleetSpace.s) {
      Text(text).fleetText(.aux).foregroundStyle(color).frame(maxWidth: .infinity, alignment: .leading)
      Button(action: onClose) {
        Image(systemName: "xmark")
          .font(.system(size: 14, weight: .medium))
          .foregroundStyle(FleetPalette.secondary)
          .frame(width: FleetSpace.touch, height: FleetSpace.touch)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(store.strings.close)
    }
    .padding(.leading, FleetSpace.l)
  }
}

private struct RoutineRowView: View {
  let routine: CommodoreRoutine
  let scheduleText: String
  let isBusy: Bool
  let strings: RoutinesStrings
  let onSelect: () -> Void
  let onToggle: (Bool) -> Void

  var body: some View {
    HStack(spacing: 12) {
      Button(action: onSelect) {
        VStack(alignment: .leading, spacing: 4) {
          Text(routine.name)
            .fleetText(.body)
            .foregroundStyle(routine.enabled ? FleetPalette.text : FleetPalette.secondary)
            .lineLimit(2)
          Text(scheduleText)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)

      Toggle(
        isOn: Binding(
          get: { routine.enabled },
          set: { onToggle($0) }
        )
      ) {
        EmptyView()
      }
      .labelsHidden()
      .toggleStyle(SettingsSwitchStyle())
      .disabled(isBusy)
      .accessibilityLabel("\(routine.name) · \(routine.enabled ? strings.turnOff : strings.turnOn)")
    }
    .cardRow()
  }
}

private struct RoutineDetailSheet: View {
  let routine: CommodoreRoutine
  let nextRunAtMs: Int64?
  let timeZoneIdentifier: String?
  let isBusy: Bool
  let strings: RoutinesStrings
  let onToggle: (Bool) async -> Void
  let onRunNow: () async -> Void
  let onRemove: () async -> Void

  @State private var armedForRemoval = false

  var body: some View {
    List {
      Group {
        Section {
          VStack(alignment: .leading, spacing: 8) {
            Text(routine.name)
              .fleetText(.body, weight: .medium)

            LabeledContent(strings.scheduleLabel) {
              Text(
                RoutinesFormatter.scheduleWord(
                  routine,
                  strings: strings,
                  timeZoneIdentifier: timeZoneIdentifier
                )
              )
              .multilineTextAlignment(.trailing)
            }
            .fleetText(.aux)

            if let timeZoneIdentifier {
              LabeledContent(strings.timeZoneLabel, value: timeZoneIdentifier)
                .fleetText(.aux)
            }

            LabeledContent(strings.nextRunLabel) {
              Text(
                routine.enabled
                  ? RoutinesFormatter.timeWord(
                      nextRunAtMs,
                      strings: strings,
                      timeZoneIdentifier: timeZoneIdentifier
                    )
                  : strings.offLabel
              )
              .multilineTextAlignment(.trailing)
            }
            .fleetText(.aux)

            if let lastRunAtMs = routine.lastRunAtMs {
              LabeledContent(strings.lastRunLabel) {
                Text(
                  RoutinesFormatter.timeWord(
                    lastRunAtMs,
                    strings: strings,
                    timeZoneIdentifier: timeZoneIdentifier
                  )
                )
                .multilineTextAlignment(.trailing)
              }
              .fleetText(.aux)
            }
          }
          .padding(.vertical, 4)
        }

        Section(strings.taskLabel) {
          Text(routine.task)
            .fleetText(.body)
            .textSelection(.enabled)
        }

        Section {
          Button {
            armedForRemoval = false
            Task { await onToggle(!routine.enabled) }
          } label: {
            Label(
              routine.enabled ? strings.turnOff : strings.turnOn,
              systemImage: routine.enabled ? "pause.fill" : "play.fill"
            )
          }
          .disabled(isBusy)

          Button {
            armedForRemoval = false
            Task { await onRunNow() }
          } label: {
            Label(strings.runNow, systemImage: "bolt.fill")
          }
          .disabled(isBusy || !routine.enabled)
        }

        Section {
          Button(role: .destructive) {
            if !armedForRemoval {
              armedForRemoval = true
            } else {
              Task { await onRemove() }
            }
          } label: {
            Label(
              armedForRemoval ? strings.confirmRemove : strings.remove,
              systemImage: "trash"
            )
            .fontWeight(armedForRemoval ? .semibold : .regular)
          }
          .disabled(isBusy)
        }
      }
      .listRowBackground(FleetPalette.card)
    }
    .listStyle(.insetGrouped)
    .fleetFormSurface()
    .onChange(of: routine.id) { _, _ in
      armedForRemoval = false
    }
  }
}

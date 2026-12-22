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
        .fleetFont(.subheadline)
        .foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private func initialErrorView(_ message: String) -> some View {
    VStack(spacing: 12) {
      Image(systemName: "exclamationmark.triangle")
        .font(.system(size: 28))
        .foregroundStyle(.secondary)
      Text(message)
        .fleetFont(.subheadline)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
      Button(store.strings.retry) {
        Task { await store.load() }
      }
      .buttonStyle(.borderedProminent)
    }
    .padding(24)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private var contentList: some View {
    List {
      if let errorMessage = store.errorMessage {
        Section {
          HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.circle.fill")
              .foregroundStyle(.red)
            Text(errorMessage)
              .fleetFont(.footnote)
              .foregroundStyle(.red)
            Spacer(minLength: 4)
            Button {
              store.errorMessage = nil
            } label: {
              Image(systemName: "xmark")
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
          }
        }
      }

      if let notice = store.notice {
        Section {
          HStack(alignment: .top, spacing: 8) {
            Image(systemName: "checkmark.circle.fill")
              .foregroundStyle(.secondary)
            Text(notice)
              .fleetFont(.footnote)
              .foregroundStyle(.secondary)
            Spacer(minLength: 4)
            Button {
              store.notice = nil
            } label: {
              Image(systemName: "xmark")
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
          }
        }
      }

      if store.routines.isEmpty {
        Section {
          VStack(alignment: .leading, spacing: 8) {
            Text(store.strings.emptyTitle)
              .fleetFont(.body)
            Text(store.strings.emptyExample)
              .fleetFont(.footnote)
              .foregroundStyle(.secondary)
          }
          .padding(.vertical, 8)
        }
      } else {
        Section {
          ForEach(store.routines) { routine in
            RoutineRowView(
              routine: routine,
              scheduleText: RoutinesFormatter.scheduleWord(
                routine,
                strings: store.strings,
                timeZoneIdentifier: store.snapshot?.routineTimeZone
              ),
              nextRunText: routine.enabled
                ? RoutinesFormatter.timeWord(
                    store.snapshot?.nextRunAtMs(for: routine.id),
                    strings: store.strings,
                    timeZoneIdentifier: store.snapshot?.routineTimeZone
                  )
                : nil,
              isBusy: store.isBusy,
              strings: store.strings,
              onSelect: { selectedRoutineId = routine.id },
              onToggle: { enabled in
                Task { _ = await store.toggle(routine, enabled: enabled) }
              }
            )
          }
        } header: {
          HStack {
            Text(
              store.strings.countSummary(
                enabled: store.snapshot?.enabledCount ?? 0,
                total: store.routines.count
              )
            )
            Spacer()
            if let tz = store.snapshot?.routineTimeZone {
              Text(tz)
                .font(.caption2)
                .foregroundStyle(.secondary)
            }
          }
        }
      }
    }
    .listStyle(.insetGrouped)
    .refreshable {
      await store.load(showLoadingIndicator: false)
    }
  }
}

private struct RoutineRowView: View {
  let routine: CommodoreRoutine
  let scheduleText: String
  let nextRunText: String?
  let isBusy: Bool
  let strings: RoutinesStrings
  let onSelect: () -> Void
  let onToggle: (Bool) -> Void

  var body: some View {
    HStack(spacing: 12) {
      Button(action: onSelect) {
        VStack(alignment: .leading, spacing: 4) {
          HStack(spacing: 6) {
            Text(routine.name)
              .fleetFont(.body, weight: .medium)
              .foregroundStyle(routine.enabled ? .primary : .secondary)
              .lineLimit(2)
            if !routine.enabled {
              Text(strings.offBadge)
                .font(.caption2.weight(.medium))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(Color.secondary.opacity(0.14), in: Capsule())
            }
          }
          Text(scheduleText)
            .fleetFont(.footnote)
            .foregroundStyle(.secondary)
          if let nextRunText, nextRunText != "—" {
            Text("\(strings.nextRunLabel) · \(nextRunText)")
              .fleetFont(.caption1)
              .foregroundStyle(.tertiary)
          }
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
      .disabled(isBusy)
      .accessibilityLabel("\(routine.name) · \(routine.enabled ? strings.turnOff : strings.turnOn)")
    }
    .padding(.vertical, 4)
    .opacity(routine.enabled ? 1.0 : 0.72)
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
      Section {
        VStack(alignment: .leading, spacing: 8) {
          Text(routine.name)
            .fleetFont(.headline, weight: .semibold)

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
          .fleetFont(.footnote)

          if let timeZoneIdentifier {
            LabeledContent(strings.timeZoneLabel, value: timeZoneIdentifier)
              .fleetFont(.footnote)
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
          .fleetFont(.footnote)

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
            .fleetFont(.footnote)
          }
        }
        .padding(.vertical, 4)
      }

      Section(strings.taskLabel) {
        Text(routine.task)
          .fleetFont(.body)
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
    .listStyle(.insetGrouped)
    .onChange(of: routine.id) { _, _ in
      armedForRemoval = false
    }
  }
}

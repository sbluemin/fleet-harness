import SwiftUI

/// The browser owns the validated board. Opening an inspector does not replace the
/// conversation, create another board subscription, or reset its scroll positions.
struct CommanderChatDestination: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let target: ObjectiveTargetKey
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  var attentionDestination: AttentionDestination? = nil
  var onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)? = nil
  let close: () -> Void
  @Environment(\.scenePhase) private var phase

  var body: some View {
    Group {
      if phase == .active, let session = store.chatSession(for: target), let objective = store.objective(for: target) {
        let entry = attentionDestination?.ledgerScope(on: objective)
        if attentionDestination != nil && entry == nil {
          ObjectiveBlockedStateView(reason: .objectiveRemoved, strings: strings, onReturn: close)
        } else {
          CommanderChatWindow(
            store: store, session: session, objective: objective, avatarBook: avatarBook,
            strings: strings, entry: entry, onArchiveRootRecord: onArchiveRootRecord, back: close
          )
          .id(session.sessionKey + ":" + target.id)
        }
      } else if phase != .active || store.phase == .idle || store.phase == .reconnecting || store.phase == .loading {
        ProgressView()
      } else {
        ObjectiveBlockedStateView(
          reason: store.detailUnavailableReason ?? .objectiveRemoved,
          strings: strings, onReturn: close
        )
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(MobileHomePalette.canvas)
    .environment(\.locale, Locale(identifier: strings.languageCode))
  }
}

private struct CommanderChatWindow: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let session: ConsoleSessionHandle
  let objective: ObjectiveItem
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let entry: CommanderChatLedgerScope?
  let onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)?
  let back: () -> Void
  @State private var appliedEntry = false
  @State private var isArchivingRoot = false
  @State private var archiveInstanceToken = UUID()
  @StateObject private var model: CommanderChatModel
  @State private var inspector: Inspector?
  @State private var activityRevision = 0
  @State private var release: (() -> Void)?

  private struct Inspector: Identifiable {
    let missionId: String?
    var id: String { missionId ?? "info" }
  }

  init(store: ObjectiveBrowserStore, session: ConsoleSessionHandle, objective: ObjectiveItem,
       avatarBook: [String: MongleLook], strings: ObjectiveStrings, entry: CommanderChatLedgerScope?,
       onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)?,
       back: @escaping () -> Void) {
    self.entry = entry
    self.onArchiveRootRecord = onArchiveRootRecord
    self.store = store
    self.session = session
    self.objective = objective
    self.avatarBook = avatarBook
    self.strings = strings
    self.back = back
    _model = StateObject(wrappedValue: CommanderChatModel(
      objective: objective, session: session, commanderLabel: strings.commanderRole,
      commodoreLabel: store.scope?.commodoreName(for: objective.commodoreId) ?? (strings.isKorean ? "사령관" : "Commodore")
    ))
  }

  var body: some View {
    CommanderChatView(model: model, objective: objective, onBack: back, onDetail: { missionId in
      guard store.chatSession(for: objective.targetKey) === session,
            let latest = store.objective(for: objective.targetKey),
            missionId == nil || latest.missions.contains(where: { $0.id == missionId }) else { return }
      inspector = Inspector(missionId: missionId)
    }, avatarBook: avatarBook, inspecting: inspector != nil, onArchiveRoot: onArchiveRootRecord.map { archiveRoot in
      {
        guard !isArchivingRoot, store.chatSession(for: objective.targetKey) === session else { return }
        isArchivingRoot = true
        let instanceToken = archiveInstanceToken
        Task {
          let ok = await archiveRoot(objective.commodoreId, objective.id, objective.title)
          await MainActor.run {
            isArchivingRoot = false
            guard archiveInstanceToken == instanceToken,
                  store.chatSession(for: objective.targetKey) === session else { return }
            if ok { back() }
          }
        }
      }
    })
    .onAppear {
      guard store.chatSession(for: objective.targetKey) === session else { return }
      if !appliedEntry, let entry {
        appliedEntry = true
        model.selectScope(entry)
      }
      model.activate()
      watchParticipants()
    }
    .onChange(of: objective) { previous, current in
      model.updateObjective(current, commodoreAlias: store.scope?.commodoreName(for: current.commodoreId))
      if let id = inspector?.missionId, !current.missions.contains(where: { $0.id == id }) { inspector = nil }
      if previous.members.map(\.id) != current.members.map(\.id) || previous.hasSession != current.hasSession {
        watchParticipants()
        activityRevision &+= 1
      }
    }
    .task(id: activityRevision) {
      guard activityRevision != 0 else { return }
      // Collapse bursts of activity signals; a signal is never journal content.
      await Task.yield()
      guard !Task.isCancelled, store.chatSession(for: objective.targetKey) === session else { return }
      await model.refreshSessions()
    }
    .onDisappear {
      archiveInstanceToken = UUID()
      release?()
      release = nil
      model.deactivate()
    }
    .sheet(item: $inspector) { detail in
      NavigationStack {
        ObjectiveDetailView(store: store, target: objective.targetKey, avatarBook: avatarBook,
          strings: strings, showBackButton: true, onBack: { inspector = nil }, focusMissionId: detail.missionId)
      }
    }
  }

  private func watchParticipants() {
    release?()
    let ids = Set([objective.id] + objective.members.map(\.id))
    release = session.conversationEvents.watchAgents(ids) { activityRevision &+= 1 }
  }
}

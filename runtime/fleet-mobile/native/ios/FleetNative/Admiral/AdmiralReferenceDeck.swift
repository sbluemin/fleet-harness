import SwiftUI

/// Which operations Admiral's `@` offers, following the Console: urgent first, then newest.
enum AdmiralOperationMentions {
  static let maxRecent = 5

  static func recent(_ tasks: [AdmiralTask], nowMs: Int64) -> [AdmiralTask] {
    func urgency(_ task: AdmiralTask) -> Int {
      switch task.effectiveStatus {
      case .attention: return 0
      case .active: return 1
      case .completed, .cancelled, .closed: return 2
      }
    }
    return tasks.filter { $0.isVisibleByDefault(nowMs: nowMs) }.sorted {
      let (a, b) = (urgency($0), urgency($1))
      if a != b { return a < b }
      return $0.createdAt == $1.createdAt ? $0.id < $1.id : $0.createdAt > $1.createdAt
    }
  }

  /// Title hits first, then operations found by description, whoever has the work, or id.
  static func matching(_ query: String, in tasks: [AdmiralTask], delegations: [AdmiralDelegation]) -> [AdmiralTask] {
    let crew = Dictionary(grouping: delegations, by: \.taskId)
    func contains(_ text: String) -> Bool { text.localizedCaseInsensitiveContains(query) }
    let titled = tasks.filter { contains($0.title) }
    let known = Set(titled.map(\.id))
    return titled + tasks.filter { task in
      !known.contains(task.id) && (contains(task.description) || task.id.hasPrefix(query.lowercased())
        || (crew[task.id] ?? []).contains { contains($0.taskforceName ?? $0.commodoreAlias) })
    }
  }

  /// What the editor can still resolve. A picked operation vouches for itself: a past one is in no live list.
  static func candidates(document: ComposerDocument, taskforces: [AdmiralTaskforceInfo]) -> [ComposerCandidate] {
    document.chips.values.filter { $0.reference?.isOperation == true }.sorted { $0.id < $1.id }
      + taskforces.map { ComposerCandidate(.taskforce($0.taskforceId), title: $0.name) }
  }
}

struct AdmiralReferenceAvatar: View {
  let reference: ComposerReference?
  let taskforces: [AdmiralTaskforceInfo]
  let avatarBook: [String: MongleLook]
  let size: CGFloat

  var body: some View {
    switch reference {
    case .operation(_, let emoji):
      Text(emoji).font(.system(size: size * 0.8)).frame(width: size, height: size)
    case .taskforce(let id):
      AdmiralTargetAvatarView(
        commodoreId: nil, taskforceId: id, taskforces: taskforces, avatarBook: avatarBook, size: size
      )
    default:
      Image(systemName: "sparkles")
        .font(.system(size: size * 0.78, weight: .medium))
        .foregroundStyle(FleetPalette.secondary)
        .frame(width: size, height: size)
    }
  }
}

/// `@` rows of both Admiral composers: operations, TaskForces, then past operations from the server.
struct AdmiralReferenceDeck: View {
  @ObservedObject var editor: ReferenceEditorState
  @ObservedObject var store: AdmiralStore
  let query: String
  let document: ComposerDocument
  let avatarBook: [String: MongleLook]
  let strings: AdmiralStrings
  let maxHeight: CGFloat
  let identifier: String

  @State private var found: AdmiralTaskHistoryPage?

  var body: some View {
    let sections = sections.filter { !$0.items.isEmpty }
    // The stack stays while nothing matches yet, so the server search still runs.
    VStack(spacing: 0) {
      if !sections.isEmpty {
        ComposerDeckView(sections: sections, maxHeight: maxHeight)
          .accessibilityIdentifier(identifier)
      }
    }
    .task(id: query) {
      guard !query.isEmpty else {
        found = nil
        return
      }
      try? await Task.sleep(for: .milliseconds(200))
      guard !Task.isCancelled else { return }
      let page = await store.findOperations(query: query)
      if !Task.isCancelled { found = page }
    }
  }

  private var sections: [ComposerDeckSection] {
    let taskforces = store.state?.taskforces ?? []
    let recent = AdmiralOperationMentions.recent(
      store.state?.tasks ?? [], nowMs: Int64(Date().timeIntervalSince1970 * 1000)
    )
    let known = Set(recent.map(\.id))
    let shown = query.isEmpty
      ? Array(recent.prefix(AdmiralOperationMentions.maxRecent))
      : AdmiralOperationMentions.matching(query, in: recent, delegations: store.state?.delegations ?? [])
    let past = query.isEmpty ? [] : AdmiralOperationMentions.matching(
      query, in: (found?.tasks ?? []).filter { !known.contains($0.id) }, delegations: found?.delegations ?? []
    )
    let rooms = taskforces.filter { room in
      query.isEmpty || [room.name, room.topic].contains { $0.localizedCaseInsensitiveContains(query) }
    }
    // Past operations arrive late, so they go last and never push a row away from the finger.
    return [
      ComposerDeckSection(
        id: "operations", title: strings.deckOperations, hint: query.isEmpty ? strings.deckSearchAll : nil,
        items: shown.map(operationItem)
      ),
      ComposerDeckSection(id: "taskforces", title: strings.deckTaskforces, items: rooms.map { room in
        item(.taskforce(room.taskforceId), title: room.name, detail: room.topic)
      }),
      ComposerDeckSection(id: "pastOperations", title: strings.deckPastOperations, items: past.map(operationItem)),
    ]
  }

  private func operationItem(_ task: AdmiralTask) -> ComposerDeckItem {
    item(.operation(id: task.id, emoji: task.emoji), title: task.title, detail: task.description, status: statusLabel(task))
  }

  private func item(
    _ reference: ComposerReference, title: String, detail: String, status: String? = nil
  ) -> ComposerDeckItem {
    ComposerDeckItem(
      id: "admiralRef:\(reference.key)",
      label: title,
      detail: detail.isEmpty ? nil : detail,
      value: document.ids.contains(reference.key) ? strings.deckTaken : status,
      enabled: document.canInsert(reference),
      icon: AnyView(AdmiralReferenceAvatar(
        reference: reference, taskforces: store.state?.taskforces ?? [], avatarBook: avatarBook, size: 26
      ))
    ) {
      editor.select(ComposerCandidate(reference, title: title))
    }
  }

  private func statusLabel(_ task: AdmiralTask) -> String {
    if task.archivedAt != nil { return strings.archivedTag }
    switch task.effectiveStatus {
    case .attention: return strings.delegationDisplayStatusLabel(.waitingInput)
    case .active: return strings.delegationDisplayStatusLabel(.working)
    case .completed: return strings.delegationDisplayStatusLabel(.completed)
    case .cancelled: return strings.delegationDisplayStatusLabel(.cancelled)
    case .closed: return strings.archivedTag
    }
  }
}

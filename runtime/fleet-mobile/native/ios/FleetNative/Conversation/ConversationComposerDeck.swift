import SwiftUI
import UIKit

/// Portrait of whatever a chip or row points at. A target that has a face never falls back to a symbol.
struct ConversationReferenceMark: View {
  let reference: ComposerReference?
  let avatarBook: [String: MongleLook]
  var size: CGFloat = 17

  var body: some View {
    switch reference {
    case .commodore(let id):
      TaskForceMemberAvatar(commodoreId: id, avatarBook: avatarBook, size: size)
    case .taskforce(let id):
      TaskForceMemberAvatar(commodoreId: id, avatarBook: avatarBook, size: size)
    case .objective(let id), .peerObjective(let id, _):
      MongleAvatarView(input: ObjectiveAvatarResolver.commanderInput(
        for: ObjectiveItem(id: id, commodoreId: "", title: ""), book: avatarBook, size: size))
    case .operation(_, let emoji):
      Text(emoji).font(.system(size: size * 0.8)).frame(width: size, height: size)
    case .plugin:
      Image(systemName: "puzzlepiece.extension").font(.system(size: size * 0.78, weight: .medium))
        .frame(width: size, height: size)
    case nil:
      Image(systemName: "doc").font(.system(size: size * 0.78, weight: .medium)).frame(width: size, height: size)
    }
  }
}

extension ComposerCandidate {
  init(_ reference: ComposerReference, title: String, executionMode: String? = nil) {
    self.init(id: reference.key, name: title, label: title, reference: reference, executionMode: executionMode)
  }
}

/// `@` rows for one Commodore's conversation, in the Console's order: this Commodore and its
/// objectives, then its peers. Unfiltered lists stay short; typing searches everything.
struct ConversationReferenceCatalog {
  struct Group {
    let commodore: CommodoreSummary
    let matched: Bool
    let objectives: [ObjectiveItem]
  }

  static let maxCommodores = 3
  static let maxObjectives = 2

  let ownerId: String
  let roster: [CommodoreSummary]
  let objectives: [String: [ObjectiveItem]]

  func groups(query: String) -> (groups: [Group], abbreviated: Bool) {
    let owner = roster.filter { $0.commodoreId == ownerId }
    let peers = roster.filter { $0.commodoreId != ownerId && $0.active }
    let all = owner + peers
    guard query.isEmpty else {
      let groups = all.compactMap { row -> Group? in
        let matched = ([row.displayName] + row.theaters.map(\.label))
          .contains { $0.localizedCaseInsensitiveContains(query) }
        let children = ordered(row.commodoreId).filter { $0.title.localizedCaseInsensitiveContains(query) }
        return matched || !children.isEmpty ? Group(commodore: row, matched: matched, objectives: children) : nil
      }
      return (groups, false)
    }
    var abbreviated = all.count > Self.maxCommodores
    let groups = all.prefix(Self.maxCommodores).map { row in
      let children = ordered(row.commodoreId)
      if children.count > Self.maxObjectives { abbreviated = true }
      return Group(commodore: row, matched: true, objectives: Array(children.prefix(Self.maxObjectives)))
    }
    return (groups, abbreviated)
  }

  private func ordered(_ owner: String) -> [ObjectiveItem] {
    let rows = (objectives[owner] ?? []).filter { $0.commodoreId == owner && $0.isActiveListed }
    func rank(_ item: ObjectiveItem) -> Int {
      item.isDone ? 2 : item.commenced || item.awaitingReview || item.awaitingHandoff ? 0 : 1
    }
    return rows.enumerated().sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }.map(\.element)
  }

  func reference(to objective: ObjectiveItem) -> ComposerReference {
    objective.commodoreId == ownerId
      ? .objective(objective.id) : .peerObjective(id: objective.id, commodoreId: objective.commodoreId)
  }
}

/// The deck above a one-to-one composer: `@` targets and attachments, or `/` commands.
struct ConversationComposerDeck: View {
  @ObservedObject var editor: ReferenceEditorState
  @ObservedObject var host: ConversationHostContext
  let document: ComposerDocument
  let catalog: ConversationReferenceCatalog
  let avatarBook: [String: MongleLook]
  let canAttachImage: Bool
  let maxHeight: CGFloat
  let strings: ConversationStrings
  /// An objective's goal chat talks to the Commodore but does not own its history.
  var isThread = false
  let attachImage: () -> Void
  let attachQuote: () -> Void
  let clearHistory: () -> Void
  let settingFailed: () -> Void

  private enum Page { case commands, model, effort }
  @State private var page = Page.commands

  var body: some View {
    if let token = editor.token {
      let sections = (token.isCommand ? commandSections(token.query) : referenceSections(token.query))
        .filter { !$0.items.isEmpty }
      Group {
        if !sections.isEmpty {
          ComposerDeckView(sections: sections, maxHeight: maxHeight)
            .accessibilityIdentifier(token.isCommand ? "conversationCommandDeck" : "conversationReferenceDeck")
            .padding(.bottom, 6)
            // The veil is still fading in this gap; cover the rows from the deck's rounded corners down.
            .background(alignment: .bottom) { ConversationCanvas.color.frame(height: 24) }
        }
      }
      .onAppear { host.loadCatalog() }
      .onChange(of: token.isCommand) { _, _ in page = .commands }
      .onDisappear { page = .commands }
    }
  }

  private func symbol(_ name: String) -> AnyView {
    AnyView(Image(systemName: name).font(.system(size: 15, weight: .medium)).frame(width: 28, height: 28))
  }

  // MARK: @

  private func referenceSections(_ query: String) -> [ComposerDeckSection] {
    func matches(_ words: String...) -> Bool {
      query.isEmpty || words.contains { $0.localizedCaseInsensitiveContains(query) }
    }
    let taken = Set(document.ids)

    var add: [ComposerDeckItem] = []
    if matches(strings.attachImage, "image photo") {
      add.append(ComposerDeckItem(id: "deckAttachImage", label: strings.attachImage, detail: strings.attachImageDetail,
                                  enabled: canAttachImage, icon: symbol("photo")) {
        editor.consumeToken()
        attachImage()
      })
    }
    if matches(strings.attachQuote, "quote") {
      add.append(ComposerDeckItem(id: "deckAttachQuote", label: strings.attachQuote, detail: strings.attachQuoteDetail,
                                  icon: symbol("text.quote")) {
        editor.consumeToken()
        attachQuote()
      })
    }

    let plugins = host.plugins.filter { matches($0.name, $0.id) }.map { plugin in
      row(.plugin(plugin.id), title: plugin.name, detail: plugin.source, taken: taken)
    }

    let (groups, abbreviated) = catalog.groups(query: query)
    let owners = groups.flatMap { group -> [ComposerDeckItem] in
      let commodore = group.commodore
      let isCurrent = commodore.commodoreId == catalog.ownerId
      var owner = row(.commodore(commodore.commodoreId), title: commodore.displayName,
                      detail: commodore.theaters.map(\.label).joined(separator: " · "), taken: taken)
      if isCurrent { owner.value = strings.deckCurrent }
      // An owner that only frames its matching objectives is context, not a choice.
      if isCurrent || !group.matched { owner.enabled = false }
      return [owner] + group.objectives.map { objective in
        var item = row(
          catalog.reference(to: objective),
          title: objective.title,
          detail: strings.objectiveStatus(objective.flowColumn),
          taken: taken,
          executionMode: objective.executionMode
        )
        item.value = item.value ?? objective.missionProgressText
        item.indented = true
        return item
      }
    }
    let atLimit = !document.canInsert(.commodore("")) && !owners.isEmpty
    return [
      ComposerDeckSection(id: "add", title: strings.deckAdd, items: add),
      ComposerDeckSection(id: "plugins", title: strings.deckPlugins, items: plugins),
      ComposerDeckSection(id: "commodores", title: strings.deckCommodores,
                          hint: atLimit ? strings.deckLimit : abbreviated ? strings.deckSearchHint : nil, items: owners),
    ]
  }

  private func row(
    _ reference: ComposerReference,
    title: String,
    detail: String,
    taken: Set<String>,
    executionMode: String? = nil
  ) -> ComposerDeckItem {
    let isTaken = taken.contains(reference.key)
    return ComposerDeckItem(
      id: "referenceCandidate:" + reference.key, label: title, detail: detail,
      value: isTaken ? strings.deckTaken : nil, enabled: document.canInsert(reference),
      isSwarm: ObjectiveExecutionMode.isSwarm(executionMode),
      icon: AnyView(ConversationReferenceMark(reference: reference, avatarBook: avatarBook, size: 28))
    ) { editor.select(ComposerCandidate(reference, title: title, executionMode: executionMode)) }
  }

  // MARK: /

  private func commandSections(_ query: String) -> [ComposerDeckSection] {
    switch page {
    case .commands:
      func matches(_ name: String) -> Bool { query.isEmpty || name.hasPrefix(query.lowercased()) }
      var settings: [ComposerDeckItem] = []
      if matches("model"), let model = host.model, !host.roster.isEmpty {
        settings.append(ComposerDeckItem(id: "command:model", label: "/model", detail: strings.modelCommandDetail,
                                         value: host.currentRow?.label ?? model, enabled: !host.isSaving, opensMore: true,
                                         icon: symbol("slider.horizontal.3")) { page = .model })
      }
      if matches("effort"), let effort = host.effort {
        settings.append(ComposerDeckItem(id: "command:effort", label: "/effort", detail: strings.effortCommandDetail,
                                         value: strings.effortName(effort), enabled: !host.isSaving, opensMore: true,
                                         icon: symbol("gauge.with.dots.needle.67percent")) { page = .effort })
      }
      let clear = !isThread && matches("clear") ? [
        ComposerDeckItem(id: "command:clear", label: "/clear", detail: strings.clearCommandDetail,
                         icon: symbol("eraser")) {
          editor.consumeToken()
          clearHistory()
        },
      ] : []
      return [
        ComposerDeckSection(id: "commands", title: strings.deckCommands, items: clear),
        ComposerDeckSection(id: "settings", title: strings.deckSettings, items: settings),
      ]
    case .model:
      return host.roster.map { group in
        ComposerDeckSection(id: "model:" + group.id, title: group.label, items: group.rows.map { model in
          ComposerDeckItem(id: "model:" + model.modelId, label: model.label, checked: model.modelId == host.model,
                           icon: symbol("sparkle")) { apply { await host.setModel(model) } }
        })
      }
    case .effort:
      return [ComposerDeckSection(id: "effort", title: "/effort", items: host.efforts.map { effort in
        ComposerDeckItem(id: "effort:" + effort, label: strings.effortName(effort), checked: effort == host.effort,
                         icon: symbol("gauge.with.dots.needle.67percent")) { apply { await host.setEffort(effort) } }
      })]
    }
  }

  private func apply(_ change: @escaping () async -> Bool) {
    editor.consumeToken()
    Task { if await !change() { settingFailed() } }
  }
}

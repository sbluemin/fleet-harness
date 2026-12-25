import SwiftUI
import UIKit

// MARK: - Adaptive Palette

enum ArchiveSearchPalette {
  static let canvas = FleetPalette.canvas
  static let chipFill = FleetPalette.raised
}

struct ArchiveHomeActions {
  let admiral: (() -> Void)?
  let flow: () -> Void
  let attention: (() -> Void)?
  let objective: ((String, String) -> Void)?
  let assembler: ArchiveSearchHomeAssembler

  @MainActor
  func open(_ target: ObjectiveTargetKey, visit: UUID?) {
    guard let objective, let visit, let store = assembler.searchStore, store.visitID == visit,
          store.accessContext.canReadAndAct, store.accessContext.ownsCommodore(target.commodoreId) else { return }
    assembler.dismissOverlayForObjectiveOverlay()
    objective(target.commodoreId, target.objectiveId)
  }
}

extension EnvironmentValues {
  @Entry var archiveSettings: SettingsSessionEnvironment? = nil
  @Entry var archiveHomeActions: ArchiveHomeActions? = nil
  @Entry var openLocalPalette: Binding<Bool>? = nil
}

private func highlightedAttributed(_ label: String, _ query: String) -> AttributedString {
  var text = AttributedString(label)
  let tokens = PaletteMatch.tokens(query)
  guard !tokens.isEmpty, let match = PaletteMatch.match(label, tokens: tokens, partial: true),
        !match.indices.isEmpty else { return text }
  for (offset, index) in text.characters.indices.enumerated() where match.indices.contains(offset) {
    let next = text.characters.index(after: index)
    text[index..<next].backgroundColor = FleetPalette.text.opacity(0.12)
    text[index..<next].inlinePresentationIntent = .stronglyEmphasized
  }
  return text
}

/// One result: what it is, one title, one line that tells it from others of the same name.
private struct SearchResultRow<Lead: View>: View {
  let title: AttributedString
  var detail: AttributedString? = nil
  @ViewBuilder let lead: Lead
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    HStack(spacing: FleetSpace.m) {
      lead.frame(width: 36, height: 36).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(title)
          .fleetText(.body)
          .foregroundStyle(FleetPalette.text)
        if let detail, !detail.characters.isEmpty {
          Text(detail)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
        }
      }
      .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, FleetSpace.m)
    .padding(.vertical, FleetSpace.s)
    .frame(minHeight: 52)
    .contentShape(Rectangle())
  }
}

private struct PaletteShortcut: Identifiable {
  let id: String
  let label: String
  let aliases: [String]
  let icon: String
  let run: @MainActor () -> Void

  @MainActor
  static func matches(
    query: String, strings: ArchiveSearchStrings, settings: SettingsSessionEnvironment?,
    home: ArchiveHomeActions?, visit: UUID?, close: @escaping () -> Void
  ) -> [Self] {
    let input = query.trimmingCharacters(in: .whitespacesAndNewlines)
    let commandsOnly = input.hasPrefix(">")
    let needle = commandsOnly ? String(input.dropFirst()) : input
    let ko = strings.isKorean
    let full = home?.assembler.searchStore.accessContext.canReadAndAct == true
    var rows: [Self] = []
    func add(_ id: String, _ korean: String, _ english: String, _ icon: String,
             command: Bool = true, aliases: [String] = [], action: @escaping @MainActor () -> Void) {
      guard !commandsOnly || command else { return }
      rows.append(Self(id: id, label: ko ? korean : english, aliases: [ko ? english : korean] + aliases,
                       icon: icon) {
        if let home {
          guard let visit, home.assembler.searchStore.visitID == visit,
                home.assembler.searchStore.accessContext.canReadAndAct else { return }
        }
        close()
        action()
      })
    }
    if full, let home {
      if let admiral = home.admiral {
        add("admiral", "제독", "Admiral", "star", command: false, action: admiral)
      }
      add("open-command-board", "플로우 열기", "Open Flow", "square.stack",
          aliases: ["전체 목표", "all objectives", "command board"], action: home.flow)
      let departure = home.assembler.searchStore.pendingReturnDeparture ?? .home
      add("open-archive", "보관함 열기", "Open Archive", "archivebox") {
        _ = home.assembler.presentArchive(from: departure)
      }
      if let attention = home.attention {
        add("attention", "확인 필요 열기", "Open Attention", "bell", action: attention)
      }
    }
    if let settings {
      let root = settings.rootCoordinator
      let generation = root.sessionGeneration
      if root.rootRegistered {
        add("open-settings", "설정 열기", "Open Settings", "gearshape",
            aliases: SettingsStrings.colorModeKeywords + SettingsStrings.fontScaleKeywords + ["기기 외관", "appearance"]) {
          _ = root.openRoot(expectedGeneration: generation)
        }
        for section in root.availableSections where (full || section.id == "help") && section.handler.bodyProvider(for: .phone) != nil {
          let action: @MainActor () -> Void = {
            _ = root.openSection(section.id, expectedGeneration: generation)
          }
          let aliases = section.keywords + ["설정 \(section.title)", "Settings \(section.title)"]
          switch section.id {
          case "whatsnew":
            add(section.id, "새 기능 보기", "What's New", "sparkles", aliases: aliases + [section.title], action: action)
          case "quota:usage":
            add(section.id, "사용량 열기", "Open Usage", "chart.bar", aliases: aliases, action: action)
          case "commodore:models":
            add(section.id, "모델 열기", "Open Models", "cpu", aliases: aliases, action: action)
          default:
            add(section.id, section.title, section.title, "gearshape", command: false, aliases: aliases, action: action)
          }
        }
      }
      for (mode, name) in [(SettingsColorMode.dark, "다크"), (.light, "라이트"), (.system, "시스템")] {
        add("theme-" + mode.rawValue, "테마: " + name, "Switch theme: " + mode.rawValue.capitalized, "circle.lefthalf.filled") {
          guard generation == root.sessionGeneration else { return }
          settings.appearanceStore.setColorMode(mode)
        }
      }
    }
    return PaletteMatch.ranked(rows, query: needle, aliases: true) { [$0.label] + $0.aliases }
  }
}

private struct ShortcutRows: View {
  let rows: [PaletteShortcut]
  let query: String

  var body: some View {
    ForEach(rows) { row in
      Button(action: row.run) {
        SearchResultRow(title: highlightedAttributed(row.label, query.trimmingCharacters(in: CharacterSet(charactersIn: "> ")))) {
          Image(systemName: row.icon).font(.system(size: 18)).foregroundStyle(FleetPalette.text)
        }
      }
      .buttonStyle(FleetRowPressStyle())
      .accessibilityIdentifier("paletteShortcut_\(row.id)")
    }
  }
}

/// Monitoring logins do not own a board or authenticated archive transport.
struct LocalSettingsPalette: View {
  let settings: SettingsSessionEnvironment
  let close: () -> Void
  @State private var query = ""
  @FocusState private var focused: Bool

  var body: some View {
    let strings = ArchiveSearchStrings.current
    let rows = PaletteShortcut.matches(query: query, strings: strings, settings: settings, home: nil, visit: nil, close: close)
    ZStack(alignment: .bottom) {
      ArchiveSearchPalette.canvas.ignoresSafeArea()
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          ShortcutRows(rows: rows, query: query)
          if rows.isEmpty {
            Text(strings.globalSearchEmpty)
              .fleetText(.body)
              .foregroundStyle(FleetPalette.secondary)
              .frame(maxWidth: .infinity)
              .padding(.vertical, FleetSpace.touch)
          }
        }
        .padding(.horizontal, FleetSpace.s)
        .padding(.top, FleetSpace.m)
        .padding(.bottom, 96)
      }
      ArchiveSearchBottomDock(query: $query, placeholder: strings.isKorean ? "설정 검색" : "Search settings",
                              ariaLabel: strings.globalSearchAria, clearLabel: strings.clearLabel,
                              closeLabel: strings.closeLabel, showCloseButton: true, isFocused: $focused, onClose: close)
    }
    .onAppear { focused = true }
  }
}

// MARK: - Global Search Screen

struct GlobalSearchView: View {
  @ObservedObject var store: ArchiveSearchStore
  let embedded: Bool
  let autoFocusOnAppear: Bool

  @Environment(\.archiveSettings) private var settings
  @Environment(\.archiveHomeActions) private var home
  @FocusState private var isSearchFocused: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(store: ArchiveSearchStore, embedded: Bool = false, autoFocusOnAppear: Bool = true) {
    self.store = store
    self.embedded = embedded
    self.autoFocusOnAppear = autoFocusOnAppear
  }

  private var strings: ArchiveSearchStrings { store.strings }

  var body: some View {
    ZStack(alignment: .bottom) {
      ArchiveSearchPalette.canvas.ignoresSafeArea()

      if let reason = store.blockReason {
        ArchiveSearchBlockedView(message: strings.blockMessage(reason))
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        let results = store.globalResults
        let generation = store.interactionGeneration
        let visitID = store.visitID
        let tfGen = store.taskForceDirectoryGeneration
        let tfVisit = store.taskForceDirectoryVisitToken
        let extra = store.supplementalResults
        let commandMode = store.searchKey.query.hasPrefix(">")
        let shortcuts = store.globalFilter == .all || commandMode
          ? PaletteShortcut.matches(query: store.globalQuery, strings: strings, settings: settings, home: home, visit: visitID) {
              home?.assembler.dismissOverlayForObjectiveOverlay()
            } : []

        ScrollView {
          LazyVStack(alignment: .leading, spacing: 0) {
            if !commandMode { filterBar }
            if !results.recentCards.isEmpty {
              recentSection(results.recentCards, generation: generation, visitID: visitID)
            }

            if !shortcuts.isEmpty && !store.searchKey.query.isEmpty {
              ShortcutRows(rows: shortcuts, query: store.globalQuery)
            }

            if !results.commodores.isEmpty || !results.taskForces.isEmpty {
              sectionHeader(strings.filterLabel(.commodore))
              ForEach(results.commodores) { commodore in
                commodoreRow(commodore, generation: generation, visitID: visitID)
              }
              ForEach(results.taskForces) { taskForce in
                taskForceRow(taskForce, generation: generation, visitID: visitID, tfGen: tfGen, tfVisit: tfVisit)
              }
            }

            if !results.conversations.isEmpty || !results.freshClusters.isEmpty {
              sectionHeader(strings.filterLabel(.conversation))
              ForEach(results.conversations) { conversation in
                conversationRow(conversation, generation: generation, visitID: visitID)
              }
              ForEach(results.freshClusters) { cluster in
                freshClusterRow(cluster, generation: generation, visitID: visitID)
              }
            }

            if !results.archivedEntries.isEmpty {
              sectionHeader(strings.filterLabel(.archived))
              ArchiveRowsView(entries: results.archivedEntries, store: store, generation: generation, visitID: visitID, query: store.globalQuery)
            }

            if store.searchKey.query.isEmpty {
              ShortcutRows(rows: shortcuts, query: store.globalQuery)
            }
            if !extra.isEmpty {
              sectionHeader(strings.isKorean ? "추가 목표" : "More objectives")
              ForEach(extra) { row in
                Button {
                  guard visitID == store.visitID, store.supplementalResults.contains(row) else { return }
                  if row.archived && row.done {
                    home?.assembler.coordinator.openArchivedFinishedReadOnly(
                      commodoreId: row.id.commodoreId, objectiveId: row.id.objectiveId)
                  } else {
                    home?.open(row.id, visit: visitID)
                  }
                } label: {
                  let owner = store.data.commodores.first { $0.id == row.id.commodoreId }
                  let status = row.archived ? strings.filterLabel(.archived) : strings.faceLabel(row.done ? .done : .idle)
                  SearchResultRow(
                    title: highlightedAttributed(row.title, store.globalQuery),
                    detail: AttributedString([owner?.displayName, status].compactMap { $0 }.joined(separator: " · "))
                  ) {
                    if let owner {
                      avatar(owner.avatarBaseId, owner.avatarTone, "commodore", "idle")
                    } else {
                      Image(systemName: "checklist").font(.system(size: 18)).foregroundStyle(FleetPalette.text)
                    }
                  }
                }
                .buttonStyle(FleetRowPressStyle())
              }
            }
            if store.globalFilter == .archived && !commandMode && store.data.archiveLoadState != .loaded {
              ArchiveLoadFeedback(store: store)
            } else if !results.hasAnyResults && extra.isEmpty && shortcuts.isEmpty {
              Text(strings.globalSearchEmpty)
                .fleetText(.body)
                .foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.vertical, 36)
                .accessibilityIdentifier("globalSearchEmpty")
            }
          }
          .padding(.horizontal, FleetSpace.s)
          .padding(.top, FleetSpace.s)
          .padding(.bottom, 96)
        }
        .scrollDismissesKeyboard(.interactively)
      }

      VStack(spacing: 8) {
        if let toast = store.toast {
          ArchiveToastBanner(toast: toast, store: store)
            .padding(.horizontal, 16)
        }
        ArchiveSearchBottomDock(
          query: $store.globalQuery,
          placeholder: strings.globalSearchPlaceholder,
          ariaLabel: strings.globalSearchAria,
          clearLabel: strings.clearLabel,
          closeLabel: strings.closeLabel,
          showCloseButton: !embedded,
          isFocused: $isSearchFocused,
          onClose: store.closeToDeparture
        )
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(strings.globalSearchAria)
    .onAppear {
      if autoFocusOnAppear && !embedded && store.blockReason == nil {
        isSearchFocused = true
      }
      Task { await store.refreshArchive() }
    }
    .task(id: store.searchKey) { [key = store.searchKey] in await store.loadSupplementalResults(key) }
    .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: store.globalFilter)
    .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: store.toast?.id)
  }

  private func recentSection(_ cards: [SearchRecentCard], generation: UInt64, visitID: UUID?) -> some View {
    Group {
      sectionHeader(strings.recentHeading)
      ForEach(cards) { card in
        Button {
          store.selectRecentCard(card, expectedGeneration: generation, expectedVisitID: visitID, requireVisit: true)
        } label: {
          SearchResultRow(title: AttributedString(card.title), detail: AttributedString(card.meta)) {
            avatar(card.avatarBaseId, card.avatarTone, card.avatarRole, card.avatarState)
          }
        }
        .buttonStyle(FleetRowPressStyle())
      }
    }
  }

  private var filterBar: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: FleetSpace.xs) {
        ForEach(GlobalSearchFilter.allCases) { filter in
          SettingsChip(title: strings.filterLabel(filter), isSelected: store.globalFilter == filter) {
            store.globalFilter = filter
          }
          .accessibilityIdentifier("globalSearchFilter_\(filter.rawValue)")
        }
      }
    }
    .accessibilityLabel(strings.kindAria)
  }

  private func sectionHeader(_ title: String) -> some View {
    Text(title)
      .fleetText(.aux, weight: .medium)
      .foregroundStyle(FleetPalette.secondary)
      .padding(.horizontal, FleetSpace.m)
      .padding(.top, FleetSpace.l)
      .padding(.bottom, FleetSpace.xs)
      .accessibilityAddTraits(.isHeader)
  }

  private func avatar(_ baseId: Int, _ tone: String?, _ role: String, _ state: String) -> some View {
    MongleAvatarView(input: MongleAvatarInput(baseId: baseId, tone: tone, role: role, state: state, activity: nil, size: 36))
  }

  private func commodoreRow(_ commodore: ArchiveSearchCommodoreInput, generation: UInt64, visitID: UUID?) -> some View {
    let subtitle = (store.searchKey.query.isEmpty ? commodore.previewText : nil)
      ?? (commodore.theaters.isEmpty
        ? strings.noMessageFallback
        : commodore.theaters.map(\.label).joined(separator: " · "))

    return Button {
      store.selectCommodore(id: commodore.commodoreId, expectedGeneration: generation, expectedVisitID: visitID, requireVisit: true)
    } label: {
      SearchResultRow(
        title: highlightedAttributed(commodore.displayName, store.globalQuery),
        detail: highlightedAttributed(subtitle, store.globalQuery)
      ) { avatar(commodore.avatarBaseId, commodore.avatarTone, "commodore", "idle") }
    }
    .buttonStyle(FleetRowPressStyle())
  }

  private func taskForceRow(_ taskForce: ArchiveSearchTaskForceInput, generation: UInt64, visitID: UUID?, tfGen: UUID?, tfVisit: UUID?) -> some View {
    let subtitle = (store.searchKey.query.isEmpty ? taskForce.previewText : nil) ?? taskForce.topic ?? strings.noMessageFallback

    return Button {
      store.selectTaskForce(
        id: taskForce.id,
        expectedGeneration: generation,
        expectedVisitID: visitID,
        requireVisit: true,
        expectedDirectoryGeneration: tfGen,
        expectedDirectoryVisitToken: tfVisit,
        enforceDirectorySnapshot: true
      )
    } label: {
      SearchResultRow(
        title: highlightedAttributed(taskForce.name, store.globalQuery),
        detail: highlightedAttributed(subtitle, store.globalQuery)
      ) { TaskForceAvatarStackView(memberBaseIds: taskForce.memberAvatarBaseIds) }
    }
    .buttonStyle(FleetRowPressStyle())
    .accessibilityValue(strings.taskForceBadge)
  }

  private func conversationRow(_ conversation: ArchiveSearchConversationInput, generation: UInt64, visitID: UUID?) -> some View {
    let subtitle = [conversation.ownerDisplayName, conversation.theaterLabel, strings.faceLabel(conversation.face)]
      .compactMap { $0 }
      .filter { !$0.isEmpty }
      .joined(separator: " · ")

    return Button {
      store.selectObjectiveConversation(
        commodoreId: conversation.commodoreId,
        objectiveId: conversation.objectiveId,
        expectedGeneration: generation,
        expectedVisitID: visitID,
        requireVisit: true
      )
    } label: {
      SearchResultRow(
        title: highlightedAttributed(conversation.title, store.globalQuery),
        detail: highlightedAttributed(subtitle, store.globalQuery)
      ) { avatar(conversation.avatarBaseId, conversation.avatarTone, "commander", conversation.face.rawValue) }
    }
    .buttonStyle(FleetRowPressStyle())
  }

  private func freshClusterRow(_ cluster: ArchiveSearchFreshClusterInput, generation: UInt64, visitID: UUID?) -> some View {
    let subtitle = [cluster.ownerDisplayName, strings.faceLabel(.fresh)]
      .compactMap { $0 }
      .filter { !$0.isEmpty }
      .joined(separator: " · ")

    return Button {
      store.selectFreshCluster(
        commodoreId: cluster.commodoreId,
        objectiveId: cluster.objectiveId,
        expectedGeneration: generation,
        expectedVisitID: visitID,
        requireVisit: true
      )
    } label: {
      SearchResultRow(
        title: highlightedAttributed(cluster.title, store.globalQuery),
        detail: highlightedAttributed(subtitle, store.globalQuery)
      ) { avatar(cluster.avatarBaseId, cluster.avatarTone, "commander", "fresh") }
    }
    .buttonStyle(FleetRowPressStyle())
  }
}

// MARK: - Archive Screen

struct ArchiveListView: View {
  @ObservedObject var store: ArchiveSearchStore
  let embedded: Bool
  let onOpenSearch: (() -> Void)?
  @State private var ownerID: String?
  @State private var age: ArchiveAge = .all
  @State private var selecting = false
  @State private var selected: Set<String> = []

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(store: ArchiveSearchStore, embedded: Bool = false, onOpenSearch: (() -> Void)? = nil) {
    self.store = store
    self.embedded = embedded
    self.onOpenSearch = onOpenSearch
  }

  private var strings: ArchiveSearchStrings { store.strings }

  var body: some View {
    ZStack(alignment: .bottom) {
      ArchiveSearchPalette.canvas.ignoresSafeArea()

      if store.isArchiveSearchOpen {
        ArchiveInSearchView(store: store, embedded: embedded)
      } else {
        VStack(spacing: 0) {
          headerBar

          if let reason = store.blockReason {
            ArchiveSearchBlockedView(message: strings.blockMessage(reason))
              .frame(maxWidth: .infinity, maxHeight: .infinity)
          } else {
            ScrollView {
              VStack(alignment: .leading, spacing: 14) {
                archiveControls
                TimelineView(.periodic(from: .now, by: 60)) { context in
                  archiveGroups(now: context.date)
                }
                Text([retentionLabel, store.archiveBadgeCount == 0 ? strings.archivePhoneOnlyNote : nil]
                  .compactMap { $0 }.joined(separator: "\n"))
                  .fleetText(.aux)
                  .foregroundStyle(FleetPalette.secondary)
                  .padding(.horizontal, FleetSpace.m)
              }
              .padding(.horizontal, FleetSpace.s)
              .padding(.bottom, 88)
            }
          }
        }
      }

      if !store.isArchiveSearchOpen, let toast = store.toast {
        ArchiveToastBanner(toast: toast, store: store)
          .padding(.horizontal, 16)
          .padding(.bottom, 14)
      }
    }
    .task { await store.loadRetention() }
    .onChange(of: store.data.archiveSnapshot?.revision) { _, _ in selected.removeAll() }
    .onChange(of: ownerID) { _, _ in selected.removeAll() }
    .onChange(of: age) { _, _ in selected.removeAll() }
    .onChange(of: store.isArchiveSearchOpen) { _, _ in
      selecting = false
      selected.removeAll()
    }
    .onChange(of: store.retention) { _, retention in
      if case .days = retention { return }
      if age == .expiring { age = .all }
    }
    .onAppear {
      Task { await store.refreshArchive() }
    }
    .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: store.toast?.id)
  }

  private var headerBar: some View {
    FleetTopBar {
      if embedded {
        Color.clear.frame(width: FleetSpace.touch, height: FleetSpace.touch).accessibilityHidden(true)
      } else {
        Button(action: store.closeToDeparture) { FleetBarIcon(symbol: "chevron.left") }
          .buttonStyle(.plain)
          .accessibilityLabel(strings.backLabel)
          .accessibilityIdentifier("archiveBackButton")
      }
    } center: {
      Text(strings.archiveTitle)
        .fleetText(.body, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .accessibilityAddTraits(.isHeader)
        .accessibilityValue("\(store.archiveBadgeCount)")
    } trailing: {
      Button {
        if let onOpenSearch {
          onOpenSearch()
        } else {
          store.openArchiveSearch()
        }
      } label: { FleetBarIcon(symbol: "magnifyingglass") }
      .buttonStyle(.plain)
      .disabled(store.blockReason != nil)
      .accessibilityLabel(strings.archiveSearchAction)
      .accessibilityIdentifier("archiveSearchButton")
    }
  }

  private var retentionLabel: String? {
    let ko = strings.isKorean
    let status: String
    switch store.retention {
    case .unknown: status = ko ? "자동 정리 설정을 확인할 수 없어요." : "Auto-cleanup status unavailable."
    case .loading: return nil
    case .off: status = ko ? "자동 정리 꺼짐" : "Auto-cleanup off"
    case .days(let days): status = ko ? "보관 후 \(days)일 뒤 자동 정리" : "Auto-cleanup after \(days) days"
    }
    return status + (ko ? " · 데스크톱에서 변경" : " · Change on desktop")
  }

  private var archiveControls: some View {
    let ko = strings.isKorean
    let visit = store.visitID
    let revision = store.data.archiveSnapshot?.revision
    let layout = dynamicTypeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
    return layout {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          Picker(ko ? "사령관" : "Commodore", selection: $ownerID) {
            Text(ko ? "전체 사령관" : "All commodores").tag(String?.none)
            ForEach(store.data.commodores) { owner in
              Text(owner.displayName).tag(Optional(owner.id))
            }
          }
          Picker(ko ? "보관 기간" : "Age", selection: $age) {
            Text(strings.filterLabel(.all)).tag(ArchiveAge.all)
            Text(ko ? "30일 이상" : "30+ days").tag(ArchiveAge.old)
            if case .days = store.retention {
              Text(ko ? "곧 만료" : "Expiring soon").tag(ArchiveAge.expiring)
            }
          }
        }
        .pickerStyle(.menu)
        .tint(FleetPalette.text)
      }
      if store.accessContext.canReadAndAct && (store.archiveBadgeCount > 0 || selecting) {
        HStack(spacing: 0) {
          Button(selecting ? (ko ? "취소" : "Cancel") : (ko ? "선택" : "Select")) {
            selecting.toggle()
            selected.removeAll()
          }
          if selecting {
            let ids = selected
            Button("\(strings.archiveRestoreButton) · \(ids.count)") {
              guard let revision else { return }
              Task {
                if await store.restoreBatch(ids: ids, revision: revision, visit: visit), visit == store.visitID {
                  selected.removeAll()
                  selecting = false
                }
              }
            }
            .disabled(ids.isEmpty || revision == nil)
            .accessibilityIdentifier("archiveRestoreSelected")
          }
        }
        .buttonStyle(ArchiveTextButtonStyle())
        .disabled(store.isRestoreBusy)
      }
    }
  }

  @ViewBuilder
  private func archiveGroups(now: Date) -> some View {
    let rows = store.archiveRows.filter {
      (ownerID == nil || $0.commodoreId == ownerID) && age.includes($0, retention: store.retention, now: now)
    }
    let groups = Dictionary(grouping: rows, by: \.commodoreId)
    let owners = store.data.commodores.filter { groups[$0.id] != nil }
    VStack(alignment: .leading, spacing: 0) {
      if store.data.archiveLoadState != .loaded {
        ArchiveLoadFeedback(store: store)
      } else if rows.isEmpty {
        Text(ownerID == nil && age == .all ? strings.archiveEmpty : strings.archiveSearchEmpty)
          .fleetText(.body)
          .foregroundStyle(FleetPalette.secondary)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 40)
          .accessibilityIdentifier("archiveEmpty")
      }
      ForEach(owners) { owner in
        let items = groups[owner.id] ?? []
        let count = items.filter { store.restoredRows[$0.id] == nil }.count
        Text("\(owner.displayName) · \(count)")
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
          .padding(.horizontal, FleetSpace.m)
          .padding(.top, FleetSpace.m)
          .accessibilityAddTraits(.isHeader)
        ArchiveRowsView(entries: items, store: store, generation: store.interactionGeneration,
                        visitID: store.visitID, selection: selecting ? $selected : nil, showsOwner: false)
      }
    }
  }
}

private struct ArchiveLoadFeedback: View {
  @ObservedObject var store: ArchiveSearchStore

  var body: some View {
    VStack(spacing: 12) {
      switch store.data.archiveLoadState {
      case .idle, .loading:
        ProgressView(store.strings.loadingLabel)
      case .failed(let error):
        switch error {
        case .forbidden, .unauthorized, .monitoringBlocked:
          ArchiveSearchBlockedView(message: store.strings.blockMessage(error == .unauthorized ? .unauthorized : .forbidden))
        default:
          Text(store.strings.archiveLoadFailed)
          Button(store.strings.retryLabel) { Task { await store.refreshArchive() } }
            .buttonStyle(ObjectiveSecondaryActionButtonStyle(compact: false))
            .accessibilityIdentifier("archiveRetryButton")
        }
      case .loaded: EmptyView()
      }
    }
    .fleetText(.body)
    .foregroundStyle(FleetPalette.secondary)
    .frame(maxWidth: .infinity)
    .padding(.vertical, 28)
  }
}

// MARK: - Archive-in-Search Screen (`scope = .archive`)

struct ArchiveInSearchView: View {
  @ObservedObject var store: ArchiveSearchStore
  let embedded: Bool

  @FocusState private var isFocused: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(store: ArchiveSearchStore, embedded: Bool = false) {
    self.store = store
    self.embedded = embedded
  }

  private var strings: ArchiveSearchStrings { store.strings }

  var body: some View {
    ZStack(alignment: .bottom) {
      ArchiveSearchPalette.canvas.ignoresSafeArea()

      if let reason = store.blockReason {
        ArchiveSearchBlockedView(message: strings.blockMessage(reason))
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        let entries = store.archiveSearchEntries
        ScrollView {
          VStack(alignment: .leading, spacing: 12) {
            if entries.isEmpty && store.data.archiveLoadState != .loaded {
              ArchiveLoadFeedback(store: store)
            } else if entries.isEmpty {
              Text(strings.archiveSearchEmpty)
                .fleetText(.body)
                .foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 40)
                .accessibilityIdentifier("archiveSearchEmpty")
            } else {
              ArchiveRowsView(entries: entries, store: store, generation: store.interactionGeneration, visitID: store.visitID, query: store.archiveQuery)
            }
          }
          .padding(.horizontal, FleetSpace.s)
          .padding(.top, FleetSpace.s)
          .padding(.bottom, 96)
        }
        .scrollDismissesKeyboard(.interactively)
      }

      VStack(spacing: 8) {
        if let toast = store.toast {
          ArchiveToastBanner(toast: toast, store: store)
            .padding(.horizontal, 16)
        }
        ArchiveSearchBottomDock(
          query: $store.archiveQuery,
          placeholder: strings.archiveSearchPlaceholder,
          ariaLabel: strings.archiveSearchAria,
          clearLabel: strings.clearLabel,
          closeLabel: strings.closeLabel,
          showCloseButton: true,
          isFocused: $isFocused,
          onClose: store.closeArchiveSearch
        )
      }
    }
    .accessibilityLabel(strings.archiveSearchAria)
    .onAppear {
      if store.blockReason == nil {
        isFocused = true
      }
      Task { await store.refreshArchive() }
    }
    .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: store.toast?.id)
  }
}

// MARK: - Shared Archive Rows (Single Restore Lock, Phone-Only Restore)

struct ArchiveRowsView: View {
  let entries: [ArchiveEntryInput]
  @ObservedObject var store: ArchiveSearchStore
  let generation: UInt64
  var visitID: UUID? = nil
  var query: String = ""
  var selection: Binding<Set<String>>? = nil
  /// Off where the list is already grouped by commodore.
  var showsOwner = true

  @Environment(\.archiveHomeActions) private var home
  private var strings: ArchiveSearchStrings { store.strings }

  var body: some View {
    LazyVStack(spacing: 0) {
      ForEach(entries) { entry in
        let owner = showsOwner ? store.data.commodores.first { $0.id == entry.commodoreId }?.displayName : nil
        let detail = [owner, entry.archivedAtMs.map(strings.archivedWhen)].compactMap { $0 }.joined(separator: " · ")
        HStack(spacing: 0) {
          SearchResultRow(title: highlightedAttributed(entry.title, query), detail: highlightedAttributed(detail, query)) {
            MongleAvatarView(input: MongleAvatarInput(
              baseId: entry.avatarBaseId, tone: entry.avatarTone, role: "commander", state: "ended", activity: nil, size: 36
            ))
          }
          .accessibilityElement(children: .combine)
          if let selection, store.accessContext.canReadAndAct, store.restoredRows[entry.id] == nil {
            let checked = selection.wrappedValue.contains(entry.id)
            Button {
              if checked { selection.wrappedValue.remove(entry.id) }
              else { selection.wrappedValue.insert(entry.id) }
            } label: {
              Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                .font(.system(size: 20))
                .foregroundStyle(checked ? FleetPalette.text : FleetPalette.secondary)
                .frame(width: FleetSpace.touch, height: FleetSpace.touch)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(entry.title)
            .accessibilityAddTraits(checked ? .isSelected : [])
            .disabled(store.isRestoreBusy)
          } else if store.accessContext.canReadAndAct {
            actions(entry)
          }
        }
      }
    }
  }

  @ViewBuilder
  private func actions(_ entry: ArchiveEntryInput) -> some View {
    if store.restoredRows[entry.id] == entry, let owner = entry.commodoreId {
      // The way back to the restored work is also the sign that it worked.
      Button(strings.isKorean ? "열기" : "Open") {
        guard store.restoredRows[entry.id] == entry else { return }
        home?.open(ObjectiveTargetKey(commodoreId: owner, objectiveId: entry.rootObjectiveId), visit: visitID)
      }
      .buttonStyle(ArchiveTextButtonStyle())
      .accessibilityValue(strings.isKorean ? "복원됨" : "Restored")
      .accessibilityIdentifier("archiveOpen_\(entry.id)")
    } else if selection == nil {
      Button {
        Task { await store.restore(entry: entry, expectedGeneration: generation, expectedVisitID: visitID, requireVisit: true) }
      } label: {
        if store.restoringTargetId == entry.targetId {
          ProgressView().controlSize(.small).tint(FleetPalette.text)
        } else {
          Text(strings.archiveRestoreButton)
        }
      }
      .buttonStyle(ArchiveTextButtonStyle())
      .disabled(store.isRestoreBusy)
      .accessibilityIdentifier("archiveRestore_\(entry.targetId)")
    }
  }
}

private struct ArchiveTextButtonStyle: ButtonStyle {
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .fleetText(.aux, weight: .medium)
      .foregroundStyle(isEnabled ? FleetPalette.text : FleetPalette.secondary)
      .fixedSize()
      .padding(.horizontal, FleetSpace.m)
      .frame(minWidth: FleetSpace.touch, minHeight: FleetSpace.touch)
      .contentShape(Rectangle())
      .opacity(configuration.isPressed ? 0.6 : 1)
  }
}

// MARK: - Collapsible Archived Finished Section (Read-Only, Per Commodore)

extension EnvironmentValues {
  /// On where the section is the whole screen. Between other lists it stays silent while empty.
  @Entry var archivedFinishedSaysEmpty = false
}

struct ArchivedFinishedSectionView: View {
  let commodoreId: String
  @ObservedObject var store: ArchiveSearchStore
  @State private var isExpanded = false

  @Environment(\.archivedFinishedSaysEmpty) private var saysEmpty
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var strings: ArchiveSearchStrings { store.strings }

  var body: some View {
    let items = store.archivedFinishedItems(for: commodoreId)
    let generation = store.interactionGeneration
    if !items.isEmpty {
      VStack(spacing: 0) {
        Button {
          if reduceMotion {
            isExpanded.toggle()
          } else {
            withAnimation(.easeOut(duration: 0.16)) {
              isExpanded.toggle()
            }
          }
        } label: {
          HStack {
            Text(strings.archivedFinishedHeader(count: items.count))
              .fleetText(.aux, weight: .medium)
              .foregroundStyle(FleetPalette.secondary)
            Spacer(minLength: 8)
            Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
              .font(.system(size: 13, weight: .medium))
              .foregroundStyle(FleetPalette.secondary)
          }
          .padding(.horizontal, FleetSpace.m)
          .frame(minHeight: FleetSpace.touch)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("archivedFinishedToggle_\(commodoreId)")

        if isExpanded {
          ForEach(items) { item in
            Button {
              store.openArchivedFinishedReadOnly(
                commodoreId: item.commodoreId,
                objectiveId: item.objectiveId,
                expectedGeneration: generation
              )
            } label: {
              SearchResultRow(title: AttributedString(item.title), detail: item.detail.map { AttributedString($0) }) {
                MongleAvatarView(input: MongleAvatarInput(
                  baseId: item.avatarBaseId, tone: item.avatarTone, role: "commander", state: "done", activity: nil, size: 36
                ))
              }
            }
            .buttonStyle(FleetRowPressStyle())
            .accessibilityIdentifier("archivedFinishedRow_\(item.objectiveId)")
          }
        }
      }
      .padding(.horizontal, FleetSpace.s)
    } else if saysEmpty {
      FleetEmptyNote(title: strings.archivedFinishedEmpty)
    }
  }
}

// MARK: - Toast Banner

struct ArchiveToastBanner: View {
  let toast: ArchiveToastMessage
  @ObservedObject var store: ArchiveSearchStore

  private var strings: ArchiveSearchStrings { store.strings }

  var body: some View {
    HStack(spacing: 10) {
      Text(messageText)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.text)
        .lineLimit(2)

      Spacer(minLength: 8)

      if case .archivedWithUndo(let receipt) = toast.kind, store.accessContext.canReadAndAct {
        let generation = store.interactionGeneration
        Button(strings.undoLabel) {
          Task {
            _ = await store.undoRootArchive(
              commodoreId: receipt.commodoreId,
              targetId: receipt.targetId,
              archiveId: receipt.archiveId,
              expectedGeneration: generation
            )
          }
        }
        .buttonStyle(ArchiveTextButtonStyle())
        .disabled(store.isRestoreBusy)
        .accessibilityIdentifier("archiveToastUndo")

        Button(strings.archiveTitle) {
          store.openArchiveFromReceiptToast()
        }
        .buttonStyle(ArchiveTextButtonStyle())
        .accessibilityIdentifier("archiveToastOpenArchive")
      }
    }
    .padding(.leading, FleetSpace.l)
    .padding(.trailing, FleetSpace.xs)
    .frame(minHeight: 52)
    .fleetComposerSurface()
    .task(id: toast.id) {
      if case .archivedWithUndo = toast.kind { return }
      try? await Task.sleep(for: .seconds(3))
      if !Task.isCancelled, store.toast?.id == toast.id { store.dismissToast() }
    }
  }

  private var messageText: String {
    switch toast.kind {
    case .restored: return strings.toastRestored
    case .noLongerArchived: return strings.isKorean ? "보관함에서 사라진 항목이에요." : "This item is no longer archived."
    case .restoreFailed: return strings.toastRestoreFailed
    case .archivedWithUndo(let receipt): return strings.toastArchived(title: receipt.title)
    case .standaloneArchived(let title): return strings.toastArchived(title: title)
    case .archiveFailed: return strings.isKorean ? "보관하지 못했어요" : "Could not archive"
    case .undone: return strings.toastUndone
    case .undoFailed: return strings.toastUndoFailed
    }
  }
}

// MARK: - Supporting Components

private struct ArchiveSearchBottomDock: View {
  @Binding var query: String
  let placeholder: String
  let ariaLabel: String
  let clearLabel: String
  let closeLabel: String
  let showCloseButton: Bool
  var isFocused: FocusState<Bool>.Binding
  let onClose: () -> Void

  var body: some View {
    HStack(spacing: FleetSpace.xs) {
      HStack(spacing: 10) {
        Image(systemName: "magnifyingglass")
          .foregroundStyle(FleetPalette.secondary)
          .accessibilityHidden(true)

        TextField(placeholder, text: $query)
          .focused(isFocused)
          .fleetText(.body)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled(true)
          .submitLabel(.search)
          .accessibilityLabel(ariaLabel)
          .accessibilityIdentifier("archiveSearchInput")

        if !query.isEmpty {
          Button {
            query = ""
            isFocused.wrappedValue = true
          } label: {
            Image(systemName: "xmark.circle.fill")
              .font(.system(size: 16))
              .foregroundStyle(FleetPalette.secondary)
              .frame(width: 44, height: 44)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel(clearLabel)
          .accessibilityIdentifier("archiveSearchClear")
        }
      }
      .padding(.leading, FleetSpace.l)
      .padding(.trailing, FleetSpace.xs)
      .frame(minHeight: 52)
      .fleetComposerSurface()

      if showCloseButton {
        Button(action: onClose) { FleetBarIcon(symbol: "xmark") }
          .buttonStyle(.plain)
          .accessibilityLabel(closeLabel)
          .accessibilityIdentifier("archiveSearchClose")
      }
    }
    .padding(.leading, FleetSpace.m)
    .padding(.trailing, showCloseButton ? FleetSpace.xs : FleetSpace.m)
    .padding(.vertical, FleetSpace.s)
    .fleetDockBackdrop()
  }
}

private struct TaskForceAvatarStackView: View {
  let memberBaseIds: [Int]

  var body: some View {
    let ids = Array(memberBaseIds.prefix(3))
    ZStack {
      if ids.isEmpty {
        Circle()
          .fill(ArchiveSearchPalette.chipFill)
          .frame(width: 36, height: 36)
          .overlay(
            Image(systemName: "person.2.fill")
              .font(.system(size: 15))
              .foregroundStyle(FleetPalette.secondary)
          )
      } else {
        ForEach(Array(ids.enumerated()), id: \.offset) { idx, baseId in
          MongleAvatarView(
            input: MongleAvatarInput(
              baseId: baseId,
              tone: nil,
              role: "commodore",
              state: "idle",
              activity: nil,
              size: 24
            )
          )
          .offset(x: CGFloat(idx - 1) * 6, y: CGFloat(idx % 2) * 4)
        }
      }
    }
    .frame(width: 36, height: 36)
  }
}

private struct ArchiveSearchBlockedView: View {
  let message: String

  var body: some View {
    VStack(spacing: 10) {
      Image(systemName: "lock.shield")
        .font(.system(size: 20))
        .foregroundStyle(FleetPalette.secondary)
      Text(message)
        .fleetText(.body)
        .foregroundStyle(FleetPalette.secondary)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 28)
    }
    .accessibilityIdentifier("archiveSearchBlocked")
  }
}

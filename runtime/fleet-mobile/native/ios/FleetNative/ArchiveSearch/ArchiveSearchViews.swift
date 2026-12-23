import SwiftUI
import UIKit

// MARK: - Adaptive Palette

enum ArchiveSearchPalette {
  static let canvas = FleetPalette.canvas
  static let surface = FleetPalette.panel
  static let chipFill = FleetPalette.raised
  static let selectedFill = FleetPalette.text.opacity(0.14)
  static let hairline = FleetPalette.hairline
  static let strongHairline = FleetPalette.strongHairline
  static let doneAccent = FleetPalette.positive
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
    text[index..<next].backgroundColor = FleetPalette.settingsAccent.opacity(0.22)
    text[index..<next].inlinePresentationIntent = .stronglyEmphasized
  }
  return text
}

private func highlighted(_ label: String, _ query: String) -> Text {
  Text(highlightedAttributed(label, query))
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
        HStack(spacing: 14) {
          Image(systemName: row.icon).frame(width: 32)
          highlighted(row.label, query.trimmingCharacters(in: CharacterSet(charactersIn: "> ")))
            .font(.body.weight(.medium))
          Spacer()
          Image(systemName: "chevron.right").font(.caption).foregroundStyle(FleetPalette.secondary)
        }
        .padding(.horizontal, 18)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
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
        VStack(alignment: .leading, spacing: 12) {
          ShortcutRows(rows: rows, query: query)
          if rows.isEmpty { Text(strings.globalSearchEmpty).padding() }
        }
        .padding(.top, 12)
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
          LazyVStack(alignment: .leading, spacing: 12) {
            if !results.recentCards.isEmpty {
              recentSection(results.recentCards, generation: generation, visitID: visitID)
            }

            if !commandMode { filterBar }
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
                .padding(.horizontal, 16)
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
                  VStack(alignment: .leading, spacing: 4) {
                    SwarmAttributedTitleView(
                      highlightedAttributed(row.title, store.globalQuery),
                      plainTitle: row.title,
                      mode: row.executionMode,
                      referenceId: row.id.objectiveId,
                      textStyle: .body
                    )
                    .font(.body.weight(.semibold))
                    let name = store.data.commodores.first { $0.id == row.id.commodoreId }?.displayName
                    let status = row.archived ? strings.filterLabel(.archived) : strings.faceLabel(row.done ? .done : .idle)
                    Text([name, status].compactMap { $0 }.joined(separator: " · "))
                      .font(.caption).foregroundStyle(FleetPalette.secondary)
                  }
                  .frame(maxWidth: .infinity, alignment: .leading)
                  .padding(.horizontal, 16)
                  .padding(.vertical, 8)
                  .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
              }
            }
            if store.globalFilter == .archived && !commandMode && store.data.archiveLoadState != .loaded {
              ArchiveLoadFeedback(store: store)
            } else if !results.hasAnyResults && extra.isEmpty && shortcuts.isEmpty {
              Text(strings.globalSearchEmpty)
                .font(.subheadline)
                .foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.vertical, 36)
                .accessibilityIdentifier("globalSearchEmpty")
            }
          }
          .padding(.top, 12)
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
    VStack(alignment: .leading, spacing: 10) {
      Text(strings.recentHeading)
        .font(.headline.weight(.bold))
        .padding(.horizontal, 18)

      ScrollView(.horizontal, showsIndicators: false) {
        LazyHStack(spacing: 10) {
          ForEach(cards) { card in
            Button {
              store.selectRecentCard(card, expectedGeneration: generation, expectedVisitID: visitID, requireVisit: true)
            } label: {
              VStack(alignment: .leading, spacing: 10) {
                SwarmTitleView(
                  card.title,
                  mode: card.executionMode,
                  referenceId: card.objectiveId,
                  textStyle: .subheadline
                )
                  .font(.subheadline.weight(.semibold))
                  .foregroundStyle(FleetPalette.text)
                  .lineLimit(2)
                  .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                HStack(spacing: 8) {
                  MongleAvatarView(
                    input: MongleAvatarInput(
                      baseId: card.avatarBaseId,
                      tone: card.avatarTone,
                      role: card.avatarRole,
                      state: card.avatarState,
                      activity: nil,
                      size: 34
                    )
                  )
                  Text(card.meta)
                    .font(.caption2)
                    .foregroundStyle(FleetPalette.secondary)
                    .lineLimit(1)
                }
              }
              .padding(12)
              .frame(width: 124, height: 124, alignment: .topLeading)
              .background(ArchiveSearchPalette.surface, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                  .strokeBorder(ArchiveSearchPalette.hairline, lineWidth: 1)
              )
            }
            .buttonStyle(.plain)
          }
        }
        .padding(.horizontal, 16)
      }
    }
  }

  private var filterBar: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        ForEach(GlobalSearchFilter.allCases) { filter in
          let isSelected = store.globalFilter == filter
          Button {
            store.globalFilter = filter
          } label: {
            Text(strings.filterLabel(filter))
              .font(.subheadline.weight(isSelected ? .semibold : .regular))
              .foregroundStyle(isSelected ? .primary : .secondary)
              .padding(.horizontal, 14)
              .frame(minHeight: 36)
              .background(
                isSelected ? ArchiveSearchPalette.selectedFill : ArchiveSearchPalette.chipFill,
                in: Capsule()
              )
              .overlay(
                Capsule()
                  .strokeBorder(
                    isSelected ? ArchiveSearchPalette.strongHairline : ArchiveSearchPalette.hairline,
                    lineWidth: 1
                  )
              )
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(isSelected ? .isSelected : [])
          .accessibilityIdentifier("globalSearchFilter_\(filter.rawValue)")
        }
      }
      .padding(.horizontal, 16)
    }
    .accessibilityLabel(strings.kindAria)
  }

  private func sectionHeader(_ title: String) -> some View {
    Text(title)
      .font(.caption.weight(.semibold))
      .foregroundStyle(FleetPalette.secondary)
      .padding(.horizontal, 18)
      .padding(.top, 4)
  }

  private func commodoreRow(_ commodore: ArchiveSearchCommodoreInput, generation: UInt64, visitID: UUID?) -> some View {
    let subtitle = (store.searchKey.query.isEmpty ? commodore.previewText : nil)
      ?? (commodore.theaters.isEmpty
        ? strings.noMessageFallback
        : commodore.theaters.map(\.label).joined(separator: " · "))

    return Button {
      store.selectCommodore(id: commodore.commodoreId, expectedGeneration: generation, expectedVisitID: visitID, requireVisit: true)
    } label: {
      HStack(spacing: 12) {
        MongleAvatarView(
          input: MongleAvatarInput(
            baseId: commodore.avatarBaseId,
            tone: commodore.avatarTone,
            role: "commodore",
            state: "idle",
            activity: nil,
            size: 48
          )
        )
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 6) {
            highlighted(commodore.displayName, store.globalQuery)
              .font(.body.weight(.semibold))
              .foregroundStyle(FleetPalette.text)
              .lineLimit(1)
            Spacer(minLength: 4)
            kindPill(strings.commodoreBadge)
          }
          highlighted(subtitle, store.globalQuery)
            .font(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(1)
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 8)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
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
      HStack(spacing: 12) {
        TaskForceAvatarStackView(memberBaseIds: taskForce.memberAvatarBaseIds)
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 6) {
            highlighted(taskForce.name, store.globalQuery)
              .font(.body.weight(.semibold))
              .foregroundStyle(FleetPalette.text)
              .lineLimit(1)
            Spacer(minLength: 4)
            kindPill(strings.taskForceBadge)
          }
          highlighted(subtitle, store.globalQuery)
            .font(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(1)
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 8)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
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
      HStack(spacing: 12) {
        MongleAvatarView(
          input: MongleAvatarInput(
            baseId: conversation.avatarBaseId,
            tone: conversation.avatarTone,
            role: "commander",
            state: conversation.face.rawValue,
            activity: nil,
            size: 48
          )
        )
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 6) {
            SwarmAttributedTitleView(
              highlightedAttributed(conversation.title, store.globalQuery),
              plainTitle: conversation.title,
              mode: conversation.executionMode,
              referenceId: conversation.objectiveId,
              textStyle: .body
            )
              .font(.body.weight(.semibold))
              .foregroundStyle(FleetPalette.text)
              .lineLimit(1)
            Spacer(minLength: 4)
            kindPill(conversation.isCluster ? strings.clusterBadge : strings.conversationBadge)
          }
          highlighted(subtitle, store.globalQuery)
            .font(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(1)
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 8)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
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
      HStack(spacing: 12) {
        MongleAvatarView(
          input: MongleAvatarInput(
            baseId: cluster.avatarBaseId,
            tone: cluster.avatarTone,
            role: "commander",
            state: "fresh",
            activity: nil,
            size: 48
          )
        )
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 6) {
            SwarmAttributedTitleView(
              highlightedAttributed(cluster.title, store.globalQuery),
              plainTitle: cluster.title,
              mode: cluster.executionMode,
              referenceId: cluster.objectiveId,
              textStyle: .body
            )
              .font(.body.weight(.semibold))
              .foregroundStyle(FleetPalette.text)
              .lineLimit(1)
            Spacer(minLength: 4)
            kindPill(strings.freshBadge)
          }
          highlighted(subtitle, store.globalQuery)
            .font(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(1)
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 8)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  private func kindPill(_ text: String) -> some View {
    Text(text)
      .font(.caption2.weight(.medium))
      .foregroundStyle(FleetPalette.secondary)
      .padding(.horizontal, 8)
      .padding(.vertical, 3)
      .background(ArchiveSearchPalette.chipFill, in: Capsule())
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
                Text(strings.archivePhoneOnlyNote)
                  .font(.footnote)
                  .foregroundStyle(FleetPalette.secondary)
                  .padding(.horizontal, 20)
                  .padding(.top, 4)
              }
              .padding(.top, 8)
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
    HStack {
      if !embedded {
        Button(action: store.closeToDeparture) {
          Image(systemName: "chevron.left")
            .font(.body.weight(.semibold))
            .frame(width: 44, height: 44)
            .background(ArchiveSearchPalette.surface, in: Circle())
            .overlay(Circle().strokeBorder(ArchiveSearchPalette.hairline, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.backLabel)
        .accessibilityIdentifier("archiveBackButton")
      }

      Spacer(minLength: 8)

      Text("\(strings.archiveTitle) · \(store.archiveBadgeCount)")
        .font(.headline.weight(.bold))

      Spacer(minLength: 8)

      Button {
        if let onOpenSearch {
          onOpenSearch()
        } else {
          store.openArchiveSearch()
        }
      } label: {
        Image(systemName: "magnifyingglass")
          .font(.body.weight(.semibold))
          .frame(width: 44, height: 44)
          .background(ArchiveSearchPalette.surface, in: Circle())
          .overlay(Circle().strokeBorder(ArchiveSearchPalette.hairline, lineWidth: 1))
      }
      .buttonStyle(.plain)
      .disabled(store.blockReason != nil)
      .accessibilityLabel(strings.archiveSearchAction)
      .accessibilityIdentifier("archiveSearchButton")
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 8)
  }

  private var retentionLabel: String {
    let ko = strings.isKorean
    switch store.retention {
    case .unknown: return ko ? "자동 정리 설정을 확인할 수 없어요." : "Auto-cleanup status unavailable."
    case .loading: return strings.loadingLabel
    case .off: return ko ? "자동 정리 꺼짐" : "Auto-cleanup off"
    case .days(let days): return ko ? "보관 후 \(days)일 뒤 자동 정리" : "Auto-cleanup after \(days) days"
    }
  }

  private var archiveControls: some View {
    let ko = strings.isKorean
    let visit = store.visitID
    let revision = store.data.archiveSnapshot?.revision
    return VStack(alignment: .leading, spacing: 10) {
      Text(retentionLabel + (store.retention == .loading ? "" : (ko ? " · 데스크톱에서 변경" : " · Change on desktop")))
        .font(.footnote).foregroundStyle(FleetPalette.secondary)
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
        HStack {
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
        .buttonStyle(ObjectiveSecondaryActionButtonStyle(compact: false))
        .disabled(store.isRestoreBusy)
      }
    }
    .padding(.horizontal, 16)
  }

  @ViewBuilder
  private func archiveGroups(now: Date) -> some View {
    let rows = store.archiveRows.filter {
      (ownerID == nil || $0.commodoreId == ownerID) && age.includes($0, retention: store.retention, now: now)
    }
    let groups = Dictionary(grouping: rows, by: \.commodoreId)
    let owners = store.data.commodores.filter { groups[$0.id] != nil }
    VStack(alignment: .leading, spacing: 14) {
      if store.data.archiveLoadState != .loaded {
        ArchiveLoadFeedback(store: store)
      } else if rows.isEmpty {
        Text(ownerID == nil && age == .all ? strings.archiveEmpty : strings.archiveSearchEmpty)
          .font(.subheadline)
          .foregroundStyle(FleetPalette.secondary)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 40)
          .accessibilityIdentifier("archiveEmpty")
      }
      ForEach(owners) { owner in
        let items = groups[owner.id] ?? []
        let count = items.filter { store.restoredRows[$0.id] == nil }.count
        Text("\(owner.displayName) · \(count)").font(.headline)
        ArchiveRowsView(entries: items, store: store, generation: store.interactionGeneration,
                        visitID: store.visitID, selection: selecting ? $selected : nil)
      }
    }
    .padding(.horizontal, 16)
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
    .font(.subheadline)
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
            Text(strings.archiveTitle)
              .font(.title3.weight(.bold))
              .padding(.horizontal, 18)

            if entries.isEmpty && store.data.archiveLoadState != .loaded {
              ArchiveLoadFeedback(store: store)
            } else if entries.isEmpty {
              Text(strings.archiveSearchEmpty)
                .font(.subheadline)
                .foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 40)
                .accessibilityIdentifier("archiveSearchEmpty")
            } else {
              ArchiveRowsView(entries: entries, store: store, generation: store.interactionGeneration, visitID: store.visitID, query: store.archiveQuery)
                .padding(.horizontal, 16)
            }
          }
          .padding(.top, 12)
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

  @Environment(\.archiveHomeActions) private var home
  private var strings: ArchiveSearchStrings { store.strings }

  var body: some View {
    LazyVStack(spacing: 8) {
      ForEach(entries) { entry in
        let owner = store.data.commodores.first { $0.id == entry.commodoreId }
        VStack(alignment: .leading, spacing: 8) {
          HStack(alignment: .top, spacing: 10) {
            MongleAvatarView(input: MongleAvatarInput(
              baseId: entry.avatarBaseId, tone: entry.avatarTone, role: "commander", state: "ended", activity: nil, size: 32
            ))
            VStack(alignment: .leading, spacing: 4) {
              SwarmAttributedTitleView(
                highlightedAttributed(entry.title, query),
                plainTitle: entry.title,
                mode: entry.executionMode,
                referenceId: entry.rootObjectiveId,
                textStyle: .body
              )
                .font(.body.weight(.medium))
                .foregroundStyle(FleetPalette.text)
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)
              if let owner {
                highlighted(owner.displayName, query).font(.caption.weight(.medium))
              }
              if let date = entry.archivedAtMs {
                Text(strings.archivedWhen(epochMs: date)).font(.caption)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
            .foregroundStyle(FleetPalette.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            if let selection, store.accessContext.canReadAndAct, store.restoredRows[entry.id] == nil {
              let checked = selection.wrappedValue.contains(entry.id)
              Button {
                if checked { selection.wrappedValue.remove(entry.id) }
                else { selection.wrappedValue.insert(entry.id) }
              } label: {
                Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                  .font(.title2).frame(width: 44, height: 44)
              }
              .tint(FleetPalette.text)
              .accessibilityLabel(entry.title)
              .accessibilityAddTraits(checked ? .isSelected : [])
              .disabled(store.isRestoreBusy)
            }
          }
          if store.accessContext.canReadAndAct {
            actions(entry).frame(maxWidth: .infinity, alignment: .trailing)
          }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(ArchiveSearchPalette.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(ArchiveSearchPalette.hairline, lineWidth: 1))
      }
    }
  }

  @ViewBuilder
  private func actions(_ entry: ArchiveEntryInput) -> some View {
    if store.restoredRows[entry.id] == entry, let owner = entry.commodoreId {
      HStack {
        Text(strings.isKorean ? "복원됨" : "Restored").font(.subheadline).foregroundStyle(FleetPalette.positive)
        Button(strings.isKorean ? "열기" : "Open") {
          guard store.restoredRows[entry.id] == entry else { return }
          home?.open(ObjectiveTargetKey(commodoreId: owner, objectiveId: entry.rootObjectiveId), visit: visitID)
        }
        .buttonStyle(ObjectiveSecondaryActionButtonStyle(compact: false))
        .accessibilityIdentifier("archiveOpen_\(entry.id)")
      }
    } else if selection == nil {
      Button {
        Task { await store.restore(entry: entry, expectedGeneration: generation, expectedVisitID: visitID, requireVisit: true) }
      } label: {
        if store.restoringTargetId == entry.targetId {
          ProgressView().controlSize(.small).tint(FleetPalette.text)
        } else {
          Label(strings.archiveRestoreButton, systemImage: "arrow.uturn.backward")
            .font(.subheadline.weight(.medium))
        }
      }
      .buttonStyle(ObjectiveSecondaryActionButtonStyle(compact: false))
      .disabled(store.isRestoreBusy)
      .accessibilityIdentifier("archiveRestore_\(entry.targetId)")
    }
  }
}

// MARK: - Collapsible Archived Finished Section (Read-Only, Per Commodore)

struct ArchivedFinishedSectionView: View {
  let commodoreId: String
  @ObservedObject var store: ArchiveSearchStore
  @State private var isExpanded = false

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
              .font(.footnote.weight(.medium))
              .foregroundStyle(FleetPalette.secondary)
            Spacer(minLength: 8)
            Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
              .font(.caption.weight(.semibold))
              .foregroundStyle(FleetPalette.secondary)
          }
          .padding(.horizontal, 16)
          .frame(minHeight: 46)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("archivedFinishedToggle_\(commodoreId)")

        if isExpanded {
          Divider().overlay(ArchiveSearchPalette.hairline)
          VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
              if index > 0 {
                Divider().overlay(ArchiveSearchPalette.hairline)
              }
              Button {
                store.openArchivedFinishedReadOnly(
                  commodoreId: item.commodoreId,
                  objectiveId: item.objectiveId,
                  expectedGeneration: generation
                )
              } label: {
                HStack(spacing: 12) {
                  MongleAvatarView(
                    input: MongleAvatarInput(
                      baseId: item.avatarBaseId,
                      tone: item.avatarTone,
                      role: "commander",
                      state: "done",
                      activity: nil,
                      size: 40
                    )
                  )
                  VStack(alignment: .leading, spacing: 3) {
                    SwarmTitleView(
                      item.title,
                      mode: item.executionMode,
                      referenceId: item.objectiveId,
                      textStyle: .subheadline
                    )
                      .font(.subheadline.weight(.medium))
                      .foregroundStyle(FleetPalette.text)
                      .lineLimit(1)
                    HStack(spacing: 4) {
                      Text(strings.faceLabel(.done))
                        .foregroundStyle(ArchiveSearchPalette.doneAccent)
                      if let detail = item.detail, !detail.isEmpty {
                        Text("· \(detail)")
                          .foregroundStyle(FleetPalette.secondary)
                      }
                    }
                    .font(.caption)
                    .lineLimit(1)
                  }
                  Spacer(minLength: 4)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .accessibilityIdentifier("archivedFinishedRow_\(item.objectiveId)")
            }
          }
        }
      }
      .background(ArchiveSearchPalette.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 20, style: .continuous)
          .strokeBorder(ArchiveSearchPalette.hairline, lineWidth: 1)
      )
      .padding(.horizontal, 14)
    }
  }
}

// MARK: - More Tab Archive Badge & Toast Banner

struct ArchiveMoreBadgeView: View {
  let count: Int

  var body: some View {
    if count > 0 {
      Text("\(count)")
        .font(.caption2.weight(.bold).monospacedDigit())
        .foregroundStyle(FleetPalette.secondary)
        .padding(.horizontal, 7)
        .frame(minWidth: 22, minHeight: 22)
        .background(ArchiveSearchPalette.chipFill, in: Capsule())
        .accessibilityIdentifier("archiveMoreBadge")
    }
  }
}

struct ArchiveToastBanner: View {
  let toast: ArchiveToastMessage
  @ObservedObject var store: ArchiveSearchStore

  private var strings: ArchiveSearchStrings { store.strings }

  var body: some View {
    HStack(spacing: 10) {
      Text(messageText)
        .font(.subheadline.weight(.medium))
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
        .font(.subheadline.weight(.semibold))
        .disabled(store.isRestoreBusy)
        .accessibilityIdentifier("archiveToastUndo")

        Button(strings.archiveTitle) {
          store.openArchiveFromReceiptToast()
        }
        .font(.subheadline.weight(.medium))
        .foregroundStyle(FleetPalette.secondary)
        .accessibilityIdentifier("archiveToastOpenArchive")
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
    .background(ArchiveSearchPalette.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .strokeBorder(ArchiveSearchPalette.strongHairline, lineWidth: 1)
    )
    .shadow(color: Color.black.opacity(0.12), radius: 8, x: 0, y: 3)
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
    HStack(spacing: 10) {
      HStack(spacing: 10) {
        Image(systemName: "magnifyingglass")
          .foregroundStyle(FleetPalette.secondary)
          .accessibilityHidden(true)

        TextField(placeholder, text: $query)
          .focused(isFocused)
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
            Image(systemName: "xmark")
              .font(.caption.weight(.semibold))
              .foregroundStyle(FleetPalette.secondary)
              .frame(width: 34, height: 34)
              .background(ArchiveSearchPalette.chipFill, in: Circle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel(clearLabel)
          .accessibilityIdentifier("archiveSearchClear")
        }
      }
      .padding(.leading, 16)
      .padding(.trailing, 10)
      .frame(minHeight: 50)
      .background(ArchiveSearchPalette.surface, in: Capsule())
      .overlay(Capsule().strokeBorder(ArchiveSearchPalette.hairline, lineWidth: 1))

      if showCloseButton {
        Button(action: onClose) {
          Image(systemName: "xmark")
            .font(.body.weight(.semibold))
            .foregroundStyle(FleetPalette.text)
            .frame(width: 50, height: 50)
            .background(ArchiveSearchPalette.surface, in: Circle())
            .overlay(Circle().strokeBorder(ArchiveSearchPalette.strongHairline, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(closeLabel)
        .accessibilityIdentifier("archiveSearchClose")
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 10)
    .padding(.bottom, 12)
    .background(ArchiveSearchPalette.canvas.opacity(0.92))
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
          .frame(width: 48, height: 48)
          .overlay(
            Image(systemName: "person.2.fill")
              .font(.subheadline)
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
              size: 32
            )
          )
          .offset(x: CGFloat(idx - 1) * 7, y: CGFloat(idx % 2) * 4)
        }
      }
    }
    .frame(width: 48, height: 48)
  }
}

private struct ArchiveSearchBlockedView: View {
  let message: String

  var body: some View {
    VStack(spacing: 10) {
      Image(systemName: "lock.shield")
        .font(.title2)
        .foregroundStyle(FleetPalette.secondary)
      Text(message)
        .font(.subheadline)
        .foregroundStyle(FleetPalette.secondary)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 28)
    }
    .accessibilityIdentifier("archiveSearchBlocked")
  }
}

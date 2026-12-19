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

// MARK: - Global Search Screen

struct GlobalSearchView: View {
  @ObservedObject var store: ArchiveSearchStore
  let embedded: Bool
  let autoFocusOnAppear: Bool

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

        ScrollView {
          LazyVStack(alignment: .leading, spacing: 12) {
            if !results.recentCards.isEmpty {
              recentSection(results.recentCards, generation: generation, visitID: visitID)
            }

            filterBar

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
              ArchiveRowsView(entries: results.archivedEntries, store: store, generation: generation, visitID: visitID)
                .padding(.horizontal, 16)
            }

            if !results.hasAnyResults {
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
                Text(card.title)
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
    let subtitle = commodore.previewText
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
            Text(commodore.displayName)
              .font(.body.weight(.semibold))
              .foregroundStyle(FleetPalette.text)
              .lineLimit(1)
            Spacer(minLength: 4)
            kindPill(strings.commodoreBadge)
          }
          Text(subtitle)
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
    let subtitle = taskForce.previewText ?? taskForce.topic ?? strings.noMessageFallback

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
            Text(taskForce.name)
              .font(.body.weight(.semibold))
              .foregroundStyle(FleetPalette.text)
              .lineLimit(1)
            Spacer(minLength: 4)
            kindPill(strings.taskForceBadge)
          }
          Text(subtitle)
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
    let ownerOrTheater = conversation.ownerDisplayName ?? conversation.theaterLabel
    let subtitle = [ownerOrTheater, strings.faceLabel(conversation.face)]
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
            Text(conversation.title)
              .font(.body.weight(.semibold))
              .foregroundStyle(FleetPalette.text)
              .lineLimit(1)
            Spacer(minLength: 4)
            kindPill(conversation.isCluster ? strings.clusterBadge : strings.conversationBadge)
          }
          Text(subtitle)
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
            Text(cluster.title)
              .font(.body.weight(.semibold))
              .foregroundStyle(FleetPalette.text)
              .lineLimit(1)
            Spacer(minLength: 4)
            kindPill(strings.freshBadge)
          }
          Text(subtitle)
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
                contentBody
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

      Text(strings.archiveTitle)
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

  @ViewBuilder
  private var contentBody: some View {
    let entries = store.visibleArchiveEntries
    if !entries.isEmpty {
      ArchiveRowsView(entries: entries, store: store, generation: store.interactionGeneration, visitID: store.visitID)
        .padding(.horizontal, 16)
    } else {
      switch store.data.archiveLoadState {
      case .loading:
        HStack(spacing: 10) {
          ProgressView()
          Text(strings.loadingLabel)
            .font(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 40)

      case .failed:
        VStack(spacing: 12) {
          Text(strings.archiveLoadFailed)
            .font(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
          Button(strings.retryLabel) {
            Task { await store.refreshArchive() }
          }
          .buttonStyle(.bordered)
          .accessibilityIdentifier("archiveRetryButton")
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 40)

      case .idle, .loaded:
        Text(strings.archiveEmpty)
          .font(.subheadline)
          .foregroundStyle(FleetPalette.secondary)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 40)
          .accessibilityIdentifier("archiveEmpty")
      }
    }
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

            if entries.isEmpty {
              Text(strings.archiveSearchEmpty)
                .font(.subheadline)
                .foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 40)
                .accessibilityIdentifier("archiveSearchEmpty")
            } else {
              ArchiveRowsView(entries: entries, store: store, generation: store.interactionGeneration, visitID: store.visitID)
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

  private var strings: ArchiveSearchStrings { store.strings }

  var body: some View {
    VStack(spacing: 8) {
      ForEach(entries) { entry in
        let isThisRestoring = store.restoringTargetId == entry.targetId
        let owner = store.data.commodores.first { $0.commodoreId == entry.commodoreId }
        let meta = [
          entry.theaterLabel,
          entry.archivedAtMs.map { strings.archivedWhen(epochMs: $0) }
        ]
        .compactMap { $0 }
        .filter { !$0.isEmpty }
        .joined(separator: " · ")

        HStack(spacing: 12) {
          MongleAvatarView(
            input: MongleAvatarInput(
              baseId: entry.avatarBaseId,
              tone: entry.avatarTone,
              role: "commander",
              state: "ended",
              activity: nil,
              size: 32
            )
          )

          VStack(alignment: .leading, spacing: 3) {
            Text(entry.title)
              .font(.body.weight(.medium))
              .foregroundStyle(FleetPalette.text)
              .lineLimit(2)
            if let owner {
              HStack(spacing: 4) {
                MongleAvatarView(input: MongleAvatarInput(
                  baseId: owner.avatarBaseId, tone: owner.avatarTone, role: "commodore",
                  state: "idle", activity: nil, size: 18
                ))
                .accessibilityHidden(true)
                Text(owner.displayName)
                  .font(.caption.weight(.medium))
                  .foregroundStyle(FleetPalette.secondary)
              }
            }
            if !meta.isEmpty {
              Text(meta)
                .font(.caption)
                .foregroundStyle(FleetPalette.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }
          }

          Spacer(minLength: 8)

          Button {
            Task { await store.restore(entry: entry, expectedGeneration: generation, expectedVisitID: visitID, requireVisit: true) }
          } label: {
            HStack(spacing: 5) {
              if isThisRestoring {
                ProgressView()
                  .controlSize(.small)
              } else {
                Image(systemName: "arrow.uturn.backward")
                  .font(.caption.weight(.semibold))
              }
              Text(isThisRestoring ? strings.archiveRestoringLabel : strings.archiveRestoreButton)
                .font(.subheadline.weight(.medium))
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 40)
            .background(ArchiveSearchPalette.chipFill, in: Capsule())
            .overlay(Capsule().strokeBorder(ArchiveSearchPalette.hairline, lineWidth: 1))
          }
          .buttonStyle(.plain)
          .disabled(store.isRestoreBusy)
          .opacity(store.isRestoreBusy && !isThisRestoring ? 0.5 : 1.0)
          .accessibilityIdentifier("archiveRestore_\(entry.targetId)")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(ArchiveSearchPalette.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 18, style: .continuous)
            .strokeBorder(ArchiveSearchPalette.hairline, lineWidth: 1)
        )
      }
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
                    Text(item.title)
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

      if case .archivedWithUndo(let receipt) = toast.kind {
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

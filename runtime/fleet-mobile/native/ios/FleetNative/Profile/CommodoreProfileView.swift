import SwiftUI

/// A part of the profile form the detail screen can open directly.
enum CommodoreProfileFocus: Hashable {
  case theaters
}

struct CommodoreProfileView: View {
  @StateObject private var store: CommodoreProfileStore

  @State private var showAliasSheet = false
  @State private var showCommodoreModelSheet = false
  @State private var showCommanderModelSheet = false
  @State private var showFolderBrowserSheet = false
  @State private var showDeleteSheet = false
  @State private var pendingRemovalTheater: ProfileTheaterSummary?
  @State private var didApplyFocus = false
  @Environment(\.commodoreDetailAvatarBook) private var avatarBook
  private let focus: CommodoreProfileFocus?
  private let showsDescription: Bool
  private let title: String?

  init(session: ConsoleSessionHandle, commodoreId: String) {
    _store = StateObject(wrappedValue: CommodoreProfileStore(session: session, commodoreId: commodoreId))
    self.focus = nil
    self.showsDescription = true
    self.title = nil
  }

  /// The Commodore detail screen owns the store so its rows keep showing the values edited here.
  /// Its Settings row leaves the description to the Info section (6272638ac `info` / `settings`).
  init(store: CommodoreProfileStore, focus: CommodoreProfileFocus? = nil, showsDescription: Bool = true, title: String? = nil) {
    _store = StateObject(wrappedValue: store)
    self.focus = focus
    self.showsDescription = showsDescription
    self.title = title
  }

  private var strings: ProfileStrings { store.strings }

  var body: some View {
    Group {
      if store.isDeleted {
        deletedStateView
      } else if store.isLoading && store.view == nil {
        VStack(spacing: 12) {
          ProgressView()
          Text(strings.loading)
            .font(.subheadline)
            .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else if store.view == nil, let err = store.errorMessage {
        VStack(spacing: 12) {
          Image(systemName: "exclamationmark.triangle")
            .font(.title2)
            .foregroundStyle(.secondary)
          Text(err)
            .font(.subheadline)
            .multilineTextAlignment(.center)
            .foregroundStyle(.secondary)
          Button(strings.retry) {
            Task { await store.reload() }
          }
          .buttonStyle(.borderedProminent)
        }
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        profileForm
      }
    }
    .navigationTitle(title ?? strings.title)
    .navigationBarTitleDisplayMode(.inline)
    .task {
      await store.loadIfNeeded()
    }
    .refreshable {
      await store.reload()
    }
    .sheet(isPresented: $showAliasSheet) {
      ProfileAliasSheet(
        initialAlias: store.view?.state.alias ?? "",
        strings: strings,
        isSaving: store.isSaving
      ) { nextAlias in
        let ok = await store.saveAlias(nextAlias)
        if ok { showAliasSheet = false }
      }
    }
    .sheet(isPresented: $showCommodoreModelSheet) {
      if let view = store.view {
        ProfileModelPickerSheet(
          title: strings.commodoreModelLabel,
          groups: store.agentRoster,
          currentModel: view.state.model,
          currentEffort: view.state.effort,
          currentSpeed: view.state.speed,
          fallbackLabel: "\(view.defaults.model) · \(view.defaults.effort)",
          resetTitle: strings.useDefaultModel,
          requiresEffort: true,
          strings: strings,
          isSaving: store.isSaving
        ) { model, effort, speed in
          let ok = await store.saveCommodoreCoordinates(model: model, effort: effort, speed: speed)
          if ok { showCommodoreModelSheet = false }
        }
      }
    }
    .sheet(isPresented: $showCommanderModelSheet) {
      if let view = store.view {
        ProfileModelPickerSheet(
          title: strings.commanderModelLabel,
          groups: store.launchRoster,
          currentModel: view.state.commanderModel,
          currentEffort: view.state.commanderEffort,
          currentSpeed: view.state.commanderSpeed,
          fallbackLabel: strings.routingLabel,
          resetTitle: strings.useAutoRouting,
          requiresEffort: false,
          strings: strings,
          isSaving: store.isSaving
        ) { model, effort, speed in
          let ok = await store.saveCommanderCoordinates(model: model, effort: effort, speed: speed)
          if ok { showCommanderModelSheet = false }
        }
      }
    }
    .sheet(isPresented: $showFolderBrowserSheet) {
      ProfileFolderBrowserSheet(store: store) {
        showFolderBrowserSheet = false
      }
    }
    .sheet(isPresented: $showDeleteSheet) {
      ProfileDeleteSheet(store: store) {
        showDeleteSheet = false
      }
    }
    .alert(
      strings.removeTheaterTitle,
      isPresented: Binding(
        get: { pendingRemovalTheater != nil },
        set: { if !$0 { pendingRemovalTheater = nil } }
      ),
      presenting: pendingRemovalTheater
    ) { theater in
      Button(strings.cancel, role: .cancel) {
        pendingRemovalTheater = nil
      }
      Button(strings.removeTheater, role: .destructive) {
        let id = theater.theaterId
        pendingRemovalTheater = nil
        Task { await store.removeTheater(theaterId: id) }
      }
    } message: { theater in
      Text(strings.removeTheaterMessage(theater.label))
    }
  }

  private var deletedStateView: some View {
    VStack(spacing: 12) {
      Image(systemName: "checkmark.circle.fill")
        .font(.largeTitle)
        .foregroundStyle(.secondary)
      Text(strings.deletedBanner)
        .font(.headline)
    }
    .padding()
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private var profileForm: some View {
    ScrollViewReader { proxy in
      profileFormContent
        .onAppear {
          guard let focus, !didApplyFocus else { return }
          didApplyFocus = true
          DispatchQueue.main.async { proxy.scrollTo(focus, anchor: .top) }
        }
    }
  }

  private var profileFormContent: some View {
    Form {
      if let err = store.errorMessage {
        Section {
          Label(err, systemImage: "exclamationmark.triangle.fill")
            .font(.footnote)
            .foregroundStyle(.red)
        }
      } else if let notice = store.statusNotice {
        Section {
          Label(notice, systemImage: "checkmark.circle.fill")
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
      }

      headerSection
      if showsDescription { descriptionSection }
      theatersSection
      modelsSection
      sessionSection
      dangerSection
    }
  }

  private var headerSection: some View {
    Section {
      VStack(spacing: 10) {
        MongleAvatarView(input: avatarInput)

        Text(store.displayName)
          .font(.title3.weight(.semibold))
          .multilineTextAlignment(.center)

        if let view = store.view {
          Text(statusLabel(for: view))
            .font(.footnote)
            .foregroundStyle(view.run.phase == "error" ? .red : .secondary)

          Text(strings.usageLine(
            session: view.run.sessionCount,
            costUsd: view.run.costUsd,
            actions: view.run.actions
          ))
          .font(.caption)
          .foregroundStyle(.secondary)
        }

        Button {
          showAliasSheet = true
        } label: {
          Label(strings.editName, systemImage: "pencil")
            .font(.subheadline.weight(.medium))
        }
        .buttonStyle(.bordered)
        .disabled(store.isSaving)
      }
      .frame(maxWidth: .infinity)
      .padding(.vertical, 8)
    }
  }

  private var avatarInput: MongleAvatarInput {
    let phase = store.view?.run.phase ?? "idle"
    if let spec = MongleSpec.shared {
      let look = spec.resolveLook(forCommodoreId: store.commodoreId, in: avatarBook ?? [:])
      let state = spec.stateName(for: phase)
      return MongleAvatarInput(
        baseId: look.base,
        tone: look.tone,
        role: "commodore",
        state: state,
        activity: nil,
        size: 84
      )
    }
    return MongleAvatarInput(
      baseId: 0,
      tone: nil,
      role: "commodore",
      state: "idle",
      activity: nil,
      size: 84
    )
  }

  private func statusLabel(for view: ProfileCommodoreView) -> String {
    if !view.boardReady { return strings.boardUnavailable }
    let mode = view.active ? strings.statusAutonomous : strings.statusInactive
    switch view.run.phase {
    case "turn":
      return "\(mode) · \(strings.statusTurn)"
    case "retrying":
      return "\(mode) · \(strings.statusRetrying)"
    case "error":
      return "\(mode) · \(strings.statusError)"
    default:
      return mode
    }
  }

  private var descriptionSection: some View {
    Section {
      TextEditor(text: $store.descriptionDraft)
        .frame(minHeight: 100)
        .font(.body)
        .overlay(alignment: .topLeading) {
          if store.descriptionDraft.isEmpty {
            Text(strings.descriptionPlaceholder)
              .font(.body)
              .foregroundStyle(.tertiary)
              .padding(.top, 8)
              .padding(.leading, 4)
              .allowsHitTesting(false)
          }
        }
        .onChange(of: store.descriptionDraft) { _, newValue in
          if newValue.count > ProfileConstants.maxDescriptionLength {
            store.descriptionDraft = String(newValue.prefix(ProfileConstants.maxDescriptionLength))
          }
        }

      if store.isDescriptionDirty {
        Button {
          Task { await store.saveDescription() }
        } label: {
          HStack {
            Text(strings.save)
            Spacer()
            if store.isSaving {
              ProgressView()
            }
          }
        }
        .disabled(store.isSaving)
      }
    } header: {
      Text(strings.descriptionSection)
    } footer: {
      Text(strings.descriptionFooter(
        rev: store.view?.state.descriptionRev ?? 0,
        count: store.descriptionDraft.count,
        max: ProfileConstants.maxDescriptionLength
      ))
    }
  }

  private var theatersSection: some View {
    Section {
      if store.theaters.isEmpty {
        Text(strings.theatersEmpty)
          .font(.subheadline)
          .foregroundStyle(.secondary)
      } else {
        ForEach(store.theaters) { theater in
          HStack {
            VStack(alignment: .leading, spacing: 2) {
              Text(theater.label)
                .font(.body)
              if theater.isMissing {
                Text(strings.theaterMissing)
                  .font(.caption)
                  .foregroundStyle(.red)
              }
            }
            Spacer()
            Button(strings.removeTheater, role: .destructive) {
              pendingRemovalTheater = theater
            }
            .font(.subheadline)
            .disabled(store.isSaving)
          }
        }
      }

      Button {
        showFolderBrowserSheet = true
      } label: {
        Label(strings.addTheater, systemImage: "folder.badge.plus")
      }
      .disabled(store.isSaving)
    } header: {
      Text(strings.theatersSection)
    } footer: {
      Text(strings.theatersHint)
    }
    .id(CommodoreProfileFocus.theaters)
  }

  private var modelsSection: some View {
    Section {
      if let view = store.view {
        Button {
          showCommodoreModelSheet = true
        } label: {
          HStack {
            VStack(alignment: .leading, spacing: 2) {
              Text(strings.commodoreModelLabel)
                .foregroundStyle(.primary)
              Text(strings.commodoreModelHint)
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
              Text(commodoreModelSummary(view))
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(1)
              if view.state.model == nil {
                Text(strings.defaultTag)
                  .font(.caption2)
                  .foregroundStyle(.tertiary)
              }
            }
            Image(systemName: "chevron.right")
              .font(.caption)
              .foregroundStyle(.tertiary)
          }
        }
        .disabled(store.isSaving)

        Button {
          showCommanderModelSheet = true
        } label: {
          HStack {
            VStack(alignment: .leading, spacing: 2) {
              Text(strings.commanderModelLabel)
                .foregroundStyle(.primary)
              Text(strings.commanderModelHint)
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            Spacer()
            Text(commanderModelSummary(view))
              .font(.subheadline)
              .foregroundStyle(.secondary)
              .lineLimit(1)
            Image(systemName: "chevron.right")
              .font(.caption)
              .foregroundStyle(.tertiary)
          }
        }
        .disabled(store.isSaving)
      }
    } header: {
      Text(strings.modelSection)
    }
  }

  private func commodoreModelSummary(_ view: ProfileCommodoreView) -> String {
    let model = view.state.model ?? view.defaults.model
    let effort = view.state.effort ?? view.defaults.effort
    var parts = [model, effort]
    if let speed = view.state.speed, speed != "standard" {
      parts.append(speed)
    }
    return parts.joined(separator: " · ")
  }

  private func commanderModelSummary(_ view: ProfileCommodoreView) -> String {
    guard let model = view.state.commanderModel else {
      return strings.routingLabel
    }
    var parts = [model]
    if let effort = view.state.commanderEffort {
      parts.append(effort)
    }
    if let speed = view.state.commanderSpeed, speed != "standard" {
      parts.append(speed)
    }
    return parts.joined(separator: " · ")
  }

  private var sessionSection: some View {
    Section {
      if let view = store.view {
        Toggle(
          isOn: Binding(
            get: { view.state.autoMemoryEnabled },
            set: { next in
              Task { await store.setAutoMemory(next) }
            }
          )
        ) {
          VStack(alignment: .leading, spacing: 2) {
            Text(strings.autoMemoryLabel)
            Text(view.state.autoMemoryEnabled ? strings.autoMemoryOnHint : strings.autoMemoryOffHint)
              .font(.caption)
              .foregroundStyle(.secondary)
          }
        }
        .disabled(store.isSaving)
      }
    } header: {
      Text(strings.sessionSection)
    }
  }

  private var dangerSection: some View {
    Section {
      Button(role: .destructive) {
        showDeleteSheet = true
      } label: {
        Label(strings.deleteCommodore, systemImage: "trash")
      }
      .disabled(store.isSaving)
    } header: {
      Text(strings.dangerSection)
    }
  }
}

// MARK: - Alias Editor Sheet

struct ProfileAliasSheet: View {
  @State private var draft: String
  let strings: ProfileStrings
  let isSaving: Bool
  let onSave: (String?) async -> Void

  @Environment(\.dismiss) private var dismiss

  init(
    initialAlias: String,
    strings: ProfileStrings,
    isSaving: Bool,
    onSave: @escaping (String?) async -> Void
  ) {
    _draft = State(initialValue: initialAlias)
    self.strings = strings
    self.isSaving = isSaving
    self.onSave = onSave
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField(strings.nameFieldPlaceholder, text: $draft)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
        } footer: {
          Text(strings.nameEditHint)
        }

        if !draft.isEmpty {
          Section {
            Button(strings.clearName, role: .destructive) {
              Task { await onSave(nil) }
            }
            .disabled(isSaving)
          }
        }
      }
      .navigationTitle(strings.editName)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.cancel) { dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(strings.save) {
            let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            Task { await onSave(trimmed.isEmpty ? nil : trimmed) }
          }
          .disabled(isSaving)
        }
      }
    }
  }
}

// MARK: - Model Picker Sheet

private struct ProfileModelPickerSheet: View {
  let title: String
  let groups: [ProfileModelGroup]
  let fallbackLabel: String
  let resetTitle: String
  let requiresEffort: Bool
  let strings: ProfileStrings
  let isSaving: Bool
  let onApply: (String?, String?, String?) async -> Void

  @State private var selectedModel: String?
  @State private var selectedEffort: String
  @State private var selectedSpeed: String
  @Environment(\.dismiss) private var dismiss

  init(
    title: String,
    groups: [ProfileModelGroup],
    currentModel: String?,
    currentEffort: String?,
    currentSpeed: String?,
    fallbackLabel: String,
    resetTitle: String,
    requiresEffort: Bool,
    strings: ProfileStrings,
    isSaving: Bool,
    onApply: @escaping (String?, String?, String?) async -> Void
  ) {
    self.title = title
    self.groups = groups
    self.fallbackLabel = fallbackLabel
    self.resetTitle = resetTitle
    self.requiresEffort = requiresEffort
    self.strings = strings
    self.isSaving = isSaving
    self.onApply = onApply
    _selectedModel = State(initialValue: currentModel)
    _selectedEffort = State(initialValue: currentEffort ?? "high")
    _selectedSpeed = State(initialValue: currentSpeed ?? "standard")
  }

  private var selectedRow: ProfileModelRow? {
    guard let selectedModel else { return nil }
    for group in groups {
      if let row = group.rows.first(where: { $0.modelId == selectedModel || $0.id == selectedModel }) {
        return row
      }
    }
    return nil
  }

  private var availableEfforts: [String] {
    if let row = selectedRow, !row.chips.isEmpty {
      return row.chips.map(\.effort)
    }
    return ProfileConstants.defaultEfforts
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Button {
            selectedModel = nil
          } label: {
            HStack {
              VStack(alignment: .leading, spacing: 2) {
                Text(resetTitle)
                  .foregroundStyle(.primary)
                Text(fallbackLabel)
                  .font(.caption)
                  .foregroundStyle(.secondary)
              }
              Spacer()
              if selectedModel == nil {
                Image(systemName: "checkmark")
                  .foregroundStyle(.tint)
              }
            }
          }
        }

        if let model = selectedModel {
          Section(strings.effortLabel) {
            Picker(strings.effortLabel, selection: $selectedEffort) {
              ForEach(availableEfforts, id: \.self) { effort in
                Text(effort).tag(effort)
              }
            }
            .pickerStyle(.segmented)

            if let row = selectedRow, row.fastSupported || row.ultrafastSupported {
              Picker(strings.speedLabel, selection: $selectedSpeed) {
                Text(strings.speedStandard).tag("standard")
                if row.fastSupported {
                  Text(strings.speedFast).tag("fast")
                }
                if row.ultrafastSupported {
                  Text(strings.speedUltrafast).tag("ultrafast")
                }
              }
              .pickerStyle(.segmented)
            }
          }
          .id(model)
        }

        if groups.isEmpty {
          Section {
            Text(strings.rosterEmpty)
              .font(.subheadline)
              .foregroundStyle(.secondary)
          }
        } else {
          ForEach(groups) { group in
            Section(group.label) {
              ForEach(group.rows) { row in
                Button {
                  selectedModel = row.modelId
                  if let firstValid = row.chips.first(where: { $0.effort == selectedEffort })?.effort
                      ?? row.defaultEffort
                      ?? row.chips.first?.effort {
                    selectedEffort = firstValid
                  }
                  if !row.fastSupported && !row.ultrafastSupported {
                    selectedSpeed = "standard"
                  } else if selectedSpeed == "ultrafast" && !row.ultrafastSupported {
                    selectedSpeed = "standard"
                  } else if selectedSpeed == "fast" && !row.fastSupported {
                    selectedSpeed = "standard"
                  }
                } label: {
                  HStack {
                    VStack(alignment: .leading, spacing: 2) {
                      Text(row.label)
                        .foregroundStyle(.primary)
                      Text(row.modelId)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    }
                    Spacer()
                    if selectedModel == row.modelId || selectedModel == row.id {
                      Image(systemName: "checkmark")
                        .foregroundStyle(.tint)
                    }
                  }
                }
              }
            }
          }
        }
      }
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.cancel) { dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(strings.save) {
            Task {
              if let model = selectedModel {
                let speedToSend: String? = {
                  guard let row = selectedRow, row.fastSupported || row.ultrafastSupported else {
                    return nil
                  }
                  return selectedSpeed
                }()
                let effortToSend: String? = requiresEffort ? selectedEffort : selectedEffort
                await onApply(model, effortToSend, speedToSend)
              } else {
                await onApply(nil, nil, nil)
              }
            }
          }
          .disabled(isSaving)
        }
      }
    }
  }
}

// MARK: - Folder Browser Sheet with Explicit Trust Confirmation

private struct ProfileFolderBrowserSheet: View {
  @ObservedObject var store: CommodoreProfileStore
  let onLinked: () -> Void

  @State private var filterText = ""
  @State private var pendingTrustPath: String?
  @Environment(\.dismiss) private var dismiss

  private var strings: ProfileStrings { store.strings }

  private var filteredEntries: [ProfileFolderEntry] {
    let entries = store.folderListing?.entries ?? []
    let needle = filterText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if needle.isEmpty { return entries }
    return entries.filter { $0.name.lowercased().contains(needle) }
  }

  var body: some View {
    NavigationStack {
      List {
        if let err = store.folderErrorMessage {
          Section {
            Label(err, systemImage: "exclamationmark.triangle.fill")
              .font(.footnote)
              .foregroundStyle(.red)
          }
        }

        if let listing = store.folderListing {
          Section {
            Text(listing.path)
              .font(.caption.monospaced())
              .foregroundStyle(.secondary)
              .textSelection(.enabled)

            Button {
              pendingTrustPath = listing.path
            } label: {
              Label(strings.folderUseCurrent, systemImage: "checkmark.circle")
            }
            .disabled(store.isSaving)

            if let parent = listing.parentPath {
              Button {
                filterText = ""
                Task { await store.loadFolders(path: parent) }
              } label: {
                Label(strings.folderUp, systemImage: "arrow.up.left")
              }
            }
          }

          if listing.roots.count > 1 {
            Section {
              ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                  ForEach(listing.roots, id: \.self) { root in
                    Button(root) {
                      filterText = ""
                      Task { await store.loadFolders(path: root) }
                    }
                    .buttonStyle(.bordered)
                    .font(.caption.monospaced())
                  }
                }
                .padding(.vertical, 2)
              }
            }
          }

          Section {
            if filteredEntries.isEmpty {
              Text(strings.folderNoSubfolders)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            } else {
              ForEach(filteredEntries) { entry in
                HStack {
                  Button {
                    filterText = ""
                    Task { await store.loadFolders(path: entry.path) }
                  } label: {
                    HStack {
                      Image(systemName: "folder")
                        .foregroundStyle(entry.accessible ? .primary : .secondary)
                      Text(entry.name)
                        .foregroundStyle(entry.accessible ? .primary : .secondary)
                      if !entry.accessible {
                        Text(strings.folderInaccessible)
                          .font(.caption2)
                          .foregroundStyle(.secondary)
                      }
                    }
                  }
                  .disabled(!entry.accessible)

                  Spacer()

                  if entry.accessible {
                    Button {
                      pendingTrustPath = entry.path
                    } label: {
                      Image(systemName: "plus.circle")
                    }
                    .buttonStyle(.borderless)
                    .disabled(store.isSaving)
                  }
                }
              }
            }
          } footer: {
            if listing.truncated {
              Text(strings.folderTruncated)
            }
          }
        } else if store.isLoadingFolders {
          HStack {
            ProgressView()
            Text(strings.loading)
              .font(.subheadline)
              .foregroundStyle(.secondary)
          }
        }
      }
      .searchable(text: $filterText, prompt: strings.folderFilterPlaceholder)
      .navigationTitle(strings.folderBrowserTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.close) { dismiss() }
        }
      }
      .task {
        await store.loadFolders(path: nil)
      }
      .alert(
        strings.trustConfirmTitle,
        isPresented: Binding(
          get: { pendingTrustPath != nil },
          set: { if !$0 { pendingTrustPath = nil } }
        ),
        presenting: pendingTrustPath
      ) { path in
        Button(strings.cancel, role: .cancel) {
          pendingTrustPath = nil
        }
        Button(strings.trustConfirmAction) {
          let selectedPath = path
          pendingTrustPath = nil
          Task {
            let ok = await store.linkTheater(path: selectedPath)
            if ok {
              onLinked()
            }
          }
        }
      } message: { path in
        Text(strings.trustConfirmMessage(path: path))
      }
    }
  }
}

// MARK: - Delete Commodore Confirmation Sheet

private struct ProfileDeleteSheet: View {
  @ObservedObject var store: CommodoreProfileStore
  let onDeleted: () -> Void

  @State private var typedAlias = ""
  @Environment(\.dismiss) private var dismiss

  private var strings: ProfileStrings { store.strings }

  private var canConfirm: Bool {
    guard let preview = store.deletePreview else { return false }
    return !store.isSaving && typedAlias == preview.confirmationAlias
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(strings.deletePreservesTheaters)
            .font(.subheadline)
        }

        if let err = store.deleteErrorMessage {
          Section {
            Label(err, systemImage: "exclamationmark.triangle.fill")
              .font(.footnote)
              .foregroundStyle(.red)
          }
        }

        if store.isLoadingDeletePreview {
          Section {
            HStack(spacing: 10) {
              ProgressView()
              Text(strings.deletePreviewLoading)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            }
          }
        } else if let preview = store.deletePreview {
          Section {
            Text(strings.deleteImpactSummary(preview))
              .font(.footnote)
              .foregroundStyle(.secondary)

            if preview.activeTurn {
              Label(strings.deleteActiveTurnWarning, systemImage: "exclamationmark.circle.fill")
                .font(.footnote)
                .foregroundStyle(.orange)
            }
            if preview.legacyWarning {
              Label(strings.deleteLegacyWarning, systemImage: "info.circle")
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
          }

          Section {
            TextField(preview.confirmationAlias, text: $typedAlias)
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled()
          } footer: {
            Text(strings.deleteConfirmPrompt(preview.confirmationAlias))
          }

          Section {
            Button(role: .destructive) {
              Task {
                let ok = await store.confirmDelete(typedAlias: typedAlias)
                if ok { onDeleted() }
              }
            } label: {
              HStack {
                Text(strings.deleteConfirmButton)
                Spacer()
                if store.isSaving {
                  ProgressView()
                }
              }
            }
            .disabled(!canConfirm)
          }
        }
      }
      .navigationTitle(strings.deleteTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.cancel) { dismiss() }
        }
      }
      .task {
        await store.loadDeletePreview()
      }
    }
  }
}

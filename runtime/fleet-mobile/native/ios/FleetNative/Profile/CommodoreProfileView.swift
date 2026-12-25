import SwiftUI

/// A part of the profile form the detail screen can open directly.
enum CommodoreProfileFocus: Hashable {
  case theaters
}

struct CommodoreProfileView: View {
  @StateObject private var store: CommodoreProfileStore

  @State private var showLookSheet = false
  @State private var modelTarget: ProfileModelTarget?
  @State private var showFolderBrowserSheet = false
  @State private var showDeleteSheet = false
  @State private var pendingRemovalTheater: ProfileTheaterSummary?
  @State private var didApplyFocus = false
  @State private var didApplyStart = false
  @Environment(\.commodoreDetailAvatarBook) private var avatarBook
  private let focus: CommodoreProfileFocus?
  private let showsDescription: Bool
  private let title: String?
  private let editsLook: Bool
  private let startsAddingTheater: Bool

  init(session: ConsoleSessionHandle, commodoreId: String) {
    _store = StateObject(wrappedValue: CommodoreProfileStore(session: session, commodoreId: commodoreId))
    self.focus = nil
    self.showsDescription = true
    self.title = nil
    self.editsLook = true
    self.startsAddingTheater = false
  }

  /// The Commodore detail screen owns the store so its rows keep showing the values edited here.
  /// Its Settings row leaves the description to the Info section (6272638ac `info` / `settings`), and the
  /// name and look to the detail's own Edit button unless `editsLook` says there is no such button around.
  init(store: CommodoreProfileStore, focus: CommodoreProfileFocus? = nil, showsDescription: Bool = true, title: String? = nil,
       editsLook: Bool = false, startsAddingTheater: Bool = false) {
    _store = StateObject(wrappedValue: store)
    self.focus = focus
    self.showsDescription = showsDescription
    self.title = title
    self.editsLook = editsLook
    self.startsAddingTheater = startsAddingTheater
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
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else if store.view == nil, let err = store.errorMessage {
        VStack(spacing: 12) {
          Image(systemName: "exclamationmark.triangle")
            .fleetText(.title, weight: .medium)
            .foregroundStyle(FleetPalette.secondary)
          Text(err)
            .fleetText(.aux)
            .multilineTextAlignment(.center)
            .foregroundStyle(FleetPalette.secondary)
          Button { Task { await store.reload() } } label: { SettingsPrimaryLabel(title: strings.retry) }
            .buttonStyle(.plain)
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
      if startsAddingTheater, !didApplyStart, store.view != nil, store.canEdit {
        didApplyStart = true
        showFolderBrowserSheet = true
      }
    }
    .refreshable {
      await store.reload()
    }
    .tint(FleetPalette.text)
    .background(FleetPalette.canvas.ignoresSafeArea())
    .modifier(ProfileModelSheets(store: store, target: $modelTarget))
    .modifier(CommodoreLookEditing(store: store, isPresented: $showLookSheet))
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
        .fleetText(.title, weight: .medium)
        .foregroundStyle(FleetPalette.secondary)
      Text(strings.deletedBanner)
        .fleetText(.body, weight: .medium)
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
    ScrollView {
      VStack(alignment: .leading, spacing: FleetSpace.xl) {
        if let err = store.errorMessage {
          Text(err).fleetText(.aux).foregroundStyle(FleetPalette.coral).padding(.horizontal, FleetSpace.l)
        } else if let notice = store.statusNotice {
          Text(notice).fleetText(.aux).foregroundStyle(FleetPalette.secondary).padding(.horizontal, FleetSpace.l)
        }

        if editsLook { headerSection }
        if showsDescription { descriptionSection }
        theatersSection
        // The detail screen's Theaters row is about the folders alone; the rest stands in Settings.
        if focus != .theaters || editsLook {
          modelsSection
          if store.canEdit { dangerSection }
        }
      }
      .padding(.horizontal, FleetSpace.screen)
      .padding(.vertical, FleetSpace.s)
      .frame(maxWidth: 560)
      .frame(maxWidth: .infinity)
    }
    .scrollDismissesKeyboard(.interactively)
  }

  /// Only where the detail screen is not behind this form, so its name and Edit button are out of reach.
  private var headerSection: some View {
    CardSection {
      HStack(spacing: FleetSpace.m) {
        MongleAvatarView(input: avatarInput).accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text(store.displayName)
            .fleetText(.body, weight: .medium)
            .foregroundStyle(FleetPalette.text)
          if let view = store.view, !view.boardReady || view.run.phase == "error" {
            Text(statusLabel(for: view)).fleetText(.aux).foregroundStyle(FleetPalette.coral)
          }
        }
        Spacer(minLength: FleetSpace.s)
        if store.canEdit {
          Button { showLookSheet = true } label: {
            Text(strings.editLook)
              .fleetText(.aux, weight: .medium)
              .foregroundStyle(FleetPalette.text)
              .frame(minHeight: FleetSpace.touch)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(store.isSaving || avatarBook == nil)
          .accessibilityIdentifier("commodoreProfileEditLook")
        }
      }
      .cardRow()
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
        size: 36
      )
    }
    return MongleAvatarInput(
      baseId: 0,
      tone: nil,
      role: "commodore",
      state: "idle",
      activity: nil,
      size: 36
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
    CardSection(
      title: strings.descriptionSection,
      note: strings.descriptionFooter(
        rev: store.view?.state.descriptionRev ?? 0,
        count: store.descriptionDraft.count,
        max: ProfileConstants.maxDescriptionLength
      )
    ) {
      TextEditor(text: $store.descriptionDraft)
        .scrollContentBackground(.hidden)
        .frame(minHeight: 100)
        .fleetText(.body)
        .overlay(alignment: .topLeading) {
          if store.descriptionDraft.isEmpty {
            Text(strings.descriptionPlaceholder)
              .fleetText(.body)
              .foregroundStyle(FleetPalette.secondary)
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
        .cardRow()

      if store.isDescriptionDirty {
        SettingsRowLine()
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
          .cardRow()
        }
        .buttonStyle(.plain)
        .disabled(store.isSaving)
      }
    }
  }

  private var theatersSection: some View {
    CardSection(title: strings.theatersSection, note: strings.theatersHint) {
      if store.theaters.isEmpty {
        Text(strings.theatersEmpty)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
          .cardRow()
      } else {
        ForEach(Array(store.theaters.enumerated()), id: \.element.id) { index, theater in
          if index > 0 { SettingsRowLine() }
          HStack {
            VStack(alignment: .leading, spacing: 2) {
              Text(theater.label)
                .fleetText(.body)
                .foregroundStyle(FleetPalette.text)
              if theater.isMissing {
                Text(strings.theaterMissing)
                  .fleetText(.aux)
                  .foregroundStyle(FleetPalette.coral)
              }
            }
            Spacer()
            if store.canEdit {
              Button { pendingRemovalTheater = theater } label: {
                Text(strings.removeTheater)
                  .fleetText(.aux)
                  .foregroundStyle(FleetPalette.secondary)
                  .frame(minHeight: FleetSpace.touch)
                  .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .disabled(store.isSaving)
            }
          }
          .cardRow()
        }
      }

      if store.canEdit {
        SettingsRowLine()
        Button {
          showFolderBrowserSheet = true
        } label: {
          SettingsRowLabel(symbol: "folder.badge.plus", title: strings.addTheater, showsChevron: false)
        }
        .buttonStyle(.plain)
        .disabled(store.isSaving)
        .accessibilityIdentifier("commodoreAddTheater")
      }
    }
    .id(CommodoreProfileFocus.theaters)
  }

  @ViewBuilder
  private var modelsSection: some View {
    if let view = store.view {
      CardSection(title: strings.modelSection) {
        modelRow(
          strings.commodoreModelLabel,
          [store.commodoreModelSummary(view), view.state.model == nil ? strings.defaultTag : nil]
            .compactMap { $0 }.joined(separator: " · ")
        ) { modelTarget = .commodore }
        SettingsRowLine()
        modelRow(strings.commanderModelLabel, store.commanderModelSummary(view)) { modelTarget = .commander }
      }
    }
  }

  private func modelRow(_ title: String, _ value: String, action: @escaping () -> Void) -> some View {
    Button(action: action) { SettingsRowLabel(title: title, value: value) }
      .buttonStyle(.plain)
      .disabled(store.isSaving || !store.canEdit)
  }

  private var dangerSection: some View {
    CardSection {
      Button(role: .destructive) {
        showDeleteSheet = true
      } label: {
        HStack(spacing: FleetSpace.m) {
          Image(systemName: "trash").font(.system(size: 18)).frame(width: 24).accessibilityHidden(true)
          Text(strings.deleteCommodore).fleetText(.body)
        }
        .foregroundStyle(FleetPalette.coral)
        .cardRow()
      }
      .buttonStyle(.plain)
      .disabled(store.isSaving)
    }
  }
}

/// A titled group on the canvas. System lists round their groups more than `FleetRadius.card`.
struct CardSection<Content: View>: View {
  var title: String? = nil
  var note: String? = nil
  @ViewBuilder let content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: FleetSpace.s) {
      if let title {
        Text(title)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
          .padding(.horizontal, FleetSpace.l)
          .accessibilityAddTraits(.isHeader)
      }
      SettingsGroup { content }
      if let note { SettingsNote(note) }
    }
  }
}

extension View {
  func fleetFormSurface() -> some View {
    scrollContentBackground(.hidden).background(FleetPalette.canvas).tint(FleetPalette.text)
  }

  func cardRow() -> some View {
    frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, FleetSpace.l)
      .padding(.vertical, FleetSpace.s)
      .frame(minHeight: 54)
      .contentShape(Rectangle())
  }
}

// MARK: - Model Picker Sheet

enum ProfileModelTarget: String, Identifiable {
  case commodore, commander
  var id: String { rawValue }
}

extension CommodoreProfileStore {
  func commodoreModelSummary(_ view: ProfileCommodoreView) -> String {
    summary(model: view.state.model ?? view.defaults.model, effort: view.state.effort ?? view.defaults.effort,
            speed: view.state.speed, roster: agentRoster)
  }

  func commanderModelSummary(_ view: ProfileCommodoreView) -> String {
    guard let model = view.state.commanderModel else { return strings.routingLabel }
    return summary(model: model, effort: view.state.commanderEffort, speed: view.state.commanderSpeed, roster: launchRoster)
  }

  private func summary(model: String, effort: String?, speed: String?, roster: [ProfileModelGroup]) -> String {
    var parts = [ModelNames.display(model, in: roster)]
    // A model without effort levels keeps an old value on the server but never runs with it.
    if let effort, ModelNames.row(model, in: roster)?.chips.isEmpty != true { parts.append(ModelNames.effort(effort)) }
    if let speed, speed != "standard" { parts.append(speed == "fast" ? strings.speedFast : strings.speedUltrafast) }
    return parts.joined(separator: " · ")
  }
}

/// The two model pickers, opened from the settings form and straight from the detail screen.
struct ProfileModelSheets: ViewModifier {
  @ObservedObject var store: CommodoreProfileStore
  @Binding var target: ProfileModelTarget?

  func body(content: Content) -> some View {
    content.sheet(item: $target) { target in
      if let view = store.view {
        Group {
          switch target {
          case .commodore:
            ProfileModelPickerSheet(
              title: store.strings.commodoreModelLabel,
              groups: store.agentRoster,
              currentModel: view.state.model,
              currentEffort: view.state.effort,
              currentSpeed: view.state.speed,
              fallbackLabel: "\(ModelNames.display(view.defaults.model, in: store.agentRoster)) · \(ModelNames.effort(view.defaults.effort))",
              resetTitle: store.strings.useDefaultModel,
              role: .commodore,
              guide: store.modelGuide,
              errorMessage: store.errorMessage,
              strings: store.strings,
              isSaving: store.isSaving
            ) { model, effort, speed in
              if await store.saveCommodoreCoordinates(model: model, effort: effort, speed: speed) { self.target = nil }
            }
          case .commander:
            ProfileModelPickerSheet(
              title: store.strings.commanderModelLabel,
              groups: store.launchRoster,
              currentModel: view.state.commanderModel,
              currentEffort: view.state.commanderEffort,
              currentSpeed: view.state.commanderSpeed,
              fallbackLabel: store.strings.routingHint,
              resetTitle: store.strings.routingLabel,
              role: .commander,
              guide: store.modelGuide,
              errorMessage: store.errorMessage,
              strings: store.strings,
              isSaving: store.isSaving
            ) { model, effort, speed in
              if await store.saveCommanderCoordinates(model: model, effort: effort, speed: speed) { self.target = nil }
            }
          }
        }
        .task {
          store.errorMessage = nil // only this picker's own save may fail here
          await store.loadModelGuide()
        }
      }
    }
  }
}

private struct ProfileModelPickerSheet: View {
  let title: String
  let groups: [ProfileModelGroup]
  let fallbackLabel: String
  let resetTitle: String
  let role: ProfileModelGuide.Role
  let guide: ProfileModelGuide?
  let errorMessage: String?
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
    role: ProfileModelGuide.Role,
    guide: ProfileModelGuide?,
    errorMessage: String?,
    strings: ProfileStrings,
    isSaving: Bool,
    onApply: @escaping (String?, String?, String?) async -> Void
  ) {
    self.title = title
    self.groups = groups
    self.fallbackLabel = fallbackLabel
    self.resetTitle = resetTitle
    self.role = role
    self.guide = guide
    self.errorMessage = errorMessage
    self.strings = strings
    self.isSaving = isSaving
    self.onApply = onApply
    // A stored id may use an older spelling than the roster row it means.
    _selectedModel = State(initialValue: currentModel.map { ModelNames.row($0, in: groups)?.modelId ?? $0 })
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
    selectedRow?.chips.map(\.effort) ?? ProfileConstants.defaultEfforts
  }

  private var threshold: Double? { guide?.threshold(role) }

  private func levelLabel(_ row: ProfileModelRow) -> String {
    guard let threshold, let effort = row.recommendedEffort(threshold: threshold) else { return strings.effortLevels(row.chips.count) }
    return strings.recommended(effort, only: effort == row.chips.last?.effort)
  }

  var body: some View {
    NavigationStack {
      Form {
        Group {
          if let errorMessage {
            Section {
              Label(errorMessage, systemImage: "exclamationmark.triangle.fill").fleetText(.aux).foregroundStyle(FleetPalette.coral)
            }
          }

          Section {
            Button {
              selectedModel = nil
            } label: {
              HStack {
                VStack(alignment: .leading, spacing: 2) {
                  Text(resetTitle)
                    .foregroundStyle(FleetPalette.text)
                  Text(fallbackLabel)
                    .fleetText(.aux)
                    .foregroundStyle(FleetPalette.secondary)
                }
                Spacer()
                if selectedModel == nil {
                  Image(systemName: "checkmark")
                    .foregroundStyle(FleetPalette.text)
                }
              }
            }
          } footer: {
            if role == .commander, selectedModel == nil, let guide, let summary = strings.poolSummary(guide) {
              Text(summary).accessibilityIdentifier("commodoreRoutingPoolSummary")
            }
          }

          if let model = selectedModel {
            Section {
              if availableEfforts.isEmpty {
                Text(strings.effortLevels(0)).foregroundStyle(FleetPalette.secondary)
              } else {
                Picker(strings.effortLabel, selection: $selectedEffort) {
                  ForEach(availableEfforts, id: \.self) { effort in
                    Text(ModelNames.effort(effort)).tag(effort)
                  }
                }
                .pickerStyle(.segmented)
              }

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
            } header: {
              Text("\(ModelNames.display(model, in: groups)) · \(strings.effortLabel)")
            } footer: {
              if let row = selectedRow, let threshold, !row.chips.isEmpty {
                Text(strings.scoreReadout(row, effort: selectedEffort, threshold: threshold))
              }
            }
            .id(model)
          }

          if groups.isEmpty {
            Section {
              Text(strings.rosterEmpty)
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.secondary)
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
                          .foregroundStyle(FleetPalette.text)
                        Text(levelLabel(row))
                          .fleetText(.aux)
                          .foregroundStyle(FleetPalette.secondary)
                      }
                      Spacer()
                      if selectedModel == row.modelId || selectedModel == row.id {
                        Image(systemName: "checkmark")
                          .foregroundStyle(FleetPalette.text)
                      }
                    }
                  }
                }
              }
            }
          }
        }
        .listRowBackground(FleetPalette.card)
      }
      .fleetFormSurface()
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
                // The Commodore write needs an effort even for a model that ignores it.
                await onApply(model, role == .commander && availableEfforts.isEmpty ? nil : selectedEffort, speedToSend)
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
  @State private var isEditingPath = false
  @State private var jumpPath = ""
  @FocusState private var pathFocused: Bool
  @Environment(\.dismiss) private var dismiss

  private var strings: ProfileStrings { store.strings }

  private var filteredEntries: [ProfileFolderEntry] {
    let entries = store.folderListing?.entries ?? []
    let needle = filterText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if needle.isEmpty { return entries }
    return entries.filter { $0.name.lowercased().contains(needle) }
  }

  private func open(_ path: String) {
    guard !store.isLoadingFolders else { return }
    filterText = ""
    Task {
      await store.loadFolders(path: path)
      // A path that could not be opened stays in the field, next to its error, to be corrected.
      if store.folderErrorMessage == nil { isEditingPath = false }
    }
  }

  private func pathBar(_ listing: ProfileFolderListing) -> some View {
    HStack(spacing: 4) {
      ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 2) {
            let crumbs = listing.breadcrumbs
            ForEach(Array(crumbs.enumerated()), id: \.element.path) { index, crumb in
              if index > 1 {
                Text(crumbs[0].path.hasSuffix("\\") ? "\\" : "/").foregroundStyle(FleetPalette.secondary).accessibilityHidden(true)
              }
              Button(crumb.label) { open(crumb.path) }
                .buttonStyle(.borderless)
                .foregroundStyle(index == crumbs.count - 1 ? FleetPalette.text : FleetPalette.secondary)
                .fontWeight(index == crumbs.count - 1 ? .semibold : .regular)
                .frame(minWidth: 24, minHeight: 44)
                .contentShape(Rectangle())
            }
          }
          .font(.footnote.monospaced())
        }
      // A deep path opens on the folder it is in, not on its root.
      .defaultScrollAnchor(.trailing)
      .id(listing.path)
      .accessibilityElement(children: .contain)
      .accessibilityLabel(strings.folderPath)
      .accessibilityIdentifier("theaterBreadcrumbs")

      Button {
        jumpPath = listing.path
        isEditingPath = true
        pathFocused = true
      } label: {
        Image(systemName: "character.cursor.ibeam").frame(width: 44, height: 44).contentShape(Rectangle())
      }
      .buttonStyle(.borderless)
      .accessibilityLabel(strings.folderEnterPath)
      .accessibilityIdentifier("theaterEnterPath")
    }
  }

  private func pathField(_ listing: ProfileFolderListing) -> some View {
    let target = jumpPath.trimmingCharacters(in: .whitespacesAndNewlines)
    return HStack(spacing: 10) {
      TextField(strings.folderJumpPlaceholder(listing.path), text: $jumpPath)
        .font(.footnote.monospaced())
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .keyboardType(.URL)
        .submitLabel(.go)
        .focused($pathFocused)
        .onSubmit { if !target.isEmpty { open(target) } }
        .accessibilityLabel(strings.folderEnterPath)
        .accessibilityIdentifier("theaterPathField")
      Button(strings.folderGo) { open(target) }
        .disabled(target.isEmpty || store.isLoadingFolders)
        .accessibilityIdentifier("theaterPathGo")
      Button {
        isEditingPath = false
        store.folderErrorMessage = nil
      } label: {
        Image(systemName: "xmark").frame(width: 32, height: 44).contentShape(Rectangle())
      }
      .accessibilityLabel(strings.cancel)
    }
    .buttonStyle(.borderless)
  }

  var body: some View {
    NavigationStack {
      List {
        Group {
          if let err = store.folderErrorMessage {
            Section {
              Label(err, systemImage: "exclamationmark.triangle.fill")
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.coral)
            }
          }

          if let listing = store.folderListing {
            Section {
              if isEditingPath { pathField(listing) } else { pathBar(listing) }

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
                      .buttonStyle(.plain)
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
                  .fleetText(.aux)
                  .foregroundStyle(FleetPalette.secondary)
              } else {
                ForEach(filteredEntries) { entry in
                  HStack {
                    Button {
                      filterText = ""
                      Task { await store.loadFolders(path: entry.path) }
                    } label: {
                      HStack {
                        Image(systemName: "folder")
                          .foregroundStyle(entry.accessible ? FleetPalette.text : FleetPalette.secondary)
                        Text(entry.name)
                          .foregroundStyle(entry.accessible ? FleetPalette.text : FleetPalette.secondary)
                        if !entry.accessible {
                          Text(strings.folderInaccessible)
                            .fleetText(.aux)
                            .foregroundStyle(FleetPalette.secondary)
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
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.secondary)
            }
          }
        }
        .listRowBackground(FleetPalette.card)
      }
      .fleetFormSurface()
      .searchable(text: $filterText, prompt: strings.folderFilterPlaceholder)
      .scrollDismissesKeyboard(.interactively)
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

// MARK: - Delete Confirmation (Console `CommodoreDeleteFlow`)

/// Two steps: what goes and what stays, then the name. Nothing is sent before the name matches.
struct ProfileDeleteSheet: View {
  @ObservedObject var store: CommodoreProfileStore
  let onDeleted: () -> Void

  @State private var confirmsName = false
  @State private var typedAlias = ""
  @FocusState private var nameFocused: Bool
  @Environment(\.dismiss) private var dismiss

  private var strings: ProfileStrings { store.strings }
  private var name: String { store.deletePreview?.confirmationAlias ?? store.displayName }

  private var canConfirm: Bool {
    guard let preview = store.deletePreview else { return false }
    return store.canEdit && !store.isSaving && !store.isDeletionBlocked && preview.isConfirmed(by: typedAlias)
  }

  var body: some View {
    NavigationStack {
      Form {
        Group {
          Section {
            VStack(alignment: .leading, spacing: 6) {
              Text(strings.deleteQuestion(name)).fleetText(.body, weight: .medium)
              if !confirmsName { Text(strings.deleteLead).fleetText(.aux).foregroundStyle(FleetPalette.secondary) }
              Text(strings.deleteIrreversible).fleetText(.aux).foregroundStyle(FleetPalette.coral)
            }
            .padding(.vertical, 4)
          }

          if let error = store.deleteErrorMessage {
            Section {
              Label(error, systemImage: "exclamationmark.triangle.fill").fleetText(.aux).foregroundStyle(FleetPalette.coral)
              if store.deletePreview == nil, !store.isDeletionBlocked {
                Button(strings.retry) { reload() }
              }
            }
          }

          if store.isLoadingDeletePreview {
            HStack(spacing: 10) {
              ProgressView()
              Text(strings.deletePreviewLoading).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
            }
          } else if let preview = store.deletePreview {
            if confirmsName { nameStep(preview) } else { impactStep(preview) }
          }
        }
        .listRowBackground(FleetPalette.card)
      }
      .fleetFormSurface()
      .navigationTitle(strings.deleteCommodore)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(confirmsName ? strings.deleteBack : strings.cancel) {
            if confirmsName {
              confirmsName = false
              typedAlias = ""
              store.deleteErrorMessage = nil
            } else {
              dismiss()
            }
          }
          .disabled(store.isSaving)
          .accessibilityIdentifier("commodoreDeleteBack")
        }
        if !confirmsName {
          ToolbarItem(placement: .confirmationAction) {
            Button(strings.deleteNext) {
              store.deleteErrorMessage = nil
              confirmsName = true
              nameFocused = true
            }
            .disabled(store.deletePreview == nil || store.isDeletionBlocked || !store.canEdit)
            .accessibilityIdentifier("commodoreDeleteNext")
          }
        }
      }
    }
    .interactiveDismissDisabled(store.isSaving)
    .task { reload() }
    .onChange(of: store.isDeleted) { _, deleted in if deleted { onDeleted() } }
    .accessibilityIdentifier("commodoreDeleteSheet")
  }

  private func reload() {
    store.deleteErrorMessage = nil
    Task { await store.loadDeletePreview() }
  }

  @ViewBuilder
  private func impactStep(_ preview: ProfileDeletePreview) -> some View {
    let warnings = strings.deleteWarnings(preview)
    if !warnings.isEmpty {
      Section {
        ForEach(warnings, id: \.self) { line in
          Label(line, systemImage: "exclamationmark.circle.fill").fleetText(.aux).foregroundStyle(FleetPalette.warn)
        }
      }
    }
    Section {
      ForEach(strings.deleteImpact(preview), id: \.self) { Text($0).fleetText(.aux) }
    } header: {
      HStack {
        Text(strings.deletes)
        Spacer()
        if let size = strings.deleteSize(preview) { Text(size) }
      }
    }
    Section(strings.keeps) {
      ForEach(strings.deleteKept(preview), id: \.self) { line in
        Text(line).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
      }
    }
  }

  @ViewBuilder
  private func nameStep(_ preview: ProfileDeletePreview) -> some View {
    Section {
      TextField(preview.confirmationAlias, text: $typedAlias)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .focused($nameFocused)
        .disabled(store.isSaving)
        .accessibilityIdentifier("commodoreDeleteName")
    } footer: {
      Text(strings.deleteConfirmPrompt(preview.confirmationAlias))
    }
    Section {
      Button(role: .destructive) {
        Task {
          if await !store.confirmDelete(typedAlias: typedAlias), store.deletePreview?.isConfirmed(by: typedAlias) == false {
            typedAlias = "" // renamed meanwhile: ask for the new name from scratch
          }
        }
      } label: {
        HStack {
          Text(strings.deleteCommodore)
          Spacer()
          if store.isSaving { ProgressView() }
        }
      }
      .disabled(!canConfirm)
      .accessibilityIdentifier("commodoreDeleteConfirm")
    }
  }
}

// MARK: - Opened from a list row

/// Settings for a Commodore whose conversation is not open. The whole detail stays behind the conversation avatar.
struct CommodoreManageSheet: View {
  @StateObject private var store: CommodoreProfileStore
  private let focus: CommodoreProfileFocus?
  private let startsAddingTheater: Bool
  private let onClose: () -> Void

  init(session: ConsoleSessionHandle, commodoreId: String, focus: CommodoreProfileFocus? = nil,
       startsAddingTheater: Bool = false, onClose: @escaping () -> Void) {
    _store = StateObject(wrappedValue: CommodoreProfileStore(session: session, commodoreId: commodoreId))
    self.focus = focus
    self.startsAddingTheater = startsAddingTheater
    self.onClose = onClose
  }

  var body: some View {
    NavigationStack {
      CommodoreProfileView(store: store, focus: focus, showsDescription: false, editsLook: true,
                           startsAddingTheater: startsAddingTheater)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button(store.strings.close, action: onClose).accessibilityIdentifier("commodoreManageClose")
          }
        }
    }
    .onChange(of: store.isDeleted) { _, deleted in if deleted { onClose() } }
    .accessibilityIdentifier("commodoreManageSheet")
  }
}

struct CommodoreDeleteSheet: View {
  @StateObject private var store: CommodoreProfileStore
  private let onClose: () -> Void

  init(session: ConsoleSessionHandle, commodoreId: String, onClose: @escaping () -> Void) {
    _store = StateObject(wrappedValue: CommodoreProfileStore(session: session, commodoreId: commodoreId))
    self.onClose = onClose
  }

  var body: some View { ProfileDeleteSheet(store: store, onDeleted: onClose) }
}

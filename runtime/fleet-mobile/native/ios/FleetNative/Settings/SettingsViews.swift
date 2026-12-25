import SwiftUI

// MARK: - Device appearance modifier

struct SettingsAppearanceModifier: ViewModifier {
  @ObservedObject var appearanceStore: DeviceAppearanceStore

  private var preferredScheme: ColorScheme? {
    switch appearanceStore.colorMode {
    case .system: return nil
    case .light: return .light
    case .dark: return .dark
    }
  }

  func body(content: Content) -> some View {
    content.preferredColorScheme(preferredScheme).tint(FleetPalette.text)
  }
}

extension View {
  func fleetSettingsAppearance(_ store: DeviceAppearanceStore) -> some View {
    modifier(SettingsAppearanceModifier(appearanceStore: store))
  }
}

/// Shows each text size as it will look, whatever size is on now.

private struct FontScalePreview: ViewModifier {
  @ScaledMetric private var size: CGFloat

  init(_ scale: SettingsFontScale) {
    _size = ScaledMetric(wrappedValue: scale.previewBasePointSize, relativeTo: .body)
  }

  func body(content: Content) -> some View {
    content.font(.system(size: SettingsFontScale.default.scaledSize(size)))
  }
}

// MARK: - Shared parts

enum SettingsSurface {
  /// A field or a chosen segment inside a card, whose light surface is already `raised`.
  static let inset: Color = {
    let light = UIColor(FleetPalette.canvas), dark = UIColor(FleetPalette.raised)
    return Color(uiColor: UIColor { ($0.userInterfaceStyle == .dark ? dark : light).resolvedColor(with: $0) })
  }()
}

/// On is the text color. The system switch keeps a white knob, which would vanish on it in dark mode.
struct SettingsSwitchStyle: ToggleStyle {
  @Environment(\.isEnabled) private var isEnabled
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func makeBody(configuration: Configuration) -> some View {
    Button { configuration.isOn.toggle() } label: {
      Capsule()
        .fill(configuration.isOn ? FleetPalette.text : FleetPalette.strongHairline)
        .frame(width: 52, height: 32)
        .overlay(alignment: configuration.isOn ? .trailing : .leading) {
          Circle().fill(configuration.isOn ? FleetPalette.inverse : FleetPalette.canvas).padding(3)
        }
        .opacity(isEnabled ? 1 : 0.5)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .animation(FleetMotion.popover(reduceMotion), value: configuration.isOn)
    }
    .buttonStyle(.plain)
    .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label } }
  }
}

/// One surface for a group of setting rows; lines are allowed only between the rows inside it.
struct SettingsGroup<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    VStack(spacing: 0) { content }
      .frame(maxWidth: .infinity)
      .background(FleetPalette.card)
      .clipShape(RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
  }
}

struct SettingsRowLine: View {
  var inset: CGFloat = FleetSpace.l

  var body: some View {
    Rectangle()
      .fill(FleetPalette.hairline)
      .frame(height: 1)
      .padding(.leading, inset)
  }
}

extension View {
  /// Behind a field docked at the bottom: rows end above it, and only a short fade shows that the list goes on.
  func fleetDockBackdrop() -> some View {
    background {
      FleetPalette.canvas
        .overlay(alignment: .top) {
          LinearGradient(colors: [FleetPalette.canvas.opacity(0), FleetPalette.canvas], startPoint: .top, endPoint: .bottom)
            .frame(height: FleetSpace.l)
            .offset(y: -FleetSpace.l)
        }
        .ignoresSafeArea(edges: .bottom)
        .allowsHitTesting(false)
    }
  }
}

struct SettingsNote: View {
  let text: String

  init(_ text: String) { self.text = text }

  var body: some View {
    Text(text)
      .fleetText(.aux)
      .foregroundStyle(FleetPalette.secondary)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, FleetSpace.l)
  }
}

/// Icon, name, one value at the end. The value moves below the name at accessibility text sizes.
struct SettingsRowLabel: View {
  var symbol: String? = nil
  let title: String
  var value: String? = nil
  var valueColor: Color = FleetPalette.secondary
  var showsDot = false
  var showsChevron = true
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    HStack(spacing: FleetSpace.m) {
      if let symbol {
        Image(systemName: symbol)
          .font(.system(size: 18))
          .foregroundStyle(FleetPalette.text)
          .frame(width: 24, height: 24)
          .overlay(alignment: .topTrailing) {
            if showsDot {
              Circle().fill(FleetPalette.text).frame(width: 7, height: 7).offset(x: 3, y: -3)
            }
          }
          .accessibilityHidden(true)
      }
      if dynamicTypeSize.isAccessibilitySize {
        VStack(alignment: .leading, spacing: FleetSpace.xs) {
          name
          valueText
        }
        Spacer(minLength: 0)
      } else {
        name
        Spacer(minLength: FleetSpace.s)
        valueText.lineLimit(1)
      }
      if showsChevron {
        Image(systemName: "chevron.forward")
          .font(.system(size: 13, weight: .medium))
          .foregroundStyle(FleetPalette.secondary)
          .accessibilityHidden(true)
      }
    }
    .padding(.horizontal, FleetSpace.l)
    .padding(.vertical, FleetSpace.m)
    .frame(minHeight: 54)
    .contentShape(Rectangle())
  }

  private var name: some View {
    Text(title).fleetText(.body).foregroundStyle(FleetPalette.text).multilineTextAlignment(.leading)
  }

  @ViewBuilder private var valueText: some View {
    if let value, !value.isEmpty {
      Text(value).fleetText(.aux).foregroundStyle(valueColor)
    }
  }
}

// MARK: - Phone root view

struct SettingsRootView: View {
  @ObservedObject var coordinator: SettingsCoordinator
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore

  let consoleSummary: SettingsConsoleSummary?
  let deviceLocaleIdentifier: String
  let onOpenConsoleManager: () -> Void
  let onExitSettings: (SettingsReturnOrigin?) -> Void

  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @FocusState private var isSearchFocused: Bool
  @State private var exitingDetailSection: SettingsRegisteredSection?

  init(
    coordinator: SettingsCoordinator,
    appearanceStore: DeviceAppearanceStore,
    displayStore: DisplaySettingsStore,
    consoleSummary: SettingsConsoleSummary?,
    deviceLocaleIdentifier: String = Locale.preferredLanguages.first ?? Locale.current.identifier,
    onOpenConsoleManager: @escaping () -> Void,
    onExitSettings: @escaping (SettingsReturnOrigin?) -> Void
  ) {
    self.coordinator = coordinator
    self.appearanceStore = appearanceStore
    self.displayStore = displayStore
    self.consoleSummary = consoleSummary
    self.deviceLocaleIdentifier = deviceLocaleIdentifier
    self.onOpenConsoleManager = onOpenConsoleManager
    self.onExitSettings = onExitSettings
  }

  private var resolvedLanguage: ResolvedSettingsLanguage {
    displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier)
  }

  private var strings: SettingsStrings {
    SettingsStrings(language: resolvedLanguage)
  }

  private var motionState: SettingsMotionState {
    displayStore.motionState(systemReduceMotion: systemReduceMotion)
  }

  private var transitionAnimation: Animation? {
    motionState.isReducedMotion ? nil : .snappy(duration: 0.24)
  }

  /// Keeps the departing direct-entry detail mounted during the overlay slide-out so the
  /// Settings list does not flash when `isOpen` and `activeSectionId` clear together.
  private var displayedSection: SettingsRegisteredSection? {
    coordinator.isOpen ? coordinator.activeSection : exitingDetailSection
  }

  var body: some View {
    let goBack = backAction
    VStack(spacing: 0) {
      topBar
      if let active = displayedSection,
         let provider = active.handler.bodyProvider(for: .phone) {
        detailContent(section: active, provider: provider)
      } else {
        listContent
      }
    }
    .background(FleetPalette.canvas.ignoresSafeArea())
    .fleetSettingsAppearance(appearanceStore)
    .accessibilityAction(.escape, goBack)
    .simultaneousGesture(
      DragGesture(minimumDistance: MobileHomeMotionSpec.dragActivationDistance)
        .onEnded { value in
          let dx = value.translation.width
          guard value.startLocation.x <= MobileHomeMotionSpec.edgeGuardWidth,
                dx > abs(value.translation.height) * MobileHomeMotionSpec.horizontalDominanceRatio,
                dx >= 80 || value.velocity.width > MobileHomeMotionSpec.flickVelocityThreshold else { return }
          goBack()
        }
    )
    .animation(transitionAnimation, value: displayedSection?.id)
    .animation(transitionAnimation, value: coordinator.subScreens.count)
    .onChange(of: coordinator.isOpen) { _, isOpen in
      if isOpen {
        exitingDetailSection = nil
      }
    }
    .sheet(item: $coordinator.activeChoicePopup) { popup in
      let capturedOwnerEpoch = displayStore.ownerEpoch
      SettingsChoiceSheetView(
        popup: popup,
        appearanceStore: appearanceStore,
        displayStore: displayStore,
        capturedOwnerEpoch: capturedOwnerEpoch,
        strings: strings,
        deviceLocaleIdentifier: deviceLocaleIdentifier,
        onDismiss: { coordinator.dismissChoicePopup() }
      )
      .fleetSettingsAppearance(appearanceStore)
      .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
      .presentationDragIndicator(.visible)
    }
    .onChange(of: displayStore.ownerEpoch) { _, _ in
      if coordinator.activeChoicePopup == .language {
        coordinator.dismissChoicePopup()
      }
    }
    .task(id: displayStore.ownerEpoch) {
      await displayStore.loadIfNeeded()
    }
  }

  // MARK: - Top bar

  // The back button, VoiceOver escape and an edge swipe share one visit-scoped action.
  private var backAction: () -> Void {
    let capturedGen = coordinator.sessionGeneration
    let capturedReg = coordinator.registrationVersion
    let capturedVisit = coordinator.visitVersion
    return {
      let previousSection = coordinator.activeSection
      let outcome = coordinator.handleBack(
        expectedGeneration: capturedGen,
        expectedRegistrationVersion: capturedReg,
        expectedVisitVersion: capturedVisit
      )
      switch outcome {
      case .exitedToOrigin(let origin):
        if let previousSection, previousSection.handler.bodyProvider(for: .phone) != nil {
          exitingDetailSection = previousSection
        }
        onExitSettings(origin)
      case .returnedToList(_, _, let focusId):
        isSearchFocused = (focusId == "search")
      default:
        break
      }
    }
  }

  private var topBar: some View {
    FleetTopBar {
      Button(action: backAction) { FleetBarIcon(symbol: "chevron.backward") }
        .buttonStyle(.plain)
        .accessibilityLabel(backAccessibilityLabel)
    } center: {
      Text(topBarTitle)
        .fleetText(.body, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
        .accessibilityAddTraits(.isHeader)
    } trailing: {
      SettingsSavingSlot(text: displayStore.isSaving ? strings.saving : nil)
    }
  }

  private var backAccessibilityLabel: String {
    (coordinator.activeSectionId != nil && !coordinator.openedDirectDetail && coordinator.subScreens.isEmpty)
      ? strings.backToSettings
      : strings.back
  }

  private var topBarTitle: String {
    if let sub = coordinator.topSubScreen { return sub.title }
    if let active = displayedSection { return active.title }
    return strings.settingsTitle
  }

  // MARK: - Detail screen

  private func detailContent(
    section: SettingsRegisteredSection,
    provider: SettingsSectionBodyProvider
  ) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: FleetSpace.l) {
        displayErrors
        provider(coordinator.topSubScreen)
      }
      .padding(.horizontal, FleetSpace.screen)
      .padding(.vertical, FleetSpace.m)
    }
  }

  // MARK: - List screen

  private var listContent: some View {
    let capturedGen = coordinator.sessionGeneration
    let capturedReg = coordinator.registrationVersion
    let capturedVisit = coordinator.visitVersion
    let capturedEpoch = displayStore.ownerEpoch
    let tokens = SettingsSearchEngine.tokenize(coordinator.searchQuery)
    let showConsole = matchesConsole(tokens: tokens)
    let featuredRows = filteredSections(in: .featured, tokens: tokens)
    let showColorMode = matchesColorMode(tokens: tokens)
    let showFontScale = matchesFontScale(tokens: tokens)
    let showLanguage = matchesLanguage(tokens: tokens)
    let displayExtraRows = filteredSections(in: .display, tokens: tokens)
    let showLightMotion = matchesLightMotion(tokens: tokens)
    let agentRows = filteredSections(in: .agent, tokens: tokens)
    let useRows = filteredSections(in: .use, tokens: tokens)
    let aboutRows = filteredSections(in: .about, tokens: tokens)

    let hasAnyResult = showConsole
      || !featuredRows.isEmpty
      || showColorMode || showFontScale
      || showLanguage || !displayExtraRows.isEmpty || showLightMotion
      || !agentRows.isEmpty || !useRows.isEmpty || !aboutRows.isEmpty

    return ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 32) {
          displayErrors

          if showConsole, let consoleSummary {
            consoleCard(consoleSummary)
              .id("console")
          }

          if !featuredRows.isEmpty {
            SettingsGroup {
              registeredRowsView(featuredRows)
            }
          }

          if showColorMode || showFontScale {
            VStack(alignment: .leading, spacing: FleetSpace.s) {
              SettingsGroup {
                if showColorMode {
                  choiceRow(
                    id: "color-mode",
                    symbol: "moon",
                    title: strings.colorModeTitle,
                    value: strings.colorModeLabel(appearanceStore.colorMode),
                    disabled: false
                  ) {
                    coordinator.recordListScrollAnchor("color-mode")
                    coordinator.openChoicePopup(
                      .colorMode,
                      expectedGeneration: capturedGen,
                      expectedRegistrationVersion: capturedReg,
                      expectedVisitVersion: capturedVisit
                    )
                  }
                }
                if showColorMode && showFontScale { SettingsRowLine(inset: 52) }
                if showFontScale {
                  choiceRow(
                    id: "font-scale",
                    symbol: "textformat.size",
                    title: strings.fontScaleTitle,
                    value: strings.fontScaleLabel(appearanceStore.fontScale),
                    disabled: false
                  ) {
                    coordinator.recordListScrollAnchor("font-scale")
                    coordinator.openChoicePopup(
                      .fontScale,
                      expectedGeneration: capturedGen,
                      expectedRegistrationVersion: capturedReg,
                      expectedVisitVersion: capturedVisit
                    )
                  }
                }
              }
              SettingsNote(strings.colorModeNote)
            }
          }

          if showLanguage || !displayExtraRows.isEmpty || showLightMotion {
            VStack(alignment: .leading, spacing: FleetSpace.s) {
              SettingsGroup {
                if showLanguage {
                  let langValue = (displayStore.loadStatus == .ready && displayStore.languageProvided)
                    ? displayStore.state.map {
                        strings.languageRowValue(preference: $0.language, deviceLocaleIdentifier: deviceLocaleIdentifier)
                      }
                    : nil
                  choiceRow(
                    id: "language",
                    symbol: "globe",
                    title: strings.languageTitle,
                    value: langValue,
                    disabled: !displayStore.canWrite(.language)
                  ) {
                    coordinator.recordListScrollAnchor("language")
                    coordinator.openChoicePopup(
                      .language,
                      canWriteLanguage: displayStore.canWrite(.language) && displayStore.ownerEpoch == capturedEpoch,
                      expectedGeneration: capturedGen,
                      expectedRegistrationVersion: capturedReg,
                      expectedVisitVersion: capturedVisit
                    )
                  }
                }

                if !displayExtraRows.isEmpty {
                  if showLanguage { SettingsRowLine(inset: 52) }
                  registeredRowsView(displayExtraRows)
                }

                if showLightMotion {
                  if showLanguage || !displayExtraRows.isEmpty { SettingsRowLine(inset: 52) }
                  lightMotionRow
                    .id("reduce-motion")
                }
              }
              if showLightMotion {
                SettingsNote(strings.lightMotionHelp)
                if displayStore.isLightMotionUnsupportedByServer {
                  SettingsNote(strings.legacyMotionReadOnlyHint)
                }
              }
              if displayStore.isReadOnlyOwner && (showLanguage || showLightMotion) {
                SettingsNote(strings.readOnlyHint)
              }
            }
          }

          if !agentRows.isEmpty {
            SettingsGroup { registeredRowsView(agentRows) }
          }
          if !useRows.isEmpty {
            SettingsGroup { registeredRowsView(useRows) }
          }
          if !aboutRows.isEmpty {
            SettingsGroup { registeredRowsView(aboutRows) }
          }

          if !hasAnyResult {
            Text(strings.searchEmpty)
              .fleetText(.body)
              .foregroundStyle(FleetPalette.secondary)
              .multilineTextAlignment(.center)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 32)
              .padding(.horizontal, 20)
              .accessibilityAddTraits(.isStaticText)
          }
        }
        .padding(.horizontal, FleetSpace.screen)
        .padding(.top, FleetSpace.s)
        .padding(.bottom, FleetSpace.xl)
      }
      .scrollDismissesKeyboard(.interactively)
      .onAppear {
        if let anchor = coordinator.savedListScrollAnchorId {
          proxy.scrollTo(anchor, anchor: .center)
        }
        isSearchFocused = (coordinator.savedListFocusId == "search")
      }
      .onChange(of: coordinator.activeSectionId) { _, newValue in
        if newValue == nil {
          if let anchor = coordinator.savedListScrollAnchorId {
            proxy.scrollTo(anchor, anchor: .center)
          }
          isSearchFocused = (coordinator.savedListFocusId == "search")
        }
      }
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      bottomSearchDock
    }
  }

  // MARK: - Components

  private func consoleCard(_ summary: SettingsConsoleSummary) -> some View {
    let status = strings.consoleStatusLabel(summary.status)
    return SettingsGroup {
      Button(action: onOpenConsoleManager) {
        // Being connected is the normal state, so only a lost connection is spelled out.
        SettingsRowLabel(
          symbol: "server.rack",
          title: summary.name,
          value: summary.status == .connected ? nil : status,
          valueColor: FleetPalette.coral
        )
      }
      .buttonStyle(.plain)
      .accessibilityLabel("\(summary.name), \(status)")
      .accessibilityHint(strings.consoleSwitcherHint)
    }
  }

  private func choiceRow(
    id: String,
    symbol: String,
    title: String,
    value: String?,
    disabled: Bool,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      SettingsRowLabel(symbol: symbol, title: title, value: value)
    }
    .buttonStyle(.plain)
    .disabled(disabled)
    .opacity(disabled ? 0.5 : 1.0)
    .id(id)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(title)
    .accessibilityValue(value ?? "")
  }

  private var lightMotionRow: some View {
    let capturedEpoch = displayStore.ownerEpoch
    let isOn = Binding<Bool>(
      get: { displayStore.state?.lightMotion ?? false },
      set: { next in
        Task { await displayStore.setLightMotion(next, expectedEpoch: capturedEpoch) }
      }
    )
    let isDisabled = !displayStore.canWrite(.lightMotion)
    let isBusy = displayStore.savingFields.contains(.lightMotion)
    let readOnlyReason = displayStore.isLightMotionUnsupportedByServer ? strings.legacyMotionReadOnlyHint : nil

    return HStack(spacing: 0) {
      SettingsRowLabel(symbol: "sparkles", title: strings.lightMotionTitle, showsChevron: false)
      Group {
        if isBusy {
          ProgressView().accessibilityLabel(strings.saving)
        } else {
          Toggle(strings.lightMotionTitle, isOn: isOn)
            .toggleStyle(SettingsSwitchStyle())
            .labelsHidden()
            .disabled(isDisabled)
        }
      }
      .padding(.trailing, FleetSpace.l)
    }
    .opacity(isDisabled && !isBusy ? 0.55 : 1.0)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(strings.lightMotionTitle)
    .accessibilityHint([strings.lightMotionHelp, readOnlyReason].compactMap { $0 }.joined(separator: " "))
  }

  @ViewBuilder
  private func registeredRowsView(_ rows: [SettingsRegisteredSection]) -> some View {
    let capturedGen = coordinator.sessionGeneration
    let capturedReg = coordinator.registrationVersion
    let capturedVisit = coordinator.visitVersion

    ForEach(Array(rows.enumerated()), id: \.element.id) { index, section in
      if index > 0 { SettingsRowLine(inset: 52) }
      Button {
        coordinator.recordListScrollAnchor(section.id)
        if section.handler.isDetail {
          coordinator.openSection(
            section.id,
            expectedGeneration: capturedGen,
            expectedRegistrationVersion: capturedReg,
            expectedVisitVersion: capturedVisit
          )
        } else {
          coordinator.triggerActionSection(
            section.id,
            expectedGeneration: capturedGen,
            expectedRegistrationVersion: capturedReg,
            expectedVisitVersion: capturedVisit
          )
        }
      } label: {
        SettingsRowLabel(
          symbol: Self.sfSymbol(for: section.icon),
          title: section.title,
          value: section.trailingText ?? section.value,
          valueColor: section.trailingFailed ? FleetPalette.coral : FleetPalette.secondary,
          showsDot: section.hasBadgeDot
        )
      }
      .buttonStyle(.plain)
      .id(section.id)
      .accessibilityElement(children: .combine)
      .accessibilityLabel(section.title)
      .accessibilityValue(section.trailingText ?? section.value ?? "")
    }
  }

  @ViewBuilder
  private var displayErrors: some View {
    if displayStore.loadStatus == .failed {
      errorBanner(message: strings.loadFailedFallback, retryField: nil)
    }
    if displayStore.fieldErrors[.language] != nil {
      errorBanner(message: strings.languageTitle + ": " + strings.saveFailedFallback, retryField: .language)
    }
    if displayStore.fieldErrors[.lightMotion] != nil {
      errorBanner(message: strings.lightMotionTitle + ": " + strings.saveFailedFallback, retryField: .lightMotion)
    }
  }

  private func errorBanner(message: String, retryField: DisplaySettingsField?) -> some View {
    let capturedEpoch = displayStore.ownerEpoch
    return HStack(spacing: 10) {
      Image(systemName: "exclamationmark.triangle.fill")
        .foregroundStyle(FleetPalette.coral)
        .accessibilityHidden(true)
      Text(message)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.coral)
        .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 4)
      Button(strings.retry) {
        Task {
          if let retryField {
            await displayStore.retry(retryField, expectedEpoch: capturedEpoch)
          } else {
            await displayStore.load(expectedEpoch: capturedEpoch)
          }
        }
      }
      .fleetText(.aux, weight: .medium)
      .buttonStyle(.bordered)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
    .background(FleetPalette.coral.opacity(0.1), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .accessibilityElement(children: .contain)
  }

  private var bottomSearchDock: some View {
    HStack(spacing: 10) {
      Image(systemName: "magnifyingglass")
        .foregroundStyle(FleetPalette.secondary)
        .accessibilityHidden(true)

      TextField(strings.searchPlaceholder, text: $coordinator.searchQuery)
        .fleetText(.body)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled(true)
        .submitLabel(.search)
        .focused($isSearchFocused)
        .accessibilityLabel(strings.searchAccessibilityLabel)
        .onChange(of: isSearchFocused) { _, focused in
          coordinator.recordListFocus(focused ? "search" : nil)
        }

      if !coordinator.searchQuery.isEmpty {
        Button {
          coordinator.clearSearch()
        } label: {
          Image(systemName: "xmark.circle.fill")
            .foregroundStyle(FleetPalette.secondary)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.searchClear)
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
    .background(FleetPalette.capsule, in: Capsule())
    .overlay(Capsule().strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
    .padding(.horizontal, FleetSpace.screen)
    .padding(.vertical, FleetSpace.s)
    .fleetDockBackdrop()
  }

  // MARK: - Search matching

  private func matchesConsole(tokens: [String]) -> Bool {
    guard let summary = consoleSummary else { return false }
    return SettingsSearchEngine.matches(
      tokens: tokens,
      parts: [
        summary.name,
        summary.detail,
        strings.consoleStatusLabel(summary.status),
      ] + SettingsStrings.consoleCardKeywords
    )
  }

  private func matchesColorMode(tokens: [String]) -> Bool {
    SettingsSearchEngine.matches(
      tokens: tokens,
      parts: [
        strings.colorModeTitle,
        strings.colorModeLabel(appearanceStore.colorMode),
        strings.colorModeNote,
      ] + SettingsStrings.colorModeKeywords
    )
  }

  private func matchesFontScale(tokens: [String]) -> Bool {
    SettingsSearchEngine.matches(
      tokens: tokens,
      parts: [
        strings.fontScaleTitle,
        strings.fontScaleLabel(appearanceStore.fontScale),
        strings.colorModeNote,
      ] + SettingsStrings.fontScaleKeywords
    )
  }

  private func matchesLanguage(tokens: [String]) -> Bool {
    let value = displayStore.state.map {
      strings.languageRowValue(preference: $0.language, deviceLocaleIdentifier: deviceLocaleIdentifier)
    }
    return SettingsSearchEngine.matches(
      tokens: tokens,
      parts: [strings.languageTitle, value] + SettingsStrings.languageKeywords
    )
  }

  private func matchesLightMotion(tokens: [String]) -> Bool {
    SettingsSearchEngine.matches(
      tokens: tokens,
      parts: [strings.lightMotionTitle, strings.lightMotionHelp] + SettingsStrings.lightMotionKeywords
    )
  }

  private func filteredSections(in group: SettingsSectionGroup, tokens: [String]) -> [SettingsRegisteredSection] {
    coordinator.sections(in: group).filter { section in
      SettingsSearchEngine.matches(
        tokens: tokens,
        parts: [section.title, section.value, section.trailingText] + section.keywords
      )
    }
  }

  private static func sfSymbol(for icon: SettingsRowIcon) -> String {
    switch icon {
    case .globe: return "globe"
    case .moon: return "moon"
    case .sun: return "sun.max"
    case .monitor: return "display"
    case .text: return "textformat.size"
    case .spark: return "sparkles"
    case .gate: return "slider.horizontal.3"
    case .chat: return "bubble.left.and.bubble.right"
    case .chart: return "chart.bar"
    case .harness: return "wrench.and.screwdriver"
    case .remote: return "antenna.radiowaves.left.and.right"
    case .flask: return "flask"
    case .info: return "info.circle"
    case .help: return "questionmark.circle"
    case .models: return "cpu"
    case .plugins: return "puzzlepiece.extension"
    case .console: return "server.rack"
    }
  }
}

private struct SettingsSavingSlot: View {
  let text: String?

  var body: some View {
    if let text {
      Text(text)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)
        .frame(minWidth: FleetSpace.touch)
    } else {
      Color.clear.frame(width: FleetSpace.touch, height: FleetSpace.touch).accessibilityHidden(true)
    }
  }
}

// MARK: - Split right-pane view (iPad / split layout)

struct SettingsSplitDetailView: View {
  @ObservedObject var coordinator: SettingsCoordinator
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore

  let deviceLocaleIdentifier: String
  let onReturnToSplitMenu: () -> Void

  init(
    coordinator: SettingsCoordinator,
    appearanceStore: DeviceAppearanceStore,
    displayStore: DisplaySettingsStore,
    deviceLocaleIdentifier: String = Locale.preferredLanguages.first ?? Locale.current.identifier,
    onReturnToSplitMenu: @escaping () -> Void
  ) {
    self.coordinator = coordinator
    self.appearanceStore = appearanceStore
    self.displayStore = displayStore
    self.deviceLocaleIdentifier = deviceLocaleIdentifier
    self.onReturnToSplitMenu = onReturnToSplitMenu
  }

  private var strings: SettingsStrings {
    SettingsStrings(language: displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier))
  }

  var body: some View {
    let capturedGen = coordinator.sessionGeneration
    let capturedReg = coordinator.registrationVersion
    let capturedVisit = coordinator.visitVersion

    if let active = coordinator.activeSection,
       let provider = active.handler.bodyProvider(for: .split) {
      VStack(spacing: 0) {
        FleetTopBar {
          Button {
            if coordinator.handleBack(
              expectedGeneration: capturedGen,
              expectedRegistrationVersion: capturedReg,
              expectedVisitVersion: capturedVisit
            ) == .returnedToSplitMenu {
              onReturnToSplitMenu()
            }
          } label: {
            FleetBarIcon(symbol: coordinator.subScreens.isEmpty ? "sidebar.left" : "chevron.backward")
          }
          .buttonStyle(.plain)
          .accessibilityLabel(strings.back)
        } center: {
          Text(coordinator.topSubScreen?.title ?? active.title)
            .fleetText(.body, weight: .medium)
            .foregroundStyle(FleetPalette.text)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
        } trailing: {
          SettingsSavingSlot(text: displayStore.isSaving ? strings.saving : nil)
        }

        ScrollView {
          provider(coordinator.topSubScreen)
            .padding(.horizontal, FleetSpace.screen)
            .padding(.vertical, FleetSpace.m)
        }
      }
      .background(FleetPalette.canvas)
      .fleetSettingsAppearance(appearanceStore)
    }
  }
}

// MARK: - Choice popup sheet (color mode, font scale with preview, language)

struct SettingsChoiceSheetView: View {
  let popup: SettingsChoicePopup
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let capturedOwnerEpoch: UInt64
  let strings: SettingsStrings
  let deviceLocaleIdentifier: String
  let onDismiss: () -> Void

  var body: some View {
    NavigationStack {
      List {
        switch popup {
        case .colorMode:
          ForEach(SettingsColorMode.allCases, id: \.self) { mode in
            Button {
              appearanceStore.setColorMode(mode)
              onDismiss()
            } label: {
              HStack(spacing: 12) {
                Image(systemName: colorModeSymbol(mode))
                  .frame(width: 22)
                  .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                  Text(strings.colorModeLabel(mode))
                    .fleetText(.body)
                    .foregroundStyle(FleetPalette.text)
                  if mode == .system {
                    Text(strings.colorModeSystemSubtitle)
                      .fleetText(.aux)
                      .foregroundStyle(FleetPalette.secondary)
                  }
                }
                Spacer(minLength: 0)
                if appearanceStore.colorMode == mode {
                  Image(systemName: "checkmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(FleetPalette.text)
                }
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .accessibilityAddTraits(appearanceStore.colorMode == mode ? .isSelected : [])
          }

        case .fontScale:
          ForEach(SettingsFontScale.allCases, id: \.self) { scale in
            Button {
              appearanceStore.setFontScale(scale)
              onDismiss()
            } label: {
              HStack(spacing: 12) {
                Text(strings.fontScaleLabel(scale))
                  .modifier(FontScalePreview(scale))
                  .foregroundStyle(FleetPalette.text)
                Spacer(minLength: 0)
                if appearanceStore.fontScale == scale {
                  Image(systemName: "checkmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(FleetPalette.text)
                }
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .accessibilityAddTraits(appearanceStore.fontScale == scale ? .isSelected : [])
          }

        case .language:
          let current = displayStore.state?.language
          ForEach(SettingsLanguagePreference.allCases, id: \.self) { pref in
            Button {
              Task { await displayStore.setLanguage(pref, expectedEpoch: capturedOwnerEpoch) }
              onDismiss()
            } label: {
              HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                  Text(strings.languageOptionLabel(pref))
                    .fleetText(.body)
                    .foregroundStyle(FleetPalette.text)
                  if pref == .auto {
                    Text(strings.languageAutoSubtitle(deviceLocaleIdentifier: deviceLocaleIdentifier))
                      .fleetText(.aux)
                      .foregroundStyle(FleetPalette.secondary)
                  }
                }
                Spacer(minLength: 0)
                if current == pref {
                  Image(systemName: "checkmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(FleetPalette.text)
                }
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .disabled(!displayStore.canWrite(.language))
            .accessibilityAddTraits(current == pref ? .isSelected : [])
          }
        }
      }
      .listStyle(.plain)
      .scrollContentBackground(.hidden)
      .background(FleetPalette.panel)
      .tint(FleetPalette.text)
      .navigationTitle(sheetTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.close, action: onDismiss)
        }
      }
    }
  }

  private var sheetTitle: String {
    switch popup {
    case .colorMode: return strings.colorModeTitle
    case .fontScale: return strings.fontScaleTitle
    case .language: return strings.languageTitle
    }
  }

  private func colorModeSymbol(_ mode: SettingsColorMode) -> String {
    switch mode {
    case .system: return "display"
    case .light: return "sun.max"
    case .dark: return "moon"
    }
  }
}

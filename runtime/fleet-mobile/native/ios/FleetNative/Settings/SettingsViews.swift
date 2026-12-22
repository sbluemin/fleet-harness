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
    content.preferredColorScheme(preferredScheme)
  }
}

extension View {
  func fleetSettingsAppearance(_ store: DeviceAppearanceStore) -> some View {
    modifier(SettingsAppearanceModifier(appearanceStore: store))
  }
}

// MARK: - Dynamic Type + fontScale helper

private struct ScaledSettingsFont: ViewModifier {
  let baseSize: CGFloat
  let weight: Font.Weight
  let scale: SettingsFontScale
  @ScaledMetric private var dynamicBase: CGFloat

  init(baseSize: CGFloat, weight: Font.Weight = .regular, scale: SettingsFontScale) {
    self.baseSize = baseSize
    self.weight = weight
    self.scale = scale
    self._dynamicBase = ScaledMetric(wrappedValue: baseSize, relativeTo: .body)
  }

  func body(content: Content) -> some View {
    content.font(.system(size: scale.scaledSize(dynamicBase), weight: weight))
  }
}

private extension View {
  func settingsFont(_ baseSize: CGFloat, weight: Font.Weight = .regular, scale: SettingsFontScale) -> some View {
    modifier(ScaledSettingsFont(baseSize: baseSize, weight: weight, scale: scale))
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
    HStack(spacing: 12) {
      Button(action: backAction) {
        Image(systemName: "chevron.backward")
          .font(.system(size: 16, weight: .semibold))
          .frame(width: 36, height: 36)
          .background(FleetPalette.panel, in: Circle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(backAccessibilityLabel)

      Spacer(minLength: 0)

      Text(topBarTitle)
        .settingsFont(17, weight: .semibold, scale: appearanceStore.fontScale)
        .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
        .accessibilityAddTraits(.isHeader)

      Spacer(minLength: 0)

      if displayStore.isSaving {
        Text(strings.saving)
          .settingsFont(12, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
          .accessibilityLabel(strings.saving)
      } else {
        Color.clear.frame(width: 36, height: 36)
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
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
      VStack(alignment: .leading, spacing: 14) {
        displayErrors
        provider(coordinator.topSubScreen)
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 10)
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
        VStack(alignment: .leading, spacing: 18) {
          displayErrors

          if showConsole, let consoleSummary {
            consoleCard(consoleSummary)
              .id("console")
          }

          if !featuredRows.isEmpty {
            cardGroup {
              registeredRowsView(featuredRows)
            }
          }

          if showColorMode || showFontScale {
            VStack(alignment: .leading, spacing: 6) {
              cardGroup {
                if showColorMode {
                  choiceRow(
                    id: "color-mode",
                    icon: .moon,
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
                if showColorMode && showFontScale { hairlineDivider }
                if showFontScale {
                  choiceRow(
                    id: "font-scale",
                    icon: .text,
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
              Text(strings.colorModeNote)
                .settingsFont(13, weight: .regular, scale: appearanceStore.fontScale)
                .foregroundStyle(FleetPalette.secondary)
                .padding(.horizontal, 14)
            }
          }

          if showLanguage || !displayExtraRows.isEmpty || showLightMotion {
            VStack(alignment: .leading, spacing: 8) {
              cardGroup {
                if showLanguage {
                  let langValue = (displayStore.loadStatus == .ready && displayStore.languageProvided)
                    ? displayStore.state.map {
                        strings.languageRowValue(preference: $0.language, deviceLocaleIdentifier: deviceLocaleIdentifier)
                      }
                    : nil
                  choiceRow(
                    id: "language",
                    icon: .globe,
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
                  if showLanguage { hairlineDivider }
                  registeredRowsView(displayExtraRows)
                }

                if showLightMotion {
                  if showLanguage || !displayExtraRows.isEmpty { hairlineDivider }
                  lightMotionRow
                    .id("reduce-motion")
                }
              }
              if displayStore.isReadOnlyOwner && (showLanguage || showLightMotion) {
                Text(strings.readOnlyHint)
                  .settingsFont(13, weight: .regular, scale: appearanceStore.fontScale)
                  .foregroundStyle(FleetPalette.secondary)
                  .padding(.horizontal, 14)
              }
            }
          }

          if !agentRows.isEmpty {
            cardGroup { registeredRowsView(agentRows) }
          }
          if !useRows.isEmpty {
            cardGroup { registeredRowsView(useRows) }
          }
          if !aboutRows.isEmpty {
            cardGroup { registeredRowsView(aboutRows) }
          }

          if !hasAnyResult {
            Text(strings.searchEmpty)
              .settingsFont(15, weight: .regular, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.secondary)
              .multilineTextAlignment(.center)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 32)
              .padding(.horizontal, 20)
              .accessibilityAddTraits(.isStaticText)
          }
        }
        .padding(.horizontal, 14)
        .padding(.top, 8)
        .padding(.bottom, 20)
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

  private func cardGroup<Content: View>(@ViewBuilder content: () -> Content) -> some View {
    VStack(spacing: 0) {
      content()
    }
    .background(FleetPalette.panel)
    .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 24, style: .continuous)
        .stroke(Color.primary.opacity(0.08), lineWidth: 1)
    )
  }

  private var hairlineDivider: some View {
    Rectangle()
      .fill(Color.primary.opacity(0.08))
      .frame(height: 1)
      .padding(.leading, 54)
  }

  private func consoleCard(_ summary: SettingsConsoleSummary) -> some View {
    Button(action: onOpenConsoleManager) {
      let statusBadge = Text(strings.consoleStatusLabel(summary.status))
        .settingsFont(12, weight: .medium, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
        .lineLimit(1)
        .minimumScaleFactor(0.75)
        .fixedSize(horizontal: true, vertical: false)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(Color.primary.opacity(0.06), in: Capsule())

      HStack(alignment: dynamicTypeSize.isAccessibilitySize ? .top : .center, spacing: 12) {
        Text(summary.monogram)
          .font(.system(size: 14, weight: .semibold, design: .rounded))
          .foregroundStyle(FleetPalette.inverse)
          .frame(width: 36, height: 36)
          .background(FleetPalette.text, in: Circle())
          .accessibilityHidden(true)

        VStack(alignment: .leading, spacing: dynamicTypeSize.isAccessibilitySize ? 6 : 2) {
          Text(summary.name)
            .settingsFont(16, weight: .semibold, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
            .minimumScaleFactor(dynamicTypeSize.isAccessibilitySize ? 0.8 : 1.0)
            .fixedSize(horizontal: false, vertical: true)
          if let detail = summary.detail, !detail.isEmpty {
            Text(detail)
              .settingsFont(13, weight: .regular, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
          }
          if dynamicTypeSize.isAccessibilitySize {
            statusBadge
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if !dynamicTypeSize.isAccessibilitySize {
          statusBadge
        }

        Image(systemName: "chevron.forward")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(FleetPalette.tertiary)
          .accessibilityHidden(true)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 14)
      .background(FleetPalette.panel)
      .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 24, style: .continuous)
          .stroke(Color.primary.opacity(0.08), lineWidth: 1)
      )
    }
    .buttonStyle(.plain)
    .accessibilityLabel("\(summary.name), \(strings.consoleStatusLabel(summary.status))")
    .accessibilityHint(strings.consoleSwitcherHint)
  }

  private func choiceRow(
    id: String,
    icon: SettingsRowIcon,
    title: String,
    value: String?,
    disabled: Bool,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Group {
        if dynamicTypeSize.isAccessibilitySize {
          VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 12) {
              rowIconView(icon)
              Text(title)
                .settingsFont(16, weight: .medium, scale: appearanceStore.fontScale)
                .foregroundStyle(FleetPalette.text)
              Spacer(minLength: 0)
              Image(systemName: "chevron.forward")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(FleetPalette.tertiary)
                .accessibilityHidden(true)
            }
            if let value {
              Text(value)
                .settingsFont(14, weight: .regular, scale: appearanceStore.fontScale)
                .foregroundStyle(FleetPalette.secondary)
            }
          }
        } else {
          HStack(spacing: 14) {
            rowIconView(icon)
            Text(title)
              .settingsFont(16, weight: .medium, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.text)
            Spacer(minLength: 8)
            if let value {
              Text(value)
                .settingsFont(15, weight: .regular, scale: appearanceStore.fontScale)
                .foregroundStyle(FleetPalette.secondary)
                .lineLimit(1)
            }
            Image(systemName: "chevron.forward")
              .font(.system(size: 13, weight: .semibold))
              .foregroundStyle(FleetPalette.tertiary)
              .accessibilityHidden(true)
          }
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 14)
      .frame(minHeight: 56)
      .contentShape(Rectangle())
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
    let rowOpacity = isDisabled && !isBusy ? 0.55 : 1.0
    let readOnlyReason = displayStore.isLightMotionUnsupportedByServer ? strings.legacyMotionReadOnlyHint : nil

    return HStack(alignment: .top, spacing: 14) {
      rowIconView(.spark)
        .padding(.top, 2)
        .opacity(rowOpacity)

      VStack(alignment: .leading, spacing: 4) {
        Group {
          Text(strings.lightMotionTitle)
            .settingsFont(16, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.text)
          Text(strings.lightMotionHelp)
            .settingsFont(13, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        .opacity(rowOpacity)
        // Stays at full opacity so the reason is readable while the row is dimmed.
        if let readOnlyReason {
          Text(readOnlyReason)
            .settingsFont(13, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }

      Spacer(minLength: 8)

      if isBusy {
        ProgressView()
          .accessibilityLabel(strings.saving)
      } else {
        Toggle(strings.lightMotionTitle, isOn: isOn)
          .tint(FleetPalette.settingsAccent)
          .labelsHidden()
          .disabled(isDisabled)
          .opacity(rowOpacity)
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 14)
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
      if index > 0 { hairlineDivider }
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
        HStack(spacing: 14) {
          ZStack(alignment: .topTrailing) {
            rowIconView(section.icon)
            if section.hasBadgeDot {
              Circle()
                .fill(FleetPalette.settingsAccent)
                .frame(width: 7, height: 7)
                .offset(x: 3, y: -3)
            }
          }

          VStack(alignment: .leading, spacing: 2) {
            Text(section.title)
              .settingsFont(16, weight: .medium, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.text)
            if !section.valueInline, let value = section.value {
              Text(value)
                .settingsFont(13, weight: .regular, scale: appearanceStore.fontScale)
                .foregroundStyle(FleetPalette.secondary)
            }
          }

          Spacer(minLength: 8)

          if let trailing = section.trailingText ?? (section.valueInline ? section.value : nil) {
            Text(trailing)
              .settingsFont(14, weight: .regular, scale: appearanceStore.fontScale)
              .foregroundStyle(section.trailingFailed ? FleetPalette.coral : Color.secondary)
              .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
          }

          Image(systemName: "chevron.forward")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(FleetPalette.tertiary)
            .accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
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
        .settingsFont(13, weight: .medium, scale: appearanceStore.fontScale)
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
      .settingsFont(13, weight: .semibold, scale: appearanceStore.fontScale)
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
        .settingsFont(16, weight: .regular, scale: appearanceStore.fontScale)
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
    .background(.ultraThinMaterial, in: Capsule())
    .overlay(Capsule().stroke(Color.primary.opacity(0.1), lineWidth: 1))
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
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

  private func rowIconView(_ icon: SettingsRowIcon) -> some View {
    Image(systemName: Self.sfSymbol(for: icon))
      .font(.system(size: 18, weight: .medium))
      .frame(width: 24, height: 24)
      .foregroundStyle(FleetPalette.text)
      .accessibilityHidden(true)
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
        HStack(spacing: 12) {
          Button {
            if coordinator.handleBack(
              expectedGeneration: capturedGen,
              expectedRegistrationVersion: capturedReg,
              expectedVisitVersion: capturedVisit
            ) == .returnedToSplitMenu {
              onReturnToSplitMenu()
            }
          } label: {
            Image(systemName: coordinator.subScreens.isEmpty ? "sidebar.left" : "chevron.backward")
              .font(.system(size: 16, weight: .semibold))
              .frame(width: 36, height: 36)
              .background(FleetPalette.panel, in: Circle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel(strings.back)

          Spacer(minLength: 0)

          Text(coordinator.topSubScreen?.title ?? active.title)
            .settingsFont(17, weight: .semibold, scale: appearanceStore.fontScale)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)

          Spacer(minLength: 0)

          if displayStore.isSaving {
            Text(strings.saving)
              .settingsFont(12, weight: .medium, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.secondary)
          } else {
            Color.clear.frame(width: 36, height: 36)
          }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)

        ScrollView {
          provider(coordinator.topSubScreen)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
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
                    .settingsFont(16, weight: .medium, scale: appearanceStore.fontScale)
                    .foregroundStyle(FleetPalette.text)
                  if mode == .system {
                    Text(strings.colorModeSystemSubtitle)
                      .settingsFont(13, weight: .regular, scale: appearanceStore.fontScale)
                      .foregroundStyle(FleetPalette.secondary)
                  }
                }
                Spacer(minLength: 0)
                if appearanceStore.colorMode == mode {
                  Image(systemName: "checkmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(FleetPalette.settingsAccent)
                }
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .listRowBackground(FleetPalette.panel)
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
                  .settingsFont(scale.previewBasePointSize, weight: .medium, scale: .default)
                  .foregroundStyle(FleetPalette.text)
                Spacer(minLength: 0)
                if appearanceStore.fontScale == scale {
                  Image(systemName: "checkmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(FleetPalette.settingsAccent)
                }
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .listRowBackground(FleetPalette.panel)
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
                    .settingsFont(16, weight: .medium, scale: appearanceStore.fontScale)
                    .foregroundStyle(FleetPalette.text)
                  if pref == .auto {
                    Text(strings.languageAutoSubtitle(deviceLocaleIdentifier: deviceLocaleIdentifier))
                      .settingsFont(13, weight: .regular, scale: appearanceStore.fontScale)
                      .foregroundStyle(FleetPalette.secondary)
                  }
                }
                Spacer(minLength: 0)
                if current == pref {
                  Image(systemName: "checkmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(FleetPalette.settingsAccent)
                }
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .listRowBackground(FleetPalette.panel)
            .disabled(!displayStore.canWrite(.language))
            .accessibilityAddTraits(current == pref ? .isSelected : [])
          }
        }
      }
      .scrollContentBackground(.hidden)
      .background(FleetPalette.canvas)
      .tint(FleetPalette.settingsAccent)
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

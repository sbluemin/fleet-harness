import Foundation
import SwiftUI

/// Bilingual card metadata for an actually-registered Settings section exposed to More
/// (e.g. `quota:usage`, `commodore:models`). Raw section IDs are preserved without `settings:`.
struct SettingsMoreSectionMeta: Equatable, Sendable {
  let id: String
  let title: MoreLocalizedText
  var subtitle: MoreLocalizedText? = nil
  var iconName: String? = nil
  var hasMobilePluginRow: Bool = false
  var isModelsSection: Bool = false
  var requiresFullAccess: Bool = true

  func toMoreRegistration() -> MoreSettingsSectionRegistration {
    MoreSettingsSectionRegistration(
      id: id,
      title: title,
      subtitle: subtitle,
      iconName: iconName,
      hasMobilePluginRow: hasMobilePluginRow,
      isModelsSection: isModelsSection,
      requiresFullAccess: requiresFullAccess
    )
  }
}

/// Bridges the Settings slice into More's `MoreHomePorts` (`display` and `settings`) and SwiftUI host views.
///
/// Navigation contexts are kept strictly separate:
/// - `coordinator` (`.phone` layout): owns full-screen/overlay Settings list & section detail opened
///   from phone gear, drawer gear, phone section cards, and split gear. Closing exits to the single
///   initial `SettingsReturnOrigin` without touching split right-pane state.
/// - `splitCoordinator` (`.split` layout): owns ONLY the embedded split right-pane section & its
///   sub-screens, returning to the split menu via More.
@MainActor
final class SettingsMoreProvider {
  /// Phone / overlay Settings list coordinator (always `.phone` so root back exits to initial origin).
  let coordinator: SettingsCoordinator
  /// Embedded split right-pane coordinator (always `.split`, isolated from root overlay).
  let splitCoordinator: SettingsCoordinator
  let appearanceStore: DeviceAppearanceStore
  let displayStore: DisplaySettingsStore
  private let deviceLocaleIdentifier: () -> String

  init(
    coordinator: SettingsCoordinator,
    splitCoordinator: SettingsCoordinator? = nil,
    appearanceStore: DeviceAppearanceStore,
    displayStore: DisplaySettingsStore,
    deviceLocaleIdentifier: @escaping () -> String = {
      Locale.preferredLanguages.first ?? Locale.current.identifier
    }
  ) {
    self.coordinator = coordinator
    self.splitCoordinator = splitCoordinator ?? SettingsCoordinator(
      layoutMode: .split,
      sessionGeneration: coordinator.sessionGeneration,
      accessGrade: coordinator.accessGrade
    )
    self.appearanceStore = appearanceStore
    self.displayStore = displayStore
    self.deviceLocaleIdentifier = deviceLocaleIdentifier
  }

  /// Current display values for `MoreHomePorts.display`.
  /// Updating these values never resets session generation, visit, or split selection.
  func makeDisplaySettings() -> MoreDisplaySettings {
    let resolved = displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier())
    return MoreDisplaySettings(
      language: resolved == .ko ? .ko : .en,
      lightMotion: displayStore.moreSnapshotLightMotion
    )
  }

  /// Projects the Settings entry port for `MoreHomePorts.settings`.
  /// Returns `nil` when Settings root is not registered so More hides gear/drawer entries.
  func makeSettingsPort(
    isSplit: Bool,
    sectionMeta: [SettingsMoreSectionMeta],
    captureReturnOrigin: @escaping @MainActor () -> SettingsReturnOrigin?,
    onReturnToSplitMenu: @escaping @MainActor () -> Void
  ) -> MoreSettingsPort? {
    guard coordinator.rootRegistered else { return nil }

    let targetLayout: SettingsLayoutMode = isSplit ? .split : .phone
    let sectionOwner = isSplit ? splitCoordinator : coordinator
    let capturedRootGen = coordinator.sessionGeneration
    let capturedRootReg = coordinator.registrationVersion
    let capturedRootVisit = coordinator.visitVersion
    let capturedSplitGen = splitCoordinator.sessionGeneration
    let capturedSplitReg = splitCoordinator.registrationVersion

    let eligibleMeta = sectionMeta.filter { meta in
      guard let registered = sectionOwner.registeredSections.first(where: { $0.id == meta.id }) else {
        return false
      }
      return registered.isAvailable(for: targetLayout)
        && registered.handler.bodyProvider(for: targetLayout) != nil
    }
    let registrations = eligibleMeta.map { $0.toMoreRegistration() }
    let exportedSectionIds = Set(registrations.map(\.id))

    let openSettings: @MainActor (_ sectionId: String?) -> Void = { [weak coordinator] sectionId in
      guard let coordinator else { return }
      // Validate generation, registration, visit, root, and exported sectionId BEFORE capturing origin.
      guard coordinator.layoutMode == .phone,
            coordinator.rootRegistered,
            coordinator.sessionGeneration == capturedRootGen,
            coordinator.registrationVersion == capturedRootReg,
            coordinator.visitVersion == capturedRootVisit else {
        return
      }
      if let sectionId {
        guard !isSplit,
              exportedSectionIds.contains(sectionId),
              coordinator.isSectionAvailable(sectionId) else {
          return
        }
        let origin = coordinator.isOpen ? nil : captureReturnOrigin()
        _ = coordinator.openSection(
          sectionId,
          from: origin,
          expectedGeneration: capturedRootGen,
          expectedRegistrationVersion: capturedRootReg,
          expectedVisitVersion: capturedRootVisit
        )
      } else {
        // Root open (phone gear, drawer gear, or split gear): opens phone/overlay list without
        // mutating `splitCoordinator`, and exits back to the single initial `SettingsReturnOrigin`.
        let origin = coordinator.isOpen ? nil : captureReturnOrigin()
        _ = coordinator.openRoot(from: origin, expectedGeneration: capturedRootGen)
      }
    }

    let renderSplitSection: (@MainActor (_ sectionId: String, _ title: String) -> AnyView)?
    if isSplit && !registrations.isEmpty {
      renderSplitSection = { [weak self] sectionId, _ in
        guard let self, exportedSectionIds.contains(sectionId) else {
          return AnyView(EmptyView())
        }
        return AnyView(
          SettingsSplitSectionHostView(
            provider: self,
            sectionId: sectionId,
            exportedSectionIds: exportedSectionIds,
            capturedGeneration: capturedSplitGen,
            capturedRegistrationVersion: capturedSplitReg,
            deviceLocaleIdentifier: self.deviceLocaleIdentifier(),
            onReturnToSplitMenu: onReturnToSplitMenu
          )
        )
      }
    } else {
      renderSplitSection = nil
    }

    return MoreSettingsPort(
      openSettings: openSettings,
      sections: registrations,
      renderSplitSection: renderSplitSection
    )
  }

  /// Single split selection-sync entry point called by `SettingsSplitSectionHostView.task(id:)`.
  /// Never invoked synchronously during SwiftUI body evaluation.
  @discardableResult
  func syncSplitSelectionIfNeeded(
    sectionId: String,
    exportedSectionIds: Set<String>,
    expectedGeneration: UInt64,
    expectedRegistrationVersion: UInt64
  ) -> Bool {
    guard exportedSectionIds.contains(sectionId),
          splitCoordinator.layoutMode == .split,
          splitCoordinator.sessionGeneration == expectedGeneration,
          splitCoordinator.registrationVersion == expectedRegistrationVersion,
          splitCoordinator.isSectionAvailable(sectionId) else {
      return false
    }
    if splitCoordinator.activeSectionId == sectionId {
      return true
    }
    return splitCoordinator.openSection(
      sectionId,
      expectedGeneration: expectedGeneration,
      expectedRegistrationVersion: expectedRegistrationVersion
    )
  }

  #if os(iOS)
  /// Builds the full-screen/overlay Settings view backed by `coordinator` (`.phone`),
  /// wired to the existing console manager sheet.
  func makeRootView(
    consoleSummary: SettingsConsoleSummary?,
    onOpenConsoleManager: @escaping () -> Void,
    onExitSettings: @escaping (SettingsReturnOrigin?) -> Void
  ) -> SettingsRootView {
    SettingsRootView(
      coordinator: coordinator,
      appearanceStore: appearanceStore,
      displayStore: displayStore,
      consoleSummary: consoleSummary,
      deviceLocaleIdentifier: deviceLocaleIdentifier(),
      onOpenConsoleManager: onOpenConsoleManager,
      onExitSettings: onExitSettings
    )
  }
  #endif
}

/// Hosts an embedded split Settings section without mutating `@Published` state during render.
/// Delegates selection sync to `provider.syncSplitSelectionIfNeeded(...)` inside `.task(id:)`.
private struct SettingsSplitSectionHostView: View {
  let provider: SettingsMoreProvider
  let sectionId: String
  let exportedSectionIds: Set<String>
  let capturedGeneration: UInt64
  let capturedRegistrationVersion: UInt64
  @ObservedObject private var splitCoordinator: SettingsCoordinator
  let deviceLocaleIdentifier: String
  let onReturnToSplitMenu: @MainActor () -> Void

  init(
    provider: SettingsMoreProvider,
    sectionId: String,
    exportedSectionIds: Set<String>,
    capturedGeneration: UInt64,
    capturedRegistrationVersion: UInt64,
    deviceLocaleIdentifier: String,
    onReturnToSplitMenu: @escaping @MainActor () -> Void
  ) {
    self.provider = provider
    self.sectionId = sectionId
    self.exportedSectionIds = exportedSectionIds
    self.capturedGeneration = capturedGeneration
    self.capturedRegistrationVersion = capturedRegistrationVersion
    self._splitCoordinator = ObservedObject(wrappedValue: provider.splitCoordinator)
    self.deviceLocaleIdentifier = deviceLocaleIdentifier
    self.onReturnToSplitMenu = onReturnToSplitMenu
  }

  var body: some View {
    Group {
      if exportedSectionIds.contains(sectionId),
         splitCoordinator.sessionGeneration == capturedGeneration,
         splitCoordinator.registrationVersion == capturedRegistrationVersion,
         splitCoordinator.activeSectionId == sectionId,
         splitCoordinator.isSectionAvailable(sectionId) {
        #if os(iOS)
        SettingsSplitDetailView(
          coordinator: splitCoordinator,
          appearanceStore: provider.appearanceStore,
          displayStore: provider.displayStore,
          deviceLocaleIdentifier: deviceLocaleIdentifier,
          onReturnToSplitMenu: onReturnToSplitMenu
        )
        #else
        EmptyView()
        #endif
      }
    }
    .task(id: sectionId) {
      _ = provider.syncSplitSelectionIfNeeded(
        sectionId: sectionId,
        exportedSectionIds: exportedSectionIds,
        expectedGeneration: capturedGeneration,
        expectedRegistrationVersion: capturedRegistrationVersion
      )
    }
  }
}

import Foundation
import Combine
#if canImport(SwiftUI)
import SwiftUI
#endif

#if canImport(SwiftUI)
typealias SettingsSectionBodyView = AnyView
#else
typealias SettingsSectionBodyView = Any
#endif

typealias SettingsSectionBodyProvider = @MainActor (SettingsSubScreen?) -> SettingsSectionBodyView
typealias SettingsSectionActionHandler = @MainActor () -> Void

/// Real injected handler for a registered section. Availability is derived strictly from
/// non-nil providers/callbacks (never from default-true boolean metadata).
enum SettingsSectionHandler {
  case detail(
    phoneBody: SettingsSectionBodyProvider? = nil,
    splitBody: SettingsSectionBodyProvider? = nil
  )
  case action(run: SettingsSectionActionHandler)

  var isDetail: Bool {
    if case .detail = self { return true }
    return false
  }

  func supports(_ layoutMode: SettingsLayoutMode) -> Bool {
    switch self {
    case .detail(let phoneBody, let splitBody):
      switch layoutMode {
      case .phone: return phoneBody != nil
      case .split: return splitBody != nil
      }
    case .action:
      return layoutMode == .phone
    }
  }

  func bodyProvider(for layoutMode: SettingsLayoutMode) -> SettingsSectionBodyProvider? {
    guard case .detail(let phoneBody, let splitBody) = self else { return nil }
    return layoutMode == .phone ? phoneBody : splitBody
  }

  var actionHandler: SettingsSectionActionHandler? {
    guard case .action(let run) = self else { return nil }
    return run
  }
}

/// Follow-up section or sheet action registered by its owning module.
/// Exact IDs are preserved verbatim (`quota:usage`, `commodore:models`, `advanced`, `connectivity`,
/// `experiments`, `help`, `whatsnew`, `version`, etc.) without a `settings:` prefix.
struct SettingsRegisteredSection: Identifiable {
  let id: String
  let group: SettingsSectionGroup
  let order: Int
  let title: String
  let value: String?
  let valueInline: Bool
  let trailingText: String?
  let trailingFailed: Bool
  let hasBadgeDot: Bool
  let icon: SettingsRowIcon
  let keywords: [String]
  let isAuthorized: Bool
  let handler: SettingsSectionHandler

  init(
    id: String,
    group: SettingsSectionGroup,
    order: Int = 0,
    title: String,
    value: String? = nil,
    valueInline: Bool = false,
    trailingText: String? = nil,
    trailingFailed: Bool = false,
    hasBadgeDot: Bool = false,
    icon: SettingsRowIcon = .harness,
    keywords: [String] = [],
    isAuthorized: Bool = true,
    handler: SettingsSectionHandler
  ) {
    self.id = id
    self.group = group
    self.order = order
    self.title = title
    self.value = value
    self.valueInline = valueInline
    self.trailingText = trailingText
    self.trailingFailed = trailingFailed
    self.hasBadgeDot = hasBadgeDot
    self.icon = icon
    self.keywords = keywords
    self.isAuthorized = isAuthorized
    self.handler = handler
  }

  func isAvailable(for layoutMode: SettingsLayoutMode) -> Bool {
    isAuthorized && handler.supports(layoutMode)
  }

  fileprivate var shapeKey: SettingsSectionShapeKey {
    SettingsSectionShapeKey(
      id: id,
      isAuthorized: isAuthorized,
      supportsPhone: handler.supports(.phone),
      supportsSplit: handler.supports(.split),
      isDetail: handler.isDetail
    )
  }
}

private struct SettingsSectionShapeKey: Equatable {
  let id: String
  let isAuthorized: Bool
  let supportsPhone: Bool
  let supportsSplit: Bool
  let isDetail: Bool
}

enum SettingsBackOutcome: Equatable, Sendable {
  case dismissedPopup
  case poppedSubScreen(restoredScrollAnchorId: String?)
  case returnedToList(
    restoredSearchQuery: String,
    restoredScrollAnchorId: String?,
    restoredFocusId: String?
  )
  case returnedToSplitMenu
  case exitedToOrigin(SettingsReturnOrigin?)
  case noop
}

@MainActor
final class SettingsCoordinator: ObservableObject {
  @Published private(set) var layoutMode: SettingsLayoutMode
  @Published private(set) var sessionGeneration: UInt64
  @Published private(set) var accessGrade: SettingsAccessGrade?
  @Published private(set) var registrationVersion: UInt64 = 0
  @Published private(set) var visitVersion: UInt64 = 0
  @Published private(set) var rootRegistered: Bool = false
  @Published private(set) var registeredSections: [SettingsRegisteredSection] = []

  @Published private(set) var isOpen: Bool = false
  @Published private(set) var openedDirectDetail: Bool = false
  @Published private(set) var activeSectionId: String?
  @Published private(set) var subScreens: [SettingsSubScreen] = []
  @Published var activeChoicePopup: SettingsChoicePopup?

  @Published var searchQuery: String = ""
  @Published private(set) var savedListScrollAnchorId: String?
  @Published private(set) var savedListFocusId: String?
  @Published private(set) var returnOrigin: SettingsReturnOrigin?

  private var savedDetailScrollAnchors: [Int: String] = [:]
  private var pendingDrawerOpen: (generation: UInt64, registrationVersion: UInt64)?

  init(
    layoutMode: SettingsLayoutMode = .phone,
    sessionGeneration: UInt64 = 0,
    accessGrade: SettingsAccessGrade? = nil
  ) {
    self.layoutMode = layoutMode
    self.sessionGeneration = sessionGeneration
    self.accessGrade = accessGrade
  }

  var topSubScreen: SettingsSubScreen? { subScreens.last }

  var availableSections: [SettingsRegisteredSection] {
    registeredSections.filter { $0.isAvailable(for: layoutMode) }
  }

  var activeSection: SettingsRegisteredSection? {
    guard let activeSectionId else { return nil }
    return availableSections.first(where: { $0.id == activeSectionId })
  }

  func sections(in group: SettingsSectionGroup) -> [SettingsRegisteredSection] {
    availableSections
      .filter { $0.group == group }
      .sorted { lhs, rhs in
        lhs.order != rhs.order ? lhs.order < rhs.order : lhs.id < rhs.id
      }
  }

  func isSectionAvailable(_ sectionId: String) -> Bool {
    availableSections.contains(where: { $0.id == sectionId })
  }

  func syncRegistration(
    rootRegistered: Bool,
    sections: [SettingsRegisteredSection],
    sessionGeneration: UInt64,
    accessGrade: SettingsAccessGrade?,
    layoutMode: SettingsLayoutMode? = nil
  ) {
    let nextLayout = layoutMode ?? self.layoutMode
    let sessionChanged = (sessionGeneration != self.sessionGeneration) || (accessGrade != self.accessGrade)
    let layoutChanged = nextLayout != self.layoutMode
    let shapeChanged = (rootRegistered != self.rootRegistered)
      || (sections.map(\.shapeKey) != self.registeredSections.map(\.shapeKey))

    self.layoutMode = nextLayout
    self.rootRegistered = rootRegistered
    self.registeredSections = sections

    if shapeChanged || layoutChanged {
      self.registrationVersion &+= 1
    }

    if sessionChanged {
      self.sessionGeneration = sessionGeneration
      self.accessGrade = accessGrade
      self.visitVersion &+= 1
      self.activeChoicePopup = nil
      self.pendingDrawerOpen = nil
      self.activeSectionId = nil
      self.openedDirectDetail = false
      self.subScreens = []
      self.savedDetailScrollAnchors = [:]
      self.returnOrigin = nil
      self.searchQuery = ""
      self.savedListScrollAnchorId = nil
      self.savedListFocusId = nil
      if !rootRegistered && nextLayout == .phone {
        self.isOpen = false
      }
      return
    }

    if shapeChanged || layoutChanged {
      self.activeChoicePopup = nil
      self.pendingDrawerOpen = nil
      if !rootRegistered && nextLayout == .phone {
        self.isOpen = false
        self.openedDirectDetail = false
        self.activeSectionId = nil
        self.subScreens = []
        self.savedDetailScrollAnchors = [:]
        self.returnOrigin = nil
      } else if let currentId = self.activeSectionId, !self.isSectionAvailable(currentId) {
        self.openedDirectDetail = false
        self.activeSectionId = nil
        self.subScreens = []
        self.savedDetailScrollAnchors = [:]
      }
      if nextLayout == .split {
        self.openedDirectDetail = false
      }
    }
  }

  /// Refreshes localized copy/metadata on language or appearance change without altering
  /// `sessionGeneration`, active selection, sub-screens, or `returnOrigin`.
  func updateLocalizedMetadata(sections: [SettingsRegisteredSection]) {
    if sections.map(\.shapeKey) == registeredSections.map(\.shapeKey) {
      self.registeredSections = sections
    } else {
      syncRegistration(
        rootRegistered: rootRegistered,
        sections: sections,
        sessionGeneration: sessionGeneration,
        accessGrade: accessGrade,
        layoutMode: layoutMode
      )
    }
  }

  func recordListScrollAnchor(_ anchorId: String?) { savedListScrollAnchorId = anchorId }
  func recordListFocus(_ focusId: String?) { savedListFocusId = focusId }
  func clearSearch() { searchQuery = "" }

  @discardableResult
  func openRoot(
    from origin: SettingsReturnOrigin? = nil,
    expectedGeneration: UInt64
  ) -> Bool {
    guard expectedGeneration == sessionGeneration, rootRegistered else { return false }
    if !isOpen {
      visitVersion &+= 1
      searchQuery = ""
      savedListScrollAnchorId = nil
      savedListFocusId = nil
      returnOrigin = (origin?.visitGeneration == sessionGeneration) ? origin : nil
      isOpen = true
    }
    openedDirectDetail = false
    activeSectionId = nil
    subScreens = []
    savedDetailScrollAnchors = [:]
    activeChoicePopup = nil
    return true
  }

  @discardableResult
  func scheduleDrawerOpen(expectedGeneration: UInt64) -> Bool {
    guard expectedGeneration == sessionGeneration, rootRegistered else {
      pendingDrawerOpen = nil
      return false
    }
    pendingDrawerOpen = (generation: sessionGeneration, registrationVersion: registrationVersion)
    return true
  }

  @discardableResult
  func completeDrawerDismissal(originBeforeDrawer: SettingsReturnOrigin?) -> Bool {
    guard let pending = pendingDrawerOpen else { return false }
    pendingDrawerOpen = nil
    guard pending.generation == sessionGeneration,
          pending.registrationVersion == registrationVersion,
          rootRegistered else {
      return false
    }
    return openRoot(from: originBeforeDrawer, expectedGeneration: sessionGeneration)
  }

  func cancelPendingDrawerOpen() { pendingDrawerOpen = nil }

  @discardableResult
  func openSection(
    _ sectionId: String,
    from origin: SettingsReturnOrigin? = nil,
    expectedGeneration: UInt64,
    expectedRegistrationVersion: UInt64? = nil,
    expectedVisitVersion: UInt64? = nil
  ) -> Bool {
    guard expectedGeneration == sessionGeneration else { return false }
    if let expectedRegistrationVersion, expectedRegistrationVersion != registrationVersion { return false }
    if let expectedVisitVersion, expectedVisitVersion != visitVersion { return false }
    guard let section = availableSections.first(where: { $0.id == sectionId }),
          section.handler.bodyProvider(for: layoutMode) != nil else {
      return false
    }

    if layoutMode == .phone && !isOpen {
      visitVersion &+= 1
      searchQuery = ""
      savedListScrollAnchorId = nil
      savedListFocusId = nil
      returnOrigin = (origin?.visitGeneration == sessionGeneration) ? origin : nil
      isOpen = true
      openedDirectDetail = true
    } else {
      openedDirectDetail = false
    }
    activeSectionId = section.id
    subScreens = []
    savedDetailScrollAnchors = [:]
    activeChoicePopup = nil
    return true
  }

  @discardableResult
  func triggerActionSection(
    _ sectionId: String,
    expectedGeneration: UInt64,
    expectedRegistrationVersion: UInt64? = nil,
    expectedVisitVersion: UInt64? = nil
  ) -> Bool {
    guard expectedGeneration == sessionGeneration else { return false }
    if let expectedRegistrationVersion, expectedRegistrationVersion != registrationVersion { return false }
    if let expectedVisitVersion, expectedVisitVersion != visitVersion { return false }
    guard let section = availableSections.first(where: { $0.id == sectionId }),
          let run = section.handler.actionHandler else {
      return false
    }
    run()
    return true
  }

  func pushSubScreen(
    _ subScreen: SettingsSubScreen,
    currentDetailScrollAnchorId: String? = nil,
    expectedGeneration: UInt64? = nil,
    expectedVisitVersion: UInt64? = nil
  ) {
    if let expectedGeneration, expectedGeneration != sessionGeneration { return }
    if let expectedVisitVersion, expectedVisitVersion != visitVersion { return }
    guard activeSectionId != nil else { return }
    if let anchor = currentDetailScrollAnchorId {
      savedDetailScrollAnchors[subScreens.count] = anchor
    }
    activeChoicePopup = nil
    subScreens.append(subScreen)
  }

  @discardableResult
  func popSubScreen() -> String? {
    guard !subScreens.isEmpty else { return nil }
    subScreens.removeLast()
    return savedDetailScrollAnchors.removeValue(forKey: subScreens.count)
  }

  func openChoicePopup(
    _ popup: SettingsChoicePopup,
    canWriteLanguage: Bool = true,
    expectedGeneration: UInt64? = nil,
    expectedRegistrationVersion: UInt64? = nil,
    expectedVisitVersion: UInt64? = nil
  ) {
    if let expectedGeneration, expectedGeneration != sessionGeneration { return }
    if let expectedRegistrationVersion, expectedRegistrationVersion != registrationVersion { return }
    if let expectedVisitVersion, expectedVisitVersion != visitVersion { return }
    if popup == .language && !canWriteLanguage { return }
    activeChoicePopup = popup
  }

  func dismissChoicePopup() { activeChoicePopup = nil }

  @discardableResult
  func handleBack(
    expectedGeneration: UInt64? = nil,
    expectedRegistrationVersion: UInt64? = nil,
    expectedVisitVersion: UInt64? = nil
  ) -> SettingsBackOutcome {
    if let expectedGeneration, expectedGeneration != sessionGeneration { return .noop }
    if let expectedRegistrationVersion, expectedRegistrationVersion != registrationVersion { return .noop }
    if let expectedVisitVersion, expectedVisitVersion != visitVersion { return .noop }
    if activeChoicePopup != nil {
      activeChoicePopup = nil
      return .dismissedPopup
    }
    if !subScreens.isEmpty {
      return .poppedSubScreen(restoredScrollAnchorId: popSubScreen())
    }
    if activeSectionId != nil {
      let wasDirectDetail = openedDirectDetail
      activeSectionId = nil
      openedDirectDetail = false
      savedDetailScrollAnchors = [:]
      if layoutMode == .split { return .returnedToSplitMenu }
      if wasDirectDetail && isOpen {
        return exitToOrigin()
      }
      return .returnedToList(
        restoredSearchQuery: searchQuery,
        restoredScrollAnchorId: savedListScrollAnchorId,
        restoredFocusId: savedListFocusId
      )
    }
    if layoutMode == .phone && isOpen {
      return exitToOrigin()
    }
    return .noop
  }

  private func exitToOrigin() -> SettingsBackOutcome {
    let capturedOrigin = returnOrigin
    returnOrigin = nil
    isOpen = false
    openedDirectDetail = false
    searchQuery = ""
    savedListScrollAnchorId = nil
    savedListFocusId = nil
    visitVersion &+= 1
    let validOrigin = (capturedOrigin?.visitGeneration == sessionGeneration) ? capturedOrigin : nil
    return .exitedToOrigin(validOrigin)
  }
}

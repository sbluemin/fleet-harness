import Foundation

@MainActor
final class CommodoreProfileStore: ObservableObject {
  let commodoreId: String
  private let api: ProfileAPI
  private let session: ConsoleSessionHandle

  @Published private(set) var view: ProfileCommodoreView?
  @Published private(set) var summary: ProfileCommodoreListItem?
  @Published private(set) var agentRoster: [ProfileModelGroup] = []
  @Published private(set) var launchRoster: [ProfileModelGroup] = []
  /// Loaded when a model picker opens. Without it the picker works, only without recommendations.
  @Published private(set) var modelGuide: ProfileModelGuide?

  @Published private(set) var isLoading = false
  @Published private(set) var isSaving = false
  @Published private(set) var isDeleted = false
  @Published var descriptionDraft = ""
  @Published var errorMessage: String?
  @Published var statusNotice: String?

  // Folder browser state
  @Published private(set) var folderListing: ProfileFolderListing?
  @Published private(set) var isLoadingFolders = false
  @Published var folderErrorMessage: String?

  // Delete preview state
  @Published private(set) var deletePreview: ProfileDeletePreview?
  @Published private(set) var isLoadingDeletePreview = false
  @Published var deleteErrorMessage: String?
  /// Another window is already deleting this Commodore, so this one must not send the write again.
  @Published private(set) var isDeletionBlocked = false

  private var loadedOnce = false

  init(session: ConsoleSessionHandle, commodoreId: String) {
    self.commodoreId = commodoreId
    self.api = ProfileAPI(session: session)
    self.session = session
  }

  /// A read-only connection never shows or sends a change.
  var canEdit: Bool { session.isValid && session.accessGrade == .full }

  var strings: ProfileStrings {
    ProfileStrings(languageCode: view?.state.language)
  }

  var displayName: String {
    if let alias = view?.state.alias, !alias.isEmpty { return alias }
    if let label = summary?.label, !label.isEmpty { return label }
    return commodoreId
  }

  var theaters: [ProfileTheaterSummary] {
    summary?.theaters ?? []
  }

  var isDescriptionDirty: Bool {
    guard let view else { return false }
    return descriptionDraft != view.state.descriptionText
  }

  func loadIfNeeded() async {
    guard !loadedOnce else { return }
    loadedOnce = true
    await reload()
  }

  func reload() async {
    isLoading = true
    errorMessage = nil
    defer { isLoading = false }

    do {
      let lang = strings.languageParam
      async let stateTask = api.loadState(commodoreId: commodoreId, language: lang)
      async let listTask = try? api.loadCommodoreList()
      async let agentRosterTask = try? api.loadModelRoster(target: "agent")
      async let launchRosterTask = try? api.loadModelRoster(target: "launch")

      let loadedState = try await stateTask
      let list = await listTask
      let loadedAgentRoster = await agentRosterTask
      let loadedLaunchRoster = await launchRosterTask

      let previousServerDesc = view?.state.descriptionText
      view = loadedState
      if previousServerDesc == nil || descriptionDraft == previousServerDesc {
        descriptionDraft = loadedState.state.descriptionText
      }
      if let list {
        summary = list.first { $0.commodoreId == commodoreId }
      }
      if let loadedAgentRoster {
        agentRoster = loadedAgentRoster
      }
      if let loadedLaunchRoster {
        launchRoster = loadedLaunchRoster
      }
    } catch is CancellationError {
      return
    } catch {
      errorMessage = strings.errorMessage(error)
    }
  }

  /// Follows a finished turn without the loading state, the rosters or the unsaved description.
  func refreshState() async {
    guard view != nil, !isSaving, !isLoading else { return }
    guard let next = try? await api.loadState(commodoreId: commodoreId, language: strings.languageParam),
          !isSaving, !isLoading else { return }
    if descriptionDraft == view?.state.descriptionText { descriptionDraft = next.state.descriptionText }
    view = next
  }

  func loadModelGuide() async {
    if let guide = try? await api.loadModelGuide(roster: launchRoster) { modelGuide = guide }
  }

  func clearTranscript() async -> Bool {
    guard canEdit, !isSaving else { return false }
    isSaving = true
    errorMessage = nil
    statusNotice = nil
    defer { isSaving = false }
    do {
      view = try await api.clearTranscript(commodoreId: commodoreId)
      return true
    } catch is CancellationError {
      return false
    } catch {
      errorMessage = strings.errorMessage(error)
      return false
    }
  }

  func setAvatar(_ look: MongleLook) async throws -> [String: MongleLook] {
    try await session.setCommodoreAvatar(commodoreId: commodoreId, base: look.base, tone: look.tone)
  }

  func saveAlias(_ alias: String?) async -> Bool {
    isSaving = true
    errorMessage = nil
    statusNotice = nil
    defer { isSaving = false }
    do {
      let updated = try await api.updateAlias(
        commodoreId: commodoreId,
        alias: alias,
        language: strings.languageParam
      )
      view = updated
      if let list = try? await api.loadCommodoreList() {
        summary = list.first { $0.commodoreId == commodoreId }
      }
      statusNotice = strings.savedNotice
      return true
    } catch is CancellationError {
      return false
    } catch {
      errorMessage = strings.errorMessage(error)
      return false
    }
  }

  func saveDescription() async {
    let trimmedToMax = String(descriptionDraft.prefix(ProfileConstants.maxDescriptionLength))
    isSaving = true
    errorMessage = nil
    statusNotice = nil
    defer { isSaving = false }
    do {
      let updated = try await api.updateDescription(
        commodoreId: commodoreId,
        text: trimmedToMax,
        language: strings.languageParam
      )
      view = updated
      descriptionDraft = updated.state.descriptionText
      statusNotice = strings.savedNotice
    } catch is CancellationError {
      return
    } catch {
      errorMessage = strings.errorMessage(error)
    }
  }

  func saveCommodoreCoordinates(model: String?, effort: String?, speed: String?) async -> Bool {
    isSaving = true
    errorMessage = nil
    statusNotice = nil
    defer { isSaving = false }
    do {
      let updated = try await api.updateCoordinates(
        commodoreId: commodoreId,
        model: model,
        effort: effort,
        speed: speed,
        language: strings.languageParam
      )
      view = updated
      statusNotice = strings.savedNotice
      return true
    } catch is CancellationError {
      return false
    } catch {
      errorMessage = strings.errorMessage(error)
      return false
    }
  }

  func saveCommanderCoordinates(model: String?, effort: String?, speed: String?) async -> Bool {
    isSaving = true
    errorMessage = nil
    statusNotice = nil
    defer { isSaving = false }
    do {
      let updated = try await api.updateCommander(
        commodoreId: commodoreId,
        model: model,
        effort: effort,
        speed: speed,
        language: strings.languageParam
      )
      view = updated
      statusNotice = strings.savedNotice
      return true
    } catch is CancellationError {
      return false
    } catch {
      errorMessage = strings.errorMessage(error)
      return false
    }
  }

  func loadFolders(path: String?) async {
    isLoadingFolders = true
    folderErrorMessage = nil
    defer { isLoadingFolders = false }
    do {
      folderListing = try await api.listFolders(path: path)
    } catch is CancellationError {
      return
    } catch {
      folderErrorMessage = strings.errorMessage(error)
    }
  }

  func linkTheater(path: String) async -> Bool {
    isSaving = true
    folderErrorMessage = nil
    errorMessage = nil
    statusNotice = nil
    defer { isSaving = false }
    do {
      let updated = try await api.linkTheater(
        commodoreId: commodoreId,
        path: path,
        claudeTrustConsent: true
      )
      summary = updated
      if let refreshed = try? await api.loadState(commodoreId: commodoreId, language: strings.languageParam) {
        view = refreshed
      }
      statusNotice = strings.savedNotice
      return true
    } catch is CancellationError {
      return false
    } catch {
      let message = strings.errorMessage(error)
      folderErrorMessage = message
      errorMessage = message
      return false
    }
  }

  func removeTheater(theaterId: String) async {
    isSaving = true
    errorMessage = nil
    statusNotice = nil
    defer { isSaving = false }
    do {
      let updated = try await api.removeTheater(commodoreId: commodoreId, theaterId: theaterId)
      summary = updated
      if let refreshed = try? await api.loadState(commodoreId: commodoreId, language: strings.languageParam) {
        view = refreshed
      }
      statusNotice = strings.savedNotice
    } catch is CancellationError {
      return
    } catch {
      errorMessage = strings.errorMessage(error)
    }
  }

  func loadDeletePreview() async {
    isLoadingDeletePreview = true
    deletePreview = nil
    defer { isLoadingDeletePreview = false }
    do {
      deletePreview = try await api.previewDelete(
        commodoreId: commodoreId,
        language: strings.languageParam
      )
      isDeletionBlocked = false
    } catch is CancellationError {
      return
    } catch {
      handleDeleteFailure(error, fallback: strings.deletePreviewFailed)
    }
  }

  private func handleDeleteFailure(_ error: Error, fallback: String) {
    switch (error as? ProfileAPIError)?.serverCode {
    case "unknown_commodore":
      // Already gone elsewhere: the same end the person asked for.
      api.reportRemoved(commodoreId: commodoreId)
      isDeleted = true
    case "commodore_deleting":
      isDeletionBlocked = true
      deleteErrorMessage = strings.deleteInProgress
    default:
      deleteErrorMessage = fallback
    }
  }

  func confirmDelete(typedAlias: String) async -> Bool {
    guard canEdit, !isSaving, !isDeletionBlocked, let preview = deletePreview, preview.isConfirmed(by: typedAlias) else {
      return false
    }
    isSaving = true
    deleteErrorMessage = nil
    defer { isSaving = false }
    do {
      _ = try await api.deleteCommodore(
        commodoreId: commodoreId,
        alias: preview.confirmationAlias,
        language: strings.languageParam
      )
      isDeleted = true
      return true
    } catch is CancellationError {
      return false
    } catch {
      if (error as? ProfileAPIError)?.serverCode == "confirmation_mismatch" {
        deleteErrorMessage = strings.deleteRenamed
        await loadDeletePreview()
      } else {
        handleDeleteFailure(error, fallback: strings.deleteFailed)
      }
      return isDeleted
    }
  }
}

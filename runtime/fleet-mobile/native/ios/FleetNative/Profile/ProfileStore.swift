import Foundation

@MainActor
final class CommodoreProfileStore: ObservableObject {
  let commodoreId: String
  private let api: ProfileAPI

  @Published private(set) var view: ProfileCommodoreView?
  @Published private(set) var summary: ProfileCommodoreListItem?
  @Published private(set) var agentRoster: [ProfileModelGroup] = []
  @Published private(set) var launchRoster: [ProfileModelGroup] = []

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

  private var loadedOnce = false

  init(session: ConsoleSessionHandle, commodoreId: String) {
    self.commodoreId = commodoreId
    self.api = ProfileAPI(session: session)
  }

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

  func setAutoMemory(_ enabled: Bool) async {
    isSaving = true
    errorMessage = nil
    statusNotice = nil
    defer { isSaving = false }
    do {
      let updated = try await api.updateAutoMemory(
        commodoreId: commodoreId,
        enabled: enabled,
        language: strings.languageParam
      )
      view = updated
    } catch is CancellationError {
      return
    } catch {
      errorMessage = strings.errorMessage(error)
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
    deleteErrorMessage = nil
    deletePreview = nil
    defer { isLoadingDeletePreview = false }
    do {
      deletePreview = try await api.previewDelete(
        commodoreId: commodoreId,
        language: strings.languageParam
      )
    } catch is CancellationError {
      return
    } catch {
      deleteErrorMessage = strings.errorMessage(error)
    }
  }

  func confirmDelete(typedAlias: String) async -> Bool {
    isSaving = true
    deleteErrorMessage = nil
    defer { isSaving = false }
    do {
      _ = try await api.deleteCommodore(
        commodoreId: commodoreId,
        alias: typedAlias,
        language: strings.languageParam
      )
      isDeleted = true
      return true
    } catch is CancellationError {
      return false
    } catch {
      deleteErrorMessage = strings.errorMessage(error)
      return false
    }
  }
}

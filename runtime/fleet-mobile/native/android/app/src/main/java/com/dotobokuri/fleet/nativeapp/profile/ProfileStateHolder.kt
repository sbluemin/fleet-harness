package com.dotobokuri.fleet.nativeapp.profile

import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

internal data class CommodoreProfileUiState(
  val view: ProfileCommodoreView? = null,
  val summary: ProfileCommodoreListItem? = null,
  val agentRoster: List<ProfileModelGroup> = emptyList(),
  val launchRoster: List<ProfileModelGroup> = emptyList(),
  val descriptionDraft: String = "",
  val isLoading: Boolean = false,
  val isSaving: Boolean = false,
  val isDeleted: Boolean = false,
  val errorMessage: String? = null,
  val statusNotice: String? = null,
  val folderListing: ProfileFolderListing? = null,
  val isLoadingFolders: Boolean = false,
  val folderErrorMessage: String? = null,
  val deletePreview: ProfileDeletePreview? = null,
  val isLoadingDeletePreview: Boolean = false,
  val deleteErrorMessage: String? = null,
) {
  val strings: ProfileStrings get() = ProfileStrings(view?.state?.language)
  val theaters: List<ProfileTheaterSummary> get() = summary?.theaters ?: emptyList()
  val isDescriptionDirty: Boolean
    get() = view != null && descriptionDraft != view.state.descriptionText

  fun displayName(commodoreId: String): String =
    view?.state?.alias?.takeIf { it.isNotBlank() }
      ?: summary?.label?.takeIf { it.isNotBlank() }
      ?: commodoreId
}

internal class CommodoreProfileStateHolder(
  session: ConsoleSessionHandle,
  val commodoreId: String,
) {
  private val api = ProfileApi(session)
  private val _uiState = MutableStateFlow(CommodoreProfileUiState())
  val uiState: StateFlow<CommodoreProfileUiState> = _uiState.asStateFlow()

  private var loadedOnce = false

  suspend fun loadIfNeeded() {
    if (loadedOnce) return
    loadedOnce = true
    reload()
  }

  suspend fun reload() {
    _uiState.update { it.copy(isLoading = true, errorMessage = null) }
    val strings = _uiState.value.strings
    try {
      coroutineScope {
        val stateDeferred = async { api.loadState(commodoreId, strings.languageParam) }
        val listDeferred = async { runCatching { api.loadCommodoreList() }.getOrNull() }
        val agentRosterDeferred = async { runCatching { api.loadModelRoster("agent") }.getOrNull() }
        val launchRosterDeferred = async { runCatching { api.loadModelRoster("launch") }.getOrNull() }

        val loadedState = stateDeferred.await()
        val list = listDeferred.await()
        val loadedAgentRoster = agentRosterDeferred.await()
        val loadedLaunchRoster = launchRosterDeferred.await()

        _uiState.update { current ->
          val prevServerDesc = current.view?.state?.descriptionText
          val nextDraft = if (prevServerDesc == null || current.descriptionDraft == prevServerDesc) {
            loadedState.state.descriptionText
          } else {
            current.descriptionDraft
          }
          current.copy(
            view = loadedState,
            summary = list?.firstOrNull { it.commodoreId == commodoreId } ?: current.summary,
            agentRoster = loadedAgentRoster ?: current.agentRoster,
            launchRoster = loadedLaunchRoster ?: current.launchRoster,
            descriptionDraft = nextDraft,
            isLoading = false,
            errorMessage = null,
          )
        }
      }
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      _uiState.update { it.copy(isLoading = false, errorMessage = strings.errorMessage(e)) }
    }
  }

  fun updateDescriptionDraft(next: String) {
    val bounded = if (next.length > ProfileConstants.MAX_DESCRIPTION_LENGTH) {
      next.substring(0, ProfileConstants.MAX_DESCRIPTION_LENGTH)
    } else {
      next
    }
    _uiState.update { it.copy(descriptionDraft = bounded) }
  }

  suspend fun saveAlias(alias: String?): Boolean {
    val strings = _uiState.value.strings
    _uiState.update { it.copy(isSaving = true, errorMessage = null, statusNotice = null) }
    return try {
      val updated = api.updateAlias(commodoreId, alias, strings.languageParam)
      val refreshedList = runCatching { api.loadCommodoreList() }.getOrNull()
      _uiState.update { current ->
        current.copy(
          view = updated,
          summary = refreshedList?.firstOrNull { it.commodoreId == commodoreId } ?: current.summary,
          isSaving = false,
          statusNotice = strings.savedNotice,
        )
      }
      true
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      _uiState.update { it.copy(isSaving = false, errorMessage = strings.errorMessage(e)) }
      false
    }
  }

  suspend fun saveDescription() {
    val strings = _uiState.value.strings
    val text = _uiState.value.descriptionDraft.take(ProfileConstants.MAX_DESCRIPTION_LENGTH)
    _uiState.update { it.copy(isSaving = true, errorMessage = null, statusNotice = null) }
    try {
      val updated = api.updateDescription(commodoreId, text, strings.languageParam)
      _uiState.update {
        it.copy(
          view = updated,
          descriptionDraft = updated.state.descriptionText,
          isSaving = false,
          statusNotice = strings.savedNotice,
        )
      }
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      _uiState.update { it.copy(isSaving = false, errorMessage = strings.errorMessage(e)) }
    }
  }

  suspend fun saveCommodoreCoordinates(model: String?, effort: String?, speed: String?): Boolean {
    val strings = _uiState.value.strings
    _uiState.update { it.copy(isSaving = true, errorMessage = null, statusNotice = null) }
    return try {
      val updated = api.updateCoordinates(commodoreId, model, effort, speed, strings.languageParam)
      _uiState.update {
        it.copy(view = updated, isSaving = false, statusNotice = strings.savedNotice)
      }
      true
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      _uiState.update { it.copy(isSaving = false, errorMessage = strings.errorMessage(e)) }
      false
    }
  }

  suspend fun saveCommanderCoordinates(model: String?, effort: String?, speed: String?): Boolean {
    val strings = _uiState.value.strings
    _uiState.update { it.copy(isSaving = true, errorMessage = null, statusNotice = null) }
    return try {
      val updated = api.updateCommander(commodoreId, model, effort, speed, strings.languageParam)
      _uiState.update {
        it.copy(view = updated, isSaving = false, statusNotice = strings.savedNotice)
      }
      true
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      _uiState.update { it.copy(isSaving = false, errorMessage = strings.errorMessage(e)) }
      false
    }
  }

  suspend fun setAutoMemory(enabled: Boolean) {
    val strings = _uiState.value.strings
    _uiState.update { it.copy(isSaving = true, errorMessage = null, statusNotice = null) }
    try {
      val updated = api.updateAutoMemory(commodoreId, enabled, strings.languageParam)
      _uiState.update { it.copy(view = updated, isSaving = false) }
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      _uiState.update { it.copy(isSaving = false, errorMessage = strings.errorMessage(e)) }
    }
  }

  suspend fun loadFolders(path: String?) {
    val strings = _uiState.value.strings
    _uiState.update { it.copy(isLoadingFolders = true, folderErrorMessage = null) }
    try {
      val listing = api.listFolders(path)
      _uiState.update { it.copy(folderListing = listing, isLoadingFolders = false) }
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      _uiState.update {
        it.copy(isLoadingFolders = false, folderErrorMessage = strings.errorMessage(e))
      }
    }
  }

  suspend fun linkTheater(path: String): Boolean {
    val strings = _uiState.value.strings
    _uiState.update {
      it.copy(isSaving = true, folderErrorMessage = null, errorMessage = null, statusNotice = null)
    }
    return try {
      val updated = api.linkTheater(commodoreId, path, claudeTrustConsent = true)
      val refreshedView = runCatching { api.loadState(commodoreId, strings.languageParam) }.getOrNull()
      _uiState.update { current ->
        current.copy(
          summary = updated,
          view = refreshedView ?: current.view,
          isSaving = false,
          statusNotice = strings.savedNotice,
        )
      }
      true
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      val msg = strings.errorMessage(e)
      _uiState.update {
        it.copy(isSaving = false, folderErrorMessage = msg, errorMessage = msg)
      }
      false
    }
  }

  suspend fun removeTheater(theaterId: String) {
    val strings = _uiState.value.strings
    _uiState.update { it.copy(isSaving = true, errorMessage = null, statusNotice = null) }
    try {
      val updated = api.removeTheater(commodoreId, theaterId)
      val refreshedView = runCatching { api.loadState(commodoreId, strings.languageParam) }.getOrNull()
      _uiState.update { current ->
        current.copy(
          summary = updated,
          view = refreshedView ?: current.view,
          isSaving = false,
          statusNotice = strings.savedNotice,
        )
      }
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      _uiState.update { it.copy(isSaving = false, errorMessage = strings.errorMessage(e)) }
    }
  }

  suspend fun loadDeletePreview() {
    val strings = _uiState.value.strings
    _uiState.update {
      it.copy(isLoadingDeletePreview = true, deleteErrorMessage = null, deletePreview = null)
    }
    try {
      val preview = api.previewDelete(commodoreId, strings.languageParam)
      _uiState.update { it.copy(deletePreview = preview, isLoadingDeletePreview = false) }
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      _uiState.update {
        it.copy(isLoadingDeletePreview = false, deleteErrorMessage = strings.errorMessage(e))
      }
    }
  }

  suspend fun confirmDelete(typedAlias: String): Boolean {
    val strings = _uiState.value.strings
    _uiState.update { it.copy(isSaving = true, deleteErrorMessage = null) }
    return try {
      api.deleteCommodore(commodoreId, typedAlias, strings.languageParam)
      _uiState.update { it.copy(isSaving = false, isDeleted = true) }
      true
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      _uiState.update { it.copy(isSaving = false, deleteErrorMessage = strings.errorMessage(e)) }
      false
    }
  }
}

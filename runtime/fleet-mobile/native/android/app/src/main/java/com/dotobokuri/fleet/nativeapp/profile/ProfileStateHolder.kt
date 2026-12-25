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
  val language: String,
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
  /** The app's language. The Commodore's own language does not decide what this screen speaks. */
  val strings: ProfileStrings get() = ProfileStrings(language)
  val theaters: List<ProfileTheaterSummary> get() = summary?.theaters ?: emptyList()

  fun displayName(commodoreId: String): String =
    view?.state?.alias?.takeIf { it.isNotBlank() }
      ?: summary?.label?.takeIf { it.isNotBlank() }
      ?: commodoreId
}

internal class CommodoreProfileStateHolder(
  session: ConsoleSessionHandle,
  val commodoreId: String,
  language: String,
) {
  private val api = ProfileApi(session)
  private val _uiState = MutableStateFlow(CommodoreProfileUiState(language = language))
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

        val loadedState = stateDeferred.await()
        val list = listDeferred.await()

        _uiState.update { current ->
          current.copy(
            view = loadedState,
            summary = list?.firstOrNull { it.commodoreId == commodoreId } ?: current.summary,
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

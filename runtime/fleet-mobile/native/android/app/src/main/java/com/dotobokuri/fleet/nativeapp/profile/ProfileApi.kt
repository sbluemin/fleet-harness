package com.dotobokuri.fleet.nativeapp.profile

import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.connections.HomeRosterEvent
import org.json.JSONObject

internal class ProfileApi(
  private val session: ConsoleSessionHandle,
) {
  suspend fun loadState(commodoreId: String, language: String): ProfileCommodoreView {
    val body = JSONObject()
      .put("commodoreId", commodoreId)
      .put("language", language)
    val bytes = post(ConsoleRoute.COMMODORE_STATE, body)
    return ProfileJsonParser.parseCommodoreView(bytes)
  }

  suspend fun loadCommodoreList(): List<ProfileCommodoreListItem> {
    val bytes = post(ConsoleRoute.COMMODORE_LIST, JSONObject())
    return ProfileJsonParser.parseCommodoreList(bytes)
  }

  suspend fun loadModelRoster(target: String): List<ProfileModelGroup> {
    val response = session.readModelRoster(target)
    ensureOk(response)
    return ProfileJsonParser.parseModelRoster(response.body)
  }

  suspend fun updateAlias(commodoreId: String, alias: String?, language: String): ProfileCommodoreView {
    val normalized = alias?.trim()?.takeIf { it.isNotEmpty() }
    val body = JSONObject()
      .put("commodoreId", commodoreId)
      .put("alias", normalized ?: JSONObject.NULL)
      .put("language", language)
    val bytes = post(ConsoleRoute.COMMODORE_ALIAS, body)
    val updated = ProfileJsonParser.parseCommodoreView(bytes)
    session.reportRosterEvent(HomeRosterEvent.CHANGED, commodoreId)
    return updated
  }

  suspend fun updateDescription(commodoreId: String, text: String, language: String): ProfileCommodoreView {
    val body = JSONObject()
      .put("commodoreId", commodoreId)
      .put("text", text)
      .put("language", language)
    val bytes = post(ConsoleRoute.COMMODORE_DESCRIPTION, body)
    return ProfileJsonParser.parseCommodoreView(bytes)
  }

  suspend fun updateCoordinates(
    commodoreId: String,
    model: String?,
    effort: String?,
    speed: String?,
    language: String,
  ): ProfileCommodoreView {
    val body = JSONObject()
      .put("commodoreId", commodoreId)
      .put("language", language)
    if (model != null && effort != null) {
      body.put("model", model)
      body.put("effort", effort)
      if (!speed.isNullOrBlank()) {
        body.put("speed", speed)
      }
    } else {
      body.put("model", JSONObject.NULL)
      body.put("effort", JSONObject.NULL)
    }
    val bytes = post(ConsoleRoute.COMMODORE_COORDINATES, body)
    return ProfileJsonParser.parseCommodoreView(bytes)
  }

  suspend fun updateCommander(
    commodoreId: String,
    model: String?,
    effort: String?,
    speed: String?,
    language: String,
  ): ProfileCommodoreView {
    val body = JSONObject()
      .put("commodoreId", commodoreId)
      .put("language", language)
    if (model != null) {
      body.put("model", model)
      if (!effort.isNullOrBlank()) {
        body.put("effort", effort)
      }
      if (!speed.isNullOrBlank()) {
        body.put("speed", speed)
      }
    } else {
      body.put("model", JSONObject.NULL)
    }
    val bytes = post(ConsoleRoute.COMMODORE_COMMANDER, body)
    return ProfileJsonParser.parseCommodoreView(bytes)
  }

  suspend fun updateAutoMemory(
    commodoreId: String,
    enabled: Boolean,
    language: String,
  ): ProfileCommodoreView {
    val body = JSONObject()
      .put("commodoreId", commodoreId)
      .put("autoMemoryEnabled", enabled)
      .put("language", language)
    val bytes = post(ConsoleRoute.COMMODORE_AUTO_MEMORY, body)
    return ProfileJsonParser.parseCommodoreView(bytes)
  }

  suspend fun listFolders(path: String?): ProfileFolderListing {
    val body = JSONObject().put("path", path ?: JSONObject.NULL)
    val bytes = post(ConsoleRoute.THEATER_FOLDER_LISTINGS, body)
    return ProfileJsonParser.parseFolderListing(bytes)
  }

  suspend fun linkTheater(
    commodoreId: String,
    path: String,
    claudeTrustConsent: Boolean,
  ): ProfileCommodoreListItem {
    val grantBytes = post(
      ConsoleRoute.THEATER_FOLDER_GRANTS,
      JSONObject().put("path", path),
    )
    val grantId = ProfileJsonParser.parseFolderGrantId(grantBytes)
    val addBytes = post(
      ConsoleRoute.COMMODORE_THEATERS_ADD,
      JSONObject()
        .put("commodoreId", commodoreId)
        .put("folderGrantId", grantId)
        .put("claudeTrustConsent", claudeTrustConsent),
    )
    val updated = ProfileJsonParser.parseCommodoreTheaterResponse(addBytes)
    session.reportRosterEvent(HomeRosterEvent.CHANGED, commodoreId)
    return updated
  }

  suspend fun removeTheater(commodoreId: String, theaterId: String): ProfileCommodoreListItem {
    val bytes = post(
      ConsoleRoute.COMMODORE_THEATERS_REMOVE,
      JSONObject()
        .put("commodoreId", commodoreId)
        .put("theaterId", theaterId),
    )
    val updated = ProfileJsonParser.parseCommodoreTheaterResponse(bytes)
    session.reportRosterEvent(HomeRosterEvent.CHANGED, commodoreId)
    return updated
  }

  suspend fun previewDelete(commodoreId: String, language: String): ProfileDeletePreview {
    val body = JSONObject()
      .put("commodoreId", commodoreId)
      .put("language", language)
    val bytes = post(ConsoleRoute.COMMODORE_DELETE_PREVIEW, body)
    return ProfileJsonParser.parseDeletePreview(bytes)
  }

  suspend fun deleteCommodore(
    commodoreId: String,
    alias: String,
    language: String,
  ): ProfileDeleteResult {
    val body = JSONObject()
      .put("commodoreId", commodoreId)
      .put("language", language)
      .put("alias", alias)
      .put("confirm", true)
    val bytes = post(ConsoleRoute.COMMODORE_DELETE, body)
    val result = ProfileJsonParser.parseDeleteResult(bytes)
    session.reportRosterEvent(HomeRosterEvent.REMOVED, commodoreId)
    return result
  }

  private suspend fun post(route: ConsoleRoute, payload: JSONObject): ByteArray {
    val response = session.post(route, payload.toString().toByteArray(Charsets.UTF_8))
    ensureOk(response)
    return response.body
  }

  private fun ensureOk(response: ConsoleJSONResponse) {
    if (response.status !in 200..299) {
      throw ProfileApiException(
        status = response.status,
        serverCode = ProfileJsonParser.parseErrorCode(response.body),
      )
    }
  }
}

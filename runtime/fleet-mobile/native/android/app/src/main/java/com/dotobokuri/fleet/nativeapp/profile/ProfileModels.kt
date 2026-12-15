package com.dotobokuri.fleet.nativeapp.profile

import org.json.JSONArray
import org.json.JSONObject

internal object ProfileConstants {
  const val MAX_DESCRIPTION_LENGTH = 8_000
  val DEFAULT_EFFORTS = listOf("low", "medium", "high", "xhigh", "max")
}

data class ProfileCommodoreView(
  val commodoreId: String,
  val theaterIds: List<String>,
  val state: ProfileCommodoreState,
  val boardReady: Boolean,
  val enabled: Boolean,
  val active: Boolean,
  val defaults: ProfileCoordinateDefaults,
  val run: ProfileRunStatus,
)

data class ProfileCommodoreState(
  val alias: String?,
  val descriptionText: String,
  val descriptionRev: Int,
  val descriptionUpdatedAt: Long?,
  val model: String?,
  val effort: String?,
  val speed: String?,
  val commanderModel: String?,
  val commanderEffort: String?,
  val commanderSpeed: String?,
  val autoMemoryEnabled: Boolean,
  val language: String?,
)

data class ProfileCoordinateDefaults(
  val model: String,
  val effort: String,
)

data class ProfileRunStatus(
  val phase: String,
  val step: String?,
  val reason: String?,
  val nextWakeAt: Long?,
  val sessionCount: Int,
  val costUsd: Double,
  val actions: Int,
)

data class ProfileTheaterSummary(
  val theaterId: String,
  val label: String,
  val status: String,
) {
  val isMissing: Boolean get() = status == "missing"
}

data class ProfileCommodoreListItem(
  val commodoreId: String,
  val alias: String?,
  val label: String,
  val theaters: List<ProfileTheaterSummary>,
)

data class ProfileModelChip(
  val id: String,
  val label: String,
  val effort: String,
)

data class ProfileModelRow(
  val id: String,
  val label: String,
  val modelId: String,
  val defaultEffort: String?,
  val chips: List<ProfileModelChip>,
  val fastSupported: Boolean,
  val ultrafastSupported: Boolean,
)

data class ProfileModelGroup(
  val id: String,
  val label: String,
  val rows: List<ProfileModelRow>,
)

data class ProfileFolderEntry(
  val name: String,
  val path: String,
  val accessible: Boolean,
)

data class ProfileFolderListing(
  val path: String,
  val parentPath: String?,
  val roots: List<String>,
  val entries: List<ProfileFolderEntry>,
  val truncated: Boolean,
)

data class ProfileDeletePreview(
  val confirmationAlias: String,
  val objectivesTotal: Int,
  val objectivesActive: Int,
  val objectivesArchived: Int,
  val runningSessions: Int,
  val activeTurn: Boolean,
  val memoryEntries: Int,
  val diskBytes: Long,
  val diskBytesTruncated: Boolean,
  val legacyWarning: Boolean,
)

data class ProfileDeleteResult(
  val deleted: String,
  val removedObjectives: Int,
  val warnings: List<String>,
)

class ProfileApiException(
  val status: Int,
  val serverCode: String,
) : Exception("HTTP $status: $serverCode")

internal object ProfileJsonParser {
  fun parseErrorCode(bytes: ByteArray): String {
    return runCatching {
      val obj = JSONObject(bytes.toString(Charsets.UTF_8))
      obj.optString("error").takeIf { it.isNotBlank() } ?: "request_failed"
    }.getOrDefault("request_failed")
  }

  fun parseCommodoreView(bytes: ByteArray): ProfileCommodoreView {
    val root = JSONObject(bytes.toString(Charsets.UTF_8))
    val commodoreId = root.optString("commodoreId").takeIf { it.isNotBlank() }
      ?: throw ProfileApiException(500, "invalid_response")
    val stateObj = root.optJSONObject("state")
      ?: throw ProfileApiException(500, "invalid_response")
    val descObj = stateObj.optJSONObject("description")
    val speed = nonEmptyString(stateObj, "speed")
      ?: if (stateObj.optBoolean("fast", false)) "fast" else null
    val commanderSpeed = nonEmptyString(stateObj, "commanderSpeed")
      ?: if (stateObj.optBoolean("commanderFast", false)) "fast" else null

    val state = ProfileCommodoreState(
      alias = nonEmptyString(stateObj, "alias"),
      descriptionText = descObj?.optString("text") ?: "",
      descriptionRev = descObj?.optInt("rev", 0) ?: 0,
      descriptionUpdatedAt = if (descObj != null && descObj.has("updatedAt") && !descObj.isNull("updatedAt")) descObj.optLong("updatedAt") else null,
      model = nonEmptyString(stateObj, "model"),
      effort = nonEmptyString(stateObj, "effort"),
      speed = speed,
      commanderModel = nonEmptyString(stateObj, "commanderModel"),
      commanderEffort = nonEmptyString(stateObj, "commanderEffort"),
      commanderSpeed = commanderSpeed,
      autoMemoryEnabled = if (stateObj.has("autoMemoryEnabled") && !stateObj.isNull("autoMemoryEnabled")) {
        stateObj.optBoolean("autoMemoryEnabled", true)
      } else {
        true
      },
      language = nonEmptyString(stateObj, "language"),
    )

    val defaultsObj = root.optJSONObject("defaults")
    val defaults = ProfileCoordinateDefaults(
      model = nonEmptyString(defaultsObj, "model") ?: "opus[1m]",
      effort = nonEmptyString(defaultsObj, "effort") ?: "high",
    )

    val runObj = root.optJSONObject("run")
    val totalsObj = runObj?.optJSONObject("totals") ?: stateObj.optJSONObject("run")
    val run = ProfileRunStatus(
      phase = nonEmptyString(runObj, "phase") ?: "off",
      step = nonEmptyString(runObj, "step"),
      reason = nonEmptyString(runObj, "reason"),
      nextWakeAt = if (runObj != null && runObj.has("nextWakeAt") && !runObj.isNull("nextWakeAt")) runObj.optLong("nextWakeAt") else null,
      sessionCount = totalsObj?.optInt("session", 0) ?: 0,
      costUsd = totalsObj?.optDouble("costUsd", 0.0) ?: 0.0,
      actions = totalsObj?.optInt("actions", 0) ?: 0,
    )

    return ProfileCommodoreView(
      commodoreId = commodoreId,
      theaterIds = readStringList(root.optJSONArray("theaterIds")),
      state = state,
      boardReady = root.optBoolean("boardReady", true),
      enabled = root.optBoolean("enabled", true),
      active = root.optBoolean("active", false),
      defaults = defaults,
      run = run,
    )
  }

  fun parseCommodoreList(bytes: ByteArray): List<ProfileCommodoreListItem> {
    val root = JSONObject(bytes.toString(Charsets.UTF_8))
    val arr = root.optJSONArray("commodores") ?: return emptyList()
    val result = ArrayList<ProfileCommodoreListItem>(arr.length())
    for (i in 0 until arr.length()) {
      val obj = arr.optJSONObject(i) ?: continue
      parseCommodoreSummary(obj)?.let(result::add)
    }
    return result
  }

  fun parseCommodoreTheaterResponse(bytes: ByteArray): ProfileCommodoreListItem {
    val root = JSONObject(bytes.toString(Charsets.UTF_8))
    val obj = root.optJSONObject("commodore")
      ?: throw ProfileApiException(500, "invalid_response")
    return parseCommodoreSummary(obj) ?: throw ProfileApiException(500, "invalid_response")
  }

  private fun parseCommodoreSummary(obj: JSONObject): ProfileCommodoreListItem? {
    val id = nonEmptyString(obj, "commodoreId") ?: return null
    val alias = nonEmptyString(obj, "alias")
    val label = nonEmptyString(obj, "label") ?: alias ?: id
    val theatersArr = obj.optJSONArray("theaters")
    val theaters = ArrayList<ProfileTheaterSummary>()
    if (theatersArr != null) {
      for (i in 0 until theatersArr.length()) {
        val item = theatersArr.optJSONObject(i) ?: continue
        val theaterId = nonEmptyString(item, "theaterId") ?: continue
        val theaterLabel = nonEmptyString(item, "label") ?: theaterId
        val status = nonEmptyString(item, "status") ?: "available"
        theaters.add(ProfileTheaterSummary(theaterId = theaterId, label = theaterLabel, status = status))
      }
    }
    return ProfileCommodoreListItem(
      commodoreId = id,
      alias = alias,
      label = label,
      theaters = theaters,
    )
  }

  fun parseModelRoster(bytes: ByteArray): List<ProfileModelGroup> {
    val root = JSONObject(bytes.toString(Charsets.UTF_8))
    val arr = root.optJSONArray("roster") ?: return emptyList()
    val groups = ArrayList<ProfileModelGroup>(arr.length())
    for (i in 0 until arr.length()) {
      val groupObj = arr.optJSONObject(i) ?: continue
      val groupId = nonEmptyString(groupObj, "id") ?: continue
      val groupLabel = nonEmptyString(groupObj, "label") ?: groupId
      val rowsArr = groupObj.optJSONArray("rows") ?: continue
      val rows = ArrayList<ProfileModelRow>(rowsArr.length())
      for (j in 0 until rowsArr.length()) {
        val rowObj = rowsArr.optJSONObject(j) ?: continue
        val rowId = nonEmptyString(rowObj, "id") ?: continue
        val rowLabel = nonEmptyString(rowObj, "label") ?: rowId
        val launchObj = rowObj.optJSONObject("launch")
        val modelId = nonEmptyString(launchObj, "model") ?: rowId
        val defaultEffort = nonEmptyString(launchObj, "effort")
        val chipsArr = rowObj.optJSONArray("chips")
        val chips = ArrayList<ProfileModelChip>()
        if (chipsArr != null) {
          for (k in 0 until chipsArr.length()) {
            val chipObj = chipsArr.optJSONObject(k) ?: continue
            val chipId = nonEmptyString(chipObj, "id") ?: continue
            val chipLabel = nonEmptyString(chipObj, "label") ?: chipId
            val chipLaunch = chipObj.optJSONObject("launch")
            val effort = nonEmptyString(chipLaunch, "effort") ?: chipId
            chips.add(ProfileModelChip(id = chipId, label = chipLabel, effort = effort))
          }
        }
        rows.add(
          ProfileModelRow(
            id = rowId,
            label = rowLabel,
            modelId = modelId,
            defaultEffort = defaultEffort,
            chips = chips,
            fastSupported = rowObj.optBoolean("fastSupported", false),
            ultrafastSupported = rowObj.optBoolean("ultrafastSupported", false),
          ),
        )
      }
      if (rows.isNotEmpty()) {
        groups.add(ProfileModelGroup(id = groupId, label = groupLabel, rows = rows))
      }
    }
    return groups
  }

  fun parseFolderListing(bytes: ByteArray): ProfileFolderListing {
    val root = JSONObject(bytes.toString(Charsets.UTF_8))
    val path = if (root.has("path") && !root.isNull("path")) root.optString("path") else {
      throw ProfileApiException(500, "invalid_response")
    }
    val parentPath = nonEmptyString(root, "parentPath")
    val roots = readStringList(root.optJSONArray("roots"))
    val entriesArr = root.optJSONArray("entries")
    val entries = ArrayList<ProfileFolderEntry>()
    if (entriesArr != null) {
      for (i in 0 until entriesArr.length()) {
        val item = entriesArr.optJSONObject(i) ?: continue
        val name = item.optString("name")
        val entryPath = item.optString("path")
        if (name.isNotEmpty() && entryPath.isNotEmpty()) {
          entries.add(
            ProfileFolderEntry(
              name = name,
              path = entryPath,
              accessible = item.optBoolean("accessible", true),
            ),
          )
        }
      }
    }
    return ProfileFolderListing(
      path = path,
      parentPath = parentPath,
      roots = roots,
      entries = entries,
      truncated = root.optBoolean("truncated", false),
    )
  }

  fun parseFolderGrantId(bytes: ByteArray): String {
    val root = JSONObject(bytes.toString(Charsets.UTF_8))
    return nonEmptyString(root, "folderGrantId")
      ?: throw ProfileApiException(500, "invalid_response")
  }

  fun parseDeletePreview(bytes: ByteArray): ProfileDeletePreview {
    val root = JSONObject(bytes.toString(Charsets.UTF_8))
    val confirmationAlias = root.optString("confirmationAlias")
    val objectives = root.optJSONObject("objectives")
    return ProfileDeletePreview(
      confirmationAlias = confirmationAlias,
      objectivesTotal = objectives?.optInt("total", 0) ?: 0,
      objectivesActive = objectives?.optInt("active", 0) ?: 0,
      objectivesArchived = objectives?.optInt("archived", 0) ?: 0,
      runningSessions = root.optInt("runningSessions", 0),
      activeTurn = root.optBoolean("activeTurn", false),
      memoryEntries = root.optInt("memoryEntries", 0),
      diskBytes = root.optLong("diskBytes", 0L),
      diskBytesTruncated = root.optBoolean("diskBytesTruncated", false),
      legacyWarning = root.optBoolean("legacyWarning", false),
    )
  }

  fun parseDeleteResult(bytes: ByteArray): ProfileDeleteResult {
    val root = JSONObject(bytes.toString(Charsets.UTF_8))
    val deleted = nonEmptyString(root, "deleted")
      ?: throw ProfileApiException(500, "invalid_response")
    return ProfileDeleteResult(
      deleted = deleted,
      removedObjectives = root.optInt("removedObjectives", 0),
      warnings = readStringList(root.optJSONArray("warnings")),
    )
  }

  private fun nonEmptyString(obj: JSONObject?, key: String): String? {
    if (obj == null || !obj.has(key) || obj.isNull(key)) return null
    val trimmed = obj.optString(key).trim()
    return trimmed.takeIf { it.isNotEmpty() }
  }

  private fun readStringList(arr: JSONArray?): List<String> {
    if (arr == null) return emptyList()
    val list = ArrayList<String>(arr.length())
    for (i in 0 until arr.length()) {
      val item = arr.optString(i)
      if (item.isNotEmpty()) list.add(item)
    }
    return list
  }
}

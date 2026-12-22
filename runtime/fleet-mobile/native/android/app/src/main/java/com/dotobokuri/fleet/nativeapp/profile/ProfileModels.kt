package com.dotobokuri.fleet.nativeapp.profile

import java.text.Normalizer
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

internal object ProfileConstants {
  const val MAX_DESCRIPTION_LENGTH = 8_000
  val DEFAULT_EFFORTS = listOf("low", "medium", "high", "xhigh", "max")
  val EFFORT_BAR_AXIS = listOf("low", "medium", "high", "xhigh", "max")
  private val CLAUDE_NATIVE_FAMILIES = setOf("fable", "opus", "sonnet", "haiku")
  private val UPPERCASE_TOKEN_REGEX = Regex("^(gpt|o\\d|glm|qwen)", RegexOption.IGNORE_CASE)

  fun effortWord(effort: String): String = when (effort.lowercase(Locale.US)) {
    "low" -> "LOW"
    "medium" -> "MED"
    "high" -> "HIGH"
    "xhigh" -> "XHIGH"
    "max" -> "MAX"
    "auto" -> "AUTO"
    else -> effort.uppercase(Locale.US)
  }

  /**
   * Mirrors console's `prettyModelId` + canonical Claude native labels (`opus[1m]` -> `Opus`,
   * `antigravity--gemini-4-neon` -> `Gemini 4 Neon`, `codex--gpt-6.3-astra` -> `GPT 6.3 Astra`).
   */
  fun prettyModelId(raw: String): String {
    var id = raw.trim()
    if (id.isEmpty()) return ""
    if (id.startsWith("claude-gateway--")) {
      val scoped = id.removePrefix("claude-gateway--")
      if (scoped.contains("--") && !scoped.startsWith("claude--")) {
        id = scoped.removeSuffix("[1m]")
      }
    }
    if (id.startsWith("claude--")) {
      val alias = id.removePrefix("claude--")
      val family = alias.removeSuffix("-1m")
      if (alias.endsWith("-1m") || family in CLAUDE_NATIVE_FAMILIES) {
        id = "$family[1m]"
      }
    }
    val bare = if (id.contains("--")) id.substringAfterLast("--") else id
    val bareNo1m = bare.removeSuffix("[1m]")
    if (bareNo1m.lowercase(Locale.US) in CLAUDE_NATIVE_FAMILIES) {
      return bareNo1m.replaceFirstChar { it.titlecase(Locale.US) }
    }
    val normalized = bare.replace(Regex("\\[1m]$"), "-1M")
    return normalized
      .split(Regex("[-_]+"))
      .filter { it.isNotEmpty() }
      .joinToString(" ") { token ->
        if (UPPERCASE_TOKEN_REGEX.containsMatchIn(token)) token.uppercase(Locale.US)
        else token.replaceFirstChar { it.titlecase(Locale.US) }
      }
  }

  fun resolveModelDisplayName(modelId: String?, groups: List<ProfileModelGroup>): String {
    val target = modelId?.trim()?.takeIf { it.isNotEmpty() } ?: return ""
    val found = groups.asSequence()
      .flatMap { it.rows.asSequence() }
      .firstOrNull { it.modelId == target || it.id == target }
    return found?.label?.takeIf { it.isNotBlank() } ?: prettyModelId(target)
  }

  /** Lowest effort in [efforts] whose intelligence score meets [threshold]. */
  fun lowestQualifyingEffort(
    scores: Map<String, Int>,
    efforts: List<String>,
    threshold: Int,
  ): Pair<String, Int>? {
    for (effort in efforts) {
      val score = scores[effort] ?: continue
      if (score >= threshold) return effort to score
    }
    return null
  }

  /** Matches console `commodore-delete-body.tsx`: trimmed + Unicode NFC normalized exact equality. */
  fun matchesDeleteConfirmationAlias(input: String, expected: String): Boolean {
    val normInput = Normalizer.normalize(input.trim(), Normalizer.Form.NFC)
    val normExpected = Normalizer.normalize(expected.trim(), Normalizer.Form.NFC)
    return normExpected.isNotEmpty() && normInput == normExpected
  }

  /** Builds clickable breadcrumb segments from Unix (`/a/b/c`) or Windows (`C:\a\b`) paths. */
  fun buildFolderBreadcrumbs(path: String): List<ProfileFolderBreadcrumb> {
    val trimmed = path.trim()
    if (trimmed.isEmpty()) return emptyList()
    val isWindows = trimmed.length >= 2 && trimmed[0].isLetter() && trimmed[1] == ':'
    return if (isWindows) {
      val normalized = trimmed.replace('/', '\\')
      val drive = normalized.substring(0, 2) + "\\"
      val rest = normalized.removePrefix(drive).trimEnd('\\')
      val segments = mutableListOf(ProfileFolderBreadcrumb(label = drive.trimEnd('\\'), path = drive))
      if (rest.isNotEmpty()) {
        var acc = drive.trimEnd('\\')
        rest.split('\\').filter { it.isNotEmpty() }.forEach { part ->
          acc = "$acc\\$part"
          segments.add(ProfileFolderBreadcrumb(label = part, path = acc))
        }
      }
      segments
    } else {
      val normalized = trimmed.replace('\\', '/')
      if (!normalized.startsWith("/")) {
        listOf(ProfileFolderBreadcrumb(label = normalized, path = normalized))
      } else {
        val segments = mutableListOf(ProfileFolderBreadcrumb(label = "/", path = "/"))
        val parts = normalized.trim('/').split('/').filter { it.isNotEmpty() }
        var acc = ""
        parts.forEach { part ->
          acc = "$acc/$part"
          segments.add(ProfileFolderBreadcrumb(label = part, path = acc))
        }
        segments
      }
    }
  }
}

data class ProfileFolderBreadcrumb(
  val label: String,
  val path: String,
)

data class ProfileContextSlice(
  val label: String,
  val tokens: Long,
)

data class ProfileContextDetail(
  val total: Long,
  val max: Long,
  val reserved: Long? = null,
  val slices: List<ProfileContextSlice> = emptyList(),
)

enum class ProfileContextTone { NORMAL, WARNING, CRITICAL }

data class ProfileContextUsage(
  val window: Long,
  val inputTokens: Long,
  val compactAt: Long? = null,
  val detail: ProfileContextDetail? = null,
) {
  val usedTokens: Long
    get() = detail?.total?.takeIf { it > 0L } ?: inputTokens
  val maxTokens: Long
    get() = detail?.max?.takeIf { it > 0L } ?: window
  val isMeasured: Boolean
    get() = maxTokens > 0L && usedTokens > 0L
  val ratio: Float
    get() = if (maxTokens > 0L) (usedTokens.toFloat() / maxTokens.toFloat()).coerceIn(0f, 1f) else 0f
  val percent: Int
    get() = kotlin.math.round(ratio * 100f).toInt().coerceIn(0, 100)
  val compactPercent: Int?
    get() = compactAt?.takeIf { it > 0L && maxTokens > 0L }
      ?.let { kotlin.math.round((it.toDouble() / maxTokens.toDouble()) * 100.0).toInt().coerceIn(1, 100) }
  val tone: ProfileContextTone
    get() {
      val limit = if (compactAt != null && maxTokens > 0L) compactAt.toDouble() / maxTokens.toDouble() else 1.0
      val r = ratio.toDouble()
      return when {
        r >= limit * 0.97 -> ProfileContextTone.CRITICAL
        r >= limit * 0.75 -> ProfileContextTone.WARNING
        else -> ProfileContextTone.NORMAL
      }
    }
}

data class ProfileRoleThresholds(
  val lead: Int? = null,
  val overseer: Int? = null,
  val admiral: Int? = null,
)

data class ProfileRoutingRecommendedModel(
  val modelId: String,
  val name: String,
  val fromEffort: String,
  val score: Int,
)

data class ProfileRoutingPoolSummary(
  val totalModels: Int,
  val readyModels: Int,
  val recommendedModels: List<ProfileRoutingRecommendedModel>,
  val waitingCount: Int,
  val thresholds: ProfileRoleThresholds?,
  val unavailable: Boolean = false,
)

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
  val context: ProfileContextUsage? = null,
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
  val intelligence: Int? = null,
)

data class ProfileModelRow(
  val id: String,
  val label: String,
  val modelId: String,
  val defaultEffort: String?,
  val chips: List<ProfileModelChip>,
  val fastSupported: Boolean,
  val ultrafastSupported: Boolean,
) {
  val effortLadder: List<String> get() = chips.map { it.effort }
  val intelligenceScores: Map<String, Int>
    get() = buildMap {
      chips.forEach { chip ->
        if (chip.intelligence != null) put(chip.effort, chip.intelligence)
      }
    }
}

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
  val theaterLabels: List<String> = emptyList(),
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
      language = nonEmptyString(stateObj, "language"),
    )

    val defaultsObj = root.optJSONObject("defaults")
    val defaults = ProfileCoordinateDefaults(
      model = nonEmptyString(defaultsObj, "model") ?: "opus[1m]",
      effort = nonEmptyString(defaultsObj, "effort") ?: "high",
    )

    val runObj = root.optJSONObject("run")
    val totalsObj = runObj?.optJSONObject("totals") ?: stateObj.optJSONObject("run")
    val contextUsage = parseContextUsage(runObj?.optJSONObject("context"))
    val run = ProfileRunStatus(
      phase = nonEmptyString(runObj, "phase") ?: "off",
      step = nonEmptyString(runObj, "step"),
      reason = nonEmptyString(runObj, "reason"),
      nextWakeAt = if (runObj != null && runObj.has("nextWakeAt") && !runObj.isNull("nextWakeAt")) runObj.optLong("nextWakeAt") else null,
      sessionCount = totalsObj?.optInt("session", 0) ?: 0,
      costUsd = totalsObj?.optDouble("costUsd", 0.0) ?: 0.0,
      actions = totalsObj?.optInt("actions", 0) ?: 0,
      context = contextUsage,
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
            val intelligence = (chipObj.opt("intelligence") as? Number)?.toInt()
            chips.add(ProfileModelChip(id = chipId, label = chipLabel, effort = effort, intelligence = intelligence))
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
    val theatersArr = root.optJSONObject("commodore")?.optJSONArray("theaters")
    val theaterLabels = buildList {
      if (theatersArr != null) {
        for (i in 0 until theatersArr.length()) {
          val item = theatersArr.optJSONObject(i) ?: continue
          val label = nonEmptyString(item, "label") ?: continue
          add(label)
        }
      }
    }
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
      theaterLabels = theaterLabels,
    )
  }

  fun parseContextUsage(obj: JSONObject?): ProfileContextUsage? {
    if (obj == null) return null
    val window = (obj.opt("window") as? Number)?.toLong() ?: 0L
    if (window <= 0L) return null
    val inputTokens = ((obj.opt("inputTokens") as? Number)?.toLong() ?: 0L).coerceAtLeast(0L)
    val compactAt = (obj.opt("compactAt") as? Number)?.toLong()?.takeIf { it > 0L }
    val detailObj = obj.optJSONObject("detail")
    val detail = if (detailObj != null) {
      val total = ((detailObj.opt("total") as? Number)?.toLong() ?: inputTokens).coerceAtLeast(0L)
      val max = ((detailObj.opt("max") as? Number)?.toLong() ?: window).coerceAtLeast(0L)
      val reserved = (detailObj.opt("reserved") as? Number)?.toLong()?.takeIf { it > 0L }
      val slicesArr = detailObj.optJSONArray("slices")
      val slices = buildList {
        if (slicesArr != null) {
          for (i in 0 until slicesArr.length()) {
            val s = slicesArr.optJSONObject(i) ?: continue
            val label = nonEmptyString(s, "label") ?: nonEmptyString(s, "kind") ?: continue
            val tokens = (s.opt("tokens") as? Number)?.toLong()?.takeIf { it > 0L } ?: continue
            add(ProfileContextSlice(label = label, tokens = tokens))
          }
        }
      }
      ProfileContextDetail(total = total, max = max, reserved = reserved, slices = slices)
    } else null
    return ProfileContextUsage(
      window = window,
      inputTokens = inputTokens,
      compactAt = compactAt,
      detail = detail,
    )
  }

  fun parseRoutingPoolSummary(bytes: ByteArray, launchRoster: List<ProfileModelGroup> = emptyList()): ProfileRoutingPoolSummary {
    val root = JSONObject(bytes.toString(Charsets.UTF_8))
    val catalogObj = root.optJSONObject("modelCatalog")
    val thresholdsObj = catalogObj?.optJSONObject("roleThresholds")
    val thresholds = if (thresholdsObj != null) {
      ProfileRoleThresholds(
        lead = (thresholdsObj.opt("lead") as? Number)?.toInt(),
        overseer = (thresholdsObj.opt("overseer") as? Number)?.toInt(),
        admiral = (thresholdsObj.opt("admiral") as? Number)?.toInt(),
      )
    } else null

    val catalogModels = mutableMapOf<String, Triple<String, String, Pair<List<String>, Map<String, Int>>>>()
    val providersArr = catalogObj?.optJSONArray("providers")
    if (providersArr != null) {
      for (i in 0 until providersArr.length()) {
        val provObj = providersArr.optJSONObject(i) ?: continue
        val provId = nonEmptyString(provObj, "id") ?: continue
        val modelsArr = provObj.optJSONArray("models") ?: continue
        for (j in 0 until modelsArr.length()) {
          val m = modelsArr.optJSONObject(j) ?: continue
          val mId = nonEmptyString(m, "id") ?: continue
          val mName = nonEmptyString(m, "name") ?: ProfileConstants.prettyModelId(mId)
          val levels = readStringList(m.optJSONObject("effort")?.optJSONArray("levels"))
          val scores = mutableMapOf<String, Int>()
          val intelScores = m.optJSONObject("intelligence")?.optJSONObject("scores")
          if (intelScores != null) {
            val keys = intelScores.keys()
            while (keys.hasNext()) {
              val k = keys.next()
              val v = (intelScores.opt(k) as? Number)?.toInt()
              if (v != null) scores[k] = v
            }
          }
          catalogModels[mId] = Triple(provId, mName, levels to scores)
        }
      }
    }

    val login = mutableMapOf<String, String?>()
    val loginObj = root.optJSONObject("modelLogin")
    if (loginObj != null) {
      val keys = loginObj.keys()
      while (keys.hasNext()) {
        val k = keys.next()
        login[k] = nonEmptyString(loginObj, k)
      }
    }

    val poolModelsArr = root.optJSONObject("modelPool")?.optJSONArray("models")
    var total = 0
    var ready = 0
    var waiting = 0
    val recommended = mutableListOf<ProfileRoutingRecommendedModel>()
    val leadThreshold = thresholds?.lead

    if (poolModelsArr != null) {
      for (i in 0 until poolModelsArr.length()) {
        val entry = poolModelsArr.optJSONObject(i) ?: continue
        val modelId = nonEmptyString(entry, "id") ?: continue
        total += 1
        val cat = catalogModels[modelId]
        val providerId = cat?.first ?: modelId.substringBefore("--", missingDelimiterValue = "")
        val loginStatus = login[providerId]
        val isVisible = (providerId == "claude" && loginStatus == "not_connected") ||
          (loginStatus != "signed_out" && loginStatus != "not_connected")
        if (!isVisible) {
          waiting += 1
          continue
        }
        ready += 1
        if (leadThreshold != null) {
          val ladder = cat?.third?.first.orEmpty()
          val entryEfforts = readStringList(entry.optJSONArray("efforts"))
          val exposed = if (entryEfforts.isNotEmpty()) entryEfforts else ladder
          val scores = cat?.third?.second.orEmpty()
          val pick = ProfileConstants.lowestQualifyingEffort(scores, exposed, leadThreshold)
          if (pick != null) {
            val displayName = cat?.second
              ?: ProfileConstants.resolveModelDisplayName(modelId, launchRoster)
            recommended.add(
              ProfileRoutingRecommendedModel(
                modelId = modelId,
                name = displayName,
                fromEffort = pick.first,
                score = pick.second,
              ),
            )
          }
        }
      }
    }

    return ProfileRoutingPoolSummary(
      totalModels = total,
      readyModels = ready,
      recommendedModels = recommended,
      waitingCount = waiting,
      thresholds = thresholds,
      unavailable = false,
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

package com.dotobokuri.fleet.nativeapp.settings

import java.nio.charset.StandardCharsets
import java.util.Collections
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

enum class RoutingPoolSpeed(val wireValue: String?) {
  STANDARD(null),
  FAST("fast"),
  ULTRAFAST("ultrafast"),
  ;

  companion object {
    fun fromWire(speed: String?, legacyFast: Boolean): RoutingPoolSpeed = when (speed) {
      "fast" -> FAST
      "ultrafast" -> ULTRAFAST
      "standard" -> STANDARD
      else -> if (legacyFast) FAST else STANDARD
    }
  }
}

enum class RoutingPoolMoveDirection(val delta: Int) {
  UP(-1),
  DOWN(1),
}

data class RoutingPoolEntry(
  val id: String,
  val efforts: List<String>? = null,
  val speed: RoutingPoolSpeed = RoutingPoolSpeed.STANDARD,
)

data class RoutingPoolSelection(
  val models: List<RoutingPoolEntry> = emptyList(),
  val providerPriority: List<String> = emptyList(),
)

/** Everything needed to put a removed model back where it was. */
data class RoutingPoolRemoval(
  val modelName: String,
  internal val entry: RoutingPoolEntry,
  internal val index: Int,
  /** Set only when removing the provider's last model also dropped it from the priority list. */
  internal val droppedPriority: IndexedValue<String>?,
)

/** When agents compact: Console keeps one policy for every model. */
sealed interface CompactCeiling {
  /** The value of the `compactCeiling` settings key. Null restores the default. */
  val wireValue: Any?

  data object Auto : CompactCeiling { override val wireValue: Any? = null }
  data object Early : CompactCeiling { override val wireValue: Any = "early" }
  data object Late : CompactCeiling { override val wireValue: Any = "late" }
  data class Percent(val value: Int) : CompactCeiling { override val wireValue: Any get() = value }

  /** Share of the context window, or null for the fixed reserve [Auto] keeps. */
  val percent: Int?
    get() = when (this) {
      Auto -> null
      Early -> 88
      Late -> 97
      is Percent -> value
    }

  fun triggerTokens(contextWindow: Int): Int =
    percent?.let { (contextWindow.toLong() * it / 100L).toInt() } ?: (contextWindow - AUTO_RESERVE)

  companion object {
    const val MIN_PERCENT = 70
    const val MAX_PERCENT = 99
    const val DEFAULT_WINDOW = 500_000
    private const val AUTO_RESERVE = 16_000
    private const val CROWD_RESERVE = 8_000

    fun fromWire(raw: Any?): CompactCeiling = when (raw) {
      "early" -> Early
      "late" -> Late
      is Number -> raw.toInt().takeIf { it in MIN_PERCENT..MAX_PERCENT }?.let(::Percent) ?: Auto
      else -> Auto
    }

    /** The trigger leaves so little room that a provider can refuse the request before compaction. */
    fun isCrowded(contextWindow: Int, triggerTokens: Int): Boolean =
      triggerTokens >= contextWindow - CROWD_RESERVE || shownPercent(contextWindow, triggerTokens) >= MAX_PERCENT

    fun shownPercent(contextWindow: Int, triggerTokens: Int): Int =
      (triggerTokens * 100.0 / contextWindow).roundToInt()
  }
}

data class RoutingCatalogModel(
  val id: String,
  val name: String,
  val contextWindow: Int? = null,
  val fastSupported: Boolean = false,
  val ultrafastSupported: Boolean = false,
  val description: String? = null,
  val effortLevels: List<String> = emptyList(),
)

data class RoutingCatalogProvider(
  val id: String,
  val models: List<RoutingCatalogModel>,
)

data class SettingsAgentSettings(
  val modelPool: RoutingPoolSelection,
  val catalogProviders: List<RoutingCatalogProvider>,
  val modelLogin: Map<String, String?>,
  val compactCeiling: CompactCeiling = CompactCeiling.Auto,
) {
  fun findCatalogModel(modelId: String): Pair<RoutingCatalogProvider, RoutingCatalogModel>? {
    for (provider in catalogProviders) {
      val model = provider.models.firstOrNull { it.id == modelId }
      if (model != null) return provider to model
    }
    return null
  }

  fun providerIdForModel(modelId: String): String? {
    findCatalogModel(modelId)?.first?.id?.let { return it }
    val sep = modelId.indexOf("--")
    return if (sep > 0) modelId.substring(0, sep) else null
  }

  fun isProviderVisible(providerId: String): Boolean =
    SettingsRoutingPoolCodec.isProviderCatalogVisible(modelLogin[providerId], providerId)
}

internal object SettingsRoutingPoolCodec {
  val providerOrder: List<String> = listOf("claude", "codex", "antigravity", "anthropic")
  val baseEfforts: Set<String> = setOf("low", "medium")
  val optInEfforts: List<String> = listOf("high", "xhigh", "max", "persistent")

  fun providerRank(providerId: String?): Int {
    if (providerId.isNullOrEmpty()) return providerOrder.size
    val idx = providerOrder.indexOf(providerId)
    return if (idx >= 0) idx else providerOrder.size
  }

  /** An older Console reports a signed-in Claude as `not_connected` when its usage switch was left off. */
  fun isProviderCatalogVisible(status: String?, providerId: String?): Boolean {
    if (providerId == "claude" && status == "not_connected") return true
    return status != "signed_out" && status != "not_connected"
  }

  fun canonicalEffortSelection(
    ladder: List<String>,
    selected: List<String>?,
  ): List<String>? {
    if (ladder.isEmpty()) return null
    val chosen = selected ?: ladder
    val opted = optInEfforts.filter { it in chosen }.toSet()
    val next = ladder.filter { it in baseEfforts || it in opted }
    if (next.isEmpty() || next.size == ladder.size) return null
    return next
  }

  fun defaultEffortSelection(ladder: List<String>): List<String>? =
    canonicalEffortSelection(ladder, listOf("high"))

  fun decodeAgentSettings(status: Int, body: ByteArray): SettingsAgentSettings {
    val text = body.toString(StandardCharsets.UTF_8)
    if (status !in 200..299) {
      val errMsg = runCatching { JSONObject(text).optStringOrNull("error") }.getOrNull()
      throw IllegalStateException(errMsg ?: "HTTP $status")
    }
    val root = JSONObject(text)

    val poolObj = root.optJSONObject("modelPool")
    val models = mutableListOf<RoutingPoolEntry>()
    val rawModels = poolObj?.optJSONArray("models")
    if (rawModels != null) {
      for (i in 0 until rawModels.length()) {
        val item = rawModels.optJSONObject(i) ?: continue
        val id = item.optStringOrNull("id") ?: continue
        val efforts = item.optJSONArray("efforts")?.let { arr ->
          val list = mutableListOf<String>()
          for (j in 0 until arr.length()) {
            val value = arr.optString(j, "").trim()
            if (value.isNotEmpty() && value !in list) list.add(value)
          }
          list.takeIf { it.isNotEmpty() }
        }
        val speed = RoutingPoolSpeed.fromWire(
          speed = item.optStringOrNull("speed"),
          legacyFast = item.optBoolean("fast", false),
        )
        models.add(RoutingPoolEntry(id = id, efforts = efforts, speed = speed))
      }
    }

    val priority = mutableListOf<String>()
    val rawPriority = poolObj?.optJSONArray("providerPriority")
    if (rawPriority != null) {
      for (i in 0 until rawPriority.length()) {
        val provider = rawPriority.optString(i, "").trim()
        if (provider.isNotEmpty() && provider !in priority) priority.add(provider)
      }
    }

    val catalogObj = root.optJSONObject("modelCatalog")
      ?: throw IllegalArgumentException("Missing modelCatalog")
    val rawProviders = catalogObj.optJSONArray("providers")
      ?: throw IllegalArgumentException("Missing modelCatalog.providers")
    val providers = mutableListOf<RoutingCatalogProvider>()
    for (i in 0 until rawProviders.length()) {
      val provObj = rawProviders.optJSONObject(i) ?: continue
      val provId = provObj.optStringOrNull("id") ?: continue
      val rawProvModels = provObj.optJSONArray("models") ?: JSONArray()
      val provModels = mutableListOf<RoutingCatalogModel>()
      for (j in 0 until rawProvModels.length()) {
        val m = rawProvModels.optJSONObject(j) ?: continue
        val modelId = m.optStringOrNull("id") ?: continue
        val name = m.optStringOrNull("name") ?: modelId
        val contextWindow = if (m.has("contextWindow") && !m.isNull("contextWindow")) {
          m.optInt("contextWindow").takeIf { it > 0 }
        } else {
          null
        }
        val effortLevels = mutableListOf<String>()
        val rawLevels = m.optJSONObject("effort")?.optJSONArray("levels")
        if (rawLevels != null) {
          for (k in 0 until rawLevels.length()) {
            val level = rawLevels.optString(k, "").trim()
            if (level.isNotEmpty() && level !in effortLevels) effortLevels.add(level)
          }
        }
        provModels.add(
          RoutingCatalogModel(
            id = modelId,
            name = name,
            contextWindow = contextWindow,
            fastSupported = m.optBoolean("fast", false),
            ultrafastSupported = m.optBoolean("ultrafast", false),
            description = m.optStringOrNull("description"),
            effortLevels = effortLevels,
          ),
        )
      }
      providers.add(RoutingCatalogProvider(id = provId, models = provModels))
    }

    val sortedProviders = providers.sortedBy { providerRank(it.id) }

    val login = linkedMapOf<String, String?>()
    val rawLogin = root.optJSONObject("modelLogin")
    if (rawLogin != null) {
      val keys = rawLogin.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        login[key] = rawLogin.optStringOrNull(key)
      }
    }

    return SettingsAgentSettings(
      modelPool = RoutingPoolSelection(models = models, providerPriority = priority),
      catalogProviders = sortedProviders,
      modelLogin = login,
      compactCeiling = CompactCeiling.fromWire(root.opt("compactCeiling")),
    )
  }

  /**
   * Encodes the strict single-key PUT body `{"modelPool":{"models":[...],"providerPriority":[...]}}`.
   * Emptying the pool always sends `models: []` (never `modelPool: null`).
   * Legacy `fast` key is never emitted; `standard` omits `speed`; full/empty effort ladders omit `efforts`.
   */
  fun encodeModelPoolPatch(
    selection: RoutingPoolSelection,
    catalogModelById: Map<String, RoutingCatalogModel> = emptyMap(),
  ): ByteArray {
    val modelsArray = JSONArray()
    for (entry in selection.models) {
      val catalogModel = catalogModelById[entry.id]
      val item = JSONObject().put("id", entry.id)

      val normalizedEfforts = if (catalogModel != null && catalogModel.effortLevels.isNotEmpty()) {
        if (entry.efforts == null) null else canonicalEffortSelection(catalogModel.effortLevels, entry.efforts)
      } else {
        entry.efforts?.takeIf { it.isNotEmpty() }
      }
      if (!normalizedEfforts.isNullOrEmpty()) {
        val effortsArray = JSONArray()
        for (level in normalizedEfforts) effortsArray.put(level)
        item.put("efforts", effortsArray)
      }

      val wireSpeed = when (entry.speed) {
        RoutingPoolSpeed.STANDARD -> null
        RoutingPoolSpeed.FAST -> if (catalogModel == null || catalogModel.fastSupported) "fast" else null
        RoutingPoolSpeed.ULTRAFAST -> if (catalogModel == null || catalogModel.ultrafastSupported) "ultrafast" else null
      }
      if (wireSpeed != null) {
        item.put("speed", wireSpeed)
      }

      modelsArray.put(item)
    }

    val priorityArray = JSONArray()
    val seenPriority = linkedSetOf<String>()
    for (provider in selection.providerPriority) {
      if (provider.isNotEmpty() && seenPriority.add(provider)) {
        priorityArray.put(provider)
      }
    }

    val poolObj = JSONObject()
      .put("models", modelsArray)
      .put("providerPriority", priorityArray)

    return JSONObject()
      .put("modelPool", poolObj)
      .toString()
      .toByteArray(StandardCharsets.UTF_8)
  }

  private fun JSONObject.optStringOrNull(key: String): String? {
    if (!has(key) || isNull(key)) return null
    val value = optString(key, "")
    return value.takeIf { it.isNotEmpty() }
  }
}

internal object RoutingPoolMutator {
  fun addModel(
    selection: RoutingPoolSelection,
    model: RoutingCatalogModel,
  ): RoutingPoolSelection {
    if (selection.models.any { it.id == model.id }) return selection
    val entry = RoutingPoolEntry(
      id = model.id,
      efforts = SettingsRoutingPoolCodec.defaultEffortSelection(model.effortLevels),
      speed = RoutingPoolSpeed.STANDARD,
    )
    return selection.copy(models = selection.models + entry)
  }

  fun removeModel(
    selection: RoutingPoolSelection,
    modelId: String,
    providerForModel: (String) -> String?,
  ): RoutingPoolSelection {
    if (selection.models.none { it.id == modelId }) return selection
    val remaining = selection.models.filterNot { it.id == modelId }
    val providerId = providerForModel(modelId)
    val stillHasProvider = providerId != null && remaining.any { providerForModel(it.id) == providerId }
    val nextPriority = if (!stillHasProvider && providerId != null) {
      selection.providerPriority.filterNot { it == providerId }
    } else {
      selection.providerPriority
    }
    return selection.copy(models = remaining, providerPriority = nextPriority)
  }

  fun captureRemoval(
    selection: RoutingPoolSelection,
    modelId: String,
    modelName: String,
    providerForModel: (String) -> String?,
  ): RoutingPoolRemoval? {
    val index = selection.models.indexOfFirst { it.id == modelId }
    if (index < 0) return null
    val remaining = removeModel(selection, modelId, providerForModel).providerPriority
    return RoutingPoolRemoval(
      modelName = modelName,
      entry = selection.models[index],
      index = index,
      droppedPriority = selection.providerPriority.withIndex().firstOrNull { it.value !in remaining },
    )
  }

  /** Puts a removed model back into the pool as it is now, keeping edits made since the removal. */
  fun restoreModel(selection: RoutingPoolSelection, removal: RoutingPoolRemoval): RoutingPoolSelection {
    val models = selection.models.filterNot { it.id == removal.entry.id }.toMutableList()
    models.add(removal.index.coerceAtMost(models.size), removal.entry)
    val priority = selection.providerPriority.toMutableList()
    removal.droppedPriority?.takeIf { it.value !in priority }?.let {
      priority.add(it.index.coerceAtMost(priority.size), it.value)
    }
    return selection.copy(models = models, providerPriority = priority)
  }

  fun toggleEffort(
    selection: RoutingPoolSelection,
    modelId: String,
    level: String,
    ladder: List<String>,
  ): RoutingPoolSelection {
    if (ladder.isEmpty() || level !in ladder || level !in SettingsRoutingPoolCodec.optInEfforts) {
      return selection
    }
    var changed = false
    val nextModels = selection.models.map { entry ->
      if (entry.id != modelId) return@map entry
      val exposed = entry.efforts ?: ladder
      val turnOn = level !in exposed
      val opted = SettingsRoutingPoolCodec.optInEfforts.filter { candidate ->
        if (candidate == level) turnOn else candidate in exposed
      }
      val baseAndOther = ladder.filter { it !in SettingsRoutingPoolCodec.optInEfforts }
      val nextEfforts = SettingsRoutingPoolCodec.canonicalEffortSelection(ladder, baseAndOther + opted)
      changed = true
      entry.copy(efforts = nextEfforts)
    }
    return if (changed) selection.copy(models = nextModels) else selection
  }

  fun selectSpeed(
    selection: RoutingPoolSelection,
    modelId: String,
    speed: RoutingPoolSpeed,
    fastSupported: Boolean,
    ultrafastSupported: Boolean,
  ): RoutingPoolSelection {
    val effectiveSpeed = when (speed) {
      RoutingPoolSpeed.STANDARD -> RoutingPoolSpeed.STANDARD
      RoutingPoolSpeed.FAST -> if (fastSupported) RoutingPoolSpeed.FAST else return selection
      RoutingPoolSpeed.ULTRAFAST -> if (ultrafastSupported) RoutingPoolSpeed.ULTRAFAST else return selection
    }
    var changed = false
    val nextModels = selection.models.map { entry ->
      if (entry.id != modelId) return@map entry
      if (entry.speed == effectiveSpeed) return@map entry
      changed = true
      entry.copy(speed = effectiveSpeed)
    }
    return if (changed) selection.copy(models = nextModels) else selection
  }

  fun toggleProviderPriority(
    selection: RoutingPoolSelection,
    providerId: String,
  ): RoutingPoolSelection {
    if (providerId.isBlank()) return selection
    val nextPriority = if (providerId in selection.providerPriority) {
      selection.providerPriority.filterNot { it == providerId }
    } else {
      selection.providerPriority + providerId
    }
    return selection.copy(providerPriority = nextPriority)
  }

  fun moveModelWithinProvider(
    selection: RoutingPoolSelection,
    modelId: String,
    direction: RoutingPoolMoveDirection,
    providerForModel: (String) -> String?,
  ): RoutingPoolSelection {
    val providerId = providerForModel(modelId) ?: return selection
    val providerIndices = mutableListOf<Int>()
    for (i in selection.models.indices) {
      if (providerForModel(selection.models[i].id) == providerId) {
        providerIndices.add(i)
      }
    }
    val pos = providerIndices.indexOfFirst { selection.models[it].id == modelId }
    if (pos < 0) return selection
    val targetPos = pos + direction.delta
    if (targetPos !in providerIndices.indices) return selection
    val mutable = selection.models.toMutableList()
    Collections.swap(mutable, providerIndices[pos], providerIndices[targetPos])
    return selection.copy(models = mutable)
  }
}

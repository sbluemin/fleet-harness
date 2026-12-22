package com.dotobokuri.fleet.nativeapp.mongle

import android.content.Context
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import org.json.JSONObject
import kotlin.math.ceil
import kotlin.math.max

data class MonglePreset(
  val id: Int,
  val tone: String,
  val tempo: Float,
  val phase: Float,
  val shape: Int,
  val morph: Int,
  val color: FloatArray,
) {
  val isQuaker: Boolean get() = morph > 0
}

data class MongleSpec(
  val presets: List<MonglePreset>,
  val plainCount: Int,
  val vivid: Map<String, FloatArray>,
  val pastel: Map<String, FloatArray>,
  val states: Map<String, Int>,
  val activities: Map<String, Int>,
  val roles: Map<String, Int>,
  val cycleMs: Map<String, Long>,
  val holdMs: Long,
  val transitionMs: Long,
  val yaw: Float,
  val pitch: Float,
  val fuzz: Float,
  val maxSize: Int,
) {
  private val presetsById: Map<Int, MonglePreset> = presets.associateBy { it.id }

  fun preset(baseId: Int): MonglePreset = presetsById[baseId] ?: presets.first()

  /**
   * Resolves a commodore's avatar look against the generated spec:
   * - Validates `base` against `spec.presets` (promoted presets allowed on commodore keys).
   * - Locks promoted/quaker tone to `null` (signature color).
   * - Validates non-promoted tone against `spec.vivid`; unknown tones fall back to `null` (preset default).
   * - Falls back to UTF-16 FNV-1a `fallbackMongleBase(key, plainCount)` when missing or invalid.
   */
  fun resolveCommodoreLook(commodoreId: String, rawBook: Map<String, AvatarLook>): AvatarLook {
    val key = commodoreAvatarKey(commodoreId)
    val raw = rawBook[key]
    val validPreset = raw?.let { presetsById[it.base] }
    if (validPreset == null) {
      return AvatarLook(base = fallbackMongleBase(key, plainCount), tone = null)
    }
    val lockedTone = if (validPreset.isQuaker) {
      null
    } else {
      raw.tone?.takeIf { it in vivid }
    }
    return AvatarLook(base = validPreset.id, tone = lockedTone)
  }

  /**
   * Resolves an objective commander's avatar look (matching web `avatars.ts` & iOS `ObjectiveAvatarResolver`):
   * - Key is `objective:<objectiveId>`.
   * - Validates non-promoted tone against `spec.pastel`; promoted/quaker tones lock to `null`.
   * - Falls back to UTF-16 FNV-1a `fallbackMongleBase(key, plainCount)` when missing or invalid.
   */
  fun resolveObjectiveLook(objectiveId: String, rawBook: Map<String, AvatarLook>): AvatarLook {
    val key = objectiveAvatarKey(objectiveId)
    val raw = rawBook[key]
    val validPreset = raw?.let { presetsById[it.base] }
    if (validPreset == null) {
      return AvatarLook(base = fallbackMongleBase(key, plainCount), tone = null)
    }
    val lockedTone = if (validPreset.isQuaker) {
      null
    } else {
      raw.tone?.takeIf { it in pastel }
    }
    return AvatarLook(base = validPreset.id, tone = lockedTone)
  }

  fun resolveColor(preset: MonglePreset, tone: String?, role: String): FloatArray {
    if (preset.isQuaker) {
      return preset.color
    }
    val effectiveTone = tone?.takeIf { it in vivid } ?: preset.tone
    return if (role == ROLE_COMMODORE) {
      vivid[effectiveTone] ?: preset.color
    } else {
      pastel[effectiveTone] ?: preset.color
    }
  }

  fun stateCode(state: String): Int = states[state] ?: 0

  fun activityCode(activity: String?): Int = if (activity == null) 0 else (activities[activity] ?: 0)

  fun roleCode(role: String): Int = roles[role] ?: 0

  fun cycleDurationMs(activity: String?, tempo: Float): Double {
    val base = (activity?.let { cycleMs[it] } ?: cycleMs["default"] ?: 1400L).toDouble()
    return base * tempo.toDouble()
  }

  companion object {
    const val ROLE_COMMODORE = "commodore"
    const val ROLE_COMMANDER = "commander"
    const val ROLE_MEMBER = "member"
    const val STATE_IDLE = "idle"
    const val STATE_RUNNING = "running"
    const val STATE_ERROR = "error"
    const val STATE_AWAITING = "awaiting"
    const val STATE_DONE = "done"
    const val STATE_FRESH = "fresh"

    fun commodoreAvatarKey(commodoreId: String): String = "theater:commodore:$commodoreId"
    fun objectiveAvatarKey(objectiveId: String): String = "objective:$objectiveId"

    /**
     * UTF-16 FNV-1a fallback matching `avatars.ts`'s `fallbackMongleBase(key)`.
     * Always returns an id in `1..plainCount` (never promoted quaker bases).
     */
    fun fallbackMongleBase(key: String, plainCount: Int): Int {
      require(plainCount > 0) { "plainCount must be positive" }
      var hash: UInt = 0x811c9dc5u
      for (i in 0 until key.length) {
        hash = hash xor key[i].code.toUInt()
        hash *= 0x01000193u
      }
      return (hash % plainCount.toUInt()).toInt() + 1
    }

    fun mapRunPhaseToState(phase: String?): String = when (phase) {
      "turn" -> STATE_RUNNING
      "error", "retrying" -> STATE_ERROR
      else -> STATE_IDLE
    }

    fun parse(jsonText: String): MongleSpec {
      val root = JSONObject(jsonText)
      val presetsJson = root.getJSONArray("presets")
      val presets = ArrayList<MonglePreset>(presetsJson.length())
      for (i in 0 until presetsJson.length()) {
        val obj = presetsJson.getJSONObject(i)
        presets.add(
          MonglePreset(
            id = obj.getInt("id"),
            tone = obj.getString("tone"),
            tempo = obj.getDouble("tempo").toFloat(),
            phase = obj.getDouble("phase").toFloat(),
            shape = obj.getInt("shape"),
            morph = obj.getInt("morph"),
            color = parseRgb(obj.getJSONArray("color")),
          ),
        )
      }
      return MongleSpec(
        presets = presets,
        plainCount = root.getInt("plainCount"),
        vivid = parseRgbMap(root.getJSONObject("vivid")),
        pastel = parseRgbMap(root.getJSONObject("pastel")),
        states = parseIntMap(root.getJSONObject("states")),
        activities = parseIntMap(root.getJSONObject("activities")),
        roles = parseIntMap(root.getJSONObject("roles")),
        cycleMs = parseLongMap(root.getJSONObject("cycleMs")),
        holdMs = root.getLong("holdMs"),
        transitionMs = root.getLong("transitionMs"),
        yaw = root.getDouble("yaw").toFloat(),
        pitch = root.getDouble("pitch").toFloat(),
        fuzz = root.getDouble("fuzz").toFloat(),
        maxSize = root.getInt("maxSize"),
      )
    }

    private fun parseRgb(arr: org.json.JSONArray): FloatArray = floatArrayOf(
      arr.getDouble(0).toFloat(),
      arr.getDouble(1).toFloat(),
      arr.getDouble(2).toFloat(),
    )

    private fun parseRgbMap(obj: JSONObject): Map<String, FloatArray> {
      val map = LinkedHashMap<String, FloatArray>()
      val keys = obj.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        map[key] = parseRgb(obj.getJSONArray(key))
      }
      return map
    }

    private fun parseIntMap(obj: JSONObject): Map<String, Int> {
      val map = LinkedHashMap<String, Int>()
      val keys = obj.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        map[key] = obj.getInt(key)
      }
      return map
    }

    private fun parseLongMap(obj: JSONObject): Map<String, Long> {
      val map = LinkedHashMap<String, Long>()
      val keys = obj.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        map[key] = obj.getLong(key)
      }
      return map
    }
  }
}

data class MongleAssets(
  val spec: MongleSpec,
  val vertexSource: String,
  val fragmentBody: String,
) {
  fun buildFragmentSource(isQuaker: Boolean): String =
    "#version 300 es\n#define IS_QUAKER ${if (isQuaker) 1 else 0}\n$fragmentBody"

  companion object {
    @Volatile
    private var cached: MongleAssets? = null

    fun load(context: Context): MongleAssets {
      cached?.let { return it }
      synchronized(this) {
        cached?.let { return it }
        val assetManager = context.applicationContext.assets
        val specText = assetManager.open("mongle/spec.json").bufferedReader(Charsets.UTF_8).use { it.readText() }
        val vertexSrc = assetManager.open("mongle/vertex.glsl").bufferedReader(Charsets.UTF_8).use { it.readText() }
        val fragmentBody = assetManager.open("mongle/fragment.glsl").bufferedReader(Charsets.UTF_8).use { it.readText() }
        val loaded = MongleAssets(
          spec = MongleSpec.parse(specText),
          vertexSource = vertexSrc,
          fragmentBody = fragmentBody,
        )
        cached = loaded
        return loaded
      }
    }
  }
}

data class MongleAvatarInput(
  val baseId: Int,
  val tone: String?,
  val role: String = MongleSpec.ROLE_COMMODORE,
  val state: String = MongleSpec.STATE_IDLE,
  val activity: String? = null,
  val lightBg: Boolean = false,
)

/**
 * Per-avatar pose & activity state machine matching web's `useSettledActivity` (minimum hold +
 * cycle boundary switch) and `mongle-3d-renderer.ts` 380ms pose transition (`uTransBlend`).
 */
class MonglePoseState(
  private val spec: MongleSpec,
  initialState: String,
  initialActivity: String?,
  initialTempo: Float,
  initialIsQuaker: Boolean,
  nowMs: Long,
) {
  var currentState: String = initialState
    private set
  var settledActivity: String? = sanitizeActivity(initialState, initialActivity, initialIsQuaker)
    private set
  var prevState: String = currentState
    private set
  var prevActivity: String? = settledActivity
    private set
  var transProgress: Float = 1f
    private set

  private var targetActivity: String? = settledActivity
  private var shownAtMs: Long = nowMs
  private var pendingActivitySwitchAtMs: Long? = null
  private var transStartedAtMs: Long = nowMs
  private var tempo: Float = initialTempo
  private var isQuaker: Boolean = initialIsQuaker

  fun updateTarget(
    state: String,
    rawActivity: String?,
    tempo: Float,
    isQuaker: Boolean,
    frozen: Boolean,
    nowMs: Long,
  ): Boolean {
    this.tempo = tempo
    this.isQuaker = isQuaker
    val running = state == MongleSpec.STATE_RUNNING
    val sanitizedTarget = sanitizeActivity(state, rawActivity, isQuaker)
    targetActivity = sanitizedTarget

    val oldState = currentState
    val oldActivity = settledActivity

    currentState = state
    if (!running) {
      pendingActivitySwitchAtMs = null
      if (settledActivity != null) {
        settledActivity = null
        shownAtMs = nowMs
      }
    } else if (settledActivity == sanitizedTarget) {
      pendingActivitySwitchAtMs = null
    } else if (settledActivity == null && sanitizedTarget != null) {
      pendingActivitySwitchAtMs = null
      settledActivity = sanitizedTarget
      shownAtMs = nowMs
    } else if (pendingActivitySwitchAtMs == null) {
      val cycle = spec.cycleDurationMs(settledActivity, tempo)
      val elapsed = max(spec.holdMs.toDouble(), (nowMs - shownAtMs).toDouble())
      val nextAt = shownAtMs + (ceil(elapsed / cycle) * cycle).toLong()
      if (nextAt <= nowMs) {
        settledActivity = sanitizedTarget
        shownAtMs = nowMs
      } else {
        pendingActivitySwitchAtMs = nextAt
      }
    }

    val poseChanged = oldState != currentState || oldActivity != settledActivity
    if (poseChanged) {
      beginTransition(oldState, oldActivity, frozen, nowMs)
    }
    return poseChanged
  }

  /**
   * Advances any pending activity switch and 380ms pose transition.
   * Returns true if pose state changed or transition is still active.
   */
  fun advance(frozen: Boolean, nowMs: Long): Boolean {
    var changed = false
    val switchAt = pendingActivitySwitchAtMs
    if (switchAt != null && nowMs >= switchAt) {
      pendingActivitySwitchAtMs = null
      val oldState = currentState
      val oldActivity = settledActivity
      val nextActivity = if (currentState == MongleSpec.STATE_RUNNING) targetActivity else null
      if (settledActivity != nextActivity) {
        settledActivity = nextActivity
        shownAtMs = nowMs
        beginTransition(oldState, oldActivity, frozen, nowMs)
        changed = true
      }
    }

    if (frozen) {
      if (transProgress < 1f || prevState != currentState || prevActivity != settledActivity) {
        prevState = currentState
        prevActivity = settledActivity
        transProgress = 1f
        changed = true
      }
      return changed
    }

    if (transProgress < 1f) {
      val duration = spec.transitionMs.coerceAtLeast(1L).toFloat()
      val next = ((nowMs - transStartedAtMs).toFloat() / duration).coerceIn(0f, 1f)
      transProgress = next
      if (next >= 1f) {
        prevState = currentState
        prevActivity = settledActivity
      }
      return true
    }

    return changed
  }

  fun nextPendingSwitchAtMs(): Long? = pendingActivitySwitchAtMs

  fun isTransitioning(): Boolean = transProgress < 1f

  private fun beginTransition(oldState: String, oldActivity: String?, frozen: Boolean, nowMs: Long) {
    if (frozen) {
      prevState = currentState
      prevActivity = settledActivity
      transProgress = 1f
    } else {
      prevState = oldState
      prevActivity = oldActivity
      transProgress = 0f
      transStartedAtMs = nowMs
    }
  }

  private fun sanitizeActivity(state: String, rawActivity: String?, isQuaker: Boolean): String? {
    if (state != MongleSpec.STATE_RUNNING) return null
    val candidate = rawActivity?.takeIf { it in spec.activities } ?: return null
    return candidate
  }
}

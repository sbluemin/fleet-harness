package com.dotobokuri.fleet.nativeapp.admiral

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.random.Random
import org.json.JSONObject

internal val ADMIRAL_TONES = listOf("crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose")
internal val ADMIRAL_HATS = listOf("admiral", "crown", "explorer", "flower_crown", "none")
internal val ADMIRAL_CAPES = listOf("starlight", "hero", "forest", "aurora", "none")
internal val ADMIRAL_TRAILS = listOf("stardust", "sakura", "rainbow", "none")

private val ADMIRAL_TONE_SET = ADMIRAL_TONES.toSet()
private val ADMIRAL_HAT_SET = ADMIRAL_HATS.toSet()
private val ADMIRAL_CAPE_SET = ADMIRAL_CAPES.toSet()
private val ADMIRAL_TRAIL_SET = ADMIRAL_TRAILS.toSet()

internal data class AdmiralStyle(
  val tone: String = "amber",
  val hat: String = "admiral",
  val cape: String = "starlight",
  val trail: String = "stardust",
) {
  fun toJson(): JSONObject = JSONObject()
    .put("tone", tone)
    .put("hat", hat)
    .put("cape", cape)
    .put("trail", trail)

  companion object {
    val DEFAULT = AdmiralStyle()

    fun parse(raw: JSONObject?, fallback: AdmiralStyle = DEFAULT): AdmiralStyle {
      if (raw == null) return fallback
      val tone = raw.str("tone").takeIf { it in ADMIRAL_TONE_SET } ?: fallback.tone
      val hat = raw.str("hat").takeIf { it in ADMIRAL_HAT_SET } ?: fallback.hat
      val cape = raw.str("cape").takeIf { it in ADMIRAL_CAPE_SET } ?: fallback.cape
      val trail = raw.str("trail").takeIf { it in ADMIRAL_TRAIL_SET } ?: fallback.trail
      return AdmiralStyle(tone = tone, hat = hat, cape = cape, trail = trail)
    }
  }
}

internal enum class AdmiralStarTrick(val wireName: String, val durationMs: Long) {
  NONE("none", 0L),
  SPIN("spin", 1050L),
  TUMBLE("tumble", 1200L),
  BARREL_ROLL("barrel_roll", 1250L),
  STAR_HOP("star_hop", 1150L),
  WAVE("wave", 1450L),
}

internal val ADMIRAL_IDLE_TRICKS = listOf(
  AdmiralStarTrick.SPIN,
  AdmiralStarTrick.TUMBLE,
  AdmiralStarTrick.BARREL_ROLL,
  AdmiralStarTrick.STAR_HOP,
  AdmiralStarTrick.WAVE,
)

internal const val ADMIRAL_TRICK_MIN_INTERVAL_MS = 3500L
internal const val ADMIRAL_TRICK_MAX_INTERVAL_MS = 8000L
internal const val ADMIRAL_POSE_TRANSITION_MS = 360L
internal const val ADMIRAL_YAW = -0.18f
internal const val ADMIRAL_PITCH = 0.08f
internal const val ADMIRAL_FUZZ = 1.0f
internal const val ADMIRAL_MAX_GL_SIZE = 320

internal fun admiralStateCode(state: String): Int = when (state) {
  "working" -> 1
  "complete" -> 2
  "attention" -> 3
  else -> 0
}

internal fun admiralHatCode(hat: String): Int = when (hat) {
  "admiral" -> 0
  "crown" -> 1
  "explorer" -> 2
  "none" -> 3
  "flower_crown" -> 4
  else -> 0
}

internal fun admiralCapeCode(cape: String): Int = when (cape) {
  "starlight" -> 0
  "hero" -> 1
  "forest" -> 2
  "none" -> 3
  "aurora" -> 4
  else -> 0
}

internal fun admiralAttentionToneCode(attentionTone: String): Int = if (attentionTone == "coral") 1 else 0

private val PLUSH_VIVID_TONES: Map<String, FloatArray> = mapOf(
  "crimson" to floatArrayOf(0.96f, 0.24f, 0.30f),
  "amber" to floatArrayOf(0.99f, 0.67f, 0.14f),
  "moss" to floatArrayOf(0.10f, 0.84f, 0.36f),
  "teal" to floatArrayOf(0.10f, 0.80f, 0.76f),
  "cerulean" to floatArrayOf(0.14f, 0.68f, 0.99f),
  "indigo" to floatArrayOf(0.40f, 0.42f, 0.99f),
  "plum" to floatArrayOf(0.94f, 0.30f, 0.82f),
  "rose" to floatArrayOf(0.99f, 0.36f, 0.64f),
)

internal fun resolveAdmiralStarRgb(tone: String = "amber"): FloatArray {
  if (tone == "amber") return floatArrayOf(1.0f, 0.86f, 0.22f)
  val rgb = PLUSH_VIVID_TONES[tone] ?: return floatArrayOf(1.0f, 0.86f, 0.22f)
  return floatArrayOf(
    rgb[0] * 0.82f + 0.18f,
    rgb[1] * 0.82f + 0.18f,
    rgb[2] * 0.82f + 0.18f,
  )
}

internal class AdmiralAnimRig {
  var offX: Float = 0f
  var offY: Float = 0f
  var offZ: Float = 0f
  var roll: Float = 0f
  var scaleX: Float = 1f
  var scaleY: Float = 1f
  var scaleZ: Float = 1f
  var yawAdd: Float = 0f
  var pitchAdd: Float = 0f
  var eyeX: Float = 0f
  var eyeY: Float = 0f
  var eyeBlink: Float = 1f
  var wingFlapL: Float = 0f
  var wingFlapR: Float = 0f
  var hatBounce: Float = 0f
  var supermanPose: Float = 0f
  var fightPose: Float = 0f
  var legStride: Float = 0f
  var auraBoost: Float = 0.12f
  var blushAdd: Float = 0f
  /** 0=normal(| |), 1=happy(^ ^), 2=sleepy(- -), 3=surprised(◉ ◉), 4=focused, 5=wink(| ^) */
  var exprMode: Int = 0

  fun copyFrom(other: AdmiralAnimRig) {
    offX = other.offX
    offY = other.offY
    offZ = other.offZ
    roll = other.roll
    scaleX = other.scaleX
    scaleY = other.scaleY
    scaleZ = other.scaleZ
    yawAdd = other.yawAdd
    pitchAdd = other.pitchAdd
    eyeX = other.eyeX
    eyeY = other.eyeY
    eyeBlink = other.eyeBlink
    wingFlapL = other.wingFlapL
    wingFlapR = other.wingFlapR
    hatBounce = other.hatBounce
    supermanPose = other.supermanPose
    fightPose = other.fightPose
    legStride = other.legStride
    auraBoost = other.auraBoost
    blushAdd = other.blushAdd
    exprMode = other.exprMode
  }
}

private const val PI_F = PI.toFloat()
private const val TAU_F = (PI * 2.0).toFloat()

private fun clampf(x: Float, lo: Float, hi: Float): Float = if (x < lo) lo else if (x > hi) hi else x
private fun mixf(a: Float, b: Float, k: Float): Float = a + (b - a) * k
private fun fractf(x: Float): Float = x - floor(x)
private fun smoothstepf(edge0: Float, edge1: Float, x: Float): Float {
  val t = clampf((x - edge0) / (edge1 - edge0), 0f, 1f)
  return t * t * (3f - 2f * t)
}

private fun normalizeAdmiralActivity(activity: String?): String {
  if (activity.isNullOrBlank()) return "default"
  val low = activity.lowercase()
  return when {
    "think" in low || "plan" in low || "reason" in low -> "think"
    "read" in low || "search" in low || "fetch" in low || "inspect" in low -> "read"
    "edit" in low || "write" in low || "code" in low || "tool" in low -> "edit"
    "delegate" in low || "dispatch" in low || "commodore" in low || "steer" in low -> "delegate"
    else -> "default"
  }
}

private fun computeBaseStateRig(
  out: AdmiralAnimRig,
  state: String,
  activity: String?,
  attentionTone: String,
  t: Float,
  frozen: Boolean,
) {
  out.offX = 0f
  out.offY = 0f
  out.offZ = 0f
  out.roll = 0f
  out.scaleX = 1f
  out.scaleY = 1f
  out.scaleZ = 1f
  out.yawAdd = 0f
  out.pitchAdd = 0f
  out.eyeX = 0f
  out.eyeY = 0f
  out.eyeBlink = 1f
  out.wingFlapL = 0f
  out.wingFlapR = 0f
  out.hatBounce = 0f
  out.supermanPose = 0f
  out.fightPose = 0f
  out.legStride = 0f
  out.auraBoost = 0.14f
  out.blushAdd = 0f
  out.exprMode = 0

  if (frozen) {
    when (state) {
      "working" -> {
        out.pitchAdd = 0.06f
        out.roll = -0.09f
        out.wingFlapL = 0.24f
        out.wingFlapR = -0.14f
        out.hatBounce = 0.02f
        out.auraBoost = 0.56f
        out.exprMode = 4
      }
      "complete" -> {
        out.offY = 0.04f
        out.scaleX = 0.96f
        out.scaleY = 1.06f
        out.scaleZ = 0.96f
        out.fightPose = 0.82f
        out.hatBounce = 0.035f
        out.auraBoost = 0.68f
        out.blushAdd = 0.72f
        out.exprMode = 1
      }
      "attention" -> {
        out.roll = if (attentionTone == "coral") 0.15f else -0.15f
        out.eyeY = 0.03f
        out.wingFlapL = 0.36f
        out.wingFlapR = 0.36f
        out.hatBounce = 0.03f
        out.auraBoost = 0.86f
        out.exprMode = 3
      }
      else -> {
        out.auraBoost = 0.14f
        out.exprMode = 0
      }
    }
    return
  }

  val bt = fractf(t / 4.2f)
  if (bt > 0.92f && bt < 0.98f) {
    out.eyeBlink = mixf(1.0f, 0.10f, sin(((bt - 0.92f) / 0.06f) * PI_F))
  }

  if (state == "idle" || (state != "working" && state != "complete" && state != "attention")) {
    val breath = sin(t * 2.15f)
    val hover = sin(t * 1.65f)
    out.offY = hover * 0.045f
    out.scaleX = 1.0f + breath * 0.024f
    out.scaleY = 1.0f - breath * 0.026f
    out.scaleZ = 1.0f + breath * 0.016f
    out.roll = sin(t * 1.1f) * 0.045f
    out.yawAdd = sin(t * 0.85f) * 0.065f
    val armFloat = sin(t * 2.4f) * 0.14f
    out.wingFlapL = armFloat
    out.wingFlapR = armFloat
    out.hatBounce = -cos(t * 1.65f) * 0.012f
    out.auraBoost = 0.13f + 0.05f * sin(t * 2.2f)
    out.exprMode = 0
    return
  }

  if (state == "working") {
    val kind = normalizeAdmiralActivity(activity)
    val beat = sin(t * 5.2f)
    val bounce = abs(beat)
    val armSwing = sin(t * 6.8f)
    out.offY = bounce * 0.058f
    out.scaleX = 1.0f - (bounce - 0.45f) * 0.06f
    out.scaleY = 1.0f + (bounce - 0.45f) * 0.075f
    out.scaleZ = 1.0f - (bounce - 0.45f) * 0.04f
    out.roll = sin(t * 3.2f) * 0.11f
    out.pitchAdd = 0.05f + sin(t * 5.2f) * 0.055f
    out.yawAdd = sin(t * 2.5f) * 0.12f
    out.wingFlapL = 0.18f + armSwing * 0.34f
    out.wingFlapR = 0.18f - armSwing * 0.34f
    out.hatBounce = max(0f, sin(t * 5.2f - 0.55f)) * 0.058f
    out.auraBoost = 0.52f + 0.28f * (0.5f + 0.5f * sin(t * 5.6f))
    out.eyeX = sin(t * 2.6f) * 0.045f
    out.eyeY = -0.015f + cos(t * 2.0f) * 0.015f
    out.exprMode = 4

    when (kind) {
      "think" -> {
        out.roll = -0.14f + sin(t * 2.1f) * 0.06f
        out.pitchAdd = -0.05f
        out.eyeX = sin(t * 1.5f) * 0.05f
        out.eyeY = 0.045f
      }
      "read" -> {
        val scan = sin(t * 3.0f)
        out.pitchAdd = 0.09f + sin(t * 6.0f) * 0.025f
        out.yawAdd = scan * 0.14f
        out.eyeX = scan * 0.058f
        out.eyeY = -0.038f
      }
      "edit" -> {
        val tap = sin(t * 9.2f)
        out.scaleX = 1.0f + tap * 0.055f
        out.scaleY = 1.0f - tap * 0.065f
        out.wingFlapR = 0.24f + sin(t * 11.0f) * 0.36f
        out.hatBounce = abs(sin(t * 9.2f - 0.4f)) * 0.052f
      }
      "delegate" -> {
        out.yawAdd = 0.14f + sin(t * 3.4f) * 0.08f
        out.wingFlapR = 0.52f + sin(t * 8.4f) * 0.30f
        out.fightPose = 0.25f + max(0f, sin(t * 4.2f)) * 0.22f
      }
    }
    return
  }

  if (state == "complete") {
    val cyc = fractf(t / 1.85f)
    val hop = if (cyc < 0.58f) sin((cyc / 0.58f) * PI_F) else sin(((cyc - 0.58f) / 0.42f) * PI_F) * 0.48f
    val st = (hop - 0.30f) * 0.14f
    out.offY = hop * 0.155f
    out.scaleX = 1.0f - st * 0.58f
    out.scaleY = 1.0f + st * 0.88f
    out.scaleZ = 1.0f - st * 0.52f
    out.roll = sin(t * 4.2f) * 0.12f
    out.yawAdd = sin(t * 2.4f) * 0.09f
    out.wingFlapL = 0.46f + sin(t * 10.0f) * 0.26f
    out.wingFlapR = 0.46f + sin(t * 10.0f) * 0.26f
    out.fightPose = 0.72f + hop * 0.28f
    out.hatBounce = max(0f, sin(cyc * TAU_F - 0.48f)) * 0.078f
    out.auraBoost = 0.66f + 0.26f * hop
    out.blushAdd = 0.76f
    out.exprMode = 1
    return
  }

  // attention
  val cyc = fractf(t / 1.9f)
  val hop = when {
    cyc < 0.24f -> sin((cyc / 0.24f) * PI_F)
    cyc > 0.28f && cyc < 0.48f -> sin(((cyc - 0.28f) / 0.20f) * PI_F) * 0.64f
    else -> 0f
  }
  out.offY = hop * 0.145f
  out.scaleX = 1.0f - hop * 0.07f
  out.scaleY = 1.0f + hop * 0.09f
  out.scaleZ = 1.0f - hop * 0.05f
  out.roll = sin(t * 5.0f) * 0.19f
  out.yawAdd = sin(t * 3.4f) * 0.14f
  out.eyeX = sin(t * 3.4f) * 0.032f
  out.eyeY = 0.035f
  out.wingFlapL = 0.30f + sin(t * 9.6f) * 0.30f
  out.wingFlapR = 0.30f + sin(t * 9.6f) * 0.30f
  out.hatBounce = hop * 0.072f
  out.auraBoost = 0.78f + 0.22f * (0.5f + 0.5f * sin(t * 6.4f))
  out.exprMode = 3

  if (attentionTone == "coral" && cyc > 0.56f && cyc < 0.78f) {
    val shU = (cyc - 0.56f) / 0.22f
    val env = sin(shU * PI_F)
    out.offX = sin(shU * 26.0f) * 0.055f * env
    out.roll += sin(shU * 22.0f) * 0.12f * env
  }
}

private fun applyIdleTrick(out: AdmiralAnimRig, trick: AdmiralStarTrick, uRaw: Float) {
  val u = clampf(uRaw, 0f, 1f)
  val env = smoothstepf(0.0f, 0.12f, u) * (1.0f - smoothstepf(0.86f, 1.0f, u))
  val easeU = u * u * (3.0f - 2.0f * u)

  when (trick) {
    AdmiralStarTrick.NONE -> return
    AdmiralStarTrick.SPIN -> {
      val arc = sin(u * PI_F)
      out.yawAdd += easeU * TAU_F
      out.offY += arc * 0.16f
      out.scaleX = mixf(out.scaleX, 1.0f - arc * 0.10f, env)
      out.scaleY = mixf(out.scaleY, 1.0f + arc * 0.15f, env)
      out.scaleZ = mixf(out.scaleZ, 1.0f - arc * 0.10f, env)
      out.roll = mixf(out.roll, sin(u * TAU_F) * 0.10f, env)
      out.wingFlapL = mixf(out.wingFlapL, 0.52f * arc + 0.18f, env)
      out.wingFlapR = mixf(out.wingFlapR, 0.52f * arc + 0.18f, env)
      out.hatBounce += sin(clampf(u - 0.08f, 0f, 1f) * PI_F) * 0.082f
      out.auraBoost += arc * 0.45f
      out.blushAdd = max(out.blushAdd, 0.60f * env)
      if (u > 0.12f && u < 0.88f) out.exprMode = 1
    }
    AdmiralStarTrick.TUMBLE -> {
      if (u < 0.18f) {
        val p = sin((u / 0.18f) * PI_F)
        out.offY -= p * 0.085f
        out.scaleX = mixf(out.scaleX, 1.15f, p)
        out.scaleY = mixf(out.scaleY, 0.83f, p)
        out.scaleZ = mixf(out.scaleZ, 1.14f, p)
        out.fightPose = -0.25f * p
        out.hatBounce -= p * 0.025f
        out.exprMode = 4
      } else if (u < 0.82f) {
        val air = (u - 0.18f) / 0.64f
        val easeAir = air * air * (3.0f - 2.0f * air)
        val arc = sin(air * PI_F)
        out.offY += arc * 0.21f
        out.pitchAdd += easeAir * TAU_F
        out.scaleX = mixf(1.0f, 0.90f, arc)
        out.scaleY = mixf(1.0f, 1.14f, arc)
        out.scaleZ = mixf(1.0f, 0.92f, arc)
        out.wingFlapL = 0.42f * arc
        out.wingFlapR = 0.42f * arc
        out.legStride = sin(air * TAU_F) * 0.45f
        out.hatBounce += sin(air * PI_F) * 0.088f
        out.auraBoost += arc * 0.56f
        out.blushAdd = max(out.blushAdd, 0.55f * arc)
        out.exprMode = if (air < 0.55f) 3 else 1
      } else {
        val land = (u - 0.82f) / 0.18f
        val bounce = sin(land * PI_F)
        out.offY -= bounce * 0.065f
        out.scaleX = mixf(1.0f, 1.12f, bounce)
        out.scaleY = mixf(1.0f, 0.88f, bounce)
        out.scaleZ = mixf(1.0f, 1.10f, bounce)
        out.hatBounce += bounce * 0.062f
        out.auraBoost += (1.0f - land) * 0.25f
        out.blushAdd = max(out.blushAdd, 0.68f * (1.0f - land))
        out.exprMode = 1
      }
    }
    AdmiralStarTrick.BARREL_ROLL -> {
      val arc = sin(u * PI_F)
      out.offX += sin(u * TAU_F) * 0.085f
      out.offY += arc * 0.145f
      out.roll += easeU * TAU_F
      out.pitchAdd = mixf(out.pitchAdd, 0.34f * arc, env)
      out.supermanPose = 0.72f * arc
      out.scaleX = mixf(out.scaleX, 0.94f, arc)
      out.scaleY = mixf(out.scaleY, 1.09f, arc)
      out.scaleZ = mixf(out.scaleZ, 0.95f, arc)
      out.wingFlapL = 0.28f * arc
      out.wingFlapR = 0.28f * arc
      out.hatBounce += sin(clampf(u - 0.06f, 0f, 1f) * PI_F) * 0.085f
      out.auraBoost += arc * 0.58f
      out.blushAdd = max(out.blushAdd, 0.64f * env)
      if (u > 0.14f && u < 0.92f) out.exprMode = if (u < 0.52f) 1 else 5
    }
    AdmiralStarTrick.STAR_HOP -> {
      if (u < 0.18f) {
        val p = sin((u / 0.18f) * PI_F)
        out.offY -= p * 0.09f
        out.scaleX = mixf(out.scaleX, 1.16f, p)
        out.scaleY = mixf(out.scaleY, 0.83f, p)
        out.scaleZ = mixf(out.scaleZ, 1.14f, p)
        out.fightPose = -0.26f * p
        out.hatBounce -= p * 0.025f
        out.exprMode = 4
      } else if (u < 0.86f) {
        val air = (u - 0.18f) / 0.68f
        val hop = if (air < 0.55f) sin((air / 0.55f) * PI_F) else sin(((air - 0.55f) / 0.45f) * PI_F) * 0.72f
        val st = (hop - 0.28f) * 0.16f
        out.offY += hop * 0.205f
        out.scaleX = 1.0f - st * 0.62f
        out.scaleY = 1.0f + st * 0.96f
        out.scaleZ = 1.0f - st * 0.56f
        out.roll = sin(air * TAU_F) * 0.14f
        out.wingFlapL = 0.48f + hop * 0.34f
        out.wingFlapR = 0.48f + hop * 0.34f
        out.fightPose = 0.78f + hop * 0.22f
        out.hatBounce += max(0f, sin(air * TAU_F - 0.45f)) * 0.095f
        out.auraBoost += 0.34f + hop * 0.36f
        out.blushAdd = max(out.blushAdd, 0.78f)
        out.exprMode = 1
      } else {
        val settle = (u - 0.86f) / 0.14f
        val tail = 1.0f - settle
        out.fightPose = 0.55f * tail
        out.hatBounce += sin(settle * PI_F) * 0.045f
        out.blushAdd = max(out.blushAdd, 0.55f * tail)
        out.exprMode = 1
      }
    }
    AdmiralStarTrick.WAVE -> {
      if (u < 0.38f) {
        val look = u / 0.38f
        val sweep = sin(look * TAU_F)
        out.yawAdd += sweep * 0.28f
        out.roll += sweep * 0.09f
        out.eyeX = sweep * 0.058f
        out.eyeY = 0.015f
        out.hatBounce += abs(sweep) * 0.024f
        out.auraBoost += 0.14f * sin(look * PI_F)
        out.exprMode = 0
      } else {
        val w = (u - 0.38f) / 0.62f
        val wEnv = smoothstepf(0.0f, 0.16f, w) * (1.0f - smoothstepf(0.82f, 1.0f, w))
        val waveOsc = sin(w * 18.0f)
        val hop = abs(sin(w * 9.0f))
        out.offY += hop * 0.062f * wEnv
        out.roll = mixf(out.roll, -0.14f + waveOsc * 0.08f, wEnv)
        out.yawAdd = mixf(out.yawAdd, 0.09f + sin(w * 6.0f) * 0.06f, wEnv)
        out.wingFlapR = mixf(out.wingFlapR, 0.66f + waveOsc * 0.36f, wEnv)
        out.wingFlapL = mixf(out.wingFlapL, -0.06f, wEnv)
        out.hatBounce += hop * 0.054f * wEnv
        out.auraBoost += 0.34f * wEnv
        out.blushAdd = max(out.blushAdd, 0.70f * wEnv)
        if (w > 0.08f && w < 0.90f) out.exprMode = 5
      }
    }
  }
}

internal fun computeAdmiralRig(
  out: AdmiralAnimRig,
  state: String,
  prevState: String,
  transBlend: Float,
  activity: String?,
  attentionTone: String,
  timeSec: Float,
  frozen: Boolean,
  trick: AdmiralStarTrick,
  trickProgress: Float,
  scratchCurr: AdmiralAnimRig = AdmiralAnimRig(),
  scratchPrev: AdmiralAnimRig = AdmiralAnimRig(),
): AdmiralAnimRig {
  computeBaseStateRig(scratchCurr, state, activity, attentionTone, timeSec, frozen)

  val blend = if (frozen || prevState == state) 1f else smoothstepf(0f, 1f, clampf(transBlend, 0f, 1f))
  if (blend >= 0.999f) {
    out.copyFrom(scratchCurr)
  } else {
    computeBaseStateRig(scratchPrev, prevState, activity, attentionTone, timeSec, false)
    out.offX = mixf(scratchPrev.offX, scratchCurr.offX, blend)
    out.offY = mixf(scratchPrev.offY, scratchCurr.offY, blend)
    out.offZ = mixf(scratchPrev.offZ, scratchCurr.offZ, blend)
    out.roll = mixf(scratchPrev.roll, scratchCurr.roll, blend)
    out.scaleX = mixf(scratchPrev.scaleX, scratchCurr.scaleX, blend)
    out.scaleY = mixf(scratchPrev.scaleY, scratchCurr.scaleY, blend)
    out.scaleZ = mixf(scratchPrev.scaleZ, scratchCurr.scaleZ, blend)
    out.yawAdd = mixf(scratchPrev.yawAdd, scratchCurr.yawAdd, blend)
    out.pitchAdd = mixf(scratchPrev.pitchAdd, scratchCurr.pitchAdd, blend)
    out.eyeX = mixf(scratchPrev.eyeX, scratchCurr.eyeX, blend)
    out.eyeY = mixf(scratchPrev.eyeY, scratchCurr.eyeY, blend)
    out.eyeBlink = mixf(scratchPrev.eyeBlink, scratchCurr.eyeBlink, blend)
    out.wingFlapL = mixf(scratchPrev.wingFlapL, scratchCurr.wingFlapL, blend)
    out.wingFlapR = mixf(scratchPrev.wingFlapR, scratchCurr.wingFlapR, blend)
    out.hatBounce = mixf(scratchPrev.hatBounce, scratchCurr.hatBounce, blend)
    out.supermanPose = mixf(scratchPrev.supermanPose, scratchCurr.supermanPose, blend)
    out.fightPose = mixf(scratchPrev.fightPose, scratchCurr.fightPose, blend)
    out.legStride = mixf(scratchPrev.legStride, scratchCurr.legStride, blend)
    out.auraBoost = mixf(scratchPrev.auraBoost, scratchCurr.auraBoost, blend)
    out.blushAdd = mixf(scratchPrev.blushAdd, scratchCurr.blushAdd, blend)
    out.exprMode = if (blend >= 0.5f) scratchCurr.exprMode else scratchPrev.exprMode
  }

  if (!frozen && state == "idle" && trick != AdmiralStarTrick.NONE) {
    applyIdleTrick(out, trick, trickProgress)
  }

  out.hatBounce = clampf(out.hatBounce, -0.14f, 0.16f)
  return out
}

/**
 * Per-slot pose transition (360ms) and idle random trick scheduler (3.5s..8.0s, 5 tricks).
 */
internal class AdmiralRigController(
  initialState: String = "idle",
  private val randomFloat: () -> Float = { Random.nextFloat() },
) {
  var currentState: String = initialState
    private set
  var prevState: String = initialState
    private set
  var transProgress: Float = 1f
    private set
  var activeTrick: AdmiralStarTrick = AdmiralStarTrick.NONE
    private set
  var trickProgress: Float = 0f
    private set

  private var transStartedAtMs: Long = 0L
  private var lastTrick: AdmiralStarTrick? = null
  private var trickStartedAtMs: Long = 0L
  private var nextTrickAtMs: Long? = null

  fun updateState(nextState: String, frozen: Boolean, nowMs: Long): Boolean {
    if (nextState == currentState) return false
    if (frozen) {
      prevState = nextState
      currentState = nextState
      transProgress = 1f
      resetTrick()
    } else {
      prevState = currentState
      currentState = nextState
      transProgress = 0f
      transStartedAtMs = nowMs
      if (nextState != "idle") resetTrick()
    }
    return true
  }

  fun advance(frozen: Boolean, nowMs: Long) {
    if (frozen) {
      prevState = currentState
      transProgress = 1f
      resetTrick()
      return
    }
    if (transProgress < 1f) {
      val next = ((nowMs - transStartedAtMs).toFloat() / ADMIRAL_POSE_TRANSITION_MS.toFloat()).coerceIn(0f, 1f)
      transProgress = next
      if (next >= 1f) prevState = currentState
    }
    advanceIdleTrick(nowMs)
  }

  fun resetTrick() {
    activeTrick = AdmiralStarTrick.NONE
    trickProgress = 0f
    trickStartedAtMs = 0L
    nextTrickAtMs = null
  }

  fun isTransitioning(): Boolean = transProgress < 1f

  private fun advanceIdleTrick(nowMs: Long) {
    if (currentState != "idle") {
      resetTrick()
      return
    }
    if (activeTrick != AdmiralStarTrick.NONE) {
      val duration = max(1L, activeTrick.durationMs)
      val progress = (nowMs - trickStartedAtMs).toFloat() / duration.toFloat()
      if (progress >= 1f) {
        activeTrick = AdmiralStarTrick.NONE
        trickProgress = 0f
        trickStartedAtMs = 0L
        nextTrickAtMs = nowMs + nextTrickIntervalMs()
      } else {
        trickProgress = max(0f, progress)
      }
      return
    }
    val scheduled = nextTrickAtMs
    if (scheduled == null) {
      nextTrickAtMs = nowMs + nextTrickIntervalMs()
      return
    }
    if (nowMs >= scheduled) {
      val chosen = pickNextTrick()
      activeTrick = chosen
      lastTrick = chosen
      trickStartedAtMs = nowMs
      trickProgress = 0f
      nextTrickAtMs = null
    }
  }

  private fun nextTrickIntervalMs(): Long {
    val r = min(0.999999f, max(0f, randomFloat()))
    return ADMIRAL_TRICK_MIN_INTERVAL_MS + (r * (ADMIRAL_TRICK_MAX_INTERVAL_MS - ADMIRAL_TRICK_MIN_INTERVAL_MS)).toLong()
  }

  private fun pickNextTrick(): AdmiralStarTrick {
    val prev = lastTrick
    val candidates = if (prev != null) ADMIRAL_IDLE_TRICKS.filter { it != prev } else ADMIRAL_IDLE_TRICKS
    val r = min(0.999999f, max(0f, randomFloat()))
    val idx = floor(r * candidates.size).toInt().coerceIn(0, candidates.lastIndex)
    return candidates[idx]
  }
}

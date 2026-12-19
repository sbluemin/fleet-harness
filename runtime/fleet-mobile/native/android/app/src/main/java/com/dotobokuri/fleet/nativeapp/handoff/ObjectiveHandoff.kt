package com.dotobokuri.fleet.nativeapp.handoff

import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveSelectionKey
import org.json.JSONObject

internal sealed interface HandoffParseResult {
  data object Ignore : HandoffParseResult
  data object Reject : HandoffParseResult
}

internal class ObjectiveHandoff(
  val handoffId: String,
  val target: ObjectiveSelectionKey,
  val commodoreName: String,
  val objectiveTitle: String,
  val sentAt: Long,
) : HandoffParseResult

internal object ObjectiveHandoffProtocol {
  const val HEADER = "X-Fleet-Objective-Handoff"
  const val VERSION = 1
  const val EVENT = "objectives:phone-handoff"
  private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
  private val opaqueId = Regex("[A-Za-z0-9._:-]{1,128}")

  // Require every field by name and type. The size checks exclude extension fields in v1.
  fun parse(frame: JSONObject): HandoffParseResult {
    if (frame.opt("event") != EVENT) return HandoffParseResult.Ignore
    if (frame.length() != 2) return HandoffParseResult.Reject
    val data = frame.optJSONObject("data") ?: return HandoffParseResult.Reject
    val version = positiveInteger(data.opt("v")) ?: return HandoffParseResult.Reject
    if (version != VERSION.toLong()) return HandoffParseResult.Ignore
    if (data.length() != 7) return HandoffParseResult.Reject
    return ObjectiveHandoff(
      handoffId = data.id("handoffId") ?: return HandoffParseResult.Reject,
      target = ObjectiveSelectionKey(
        commodoreId = data.id("commodoreId") ?: return HandoffParseResult.Reject,
        objectiveId = data.id("objectiveId") ?: return HandoffParseResult.Reject,
      ),
      commodoreName = data.label("commodoreName", 80) ?: return HandoffParseResult.Reject,
      objectiveTitle = data.label("objectiveTitle", 200) ?: return HandoffParseResult.Reject,
      sentAt = positiveInteger(data.opt("sentAt")) ?: return HandoffParseResult.Reject,
    )
  }

  private fun JSONObject.id(key: String) = (opt(key) as? String)?.takeIf(opaqueId::matches)

  private fun JSONObject.label(key: String, limit: Int): String? = (opt(key) as? String)?.takeIf { text ->
    text.length in 1..limit && text.none { it.code < 32 || it.code in 127..159 } &&
      text.any { !it.isWhitespace() && it != '\uFEFF' }
  }

  private fun positiveInteger(raw: Any?): Long? = when (raw) {
    is Int -> raw.toLong()
    is Long -> raw
    else -> null
  }?.takeIf { it in 1L..MAX_SAFE_INTEGER }
}

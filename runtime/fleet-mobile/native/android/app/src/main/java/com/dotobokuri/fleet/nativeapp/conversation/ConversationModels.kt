package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import org.json.JSONArray
import org.json.JSONObject
import java.text.DateFormat
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

enum class CommodoreRunPhase { TURN, IDLE, RETRYING, ERROR, OFF, UNKNOWN }

enum class MessageDeliveryState { NORMAL, PENDING, UNDELIVERED, SKIPPED }

enum class ConversationReferenceKind { OBJECTIVE, PEER_OBJECTIVE, COMMODORE, PLUGIN, FILE, UNKNOWN }

data class ConversationObjectiveRef(
  val id: String?,
  val title: String,
  val state: String? = null,
  val openableObjectiveId: String? = null,
)

sealed interface ConversationMessageSegment {
  data class Text(val text: String) : ConversationMessageSegment
  data class Reference(
    val id: String?,
    val title: String,
    val kind: ConversationReferenceKind,
    val openableObjectiveId: String? = null,
    val commodoreId: String? = null,
  ) : ConversationMessageSegment
}

private val OBJECTIVE_UUID_REGEX = Regex(
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
)

internal fun isValidObjectiveId(id: String?): Boolean =
  id != null && OBJECTIVE_UUID_REGEX.matches(id)

data class ConversationMessageAttachment(
  val id: String,
  val preview: Boolean = false,
)

data class ConversationQuote(
  val id: String = java.util.UUID.randomUUID().toString(),
  val kind: String = "comment",
  val excerpt: String,
  val sourceLabel: String,
  val sourceRef: String? = null,
  val note: String? = null,
)

internal object ConversationQuoteCodec {
  const val LINE_PREFIX = "[Fleet quote] "
  const val MAX_QUOTES = 8
  private const val MAX_EXCERPT = 600
  private const val MAX_LABEL = 120
  private const val MAX_REF = 200
  private const val MAX_NOTE = 300
  private val CONTROL_REGEX = Regex("[\\u0000-\\u001f\\u007f\\u2028\\u2029]+")
  private val WHITESPACE_REGEX = Regex("\\s+")

  fun clean(raw: String?, maxLength: Int): String? {
    if (raw == null) return null
    val folded = CONTROL_REGEX.replace(raw, " ")
      .replace("\uFFFC", "")
      .let { WHITESPACE_REGEX.replace(it, " ") }
      .trim()
    if (folded.isEmpty()) return null
    return if (folded.length > maxLength) folded.take(maxLength - 1) + "…" else folded
  }

  fun compose(text: String, quotes: List<ConversationQuote>): String {
    if (quotes.isEmpty()) return text
    val lines = quotes.take(MAX_QUOTES).mapNotNull { quote ->
      val excerpt = clean(quote.excerpt, MAX_EXCERPT) ?: return@mapNotNull null
      val source = clean(quote.sourceLabel, MAX_LABEL) ?: return@mapNotNull null
      val kind = if (quote.kind == "question") "question" else "comment"
      val obj = JSONObject()
        .put("kind", kind)
        .put("source", source)
        .put("excerpt", excerpt)
      clean(quote.sourceRef, MAX_REF)?.let { obj.put("ref", it) }
      clean(quote.note, MAX_NOTE)?.let { obj.put("note", it) }
      LINE_PREFIX + obj.toString()
    }
    if (lines.isEmpty()) return text
    val joined = lines.joinToString("\n")
    return if (text.isBlank()) joined else "$text\n\n$joined"
  }

  fun split(text: String): Pair<String, List<ConversationQuote>> {
    if (!text.contains(LINE_PREFIX)) return text to emptyList()
    val kept = ArrayList<String>()
    val quotes = ArrayList<ConversationQuote>()
    for (line in text.split('\n')) {
      if (line.startsWith(LINE_PREFIX)) {
        val parsed = runCatching { JSONObject(line.removePrefix(LINE_PREFIX)) }.getOrNull()
        val kind = parsed?.optString("kind")?.takeIf { it == "comment" || it == "question" }
        val excerpt = clean(parsed?.opt("excerpt") as? String, MAX_EXCERPT)
        val source = clean(parsed?.opt("source") as? String, MAX_LABEL)
        if (kind != null && excerpt != null && source != null) {
          quotes.add(
            ConversationQuote(
              kind = kind,
              excerpt = excerpt,
              sourceLabel = source,
              sourceRef = clean(parsed.opt("ref") as? String, MAX_REF),
              note = clean(parsed.opt("note") as? String, MAX_NOTE),
            ),
          )
          continue
        }
      }
      kept.add(line)
    }
    if (quotes.isEmpty()) return text to emptyList()
    return kept.joinToString("\n").trimEnd() to quotes
  }
}

sealed interface TranscriptEntry {
  val seq: Long
  val at: Long

  data class HumanMessage(
    override val seq: Long,
    override val at: Long,
    val text: String,
    val quotes: List<ConversationQuote> = emptyList(),
    val leadingObjective: ConversationObjectiveRef? = null,
    val segments: List<ConversationMessageSegment> = emptyList(),
    val messageId: String? = null,
    val attachments: List<ConversationMessageAttachment> = emptyList(),
  ) : TranscriptEntry

  data class CommodoreText(
    override val seq: Long,
    override val at: Long,
    val text: String,
    val reportObjectives: List<ConversationObjectiveRef> = emptyList(),
  ) : TranscriptEntry

  data class Wake(override val seq: Long, override val at: Long) : TranscriptEntry
  data class Result(override val seq: Long, override val at: Long, val outcome: String, val error: String?, val detail: String?) : TranscriptEntry
  data class ErrorEntry(override val seq: Long, override val at: Long, val code: String, val retryAt: Long?, val detail: String?) : TranscriptEntry
  data class DeliveryMarker(override val seq: Long, override val at: Long, val kind: String, val seqs: List<Long>, val code: String?, val detail: String?) : TranscriptEntry
  data class ArchivedTool(
    override val seq: Long,
    override val at: Long,
    val targets: List<ConversationObjectiveRef>,
  ) : TranscriptEntry
  data class Session(override val seq: Long, override val at: Long) : TranscriptEntry
  data class Other(override val seq: Long, override val at: Long) : TranscriptEntry
}

data class TranscriptPage(
  val commodoreId: String?,
  val entries: List<TranscriptEntry>,
  val hasMore: Boolean,
  val clearedThrough: Long,
)

sealed interface CommodoreStreamEvent {
  val commodoreId: String

  data class TranscriptAppended(override val commodoreId: String, val entry: TranscriptEntry, val clientSendId: String?) : CommodoreStreamEvent
  data class LiveTextDelta(
    override val commodoreId: String,
    val text: String,
    val reportObjectives: List<ConversationObjectiveRef> = emptyList(),
    val turnId: String? = null,
    val source: String? = null,
    val threadObjectiveId: String? = null,
    val reportBlockId: String? = null,
  ) : CommodoreStreamEvent {
    val streamKey: String
      get() = "${turnId.orEmpty()}\u0000${source.orEmpty()}\u0000${threadObjectiveId.orEmpty()}\u0000${reportBlockId.orEmpty()}"
  }
  data class LiveToolStart(override val commodoreId: String, val name: String? = null) : CommodoreStreamEvent
  data class Cleared(override val commodoreId: String, val clearedThrough: Long) : CommodoreStreamEvent
  data class RunChanged(
    override val commodoreId: String,
    val phase: CommodoreRunPhase,
    val step: String? = null,
    val reason: String? = null,
    val nextWakeAt: Long? = null,
    val hasFailedMessage: Boolean = false,
  ) : CommodoreStreamEvent
  data class StateUpdated(
    override val commodoreId: String,
    val change: String,
    val alias: String?,
    val clearedThrough: Long?,
  ) : CommodoreStreamEvent
  data class Removing(override val commodoreId: String) : CommodoreStreamEvent
  data class Removed(override val commodoreId: String) : CommodoreStreamEvent
}

sealed interface ConversationTimelineItem {
  val anchorKey: String
  val at: Long

  data class TimeDivider(override val anchorKey: String, override val at: Long, val label: String) : ConversationTimelineItem
  data class SystemNote(override val anchorKey: String, override val at: Long, val text: String, val isWarning: Boolean) : ConversationTimelineItem
  data class MessageBubble(
    override val anchorKey: String,
    val seq: Long,
    override val at: Long,
    val isHuman: Boolean,
    val text: String,
    val quotes: List<ConversationQuote> = emptyList(),
    val deliveryState: MessageDeliveryState = MessageDeliveryState.NORMAL,
    val deliveryNote: String? = null,
    val isContinuedFromSameSpeaker: Boolean = false,
    val isStreaming: Boolean = false,
    val leadingObjective: ConversationObjectiveRef? = null,
    val segments: List<ConversationMessageSegment> = emptyList(),
    val reportObjectives: List<ConversationObjectiveRef> = emptyList(),
    val messageId: String? = null,
    val attachments: List<ConversationMessageAttachment> = emptyList(),
  ) : ConversationTimelineItem
}

internal object ConversationJsonParser {
  private val REPORT_MARKER_REGEX = Regex("""\[\[fleet:report:[^\]]*\]\]""")
  private const val REF_MARK = '\uFFFC'

  fun parseTranscriptPage(rawBody: String?, expectedCommodoreId: String): TranscriptPage {
    val root = try {
      JSONObject(rawBody ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE))
    } catch (e: FleetException) {
      throw e
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    val commodoreId = root.optString("commodoreId").trim()
    if (commodoreId.isEmpty() || commodoreId != expectedCommodoreId) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    }
    val array = root.optJSONArray("entries") ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val clearedThrough = root.optLong("clearedThrough", -1L)
    if (clearedThrough < 0L) throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val entries = ArrayList<TranscriptEntry>(array.length())
    for (i in 0 until array.length()) {
      array.optJSONObject(i)?.let(::parseEntry)?.let(entries::add)
    }
    return TranscriptPage(
      commodoreId = commodoreId,
      entries = entries,
      hasMore = root.optBoolean("hasMore", false),
      clearedThrough = clearedThrough,
    )
  }

  fun parseMessageReceipt(rawBody: String?, expectedCommodoreId: String): TranscriptEntry.HumanMessage {
    val root = try {
      JSONObject(rawBody ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE))
    } catch (e: FleetException) {
      throw e
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    val commodoreId = root.optString("commodoreId").trim()
    if (commodoreId.isEmpty() || commodoreId != expectedCommodoreId) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    }
    val entryObj = root.optJSONObject("entry") ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val parsed = parseEntry(entryObj) as? TranscriptEntry.HumanMessage
      ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    if (parsed.seq <= 0L || parsed.at < 0L) throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return parsed
  }

  fun parseStreamEvent(rawJson: String): CommodoreStreamEvent? {
    if (rawJson.isBlank()) return null
    val root = try { JSONObject(rawJson) } catch (_: Exception) { return null }
    val op = root.optString("op").trim()
    val cid = root.optString("commodoreId").trim()
    if (op.isEmpty() || cid.isEmpty()) return null

    return when (op) {
      "transcript" -> {
        val entry = root.optJSONObject("entry")?.let(::parseEntry) ?: return null
        val sendId = root.optString("clientSendId").trim().takeIf(String::isNotEmpty)
        CommodoreStreamEvent.TranscriptAppended(cid, entry, sendId)
      }
      "live" -> {
        val live = root.optJSONObject("live") ?: return null
        if (!optStrictString(live, "admiralDelegationId").isNullOrBlank()) return null
        when (live.optString("kind").trim()) {
          "text-delta" -> {
            val text = REPORT_MARKER_REGEX.replace(live.optString("text", ""), "")
            val reportObj = live.optJSONObject("report")
            val blockId = reportObj?.let { optStrictString(it, "blockId") }?.trim()?.takeIf(String::isNotEmpty)
            if (text.isEmpty()) null else CommodoreStreamEvent.LiveTextDelta(
              commodoreId = cid,
              text = text,
              reportObjectives = parseReportObjectives(reportObj, streaming = true),
              turnId = optStrictString(live, "turnId")?.trim()?.takeIf(String::isNotEmpty),
              source = optStrictString(live, "source")?.trim()?.takeIf(String::isNotEmpty),
              threadObjectiveId = optStrictString(live, "threadObjectiveId")?.trim()?.takeIf(String::isNotEmpty),
              reportBlockId = blockId,
            )
          }
          "tool-start" -> CommodoreStreamEvent.LiveToolStart(
            cid,
            optStrictString(live, "name")?.trim()?.takeIf(String::isNotEmpty),
          )
          else -> null
        }
      }
      "clear" -> {
        val cleared = when {
          root.has("clearedThrough") -> root.optLong("clearedThrough", 0L)
          else -> root.optJSONObject("state")?.optLong("transcriptClearedThrough", 0L) ?: 0L
        }.coerceAtLeast(0L)
        CommodoreStreamEvent.Cleared(cid, cleared)
      }
      "state" -> {
        val state = root.optJSONObject("state")
        val change = root.optString("change").trim()
        val alias = state?.optString("alias")?.trim()?.takeIf(String::isNotEmpty)
        val clearedThrough = if (state != null && state.has("transcriptClearedThrough") && !state.isNull("transcriptClearedThrough")) {
          state.optLong("transcriptClearedThrough", -1L).takeIf { it >= 0L }
        } else null
        CommodoreStreamEvent.StateUpdated(cid, change, alias, clearedThrough)
      }
      "run" -> {
        val run = root.optJSONObject("run")
        val phase = parseRunPhase(run?.optString("phase").orEmpty())
        val step = run?.let { optStrictString(it, "step") }?.trim()?.takeIf(String::isNotEmpty)
        val reason = run?.let { optStrictString(it, "reason") }?.trim()?.takeIf(String::isNotEmpty)
        val nextWakeAt = if (run != null && run.has("nextWakeAt") && !run.isNull("nextWakeAt")) {
          run.optLong("nextWakeAt", -1L).takeIf { it > 0L }
        } else null
        val hasFailedMessage = run?.optJSONObject("failedMessage") != null
        CommodoreStreamEvent.RunChanged(cid, phase, step, reason, nextWakeAt, hasFailedMessage)
      }
      "removing" -> CommodoreStreamEvent.Removing(cid)
      "removed" -> CommodoreStreamEvent.Removed(cid)
      else -> null
    }
  }

  private fun parseEntry(obj: JSONObject): TranscriptEntry? {
    val kind = obj.optString("kind").trim()
    val seq = obj.optLong("seq", -1L)
    val at = obj.optLong("at", -1L)
    if (kind.isEmpty() || seq < 0L || at < 0L) return null

    return when (kind) {
      "message" -> {
        val rawText = obj.optString("text", "")
        val (splitRaw, quotes) = ConversationQuoteCodec.split(rawText)
        val (inlineText, segments) = parseInlineReferences(splitRaw, obj.optJSONArray("references"))
        val leadingObjective = parseLeadingObjective(obj.optJSONObject("objective"))
        val text = if (leadingObjective != null) "[${leadingObjective.title}]\n$inlineText" else inlineText
        val messageId = optStrictString(obj, "messageId")?.trim()?.takeIf(String::isNotEmpty)
        val attachmentsArray = obj.optJSONArray("attachments")
        val attachments = if (attachmentsArray != null) {
          (0 until attachmentsArray.length()).mapNotNull { idx ->
            val att = attachmentsArray.optJSONObject(idx) ?: return@mapNotNull null
            val attId = optStrictString(att, "id")?.trim()?.takeIf(String::isNotEmpty) ?: return@mapNotNull null
            ConversationMessageAttachment(id = attId, preview = att.optBoolean("preview", false))
          }
        } else emptyList()
        TranscriptEntry.HumanMessage(
          seq = seq,
          at = at,
          text = text,
          quotes = quotes,
          leadingObjective = leadingObjective,
          segments = segments,
          messageId = messageId,
          attachments = attachments,
        )
      }
      "text" -> {
        val stripped = REPORT_MARKER_REGEX.replace(obj.optString("text", ""), "").trim()
        val reportObjectives = parseReportObjectives(obj.optJSONObject("report"))
        if (stripped.isEmpty() && reportObjectives.isEmpty()) {
          TranscriptEntry.Other(seq, at)
        } else {
          TranscriptEntry.CommodoreText(seq, at, stripped, reportObjectives)
        }
      }
      "tool" -> {
        // Older hosts reported pure archives in a tool array, not as state "archived".
        val archived = obj.optJSONArray("archived")
        val action = optStrictString(obj, "action")
        val success = obj.isNull("ok") || obj.opt("ok") == true
        val noDeletion = obj.isNull("deletedCount") || (obj.opt("deletedCount") as? Number)?.toDouble() == 0.0
        if (archived == null || !success || !noDeletion || (action != "archive" && action != "remove")) {
          return TranscriptEntry.Other(seq, at)
        }
        val targets = (0 until archived.length()).mapNotNull { index ->
          parseLeadingObjective(archived.optJSONObject(index))?.takeIf { it.openableObjectiveId != null }
            ?.copy(state = "archive")
        }
        if (targets.isEmpty()) TranscriptEntry.Other(seq, at) else TranscriptEntry.ArchivedTool(seq, at, targets)
      }
      "session" -> TranscriptEntry.Session(seq, at)
      "wake" -> TranscriptEntry.Wake(seq, at)
      "result" -> TranscriptEntry.Result(
        seq = seq,
        at = at,
        outcome = obj.optString("outcome", "ok"),
        error = obj.optString("error").trim().takeIf(String::isNotEmpty),
        detail = obj.optString("detail").trim().takeIf(String::isNotEmpty),
      )
      "error" -> TranscriptEntry.ErrorEntry(
        seq = seq,
        at = at,
        code = obj.optString("code", "error"),
        retryAt = if (obj.has("retryAt") && !obj.isNull("retryAt")) obj.optLong("retryAt") else null,
        detail = obj.optString("detail").trim().takeIf(String::isNotEmpty),
      )
      "delivered", "undelivered", "requeued", "skipped" -> {
        val arr = obj.optJSONArray("seqs") ?: return TranscriptEntry.Other(seq, at)
        val seqs = (0 until arr.length()).mapNotNull { arr.optLong(it, -1L).takeIf { s -> s >= 0L } }
        if (seqs.isEmpty()) TranscriptEntry.Other(seq, at) else TranscriptEntry.DeliveryMarker(
          seq = seq,
          at = at,
          kind = kind,
          seqs = seqs,
          code = obj.optString("code").trim().takeIf(String::isNotEmpty),
          detail = obj.optString("detail").trim().takeIf(String::isNotEmpty),
        )
      }
      // Retain seq for non-displayed kinds (thinking, tool, compacted, etc.) so gap detection stays exact.
      else -> TranscriptEntry.Other(seq, at)
    }
  }

  fun parseRunPhase(raw: String): CommodoreRunPhase = when (raw) {
    "turn" -> CommodoreRunPhase.TURN
    "idle" -> CommodoreRunPhase.IDLE
    "retrying" -> CommodoreRunPhase.RETRYING
    "error" -> CommodoreRunPhase.ERROR
    "off" -> CommodoreRunPhase.OFF
    else -> CommodoreRunPhase.UNKNOWN
  }

  data class ActionResponseMeta(
    val runPhase: CommodoreRunPhase?,
    val runStep: String?,
    val runReason: String?,
    val nextWakeAt: Long?,
    val hasFailedMessage: Boolean,
    val clearedThrough: Long?,
  )

  fun parseActionResponse(rawBody: String?): ActionResponseMeta? {
    if (rawBody.isNullOrBlank()) return null
    val root = runCatching { JSONObject(rawBody) }.getOrNull() ?: return null
    val run = root.optJSONObject("run")
    val state = root.optJSONObject("state")
    val clearedThrough = if (state != null && state.has("transcriptClearedThrough") && !state.isNull("transcriptClearedThrough")) {
      state.optLong("transcriptClearedThrough", -1L).takeIf { it >= 0L }
    } else null
    return ActionResponseMeta(
      runPhase = run?.optString("phase")?.takeIf(String::isNotEmpty)?.let(::parseRunPhase),
      runStep = run?.let { optStrictString(it, "step") }?.trim()?.takeIf(String::isNotEmpty),
      runReason = run?.let { optStrictString(it, "reason") }?.trim()?.takeIf(String::isNotEmpty),
      nextWakeAt = if (run != null && run.has("nextWakeAt") && !run.isNull("nextWakeAt")) {
        run.optLong("nextWakeAt", -1L).takeIf { it > 0L }
      } else null,
      hasFailedMessage = run?.optJSONObject("failedMessage") != null,
      clearedThrough = clearedThrough,
    )
  }

  private fun optStrictString(obj: JSONObject, key: String): String? {
    if (!obj.has(key) || obj.isNull(key)) return null
    return obj.opt(key) as? String
  }

  private fun parseLeadingObjective(obj: JSONObject?): ConversationObjectiveRef? {
    if (obj == null) return null
    val title = optStrictString(obj, "title")?.trim()?.takeIf(String::isNotEmpty) ?: return null
    val rawId = optStrictString(obj, "id")?.takeIf(String::isNotEmpty)
    return ConversationObjectiveRef(
      id = rawId,
      title = title,
      openableObjectiveId = rawId?.takeIf { !obj.has("kind") && isValidObjectiveId(it) },
    )
  }

  private fun parseReportObjectives(reportObj: JSONObject?, streaming: Boolean = false): List<ConversationObjectiveRef> {
    val arr = reportObj?.optJSONArray("objectives") ?: return emptyList()
    return (0 until arr.length()).mapNotNull { i ->
      val item = arr.optJSONObject(i) ?: return@mapNotNull null
      val goal = parseLeadingObjective(item) ?: return@mapNotNull null
      // Unknown actions are not missing actions. Only the label table decides what to display.
      goal.copy(
        state = if (item.isNull("state")) null else optStrictString(item, "state").orEmpty(),
        openableObjectiveId = if (streaming) null else goal.openableObjectiveId,
      )
    }
  }

  private fun parseInlineReferences(
    raw: String,
    refs: JSONArray?,
  ): Pair<String, List<ConversationMessageSegment>> {
    if (!raw.contains(REF_MARK)) {
      return raw to if (raw.isEmpty()) emptyList() else listOf(ConversationMessageSegment.Text(raw))
    }
    if (refs == null || refs.length() == 0) {
      val cleaned = raw.replace(REF_MARK.toString(), "").trim()
      return cleaned to if (cleaned.isEmpty()) emptyList() else listOf(ConversationMessageSegment.Text(cleaned))
    }

    var markCount = 0
    for (ch in raw) if (ch == REF_MARK) markCount += 1
    val countMatches = markCount == refs.length()

    val segments = ArrayList<ConversationMessageSegment>(markCount * 2 + 1)
    val plain = StringBuilder(raw.length + 16)
    val textRun = StringBuilder()
    var refIdx = 0

    fun flushText() {
      if (textRun.isNotEmpty()) {
        segments.add(ConversationMessageSegment.Text(textRun.toString()))
        textRun.setLength(0)
      }
    }

    for (ch in raw) {
      if (ch == REF_MARK) {
        val refObj = if (refIdx < refs.length()) refs.optJSONObject(refIdx) else null
        refIdx += 1
        val title = refObj?.let { optStrictString(it, "title") }?.trim()?.takeIf(String::isNotEmpty)
        if (title != null) {
          plain.append('@').append(title)
          if (countMatches) {
            val hasKind = refObj.has("kind")
            val kind = if (!hasKind) {
              ConversationReferenceKind.OBJECTIVE
            } else {
              when (refObj.opt("kind")) {
                "peerObjective" -> ConversationReferenceKind.PEER_OBJECTIVE
                "commodore" -> ConversationReferenceKind.COMMODORE
                "plugin" -> ConversationReferenceKind.PLUGIN
                "file" -> ConversationReferenceKind.FILE
                else -> ConversationReferenceKind.UNKNOWN
              }
            }
            val rawId = optStrictString(refObj, "id")?.takeIf(String::isNotEmpty)
            val peerCommodoreId = if (kind == ConversationReferenceKind.PEER_OBJECTIVE) {
              optStrictString(refObj, "commodoreId")?.trim()?.takeIf(String::isNotEmpty)
            } else null
            val openable = when (kind) {
              ConversationReferenceKind.OBJECTIVE -> if (isValidObjectiveId(rawId)) rawId else null
              ConversationReferenceKind.PEER_OBJECTIVE -> if (isValidObjectiveId(rawId) && peerCommodoreId != null) rawId else null
              else -> null
            }
            flushText()
            segments.add(
              ConversationMessageSegment.Reference(
                id = rawId,
                title = title,
                kind = kind,
                openableObjectiveId = openable,
                commodoreId = peerCommodoreId,
              ),
            )
          } else {
            // Marker/reference count mismatch: keep plain text only, never make references openable.
            textRun.append('@').append(title)
          }
        }
      } else {
        plain.append(ch)
        textRun.append(ch)
      }
    }
    flushText()
    return plain.toString() to segments
  }
}

internal object TranscriptMerger {
  fun merge(existing: List<TranscriptEntry>, incoming: List<TranscriptEntry>, clearedThrough: Long): List<TranscriptEntry> {
    if (existing.isEmpty() && incoming.isEmpty()) return emptyList()
    val bySeq = LinkedHashMap<Long, TranscriptEntry>(existing.size + incoming.size)
    for (e in existing) if (e.seq > clearedThrough) bySeq[e.seq] = e
    for (e in incoming) if (e.seq > clearedThrough) bySeq[e.seq] = e
    return bySeq.values.sortedBy { it.seq }
  }
}

internal object ConversationTimelineProjector {
  private const val TIME_GAP_MS = 5L * 60L * 1000L

  private fun mergeArchives(
    report: List<ConversationObjectiveRef>,
    tools: List<TranscriptEntry.ArchivedTool>,
  ): List<ConversationObjectiveRef> {
    if (tools.isEmpty()) return report
    val goals = report.toMutableList()
    val firstIndex = HashMap<String, Int>()
    goals.forEachIndexed { index, goal -> goal.openableObjectiveId?.let { firstIndex.putIfAbsent(it, index) } }
    for (tool in tools) for (target in tool.targets) {
      val id = target.openableObjectiveId ?: continue
      val index = firstIndex.putIfAbsent(id, goals.size)
      if (index == null) goals.add(target)
      else if (goals[index].state == null) goals[index] = goals[index].copy(state = "archive")
    }
    return goals
  }

  fun project(
    entries: List<TranscriptEntry>,
    strings: ConversationStrings,
    locale: Locale,
    liveText: String = "",
    nowMs: Long = System.currentTimeMillis(),
  ): List<ConversationTimelineItem> {
    if (entries.isEmpty() && liveText.isBlank()) return emptyList()

    val delivered = HashSet<Long>()
    val undelivered = HashSet<Long>()
    val requeued = HashSet<Long>()
    val skipped = HashSet<Long>()
    var lastWakeSeq = -1L

    for (e in entries) {
      when (e) {
        is TranscriptEntry.Wake -> {
          if (e.seq > lastWakeSeq) lastWakeSeq = e.seq
          requeued.clear()
        }
        is TranscriptEntry.DeliveryMarker -> when (e.kind) {
          "delivered" -> for (s in e.seqs) {
            delivered.add(s)
            undelivered.remove(s)
            requeued.remove(s)
          }
          "undelivered" -> for (s in e.seqs) {
            undelivered.add(s)
            delivered.remove(s)
            requeued.remove(s)
          }
          "requeued" -> for (s in e.seqs) {
            requeued.add(s)
            undelivered.remove(s)
            delivered.remove(s)
          }
          "skipped" -> for (s in e.seqs) {
            skipped.add(s)
            undelivered.remove(s)
            requeued.remove(s)
          }
        }
        else -> Unit
      }
    }

    val raw = ArrayList<ConversationTimelineItem>(entries.size)
    var lastHuman: Boolean? = null

    val cal = Calendar.getInstance()
    cal.timeInMillis = nowMs
    val todayYear = cal.get(Calendar.YEAR)
    val todayDay = cal.get(Calendar.DAY_OF_YEAR)
    cal.add(Calendar.DAY_OF_YEAR, -1)
    val yesterdayYear = cal.get(Calendar.YEAR)
    val yesterdayDay = cal.get(Calendar.DAY_OF_YEAR)
    val clockFmt = SimpleDateFormat("HH:mm", locale)
    var dateFmt: DateFormat? = null
    val reusableDate = Date()

    fun formatClockFast(ms: Long): String {
      reusableDate.time = ms
      return clockFmt.format(reusableDate)
    }

    fun formatDividerFast(ms: Long, itemYear: Int, itemDay: Int): String {
      val clock = formatClockFast(ms)
      return when {
        itemYear == todayYear && itemDay == todayDay -> clock
        itemYear == yesterdayYear && itemDay == yesterdayDay -> strings.yesterday(clock)
        else -> {
          val fmt = dateFmt ?: DateFormat.getDateInstance(DateFormat.MEDIUM, locale).also { dateFmt = it }
          reusableDate.time = ms
          "${fmt.format(reusableDate)} $clock"
        }
      }
    }

    val pendingArchives = mutableListOf<TranscriptEntry.ArchivedTool>()
    for ((index, e) in entries.withIndex()) {
      // Don't infer an association across a missing turn boundary during backfill.
      if (pendingArchives.isNotEmpty() && index > 0 && entries[index - 1].seq != e.seq - 1) {
        pendingArchives.clear()
      }
      // A turn closed without reply text still owns its archive targets.
      if (pendingArchives.isNotEmpty() && (e is TranscriptEntry.Result || e is TranscriptEntry.ErrorEntry ||
          e is TranscriptEntry.Session || e is TranscriptEntry.Wake)) {
        for (tool in pendingArchives) {
          raw.add(ConversationTimelineItem.MessageBubble(
            anchorKey = "c${tool.seq}", seq = tool.seq, at = tool.at, isHuman = false, text = "",
            isContinuedFromSameSpeaker = lastHuman == false,
            reportObjectives = tool.targets.distinctBy { it.id },
          ))
          lastHuman = false
        }
        pendingArchives.clear()
      }
      when (e) {
        is TranscriptEntry.ArchivedTool -> pendingArchives.add(e)
        is TranscriptEntry.HumanMessage -> {
          val state = when {
            skipped.contains(e.seq) -> MessageDeliveryState.SKIPPED
            undelivered.contains(e.seq) -> MessageDeliveryState.UNDELIVERED
            (e.seq > lastWakeSeq || requeued.contains(e.seq)) && !delivered.contains(e.seq) -> MessageDeliveryState.PENDING
            else -> MessageDeliveryState.NORMAL
          }
          val note = when (state) {
            MessageDeliveryState.SKIPPED -> strings.skipped
            MessageDeliveryState.UNDELIVERED -> strings.undelivered
            MessageDeliveryState.PENDING -> strings.pending
            MessageDeliveryState.NORMAL -> null
          }
          raw.add(
            ConversationTimelineItem.MessageBubble(
              anchorKey = "c${e.seq}",
              seq = e.seq,
              at = e.at,
              isHuman = true,
              text = e.text,
              quotes = e.quotes,
              deliveryState = state,
              deliveryNote = note,
              isContinuedFromSameSpeaker = lastHuman == true,
              leadingObjective = e.leadingObjective,
              segments = e.segments,
              messageId = e.messageId,
              attachments = e.attachments,
            ),
          )
          lastHuman = true
        }
        is TranscriptEntry.CommodoreText -> {
          raw.add(
            ConversationTimelineItem.MessageBubble(
              anchorKey = "c${e.seq}",
              seq = e.seq,
              at = e.at,
              isHuman = false,
              text = e.text,
              isContinuedFromSameSpeaker = lastHuman == false,
              reportObjectives = if (e.text.isBlank()) e.reportObjectives else mergeArchives(e.reportObjectives, pendingArchives),
            ),
          )
          if (e.text.isNotBlank()) pendingArchives.clear()
          lastHuman = false
        }
        is TranscriptEntry.Result -> when (e.outcome) {
          "cancelled" -> {
            raw.add(ConversationTimelineItem.SystemNote("n${e.seq}", e.at, strings.turnStopped, false))
            lastHuman = null
          }
          "error" -> {
            raw.add(ConversationTimelineItem.SystemNote("n${e.seq}", e.at, strings.turnError(e.detail ?: e.error ?: "error"), true))
            lastHuman = null
          }
        }
        is TranscriptEntry.ErrorEntry -> {
          val reason = e.detail ?: e.code
          val text = e.retryAt?.let { strings.errorRetryNote(reason, formatClockFast(it)) } ?: strings.errorNote(reason)
          raw.add(ConversationTimelineItem.SystemNote("n${e.seq}", e.at, text, true))
          lastHuman = null
        }
        is TranscriptEntry.DeliveryMarker -> if (e.kind == "skipped") {
          raw.add(ConversationTimelineItem.SystemNote("n${e.seq}", e.at, strings.skippedNote(e.detail ?: e.code ?: "skipped"), true))
          lastHuman = null
        }
        is TranscriptEntry.Wake, is TranscriptEntry.Session, is TranscriptEntry.Other -> Unit
      }
    }

    val out = ArrayList<ConversationTimelineItem>(raw.size + 8)
    var prevAt: Long? = null
    var prevYear = -1
    var prevDay = -1
    for (item in raw) {
      cal.timeInMillis = item.at
      val itemYear = cal.get(Calendar.YEAR)
      val itemDay = cal.get(Calendar.DAY_OF_YEAR)
      if (prevAt == null || item.at - prevAt >= TIME_GAP_MS || itemYear != prevYear || itemDay != prevDay) {
        out.add(ConversationTimelineItem.TimeDivider("t:${item.anchorKey}", item.at, formatDividerFast(item.at, itemYear, itemDay)))
        out.add(if (item is ConversationTimelineItem.MessageBubble && item.isContinuedFromSameSpeaker) item.copy(isContinuedFromSameSpeaker = false) else item)
      } else {
        out.add(item)
      }
      prevAt = item.at
      prevYear = itemYear
      prevDay = itemDay
    }
    if (liveText.isNotBlank()) {
      val cont = (raw.lastOrNull() as? ConversationTimelineItem.MessageBubble)?.isHuman == false
      out.add(ConversationTimelineItem.MessageBubble("live:stream", Long.MAX_VALUE, nowMs, false, liveText, isContinuedFromSameSpeaker = cont, isStreaming = true))
    }
    return out
  }
}

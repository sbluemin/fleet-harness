package com.dotobokuri.fleet.nativeapp.commanderchat

import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveBoardActionItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

private const val JOURNAL_ENTRY_CAP = 600
private const val JOURNAL_TEXT_CAP = 60_000
private const val VOICED_ACT_WINDOW_MS = 60_000L
private const val VERDICT_RUN_WINDOW_MS = 60_000L
private const val MAX_OBJECTIVE_ACTIONS = 200

private val OBJECTIVE_MESSAGE_TOOLS = setOf(
  "mcp__fleet-objectives__message",
  "mcp__fleet-commander__member_message",
  "mcp__fleet-member__message_commander",
)

private val CRITERIA_VERDICT_KINDS = setOf(
  "criteria-approved",
  "criteria-rejected",
)

private val SESSION_NAME_SHAPED_REGEX = Regex("^objective-[0-9a-f]{6}-(?:cmdr|member-\\d+)$", RegexOption.IGNORE_CASE)
private val UUID_REGEX = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)
private val TARGET_ID_REGEX = Regex("^[A-Za-z0-9_-]{1,128}$")

private val MEMBER_FAILURE_KO_REGEX = Regex(
  "^목표 [0-9a-f-]{36} 구성원 「([^」]+)」\\([0-9a-f-]{36}\\)의 직전 턴은 실패로 끝났습니다\\. 연속 실패 (\\d+)회입니다\\.",
  RegexOption.IGNORE_CASE,
)
private val MEMBER_FAILURE_EN_REGEX = Regex(
  "^The last turn of member \"([^\"]+)\" \\([0-9a-f-]{36}\\) in objective [0-9a-f-]{36} ended in failure\\. Consecutive failures: (\\d+)\\.",
  RegexOption.IGNORE_CASE,
)
private val MEMBER_UNREPORTED_KO_REGEX = Regex(
  "^목표 [0-9a-f-]{36} 구성원 「([^」]+)」\\([0-9a-f-]{36}\\)의 직전 턴은 실패 없이 닫혔지만, 그 턴에서 전달된 메시지가 없습니다\\.",
  RegexOption.IGNORE_CASE,
)
private val MEMBER_UNREPORTED_EN_REGEX = Regex(
  "^The last turn of member \"([^\"]+)\" \\([0-9a-f-]{36}\\) in objective [0-9a-f-]{36} closed without failure, but no message from that turn was delivered\\.",
  RegexOption.IGNORE_CASE,
)

internal data class ChatHumanInputMeta(
  val id: String,
  val targetObjectiveId: String? = null,
  val copy: Boolean = false,
  val via: CommanderMessageVia? = null,
  val authorIsCommodore: Boolean = false,
)

internal sealed interface ChatEventOrigin {
  data class ObjectiveRecord(
    val objectiveId: String,
    val title: String,
    val roster: Boolean = false,
  ) : ChatEventOrigin

  data class Plugin(
    val pluginId: String,
    val humanInput: ChatHumanInputMeta? = null,
  ) : ChatEventOrigin
}

internal data class ChatQueueEntry(
  val id: String,
  val text: String,
  val origin: ChatEventOrigin? = null,
) {
  val isPersonPrompt: Boolean
    get() = origin == null || (origin is ChatEventOrigin.Plugin && origin.humanInput != null)
}

internal sealed interface ChatJournalEventKind {
  data object ReplayStart : ChatJournalEventKind
  data class SnapshotEnd(val turns: Int) : ChatJournalEventKind
  data object Cleared : ChatJournalEventKind
  data class Prompt(
    val isDispatch: Boolean,
    val text: String,
    val isMarkdown: Boolean,
    val attachments: List<CommanderChatAttachment>,
    val origin: ChatEventOrigin?,
  ) : ChatJournalEventKind
  data class TextDelta(val text: String) : ChatJournalEventKind
  data class Text(val text: String) : ChatJournalEventKind
  data class Tool(
    val id: String,
    val name: String,
    val messageSection: String?,
  ) : ChatJournalEventKind
  data class ToolResult(
    val id: String,
    val ok: Boolean,
    val resultText: String,
  ) : ChatJournalEventKind
  data object TurnStart : ChatJournalEventKind
  data class TurnEnd(
    val ok: Boolean,
    val stopped: Boolean,
    val durationMs: Long?,
  ) : ChatJournalEventKind
  data class ErrorEvent(val code: String) : ChatJournalEventKind
  data class QueueSnapshot(val entries: List<ChatQueueEntry>) : ChatJournalEventKind
  data object Ignored : ChatJournalEventKind
}

internal data class ChatJournalRow(
  val seq: Double,
  val at: Long?,
  val event: ChatJournalEventKind,
)

internal data class ParticipantJournalState(
  val entries: List<CommanderTimelineEntry> = emptyList(),
  val draftId: String? = null,
  val truncated: Boolean = false,
  val openTurnId: String? = null,
  val lastClosedTurnId: String? = null,
  val queue: List<ChatQueueEntry> = emptyList(),
  val queueSeen: Map<String, Long> = emptyMap(),
  val cliFailure: CommanderCliFailure? = null,
) {
  companion object {
    val Empty = ParticipantJournalState()
  }
}

internal object ChatJournalParser {
  fun parseRow(rawJson: String): ChatJournalRow? {
    if (rawJson.isBlank()) return null
    val root = try {
      JSONObject(rawJson)
    } catch (_: Exception) {
      return null
    }
    val seq = root.optDouble("seq", Double.NaN)
    if (seq.isNaN() || seq.isInfinite()) return null
    val eventObj = root.optJSONObject("event") ?: return null
    val kind = eventObj.optString("kind").trim()
    if (kind.isEmpty()) return null
    val at = root.optNullableLong("at") ?: eventObj.optNullableLong("at")

    val parsedKind: ChatJournalEventKind = when (kind) {
      "replay-start" -> ChatJournalEventKind.ReplayStart
      "snapshot-end" -> ChatJournalEventKind.SnapshotEnd(turns = eventObj.optInt("turns", 0))
      "cleared" -> ChatJournalEventKind.Cleared
      "dispatch", "turn-inject" -> {
        val text = eventObj.optString("text", "")
        ChatJournalEventKind.Prompt(
          isDispatch = kind == "dispatch",
          text = text,
          isMarkdown = eventObj.optString("format") == "markdown",
          attachments = parseAttachments(eventObj.optJSONArray("attachments")),
          origin = parseOrigin(eventObj.optJSONObject("by")),
        )
      }
      "text-delta" -> {
        val text = eventObj.optString("text", "")
        if (text.isEmpty()) ChatJournalEventKind.Ignored else ChatJournalEventKind.TextDelta(text)
      }
      "text" -> ChatJournalEventKind.Text(eventObj.optString("text", ""))
      "tool" -> {
        val name = eventObj.optString("name").trim()
        val id = eventObj.optString("id").trim()
        if (id.isEmpty() || name !in OBJECTIVE_MESSAGE_TOOLS) {
          ChatJournalEventKind.Ignored
        } else {
          val messageSection = findToolSectionText(eventObj.optJSONObject("toolDetail"), "message")
          ChatJournalEventKind.Tool(id = id, name = name, messageSection = messageSection)
        }
      }
      "tool-result" -> {
        val id = eventObj.optString("id").trim()
        if (id.isEmpty()) {
          ChatJournalEventKind.Ignored
        } else {
          val detailResult = collectToolSectionText(eventObj.optJSONObject("toolDetail"), "result")
          val summary = eventObj.optString("summary", "")
          ChatJournalEventKind.ToolResult(
            id = id,
            ok = eventObj.optBoolean("ok", false),
            resultText = detailResult.ifEmpty { summary },
          )
        }
      }
      "turn-start" -> ChatJournalEventKind.TurnStart
      "turn-end" -> ChatJournalEventKind.TurnEnd(
        ok = eventObj.optBoolean("ok", false),
        stopped = eventObj.optBoolean("stopped", false),
        durationMs = eventObj.optNullableLong("durationMs"),
      )
      "error" -> {
        val code = eventObj.optString("code").trim().ifEmpty { "error" }
        ChatJournalEventKind.ErrorEvent(code)
      }
      "queue" -> {
        val arr = eventObj.optJSONArray("entries")
        val entries = ArrayList<ChatQueueEntry>(arr?.length() ?: 0)
        if (arr != null) {
          for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val qid = item.optString("id").trim()
            if (qid.isEmpty()) continue
            entries.add(
              ChatQueueEntry(
                id = qid,
                text = item.optString("text", ""),
                origin = parseOrigin(item.optJSONObject("by")),
              ),
            )
          }
        }
        ChatJournalEventKind.QueueSnapshot(entries)
      }
      else -> ChatJournalEventKind.Ignored
    }
    return ChatJournalRow(seq = seq, at = at, event = parsedKind)
  }

  private fun parseOrigin(obj: JSONObject?): ChatEventOrigin? {
    if (obj == null) return null
    return when (obj.optString("kind").trim()) {
      "objectiveRecord" -> {
        val objectiveId = obj.optString("objectiveId").trim()
        if (objectiveId.isEmpty()) return null
        val title = obj.optString("title").trim().ifEmpty { objectiveId }
        ChatEventOrigin.ObjectiveRecord(
          objectiveId = objectiveId,
          title = title,
          roster = obj.optBoolean("roster", false),
        )
      }
      "plugin" -> {
        val pluginId = obj.optString("pluginId").trim()
        if (pluginId.isEmpty()) return null
        val humanObj = obj.optJSONObject("humanInput")
        val humanMeta = if (humanObj != null) {
          val id = humanObj.optString("id").trim()
          val rawTarget = if (humanObj.has("targetObjectiveId") && !humanObj.isNull("targetObjectiveId")) {
            humanObj.optString("targetObjectiveId").trim()
          } else {
            null
          }
          val validId = UUID_REGEX.matches(id)
          val validTarget = rawTarget == null || TARGET_ID_REGEX.matches(rawTarget)
          if (validId && validTarget) {
            val via = when (humanObj.optString("act").trim()) {
              "start" -> CommanderMessageVia.START
              "plan" -> CommanderMessageVia.PLAN
              "steer" -> CommanderMessageVia.STEER
              else -> null
            }
            ChatHumanInputMeta(
              id = id,
              targetObjectiveId = rawTarget,
              copy = humanObj.optBoolean("copy", false),
              via = via,
              authorIsCommodore = humanObj.optString("author").trim() == "commodore",
            )
          } else {
            null
          }
        } else {
          null
        }
        ChatEventOrigin.Plugin(pluginId = pluginId, humanInput = humanMeta)
      }
      else -> null
    }
  }

  private fun parseAttachments(array: JSONArray?): List<CommanderChatAttachment> {
    if (array == null || array.length() == 0) return emptyList()
    val out = ArrayList<CommanderChatAttachment>(array.length())
    for (i in 0 until array.length()) {
      val item = array.optJSONObject(i) ?: continue
      val id = item.optString("id").trim()
      val preview = item.optJSONObject("preview")
      val reference = item.optString("reference").trim()
      val quote = item.optJSONObject("quote")
      when {
        id.isNotEmpty() -> out.add(CommanderChatAttachment.Image(id))
        preview != null && preview.optString("id").trim().isNotEmpty() -> {
          out.add(CommanderChatAttachment.Image(preview.optString("id").trim()))
        }
        item.optBoolean("lapsed", false) -> out.add(CommanderChatAttachment.Lapsed)
        reference.isNotEmpty() -> out.add(CommanderChatAttachment.Reference(reference))
        quote != null -> {
          val text = quote.optString("text", "").trim()
          if (text.isNotEmpty()) {
            val label = quote.optString("label", "").trim().takeIf(String::isNotEmpty)
            out.add(CommanderChatAttachment.Quote(text = text, label = label))
          }
        }
      }
    }
    return out
  }

  private fun findToolSectionText(detail: JSONObject?, kind: String): String? {
    val sections = detail?.optJSONArray("sections") ?: return null
    for (i in 0 until sections.length()) {
      val section = sections.optJSONObject(i) ?: continue
      if (section.optString("kind") == kind) {
        return section.optString("text", "")
      }
    }
    return null
  }

  private fun collectToolSectionText(detail: JSONObject?, kind: String): String {
    val sections = detail?.optJSONArray("sections") ?: return ""
    val parts = ArrayList<String>()
    for (i in 0 until sections.length()) {
      val section = sections.optJSONObject(i) ?: continue
      if (section.optString("kind") == kind) {
        val text = section.optString("text", "")
        if (text.isNotEmpty()) parts.add(text)
      }
    }
    return parts.joinToString("\n")
  }

  private fun JSONObject.optNullableLong(key: String): Long? {
    if (!has(key) || isNull(key)) return null
    val raw = opt(key)
    return if (raw is Number) raw.toLong() else null
  }
}

internal object ParticipantJournalReducer {
  fun reduce(
    state: ParticipantJournalState,
    row: ChatJournalRow,
    objectiveId: String,
  ): ParticipantJournalState {
    val event = row.event
    if (event is ChatJournalEventKind.Cleared) return ParticipantJournalState.Empty
    if (event is ChatJournalEventKind.ReplayStart) {
      return if (row.seq > 1.0 && !state.truncated) state.copy(truncated = true) else state
    }
    if (event is ChatJournalEventKind.SnapshotEnd || event is ChatJournalEventKind.Ignored) {
      return state
    }

    val entries = state.entries.toMutableList()
    var draftId = state.draftId
    var openTurnId = state.openTurnId
    var lastClosedTurnId = state.lastClosedTurnId
    var cliFailure = state.cliFailure
    val seqKey = formatSeq(row.seq)
    val entryId = "message:$objectiveId:$seqKey"
    val speaker = objectiveRecordSpeaker(objectiveId)

    fun ensureTurnId(): String = openTurnId ?: "turn:$objectiveId:$seqKey".also { openTurnId = it }

    when (event) {
      is ChatJournalEventKind.Prompt -> {
        if (event.isDispatch) {
          openTurnId = "turn:$objectiveId:$seqKey"
          lastClosedTurnId = null
          cliFailure = null
        }
        val origin = event.origin
        if (origin is ChatEventOrigin.Plugin && origin.humanInput == null) {
          if (event.text.isBlank() && event.attachments.isEmpty()) return state
          val classified = classifyObjectivesPluginNotice(origin.pluginId, event.text)
          entries.add(
            CommanderTimelineEntry.PluginNotice(
              id = entryId,
              at = row.at,
              sourceObjectiveId = objectiveId,
              pluginId = origin.pluginId,
              recipient = speaker,
              text = if (classified.kind == CommanderPluginNoticeKind.GENERIC) event.text else "",
              isMarkdown = classified.kind == CommanderPluginNoticeKind.GENERIC && event.isMarkdown,
              attachments = event.attachments,
              noticeKind = classified.kind,
              memberRole = classified.memberRole,
              consecutiveFailures = classified.consecutiveFailures,
            ),
          )
        } else if (origin is ChatEventOrigin.ObjectiveRecord && origin.roster && origin.objectiveId != objectiveId) {
          return state
        } else {
          val human = (origin as? ChatEventOrigin.Plugin)?.humanInput
          val via = human?.via
          val by: CommanderSpeaker = when {
            human?.authorIsCommodore == true -> CommanderSpeaker(CommanderSpeakerKind.COMMODORE, "Commodore")
            origin is ChatEventOrigin.ObjectiveRecord -> CommanderSpeaker(
              kind = CommanderSpeakerKind.OBJECTIVE_RECORD,
              name = origin.title,
              objectiveId = origin.objectiveId,
            )
            else -> CommanderSpeaker(CommanderSpeakerKind.HUMAN, "Human")
          }
          val text = if (via != null) unquote(event.text) else event.text
          val recipient = when {
            human?.targetObjectiveId != null -> objectiveRecordSpeaker(human.targetObjectiveId)
            via != null -> speaker
            else -> null
          }
          entries.add(
            CommanderTimelineEntry.Message(
              id = if (human != null) "human:${human.id}" else entryId,
              at = row.at,
              sourceObjectiveId = objectiveId,
              seq = row.seq,
              speaker = by,
              recipient = recipient,
              text = text,
              isMarkdown = (event.isMarkdown || by.kind != CommanderSpeakerKind.HUMAN) && via == null,
              isStreaming = false,
              isPending = false,
              isCopied = human?.copy == true,
              via = via,
              humanId = human?.id,
              attachments = event.attachments,
            ),
          )
        }
      }

      is ChatJournalEventKind.TextDelta -> {
        val existingIdx = if (draftId != null) entries.indexOfFirst { it.id == draftId } else -1
        val existing = if (existingIdx >= 0) entries[existingIdx] as? CommanderTimelineEntry.Message else null
        if (existing != null) {
          entries[existingIdx] = existing.copy(text = (existing.text + event.text).take(JOURNAL_TEXT_CAP))
        } else {
          draftId = entryId
          entries.add(
            CommanderTimelineEntry.Message(
              id = entryId,
              at = row.at,
              sourceObjectiveId = objectiveId,
              seq = row.seq,
              speaker = speaker,
              text = event.text.take(JOURNAL_TEXT_CAP),
              isMarkdown = true,
              isStreaming = true,
              turnId = ensureTurnId(),
            ),
          )
        }
      }

      is ChatJournalEventKind.Text -> {
        val existingIdx = if (draftId != null) entries.indexOfFirst { it.id == draftId } else -1
        val existing = if (existingIdx >= 0) entries[existingIdx] as? CommanderTimelineEntry.Message else null
        if (existing != null) {
          entries[existingIdx] = existing.copy(text = event.text, isStreaming = false)
        } else {
          entries.add(
            CommanderTimelineEntry.Message(
              id = entryId,
              at = row.at,
              sourceObjectiveId = objectiveId,
              seq = row.seq,
              speaker = speaker,
              text = event.text,
              isMarkdown = true,
              isStreaming = false,
              turnId = ensureTurnId(),
            ),
          )
        }
        draftId = null
      }

      is ChatJournalEventKind.Tool -> {
        val message = event.messageSection.orEmpty()
        val hasRecipient = message.startsWith("→ ")
        val newlineIdx = message.indexOf('\n')
        val token = if (hasRecipient) {
          (if (newlineIdx < 0) message.substring(2) else message.substring(2, newlineIdx)).trim()
        } else {
          ""
        }
        val recipients = parseRosterAddress(token)?.let(::listOf).orEmpty()
        val body = if (hasRecipient) {
          if (newlineIdx < 0) "" else message.substring(newlineIdx + 1)
        } else {
          message
        }
        entries.add(
          CommanderTimelineEntry.Delegation(
            id = "delegation:$objectiveId:${event.id}",
            at = row.at,
            sourceObjectiveId = objectiveId,
            sender = speaker,
            recipients = recipients,
            text = body,
            turnId = ensureTurnId(),
          ),
        )
      }

      is ChatJournalEventKind.ToolResult -> {
        val targetId = "delegation:$objectiveId:${event.id}"
        val idx = entries.indexOfFirst { it is CommanderTimelineEntry.Delegation && it.id == targetId }
        if (idx < 0) return state
        val current = entries[idx] as CommanderTimelineEntry.Delegation
        entries[idx] = current.copy(result = event.resultText, ok = event.ok)
      }

      is ChatJournalEventKind.TurnStart -> {
        if (openTurnId != null) return state
        openTurnId = "turn:$objectiveId:$seqKey"
        lastClosedTurnId = null
      }

      is ChatJournalEventKind.TurnEnd -> {
        val closedTurn = openTurnId
        for (i in entries.indices) {
          val item = entries[i]
          if (item is CommanderTimelineEntry.Message && item.isStreaming) {
            entries[i] = item.copy(isStreaming = false)
          }
        }
        draftId = null
        openTurnId = null
        lastClosedTurnId = closedTurn
        if (event.ok) {
          cliFailure = null
        } else if (!event.stopped && cliFailure == null) {
          val hasTurnError = closedTurn != null && entries.any {
            it is CommanderTimelineEntry.SessionError && it.turnId == closedTurn
          }
          if (!hasTurnError) {
            entries.add(
              CommanderTimelineEntry.SessionError(
                id = "session-error:$objectiveId:${closedTurn ?: seqKey}",
                at = row.at,
                sourceObjectiveId = objectiveId,
                speaker = speaker,
                code = "turn_failed",
                durationMs = event.durationMs,
                turnId = closedTurn,
              ),
            )
          }
        }
      }

      is ChatJournalEventKind.ErrorEvent -> {
        val targetTurn = openTurnId ?: lastClosedTurnId
        if (event.code == "chat_cli_unavailable" || event.code == "chat_cli_signed_out") {
          val filtered = if (targetTurn != null) {
            entries.filterNot {
              it is CommanderTimelineEntry.SessionError && it.turnId == targetTurn && it.code == "turn_failed"
            }
          } else {
            entries
          }
          return state.copy(
            entries = filtered,
            cliFailure = if (event.code == "chat_cli_unavailable") {
              CommanderCliFailure.MISSING
            } else {
              CommanderCliFailure.SIGNED_OUT
            },
          )
        }
        val existingIdx = if (targetTurn != null) {
          entries.indexOfFirst {
            it is CommanderTimelineEntry.SessionError && it.turnId == targetTurn && it.code == "turn_failed"
          }
        } else {
          -1
        }
        if (existingIdx >= 0) {
          val current = entries[existingIdx] as CommanderTimelineEntry.SessionError
          entries[existingIdx] = current.copy(code = event.code, at = current.at ?: row.at)
        } else {
          entries.add(
            CommanderTimelineEntry.SessionError(
              id = "session-error:$objectiveId:${targetTurn ?: seqKey}:${event.code}",
              at = row.at,
              sourceObjectiveId = objectiveId,
              speaker = speaker,
              code = event.code,
              turnId = targetTurn,
            ),
          )
        }
      }

      is ChatJournalEventKind.QueueSnapshot -> {
        val seen = LinkedHashMap<String, Long>(event.entries.size)
        event.entries.forEachIndexed { index, q ->
          val first = state.queueSeen[q.id] ?: row.at?.plus(index.toLong())
          if (first != null) seen[q.id] = first
        }
        return state.copy(queue = event.entries, queueSeen = seen)
      }

      ChatJournalEventKind.ReplayStart,
      is ChatJournalEventKind.SnapshotEnd,
      ChatJournalEventKind.Cleared,
      ChatJournalEventKind.Ignored,
      -> return state
    }

    // Deduplicate by coordinate ID preserving insertion order (latest update wins).
    val byId = LinkedHashMap<String, CommanderTimelineEntry>(entries.size)
    for (entry in entries) byId[entry.id] = entry
    val unique = byId.values.toList()
    val capped = if (unique.size > JOURNAL_ENTRY_CAP) unique.takeLast(JOURNAL_ENTRY_CAP) else unique
    return state.copy(
      entries = capped,
      draftId = draftId,
      truncated = state.truncated || unique.size > JOURNAL_ENTRY_CAP,
      openTurnId = openTurnId,
      lastClosedTurnId = lastClosedTurnId,
      cliFailure = cliFailure,
    )
  }

  private data class ClassifiedPluginNotice(
    val kind: CommanderPluginNoticeKind,
    val memberRole: String? = null,
    val consecutiveFailures: Int? = null,
  )

  private fun classifyObjectivesPluginNotice(pluginId: String, text: String): ClassifiedPluginNotice {
    if (pluginId != "objectives") return ClassifiedPluginNotice(CommanderPluginNoticeKind.GENERIC)
    val firstLine = text.lineSequence().firstOrNull()?.trim().orEmpty()
    if (firstLine.isEmpty()) return ClassifiedPluginNotice(CommanderPluginNoticeKind.GENERIC)
    val failure = MEMBER_FAILURE_KO_REGEX.find(firstLine) ?: MEMBER_FAILURE_EN_REGEX.find(firstLine)
    if (failure != null) {
      return ClassifiedPluginNotice(
        kind = CommanderPluginNoticeKind.MEMBER_TURN_FAILED,
        memberRole = failure.groupValues[1].trim().takeIf(String::isNotEmpty),
        consecutiveFailures = failure.groupValues[2].toIntOrNull(),
      )
    }
    val unreported = MEMBER_UNREPORTED_KO_REGEX.find(firstLine) ?: MEMBER_UNREPORTED_EN_REGEX.find(firstLine)
    if (unreported != null) {
      return ClassifiedPluginNotice(
        kind = CommanderPluginNoticeKind.MEMBER_TURN_UNREPORTED,
        memberRole = unreported.groupValues[1].trim().takeIf(String::isNotEmpty),
      )
    }
    return ClassifiedPluginNotice(CommanderPluginNoticeKind.GENERIC)
  }

  private fun parseRosterAddress(token: String): CommanderSpeaker? {
    val trimmed = token.trim()
    if (trimmed.isEmpty() || SESSION_NAME_SHAPED_REGEX.matches(trimmed)) return null
    if (trimmed == "commander") {
      return CommanderSpeaker(kind = CommanderSpeakerKind.COMMANDER, name = "Commander")
    }
    if (UUID_REGEX.matches(trimmed)) {
      return CommanderSpeaker(
        kind = CommanderSpeakerKind.OBJECTIVE_RECORD,
        name = trimmed,
        objectiveId = trimmed,
      )
    }
    return CommanderSpeaker(kind = CommanderSpeakerKind.OBJECTIVE_RECORD, name = trimmed)
  }

  private fun unquote(text: String): String =
    text.lineSequence().joinToString("\n") { it.replaceFirst(Regex("^>\\s?"), "") }.trim()

  private fun formatSeq(seq: Double): String {
    val asLong = seq.toLong()
    return if (seq == asLong.toDouble()) asLong.toString() else seq.toString()
  }
}

internal data class BoardProjection(
  val events: List<CommanderTimelineEntry>,
  val truncated: Boolean,
)

internal object CommanderTimelineComposer {
  fun projectBoardEvents(
    objective: ObjectiveItem,
    commodoreDisplayName: String?,
    commanderDisplayName: String = "Commander",
  ): BoardProjection {
    val events = ArrayList<CommanderTimelineEntry>()
    val commodoreSpeaker = CommanderSpeaker(
      kind = CommanderSpeakerKind.COMMODORE,
      name = commodoreDisplayName?.takeIf(String::isNotBlank) ?: "Commodore",
      commodoreId = objective.commodoreId,
    )
    val commanderSpeaker = objective.commanderSpeaker(commanderDisplayName)

    for (entry in objective.memberHistory) {
      events.add(
        CommanderTimelineEntry.MembershipChange(
          id = "membership:${objective.id}:${entry.id}",
          at = entry.at,
          sourceObjectiveId = entry.memberId,
          speaker = CommanderSpeaker(
            kind = CommanderSpeakerKind.MEMBER,
            name = entry.name,
            objectiveId = entry.memberId,
            mark = CommanderSpeakerMark(number = entry.number, toneIndex = (entry.number - 1).coerceAtLeast(0)),
          ),
          joined = entry.kind == "joined",
        ),
      )
    }

    if (objective.addedByCommodore) {
      events.add(
        CommanderTimelineEntry.BoardAction(
          id = "board:${objective.id}:added",
          at = objective.createdAt,
          sourceObjectiveId = objective.id,
          speaker = commodoreSpeaker,
          actionKind = "added",
          text = objective.addedByWhy?.takeIf(String::isNotBlank) ?: objective.title,
        ),
      )
    }

    val actions = objective.actions
    var index = 0
    while (index < actions.size) {
      val first = actions[index]
      var end = index + 1
      if (first.byCommodore && first.kind in CRITERIA_VERDICT_KINDS) {
        while (
          end < actions.size &&
          actions[end].kind == first.kind &&
          actions[end].byCommodore &&
          actions[end].at - actions[end - 1].at <= VERDICT_RUN_WINDOW_MS
        ) {
          end += 1
        }
      }
      val run = actions.subList(index, end)
      index = end
      if (!first.byCommodore) continue
      val words = run.map(::actionWords).filter(String::isNotEmpty)
      val voicedAs = when (first.kind) {
        "steer" -> CommanderMessageVia.STEER
        "commence" -> CommanderMessageVia.START
        "plan" -> CommanderMessageVia.PLAN
        else -> null
      }
      events.add(
        CommanderTimelineEntry.BoardAction(
          id = "board:${objective.id}:${first.id}",
          at = first.at,
          sourceObjectiveId = objective.id,
          speaker = commodoreSpeaker,
          actionKind = first.kind,
          text = if (run.size > 1) words.joinToString("\n") { "- $it" } else words.firstOrNull().orEmpty(),
          voicedAs = voicedAs,
        ),
      )
    }

    val humanAnswers = LinkedHashMap<String, Pair<Long, MutableList<CommanderDecisionAnswerItem>>>()
    for (decision in objective.decisions) {
      val pickedLabels = decision.options
        .filter { it.id in decision.selectedOptionIds }
        .map { it.label.trim() }
        .filter(String::isNotEmpty)
      if (decision.byCommodore) {
        val text = buildList {
          add(decision.questionText)
          addAll(pickedLabels)
          if (decision.answerText.isNotBlank()) add(decision.answerText)
          decision.byWhy?.takeIf(String::isNotBlank)?.let(::add)
        }.joinToString("\n")
        events.add(
          CommanderTimelineEntry.BoardAction(
            id = "board:${objective.id}:${decision.id}",
            at = decision.at,
            sourceObjectiveId = objective.id,
            speaker = commodoreSpeaker,
            actionKind = if (decision.declined) "decline" else "answer",
            text = text,
          ),
        )
      } else {
        val answerText = buildList {
          addAll(pickedLabels)
          if (decision.answerText.isNotBlank()) add(decision.answerText)
        }.joinToString(", ")
        val item = CommanderDecisionAnswerItem(
          header = decision.header,
          question = decision.questionText,
          answer = answerText,
          declined = decision.declined,
        )
        val groupKey = decision.requestId ?: decision.id
        val timestamp = decision.updatedAt ?: decision.at
        val bucket = humanAnswers.getOrPut(groupKey) { timestamp to mutableListOf() }
        bucket.second.add(item)
      }
    }
    for ((groupKey, pair) in humanAnswers) {
      events.add(
        CommanderTimelineEntry.DecisionAnswer(
          id = "decision:${objective.id}:$groupKey",
          at = pair.first,
          sourceObjectiveId = objective.id,
          answers = pair.second.toList(),
        ),
      )
    }

    for (consult in objective.consultations) {
      events.add(
        CommanderTimelineEntry.Delegation(
          id = "consult:${objective.id}:${consult.id}:ask",
          at = consult.at,
          sourceObjectiveId = objective.id,
          sender = commanderSpeaker,
          recipients = listOf(commodoreSpeaker),
          text = consult.question,
          via = CommanderDelegationVia.CONSULT,
        ),
      )
      val reply = consult.reply
      if (reply != null) {
        val isNoAdvice = reply.kind == "no-additional-advice"
        events.add(
          CommanderTimelineEntry.Delegation(
            id = "consult:${objective.id}:${consult.id}:reply",
            at = reply.at,
            sourceObjectiveId = objective.id,
            sender = commodoreSpeaker,
            recipients = listOf(commanderSpeaker),
            text = if (reply.kind == "advice") reply.text.orEmpty() else "",
            via = CommanderDelegationVia.CONSULT_REPLY,
            noAdvice = isNoAdvice,
          ),
        )
      }
    }

    val totalActionCount = objective.actionCounts.values.sum()
    val truncated = objective.memberHistory.size >= MAX_OBJECTIVE_ACTIONS || totalActionCount > objective.actions.size
    return BoardProjection(events = events, truncated = truncated)
  }

  fun compose(
    participants: List<CommanderParticipantState>,
    journals: Map<String, ParticipantJournalState>,
    board: BoardProjection?,
    commodoreDisplayName: String?,
  ): Pair<List<CommanderTimelineEntry>, Boolean> {
    val speakersById = HashMap<String, CommanderSpeaker>(participants.size)
    for (p in participants) {
      val id = p.speaker.objectiveId ?: continue
      speakersById[id] = p.speaker
    }
    val commodoreName = commodoreDisplayName?.takeIf(String::isNotBlank)

    fun renameCommodore(speaker: CommanderSpeaker): CommanderSpeaker =
      if (commodoreName != null && speaker.kind == CommanderSpeakerKind.COMMODORE && speaker.name == "Commodore") {
        speaker.copy(name = commodoreName)
      } else {
        speaker
      }

    fun resolveSpeaker(speaker: CommanderSpeaker): CommanderSpeaker {
      val resolved = if (speaker.kind == CommanderSpeakerKind.HUMAN || speaker.objectiveId == null) {
        speaker
      } else {
        speakersById[speaker.objectiveId] ?: speaker
      }
      return renameCommodore(resolved)
    }

    fun resolveRosterRecipient(hint: CommanderSpeaker): CommanderSpeaker? {
      if (hint.kind == CommanderSpeakerKind.COMMANDER || hint.name.equals("commander", ignoreCase = true)) {
        return participants.firstOrNull { it.speaker.kind == CommanderSpeakerKind.COMMANDER }?.speaker
      }
      if (hint.objectiveId != null && speakersById.containsKey(hint.objectiveId)) {
        return speakersById[hint.objectiveId]
      }
      val byName = participants.filter { it.speaker.name == hint.name }
      return if (byName.size == 1) byName.first().speaker else null
    }

    val entries = LinkedHashMap<String, CommanderTimelineEntry>()
    val pendingMessages = ArrayList<CommanderTimelineEntry.Message>()
    var truncated = board?.truncated == true

    for ((objectiveId, journal) in journals) {
      if (!speakersById.containsKey(objectiveId)) continue
      if (journal.truncated) truncated = true
      pendingMessages.addAll(queuedPrompts(objectiveId, journal))
      for (item in journal.entries) {
        when (item) {
          is CommanderTimelineEntry.Message -> {
            val previous = entries[item.id] as? CommanderTimelineEntry.Message
            if (previous == null || previous.isCopied || !item.isCopied) {
              entries[item.id] = item.copy(
                speaker = resolveSpeaker(item.speaker),
                recipient = item.recipient?.let(::resolveSpeaker),
              )
            }
          }
          is CommanderTimelineEntry.PluginNotice -> {
            entries[item.id] = item.copy(recipient = resolveSpeaker(item.recipient))
          }
          is CommanderTimelineEntry.SessionError -> {
            entries[item.id] = item.copy(speaker = resolveSpeaker(item.speaker))
          }
          is CommanderTimelineEntry.Delegation -> {
            val sender = speakersById[item.sourceObjectiveId] ?: resolveSpeaker(item.sender)
            val resolvedRecipients = item.recipients.mapNotNull(::resolveRosterRecipient)
            val recipients = when {
              resolvedRecipients.isNotEmpty() -> resolvedRecipients
              item.ok == false -> item.recipients.filter { it.name.isNotBlank() }
              else -> emptyList()
            }
            entries[item.id] = item.copy(
              sender = renameCommodore(sender),
              recipients = recipients.map(::renameCommodore),
            )
          }
          else -> entries[item.id] = item
        }
      }
    }

    for (pending in pendingMessages) {
      val previous = entries[pending.id] as? CommanderTimelineEntry.Message
      if (previous != null && !previous.isPending) continue
      if (previous != null && previous.isPending && !previous.isCopied && pending.isCopied) continue
      entries[pending.id] = pending.copy(
        speaker = resolveSpeaker(pending.speaker),
        recipient = pending.recipient?.let(::resolveSpeaker),
      )
    }

    if (board != null) {
      val voicedMessages = entries.values
        .filterIsInstance<CommanderTimelineEntry.Message>()
        .filter { it.via != null && it.at != null }

      for (item in board.events) {
        if (item is CommanderTimelineEntry.BoardAction && item.voicedAs != null && item.at != null) {
          val suppressed = voicedMessages.any { msg ->
            msg.via == item.voicedAs &&
              msg.speaker.kind == item.speaker.kind &&
              msg.at != null &&
              abs(msg.at - item.at) <= VOICED_ACT_WINDOW_MS
          }
          if (suppressed) continue
        }
        val resolved = when (item) {
          is CommanderTimelineEntry.Delegation -> item.copy(
            sender = resolveSpeaker(item.sender),
            recipients = item.recipients.map(::resolveSpeaker),
          )
          is CommanderTimelineEntry.BoardAction -> item.copy(speaker = renameCommodore(item.speaker))
          else -> item
        }
        entries[resolved.id] = resolved
      }
    }

    val sorted = entries.values.sortedWith(
      compareBy<CommanderTimelineEntry>(
        { entry ->
          when {
            entry is CommanderTimelineEntry.Message && entry.isPending && entry.at == null -> Long.MAX_VALUE
            entry.at == null -> Long.MIN_VALUE
            else -> entry.at
          }
        },
        { it.id },
      ),
    )
    return sorted to truncated
  }

  /**
   * Computes mission dock visual states solely in the data layer, matching
   * `runtime/fleet-screen/features/objectives/client/mission-states.ts` (`resolveMissionDockStates`).
   * UI renders these states directly without recomputing dependency/activity logic.
   */
  fun resolveMissionDockStates(
    objective: ObjectiveItem,
    activityForOwner: (String) -> CommanderParticipantActivity,
  ): Map<String, CommanderMissionVisualState> {
    val doneIds = objective.missions.asSequence().filter { it.done }.map { it.id }.toHashSet()
    val membersById = objective.members.associateBy { it.id }
    val activeOwners = HashSet<String>()
    val result = LinkedHashMap<String, CommanderMissionVisualState>(objective.missions.size)

    for (mission in objective.missions) {
      val owner = mission.memberId ?: objective.id
      val baseState = when {
        mission.done -> CommanderMissionVisualState.DONE
        mission.unplaced -> CommanderMissionVisualState.UNPLACED
        mission.prerequisites.all { it in doneIds } -> CommanderMissionVisualState.READY
        else -> CommanderMissionVisualState.BLOCKED
      }

      val resolvedState = if (baseState == CommanderMissionVisualState.READY) {
        val rawActivity = activityForOwner(owner)
        val shownRunning = rawActivity == CommanderParticipantActivity.RUNNING ||
          rawActivity == CommanderParticipantActivity.BACKGROUND
        val shownAwaiting = rawActivity == CommanderParticipantActivity.AWAITING

        if (!activeOwners.contains(owner) && (shownRunning || shownAwaiting)) {
          activeOwners.add(owner)
          if (shownAwaiting) CommanderMissionVisualState.AWAITING else CommanderMissionVisualState.RUNNING
        } else {
          val ownerFailed = if (mission.memberId != null) {
            membersById[mission.memberId]?.failed == true
          } else {
            objective.commanderFailed
          }
          if (ownerFailed) CommanderMissionVisualState.ERROR else CommanderMissionVisualState.READY
        }
      } else {
        baseState
      }
      result[mission.id] = resolvedState
    }
    return result
  }

  private fun queuedPrompts(
    objectiveId: String,
    journal: ParticipantJournalState,
  ): List<CommanderTimelineEntry.Message> {
    if (journal.queue.isEmpty()) return emptyList()
    val floor = journal.entries
      .asSequence()
      .filterIsInstance<CommanderTimelineEntry.Message>()
      .filter { it.speaker.kind == CommanderSpeakerKind.HUMAN && it.at != null }
      .maxOfOrNull { it.at!! }
    var lastAt = floor
    val out = ArrayList<CommanderTimelineEntry.Message>(journal.queue.size)
    for (q in journal.queue) {
      if (!q.isPersonPrompt || q.text.isBlank()) continue
      val seen = journal.queueSeen[q.id]
      val at = when {
        seen == null -> null
        lastAt != null && seen <= lastAt -> lastAt + 1L
        else -> seen
      }
      if (at != null) lastAt = at
      val human = (q.origin as? ChatEventOrigin.Plugin)?.humanInput
      out.add(
        CommanderTimelineEntry.Message(
          id = if (human != null) "human:${human.id}" else "pending:$objectiveId:${q.id}",
          at = at,
          sourceObjectiveId = objectiveId,
          speaker = CommanderSpeaker(CommanderSpeakerKind.HUMAN, "Human"),
          recipient = human?.targetObjectiveId?.let(::objectiveRecordSpeaker),
          text = if (human?.via != null) {
            q.text.lineSequence().joinToString("\n") { it.replaceFirst(Regex("^>\\s?"), "") }.trim()
          } else {
            q.text
          },
          isPending = true,
          isCopied = human?.copy == true,
          via = human?.via,
          humanId = human?.id,
        ),
      )
    }
    return out
  }

  private fun actionWords(action: ObjectiveBoardActionItem): String {
    val words = if (action.kind in CRITERIA_VERDICT_KINDS) {
      action.proposalText ?: action.proposalReason
    } else {
      action.byWhy
    }
    return words.orEmpty().trim()
  }
}

private fun objectiveRecordSpeaker(objectiveId: String): CommanderSpeaker =
  CommanderSpeaker(
    kind = CommanderSpeakerKind.OBJECTIVE_RECORD,
    name = objectiveId,
    objectiveId = objectiveId,
  )

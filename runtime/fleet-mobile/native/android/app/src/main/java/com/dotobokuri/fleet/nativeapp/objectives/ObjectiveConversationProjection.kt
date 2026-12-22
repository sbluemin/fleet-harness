package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.conversation.ConversationMessageSegment
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuote
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuoteCodec
import com.dotobokuri.fleet.nativeapp.conversation.ConversationReferenceKind
import com.dotobokuri.fleet.nativeapp.conversation.TranscriptEntry
import java.text.DateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * Pure Kotlin projection matching web Console's `projectObjectiveConversation`
 * (`runtime/fleet-screen/features/workspace/client/command-board/command-board-conversation.ts`).
 */

internal enum class ObjectiveChatSpeakerKind { HUMAN, COMMODORE, COMMANDER }

internal data class ObjectiveChatSpeaker(
  val kind: ObjectiveChatSpeakerKind,
  val name: String,
  val commodoreId: String? = null,
  val objectiveId: String? = null,
) {
  val key: String get() = "${kind.name}:${commodoreId.orEmpty()}:${objectiveId.orEmpty()}"
}

internal sealed interface ObjectiveChatItem {
  val id: String
  val at: Long

  data class DateDivider(
    override val id: String,
    override val at: Long,
    val label: String,
  ) : ObjectiveChatItem

  data class Line(
    override val id: String,
    override val at: Long,
    val kind: String, // "message" | "ask" | "answer" | "consult" | "reply"
    val speaker: ObjectiveChatSpeaker,
    val text: String,
    val quotes: List<ConversationQuote> = emptyList(),
  ) : ObjectiveChatItem

  data class Decision(
    override val id: String,
    override val at: Long,
    val speaker: ObjectiveChatSpeaker,
    val title: String,
    val answer: String,
    val decision: ObjectiveDecisionItem,
  ) : ObjectiveChatItem
}

internal data class ObjectiveConversationProjection(
  val items: List<ObjectiveChatItem>,
  val decisions: List<ObjectiveChatItem.Decision>,
  val participants: List<ObjectiveChatSpeaker>,
)

internal object ObjectiveConversationProjector {
  fun project(
    objective: ObjectiveItem,
    entries: List<TranscriptEntry>,
    commodoreName: String,
    korean: Boolean,
    askObjectiveIds: Map<String, String> = emptyMap(),
  ): ObjectiveConversationProjection {
    val id = objective.id
    val commodoreId = objective.commodoreId
    val owner = ObjectiveChatSpeaker(
      kind = ObjectiveChatSpeakerKind.COMMODORE,
      name = commodoreName.ifBlank { if (korean) "사령관" else "Commodore" },
      commodoreId = commodoreId,
    )
    val human = ObjectiveChatSpeaker(
      kind = ObjectiveChatSpeakerKind.HUMAN,
      name = if (korean) "사람" else "You",
    )
    val commander = ObjectiveChatSpeaker(
      kind = ObjectiveChatSpeakerKind.COMMANDER,
      name = if (korean) "지휘관" else "Commander",
      objectiveId = id,
    )

    val rawLines = ArrayList<ObjectiveChatItem>()
    val targets = HashMap<String, String>(askObjectiveIds)

    for (entry in entries) {
      when (entry) {
        is TranscriptEntry.HumanMessage -> {
          val parsed = extractObjectiveHumanContent(entry, id)
          if (parsed != null) {
            rawLines.add(
              ObjectiveChatItem.Line(
                id = "c${entry.seq}",
                at = entry.at,
                kind = "message",
                speaker = human,
                text = parsed.first,
                quotes = parsed.second,
              ),
            )
          }
        }
        is TranscriptEntry.CommodoreText -> {
          val matches = if (entry.reportObjectives.isNotEmpty()) {
            entry.reportObjectives.any { it.id == id }
          } else {
            entry.threadObjectiveId == id
          }
          if (matches && entry.text.isNotBlank()) {
            rawLines.add(
              ObjectiveChatItem.Line(
                id = "c${entry.seq}",
                at = entry.at,
                kind = "message",
                speaker = owner,
                text = entry.text.trim(),
              ),
            )
          }
        }
        is TranscriptEntry.AskLogged -> {
          val target = entry.objective?.id ?: targets[entry.askId] ?: entry.threadObjectiveId
          if (target != null) targets[entry.askId] = target
          if (target == id) {
            val askText = buildList {
              if (entry.reason.isNotBlank()) add(entry.reason)
              entry.questions.forEach { q -> if (q.text.isNotBlank()) add(q.text) }
            }.joinToString("\n")
            if (askText.isNotBlank()) {
              rawLines.add(
                ObjectiveChatItem.Line(
                  id = "c${entry.seq}",
                  at = entry.at,
                  kind = "ask",
                  speaker = owner,
                  text = askText,
                ),
              )
            }
          }
        }
        is TranscriptEntry.AskAnswered -> {
          if (targets[entry.askId] == id) {
            val ansText = entry.answers.mapNotNull { ans ->
              val reply = listOfNotNull(
                ans.selected.takeIf { it.isNotEmpty() }?.joinToString(" · "),
                ans.text.takeIf { it.isNotBlank() },
              ).joinToString(" — ").trim()
              if (reply.isEmpty()) null else if (ans.question.isNotBlank()) "${ans.question} → $reply" else reply
            }.joinToString("\n")
            if (ansText.isNotBlank()) {
              rawLines.add(
                ObjectiveChatItem.Line(
                  id = "c${entry.seq}",
                  at = entry.at,
                  kind = "answer",
                  speaker = human,
                  text = ansText,
                ),
              )
            }
          }
        }
        else -> Unit
      }
    }

    for (consultation in objective.consultations) {
      rawLines.add(
        ObjectiveChatItem.Line(
          id = "consult:${consultation.id}",
          at = consultation.at,
          kind = "consult",
          speaker = commander,
          text = consultation.question,
        ),
      )
      val reply = consultation.reply
      if (reply != null) {
        val text = if (reply.kind == "advice" && !reply.text.isNullOrBlank()) {
          reply.text
        } else {
          if (korean) "조언 없음" else "No advice"
        }
        rawLines.add(
          ObjectiveChatItem.Line(
            id = "reply:${consultation.id}",
            at = reply.at,
            kind = "reply",
            speaker = owner,
            text = text,
          ),
        )
      }
    }

    val declinedLabel = if (korean) "답하지 않음" else "Declined"
    for (decision in objective.decisions) {
      val answer = decision.formattedAnswer(declinedLabel)
      val title = firstNonBlankLine(decision.header)
        ?: firstNonBlankLine(answer)
        ?: firstNonBlankLine(decision.questionText)
        ?: decision.questionText.trim()
      val speaker = if (decision.byCommodore) owner else human
      rawLines.add(
        ObjectiveChatItem.Decision(
          id = "decision:${decision.id}",
          at = decision.at,
          speaker = speaker,
          title = title,
          answer = answer,
          decision = decision,
        ),
      )
    }

    rawLines.sortWith(compareBy<ObjectiveChatItem> { it.at }.thenBy { it.id })

    val locale = if (korean) Locale.KOREAN else Locale.ENGLISH
    val dateFormat = DateFormat.getDateInstance(DateFormat.MEDIUM, locale)
    val participants = LinkedHashMap<String, ObjectiveChatSpeaker>()
    val items = ArrayList<ObjectiveChatItem>(rawLines.size + 4)
    val decisions = ArrayList<ObjectiveChatItem.Decision>()
    var lastDayKey: String? = null
    val cal = Calendar.getInstance()

    for (line in rawLines) {
      val speaker = when (line) {
        is ObjectiveChatItem.Line -> line.speaker
        is ObjectiveChatItem.Decision -> line.speaker
        is ObjectiveChatItem.DateDivider -> null
      }
      if (speaker != null) participants[speaker.key] = speaker
      if (line.at > 0L) {
        cal.timeInMillis = line.at
        val dayKey = "${cal.get(Calendar.YEAR)}-${cal.get(Calendar.DAY_OF_YEAR)}"
        if (dayKey != lastDayKey) {
          items.add(
            ObjectiveChatItem.DateDivider(
              id = "date:$dayKey",
              at = line.at,
              label = dateFormat.format(Date(line.at)),
            ),
          )
          lastDayKey = dayKey
        }
      }
      items.add(line)
      if (line is ObjectiveChatItem.Decision) decisions.add(line)
    }

    return ObjectiveConversationProjection(
      items = items,
      decisions = decisions,
      participants = participants.values.toList(),
    )
  }

  private fun extractObjectiveHumanContent(
    entry: TranscriptEntry.HumanMessage,
    objectiveId: String,
  ): Pair<String, List<ConversationQuote>>? {
    val hasSelfRef = entry.segments.any {
      it is ConversationMessageSegment.Reference &&
        it.kind == ConversationReferenceKind.OBJECTIVE &&
        it.id == objectiveId
    }
    if (entry.threadObjectiveId != objectiveId && entry.leadingObjective?.id != objectiveId && !hasSelfRef) {
      return null
    }
    val raw = if (entry.segments.isNotEmpty()) {
      buildString {
        entry.segments.forEachIndexed { idx, seg ->
          when (seg) {
            is ConversationMessageSegment.Text -> append(seg.text)
            is ConversationMessageSegment.Reference -> {
              val isAutoLeadingSelf = idx == 0 &&
                seg.kind == ConversationReferenceKind.OBJECTIVE &&
                seg.id == objectiveId &&
                entry.segments.size > 1
              if (!isAutoLeadingSelf) append("@").append(seg.title)
            }
          }
        }
      }.trim()
    } else {
      val trimmed = entry.text.trim()
      val leadTitle = entry.leadingObjective?.takeIf { it.id == objectiveId }?.title
      if (leadTitle != null && trimmed.startsWith("[$leadTitle]\n")) {
        trimmed.removePrefix("[$leadTitle]\n").trim()
      } else {
        trimmed
      }
    }
    val (body, quotes) = ConversationQuoteCodec.split(raw)
    val cleanBody = body.trim()
    if (cleanBody.isEmpty() && quotes.isEmpty()) return null
    return cleanBody to quotes
  }

  private fun firstNonBlankLine(raw: String?): String? =
    raw?.lineSequence()?.map(String::trim)?.firstOrNull(String::isNotEmpty)
}

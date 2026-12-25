package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.conversation.CommodoreStreamEvent
import com.dotobokuri.fleet.nativeapp.conversation.ConversationJsonParser
import com.dotobokuri.fleet.nativeapp.conversation.ConversationMessageSegment
import com.dotobokuri.fleet.nativeapp.conversation.ConversationObjectiveRef
import com.dotobokuri.fleet.nativeapp.conversation.ConversationReferenceKind
import com.dotobokuri.fleet.nativeapp.conversation.TranscriptAskAnswer
import com.dotobokuri.fleet.nativeapp.conversation.TranscriptAskQuestion
import com.dotobokuri.fleet.nativeapp.conversation.TranscriptEntry
import com.dotobokuri.fleet.nativeapp.profile.ProfileContextTone
import com.dotobokuri.fleet.nativeapp.profile.ProfileContextUsage
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelChip
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelGroup
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelRow
import com.dotobokuri.fleet.nativeapp.ui.home.normalizeSessionModelLabel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Essential contract checks for M4 Android parity:
 * - B-21 & B-04 AgentChat journal parsing, projection, ask/plan truncated guard, and error mapping
 * - B-16 Goal conversation chronological projection (`projectObjectiveConversation`)
 * - B-17 Compact summary formatting
 * - B-18 Session list model display normalization (no raw model IDs)
 * - Roster avatar state mapping & A7/A8 `commodore` `op:"run"` context usage + tone thresholds
 */
class CommanderChatContractTest {

  private fun sampleObjective(
    id: String = "11111111-1111-4111-8111-111111111111",
    commodoreId: String = "cmd-1",
    model: String? = "antigravity--gemini-4-helium",
    effort: String? = "medium",
    doneAt: Long? = null,
    members: List<ObjectiveMemberItem> = emptyList(),
    consultations: List<ObjectiveConsultationItem> = emptyList(),
    decisions: List<ObjectiveDecisionItem> = emptyList(),
  ) = ObjectiveItem(
    id = id,
    commodoreId = commodoreId,
    theaterId = "theater-1",
    title = "Ship M4 parity",
    note = "",
    createdAt = 1_000L,
    boardUpdatedAt = 2_000L,
    dueDate = null,
    today = false,
    archived = false,
    hasSession = true,
    commenced = true,
    planning = false,
    awaitingHandoff = false,
    awaitingReview = false,
    doneAt = doneAt,
    stoppedAt = null,
    commanderStarted = true,
    commanderModel = model,
    commanderEffort = effort,
    hasLivePersonHold = false,
    missions = emptyList(),
    criteria = emptyList(),
    criteriaProposals = emptyList(),
    members = members,
    decisions = decisions,
    results = emptyList(),
    handoff = null,
    consultations = consultations,
  )

  @Test
  fun agentChatJournalProjectsFullPlanTruncatedGuardAndClearedBoundary() {
    val obj = sampleObjective()
    val rawHistory = """
      {
        "entries": [
          {"seq":1,"at":100,"event":{"kind":"dispatch","text":"old message"}},
          {"seq":2,"at":200,"event":{"kind":"cleared"}},
          {"seq":3,"at":300,"event":{"kind":"dispatch","text":"Implement plan","by":{"kind":"plugin","pluginId":"objectives","humanInput":{"id":"22222222-2222-4222-8222-222222222222"}}}},
          {"seq":31,"at":310,"event":{"kind":"dispatch","text":"System update","by":{"kind":"plugin","pluginId":"objectives"}}},
          {"seq":32,"at":320,"event":{"kind":"dispatch","text":"Commodore steer","by":{"kind":"plugin","pluginId":"objectives","humanInput":{"id":"33333333-3333-4333-8333-333333333333","author":"commodore"}}}},
          {"seq":4,"at":350,"event":{"kind":"tool","id":"t1","name":"read_file","detail":"App.kt"}},
          {"seq":5,"at":360,"event":{"kind":"tool-result","id":"t1","ok":true,"summary":"ok"}},
          {"seq":6,"at":400,"event":{"kind":"text-delta","text":"Working "}},
          {"seq":7,"at":410,"event":{"kind":"text-delta","text":"on it"}},
          {"seq":8,"at":500,"event":{"kind":"ask","id":"ask-plan","form":"plan","plan":"# Full Plan\n1. Step A\n2. Step B","truncated":true}}
        ]
      }
    """.trimIndent()

    val parsed = CommanderChatProtocol.parseHistory(rawHistory, obj.id)
    val projection = CommanderChatProjector.project(obj, mapOf(obj.id to parsed), korean = true)

    // Pre-cleared entry must be dropped.
    assertTrue(projection.timeline.none { it is CommanderChatTimelineItem.HumanBubble && it.text == "old message" })
    // Only the person's words and the reply are chat; notices, steers and tool calls stay in the journal.
    assertEquals(
      listOf("Implement plan"),
      projection.timeline.filterIsInstance<CommanderChatTimelineItem.HumanBubble>().map { it.text },
    )
    assertEquals(2, projection.timeline.size)
    assertEquals(listOf("Commodore steer"), projection.commodoreOrders.map { it.text })
    assertTrue(projection.timeline.any { it is CommanderChatTimelineItem.AgentBubble && it.text == "Working on it" })

    assertEquals(1, projection.openAsks.size)
    val ask = projection.openAsks.first()
    assertEquals("plan", ask.form)
    assertEquals("# Full Plan\n1. Step A\n2. Step B", ask.plan)
    assertTrue(ask.truncated)

    // Settling removes from openAsks and records a settled timeline item.
    val settledEntry = CommanderChatProtocol.parseSocketFrame(
      """{"seq":9,"at":600,"event":{"kind":"ask-settled","id":"ask-plan","outcome":"revised"}}""",
      obj.id,
    )
    assertNotNull(settledEntry)
    val afterSettle = CommanderChatProjector.project(obj, mapOf(obj.id to (parsed + settledEntry!!)), korean = true)
    assertTrue(afterSettle.openAsks.isEmpty())
    assertTrue(afterSettle.timeline.any { it is CommanderChatTimelineItem.SettledAskRow && it.ask.outcome == "revised" })
  }

  @Test
  fun hiddenLedgerRowsNeverSwallowOrRepeatAReply() {
    val obj = sampleObjective()
    val rawHistory = """
      {
        "entries": [
          {"seq":1,"at":100,"event":{"kind":"dispatch","text":"Check it"}},
          {"seq":2,"at":110,"event":{"kind":"text-delta","text":"Looking"}},
          {"seq":3,"at":120,"event":{"kind":"tool","id":"t1","name":"Bash","detail":"ls"}},
          {"seq":4,"at":130,"event":{"kind":"tool-result","id":"t1","ok":false,"summary":"boom"}},
          {"seq":5,"at":140,"event":{"kind":"text","text":"Done"}},
          {"seq":6,"at":150,"event":{"kind":"turn-end","ok":true,"answer":"Done"}},
          {"seq":7,"at":200,"event":{"kind":"received","id":"r1","from":"Builder","text":"Report"}},
          {"seq":8,"at":210,"event":{"kind":"turn-start"}},
          {"seq":9,"at":220,"event":{"kind":"tool","id":"t2","name":"Read","detail":"App.kt"}},
          {"seq":10,"at":230,"event":{"kind":"turn-end","ok":true,"answer":"Done"}},
          {"seq":11,"at":300,"event":{"kind":"command","name":"compact"}},
          {"seq":12,"at":310,"event":{"kind":"command-end","ok":false}},
          {"seq":13,"at":400,"event":{"kind":"turn-start"}},
          {"seq":14,"at":410,"event":{"kind":"turn-end","ok":false,"stopped":true}}
        ]
      }
    """.trimIndent()
    val timeline = CommanderChatProjector
      .project(obj, mapOf(obj.id to CommanderChatProtocol.parseHistory(rawHistory, obj.id)), korean = false).timeline

    // The tool still splits the reply around it, and a later turn may say the same words again.
    assertEquals(
      listOf("Looking", "Done", "Done"),
      timeline.filterIsInstance<CommanderChatTimelineItem.AgentBubble>().map { it.text },
    )
    // A failed command and a stopped turn are what the person still needs to know.
    assertEquals(
      listOf("Commander · Command failed" to true, "Commander · Turn stopped" to false),
      timeline.filterIsInstance<CommanderChatTimelineItem.StatusNote>().map { it.text to it.isError },
    )
    assertEquals(6, timeline.size)
  }

  @Test
  fun memberSpeaksOnlyInTurnsThePersonOpenedOrJoined() {
    val member = ObjectiveMemberItem("44444444-4444-4444-8444-444444444444", "Builder", null, "session-1", null, null, failed = false)
    val obj = sampleObjective(members = listOf(member))
    val relay = """"by":{"kind":"plugin","pluginId":"objectives"}"""
    val person = """"by":{"kind":"plugin","pluginId":"objectives","humanInput":{"id":"22222222-2222-4222-8222-222222222222"}}"""
    val everyone = """"by":{"kind":"plugin","pluginId":"objectives","humanInput":{"id":"33333333-3333-4333-8333-333333333333","copy":true}}"""
    val rawHistory = """
      {
        "entries": [
          {"seq":1,"at":10,"event":{"kind":"received","id":"r1","from":"Commander","text":"Start"}},
          {"seq":2,"at":20,"event":{"kind":"turn-start"}},
          {"seq":3,"at":30,"event":{"kind":"text","text":"relay reply"}},
          {"seq":4,"at":40,"event":{"kind":"ask","id":"ask-1","form":"question","questions":[{"question":"Which?","options":[]}]}},
          {"seq":5,"at":50,"event":{"kind":"error","code":"turn_failed"}},
          {"seq":6,"at":60,"event":{"kind":"turn-end","ok":false}},
          {"seq":7,"at":70,"event":{"kind":"dispatch","text":"How far?",$person}},
          {"seq":8,"at":80,"event":{"kind":"turn-start"}},
          {"seq":9,"at":90,"event":{"kind":"text","text":"answer to person"}},
          {"seq":10,"at":100,"event":{"kind":"turn-start"}},
          {"seq":11,"at":110,"event":{"kind":"text","text":"carrier reply"}},
          {"seq":12,"at":120,"event":{"kind":"turn-end","ok":true,"answer":"carrier reply"}},
          {"seq":13,"at":130,"event":{"kind":"dispatch","text":"Host notice",$relay}},
          {"seq":14,"at":140,"event":{"kind":"turn-start"}},
          {"seq":15,"at":150,"event":{"kind":"text","text":"notice reply"}},
          {"seq":16,"at":160,"event":{"kind":"turn-inject","text":"Also this",$person}},
          {"seq":17,"at":170,"event":{"kind":"text","text":"joined reply"}},
          {"seq":18,"at":180,"event":{"kind":"turn-end","ok":true,"answer":"joined reply"}},
          {"seq":19,"at":190,"event":{"kind":"dispatch","text":"Status, everyone",$everyone}},
          {"seq":20,"at":200,"event":{"kind":"turn-start"}},
          {"seq":21,"at":210,"event":{"kind":"text","text":"reply to everyone"}},
          {"seq":22,"at":220,"event":{"kind":"turn-end","ok":true,"answer":"reply to everyone"}}
        ]
      }
    """.trimIndent()
    val projection = CommanderChatProjector
      .project(obj, mapOf(member.id to CommanderChatProtocol.parseHistory(rawHistory, member.id)), korean = false)

    assertEquals(
      listOf("answer to person", "joined reply", "reply to everyone"),
      projection.timeline.filterIsInstance<CommanderChatTimelineItem.AgentBubble>().map { it.text },
    )
    assertEquals(
      listOf("How far?", "Also this", "Status, everyone"),
      projection.timeline.filterIsInstance<CommanderChatTimelineItem.HumanBubble>().map { it.text },
    )
    // Questions and failures reach the person whoever opened the turn.
    assertEquals(listOf("ask-1"), projection.openAsks.map { it.id })
    assertEquals(1, projection.timeline.count { it is CommanderChatTimelineItem.StatusNote && it.isError })
  }

  @Test
  fun broadcastAndCompactResponsesParseDeliveryOutcomesAndCounts() {
    val allMissed = CommanderChatProtocol.parseBroadcastResult(
      """
      {
        "targets": [
          {"targetId": "cmd", "outcome": "failed", "reason": "session_awaiting_input"},
          {"targetId": "m1", "outcome": "skipped"}
        ]
      }
      """.trimIndent().toByteArray(),
    )
    assertTrue(allMissed.allMissed)
    assertEquals(0, allMissed.sentCount)
    assertEquals(2, allMissed.missed.size)
    assertEquals("session_awaiting_input", allMissed.missed.first().reason)

    val partial = CommanderChatProtocol.parseBroadcastResult(
      """
      {
        "targets": [
          {"targetId": "cmd", "outcome": "sent"},
          {"targetId": "m1", "outcome": "skipped"}
        ]
      }
      """.trimIndent().toByteArray(),
    )
    assertFalse(partial.allMissed)
    assertEquals(1, partial.sentCount)
    assertEquals(1, partial.missed.size)

    val compact = CommanderChatProtocol.parseCompactResult(
      """{"requested": 3, "woken": 1, "rejected": 1, "excluded": 2}""".toByteArray(),
    )
    assertEquals(CompactSessionsResult(requested = 3, woken = 1, rejected = 1, excluded = 2), compact)
  }

  @Test
  fun everyQuestionNeedsAnAnswerAndTypedWordsWin() {
    val options = listOf(
      AgentChatQuestionOption(label = "A", description = "하나"),
      AgentChatQuestionOption(label = "B", description = ""),
    )
    val questions = listOf(
      AgentChatQuestion(header = "h", question = "q1", multiSelect = true, options = options),
      AgentChatQuestion(header = "h", question = "q2", multiSelect = false, options = options),
    )
    var draft = CommanderQuestionAskDraft()
    draft = draft.toggle("A", index = 0, multiSelect = true)
    draft = draft.toggle("B", index = 0, multiSelect = true)
    assertFalse(draft.isComplete(questions))
    assertEquals(listOf(1), draft.unansweredIndices(questions))

    draft = draft.toggle("A", index = 1, multiSelect = false)
    draft = draft.toggle("B", index = 1, multiSelect = false)
    assertEquals(listOf("A, B", "B"), draft.values(questions))
    assertTrue(draft.isComplete(questions))
    assertFalse(draft.isOverruledByTyped(1))

    // Typed words replace choices rather than concatenating; choices do not appear active.
    draft = draft.setTyped(" 직접 ", index = 1)
    assertEquals(listOf("A, B", "직접"), draft.values(questions))
    assertTrue(draft.isComplete(questions))
    assertTrue(draft.isOverruledByTyped(1))

    // Whitespace-only typed text falls back to selected choices.
    draft = draft.setTyped("   ", index = 1)
    assertEquals(listOf("A, B", "B"), draft.values(questions))
    assertFalse(draft.isOverruledByTyped(1))
  }

  @Test
  fun objectiveConversationProjectionMatchesChronologicalFilterRules() {
    val goalId = "11111111-1111-4111-8111-111111111111"
    val otherGoalId = "22222222-2222-4222-8222-222222222222"
    val objective = sampleObjective(
      id = goalId,
      consultations = listOf(
        ObjectiveConsultationItem(
          id = "cons-1",
          question = "Need advice?",
          at = 200L,
          missionId = null,
          reply = ObjectiveConsultationReplyItem(kind = "advice", text = "Keep it simple", at = 250L),
        ),
      ),
      decisions = listOf(
        ObjectiveDecisionItem(
          id = "dec-1",
          header = "Scope",
          questionText = "Which scope?",
          options = listOf(ObjectiveDecisionOptionItem("o1", "Minimal", null)),
          selectedOptionIds = listOf("o1"),
          answerText = "",
          declined = false,
          at = 300L,
          updatedAt = null,
        ),
      ),
    )

    val entries = listOf(
      // Matches via threadObjectiveId
      TranscriptEntry.HumanMessage(seq = 1, at = 100L, text = "Follow up on goal", threadObjectiveId = goalId),
      // Unrelated objective — must be excluded
      TranscriptEntry.HumanMessage(seq = 2, at = 120L, text = "Other goal msg", threadObjectiveId = otherGoalId),
      // Matches via inline self-reference (leading self token stripped)
      TranscriptEntry.HumanMessage(
        seq = 3,
        at = 150L,
        text = "@Ship M4 parity check status",
        segments = listOf(
          ConversationMessageSegment.Reference(goalId, "Ship M4 parity", ConversationReferenceKind.OBJECTIVE, goalId),
          ConversationMessageSegment.Text(" check status"),
        ),
      ),
      // Commodore reply matching report objective
      TranscriptEntry.CommodoreText(
        seq = 4,
        at = 180L,
        text = "On track",
        reportObjectives = listOf(ConversationObjectiveRef(goalId, "Ship M4 parity")),
      ),
      // Ask + answer attributed to goal
      TranscriptEntry.AskLogged(
        seq = 5,
        at = 260L,
        askId = "ask-1",
        reason = "Confirm",
        questions = listOf(TranscriptAskQuestion("Proceed?")),
        threadObjectiveId = goalId,
      ),
      TranscriptEntry.AskAnswered(
        seq = 6,
        at = 280L,
        askId = "ask-1",
        answers = listOf(TranscriptAskAnswer("Proceed?", listOf("Yes"), "")),
      ),
    )

    val projected = ObjectiveConversationProjector.project(objective, entries, "Admiral-K", korean = false)
    val nonDate = projected.items.filterNot { it is ObjectiveChatItem.DateDivider }
    assertEquals(8, nonDate.size)
    assertEquals(1, projected.decisions.size)
    assertEquals("Scope", projected.decisions.first().title)
    assertEquals("Minimal", projected.decisions.first().answer)
    // Verify chronological sorting and leading self-ref stripping
    val texts = nonDate.filterIsInstance<ObjectiveChatItem.Line>().map { it.text }
    assertEquals(
      listOf("Follow up on goal", "check status", "On track", "Need advice?", "Keep it simple", "Confirm\nProceed?", "Proceed? → Yes"),
      texts,
    )
  }

  @Test
  fun sessionModelNormalizationHidesRawIdsAndContextRunEventParsesTones() {
    val roster = listOf(
      ProfileModelGroup(
        id = "antigravity",
        label = "Antigravity",
        rows = listOf(
          ProfileModelRow(
            id = "helium",
            label = "Helium",
            modelId = "antigravity--gemini-4-helium",
            defaultEffort = "medium",
            chips = listOf(ProfileModelChip("med", "MED", "medium")),
            fastSupported = false,
            ultrafastSupported = false,
          ),
        ),
      ),
    )
    val obj = sampleObjective(model = "antigravity--gemini-4-helium", effort = "medium")
    val normalized = normalizeSessionModelLabel(obj, roster, korean = true)
    assertEquals("Helium · MED", normalized)
    assertFalse(normalized!!.contains("antigravity--"))

    // Roster avatar states mirror iOS ObjectiveAvatarResolver
    val runningMember = ObjectiveMemberItem("m1", "Builder", null, "session-1", null, null, failed = false)
    val failedMember = ObjectiveMemberItem("m2", "Tester", null, "session-2", null, null, failed = true)
    val freshMember = ObjectiveMemberItem("m3", "Planner", null, null, null, null, failed = false)
    assertEquals("idle", runningMember.memberAvatarState(objectiveDone = false))
    assertEquals("error", failedMember.memberAvatarState(objectiveDone = false))
    assertEquals("fresh", freshMember.memberAvatarState(objectiveDone = false))
    assertEquals("done", runningMember.memberAvatarState(objectiveDone = true))

    // A7/A8 commodore `op: "run"` context parsing and tone thresholds (>= 0.75 warning, >= 0.97 critical)
    val runJson = """
      {
        "op": "run",
        "commodoreId": "cmd-1",
        "run": {
          "phase": "idle",
          "context": {
            "window": 100000,
            "inputTokens": 80000,
            "compactAt": 90000
          }
        }
      }
    """.trimIndent()
    val ev = ConversationJsonParser.parseStreamEvent(runJson) as? CommodoreStreamEvent.RunChanged
    assertNotNull(ev)
    assertNotNull(ev!!.context)
    assertEquals(80, ev.context!!.percent)
    assertEquals(ProfileContextTone.WARNING, ev.context!!.tone)

    val critical = ProfileContextUsage(window = 100_000L, inputTokens = 88_000L, compactAt = 90_000L)
    assertEquals(ProfileContextTone.CRITICAL, critical.tone)
    val unmeasured = ProfileContextUsage(window = 100_000L, inputTokens = 0L)
    assertFalse(unmeasured.isMeasured)
    assertNull(normalizeSessionModelLabel(sampleObjective(model = null), roster, korean = true))
  }
}

package com.dotobokuri.fleet.nativeapp.conversation

import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConversationObjectiveReferenceTest {

  companion object {
    private const val COMMODORE_ID = "00000000-1111-4222-8333-000000000001"
    private const val OBJ_ID_1 = "11111111-2222-4333-8444-555555555555"
    private const val OBJ_ID_2 = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
    private const val PEER_UUID = "99999999-8888-4777-8666-555555555555"
    private const val THREAD_UUID = "77777777-6666-4555-8444-333333333333"
    private const val BLOCK_UUID = "22222222-3333-4444-8555-666666666666"
    private const val MARK = "\uFFFC"
  }

  @Test
  fun leadingObjective_andMixedReferences_preserveIdsKindsOrder_andOnlyKindlessObjectiveIsOpenable() {
    val json = """
      {
        "commodoreId": "$COMMODORE_ID",
        "hasMore": false,
        "clearedThrough": 0,
        "entries": [
          {
            "seq": 1,
            "at": 1000,
            "kind": "message",
            "text": "Check $MARK then $MARK with $MARK and $MARK",
            "objective": { "id": "$OBJ_ID_1", "title": "Parent Goal" },
            "threadObjectiveId": "$THREAD_UUID",
            "references": [
              { "id": "$OBJ_ID_2", "title": "Target Goal" },
              { "id": "$PEER_UUID", "title": "Peer Commodore", "kind": "commodore" },
              { "id": "plug-a/tool", "title": "My Plugin", "kind": "plugin" },
              { "id": "src/a.kt", "title": "a.kt", "kind": "file", "path": "src/a.kt" }
            ]
          }
        ]
      }
    """.trimIndent()

    val page = ConversationJsonParser.parseTranscriptPage(json, COMMODORE_ID)
    val msg = page.entries.single() as TranscriptEntry.HumanMessage

    assertEquals("[Parent Goal]\nCheck @Target Goal then @Peer Commodore with @My Plugin and @a.kt", msg.text)
    assertNotNull(msg.leadingObjective)
    assertEquals(OBJ_ID_1, msg.leadingObjective?.openableObjectiveId)
    assertEquals("Parent Goal", msg.leadingObjective?.title)

    val refs = msg.segments.filterIsInstance<ConversationMessageSegment.Reference>()
    assertEquals(4, refs.size)

    assertEquals(ConversationReferenceKind.OBJECTIVE, refs[0].kind)
    assertEquals(OBJ_ID_2, refs[0].openableObjectiveId)

    // Explicit commodore/plugin/file references are never openable as objectives even with UUID id.
    assertEquals(ConversationReferenceKind.COMMODORE, refs[1].kind)
    assertNull(refs[1].openableObjectiveId)

    assertEquals(ConversationReferenceKind.PLUGIN, refs[2].kind)
    assertNull(refs[2].openableObjectiveId)

    assertEquals(ConversationReferenceKind.FILE, refs[3].kind)
    assertNull(refs[3].openableObjectiveId)
  }

  @Test
  fun sameNameMultipleObjectives_preserveDistinctIdsInOrder_inMessageAndConfirmedReport() {
    val json = """
      {
        "commodoreId": "$COMMODORE_ID",
        "hasMore": false,
        "clearedThrough": 0,
        "entries": [
          {
            "seq": 1,
            "at": 1000,
            "kind": "message",
            "text": "$MARK and $MARK",
            "references": [
              { "id": "$OBJ_ID_1", "title": "Same Title" },
              { "id": "$OBJ_ID_2", "title": "Same Title" }
            ]
          },
          {
            "seq": 2,
            "at": 2000,
            "kind": "text",
            "text": "Updated both objectives.",
            "report": {
              "blockId": "$BLOCK_UUID",
              "objectives": [
                { "id": "$OBJ_ID_2", "title": "Same Title", "state": "added" },
                { "id": "$OBJ_ID_1", "title": "Same Title", "state": "started" }
              ]
            }
          }
        ]
      }
    """.trimIndent()

    val page = ConversationJsonParser.parseTranscriptPage(json, COMMODORE_ID)
    val timeline = ConversationTimelineProjector.project(page.entries, ConversationStrings(Locale.ENGLISH), Locale.ENGLISH)
    val bubbles = timeline.filterIsInstance<ConversationTimelineItem.MessageBubble>()
    assertEquals(2, bubbles.size)

    val humanRefs = bubbles[0].segments.filterIsInstance<ConversationMessageSegment.Reference>()
    assertEquals(listOf(OBJ_ID_1, OBJ_ID_2), humanRefs.map { it.openableObjectiveId })

    val reportRefs = bubbles[1].reportObjectives
    assertEquals(listOf(OBJ_ID_2, OBJ_ID_1), reportRefs.map { it.openableObjectiveId })
    assertEquals(listOf("added", "started"), reportRefs.map { it.state })
    assertFalse(reportRefs.any { it.openableObjectiveId == BLOCK_UUID })
  }

  @Test
  fun malformedReferencesAndMismatchMarkerCount_neverOpen_andPreserveOriginalText() {
    val json = """
      {
        "commodoreId": "$COMMODORE_ID",
        "hasMore": false,
        "clearedThrough": 0,
        "entries": [
          {
            "seq": 1,
            "at": 1000,
            "kind": "message",
            "text": "A $MARK B $MARK C $MARK D $MARK",
            "objective": { "id": "not-a-uuid", "title": "Bad Leading" },
            "references": [
              { "id": "not-a-uuid", "title": "NonUuid" },
              { "id": "", "title": "EmptyId" },
              { "id": "$OBJ_ID_1", "title": "   " },
              { "id": "$OBJ_ID_2", "title": "UnknownKind", "kind": "mystery" }
            ]
          },
          {
            "seq": 2,
            "at": 2000,
            "kind": "message",
            "text": "Mismatch $MARK only one marker",
            "references": [
              { "id": "$OBJ_ID_1", "title": "First" },
              { "id": "$OBJ_ID_2", "title": "Second" }
            ]
          },
          {
            "seq": 3,
            "at": 3000,
            "kind": "text",
            "text": "Report with invalid entries",
            "report": {
              "blockId": "$BLOCK_UUID",
              "objectives": [
                { "id": "plain-id", "title": "Invalid ID" },
                { "id": "$OBJ_ID_1", "title": "  " },
                { "id": "$OBJ_ID_2", "title": "Valid Goal" }
              ]
            }
          }
        ]
      }
    """.trimIndent()

    val page = ConversationJsonParser.parseTranscriptPage(json, COMMODORE_ID)
    val msg1 = page.entries[0] as TranscriptEntry.HumanMessage
    assertEquals("Bad Leading", msg1.leadingObjective?.title)
    assertNull(msg1.leadingObjective?.openableObjectiveId)
    val refs1 = msg1.segments.filterIsInstance<ConversationMessageSegment.Reference>()
    assertTrue(refs1.all { it.openableObjectiveId == null })
    assertTrue(msg1.text.contains("@NonUuid"))
    assertTrue(msg1.text.contains("@EmptyId"))
    assertTrue(msg1.text.contains("@UnknownKind"))

    // Marker count mismatch disables all inline reference opening while preserving text.
    val msg2 = page.entries[1] as TranscriptEntry.HumanMessage
    assertEquals("Mismatch @First only one marker", msg2.text)
    assertTrue(msg2.segments.filterIsInstance<ConversationMessageSegment.Reference>().isEmpty())

    val text3 = page.entries[2] as TranscriptEntry.CommodoreText
    assertEquals(2, text3.reportObjectives.size)
    assertNull(text3.reportObjectives[0].openableObjectiveId)
    assertEquals("Invalid ID", text3.reportObjectives[0].title)
    assertEquals(OBJ_ID_2, text3.reportObjectives[1].openableObjectiveId)
  }

  private fun replies(vararg entries: String): List<ConversationTimelineItem.MessageBubble> {
    val page = ConversationJsonParser.parseTranscriptPage(
      """{"commodoreId":"$COMMODORE_ID","hasMore":false,"clearedThrough":0,"entries":[${entries.joinToString()}]}""",
      COMMODORE_ID,
    )
    return ConversationTimelineProjector.project(page.entries, ConversationStrings(Locale.ENGLISH), Locale.ENGLISH)
      .filterIsInstance<ConversationTimelineItem.MessageBubble>()
  }

  @Test
  fun reportActions_preserveIdentityOrderAndLocalizedMeaning() {
    val actions = listOf(
      Triple("added", "추가됨", "Added"), Triple("planning", "구상 시작", "Plan started"), Triple("started", "시작됨", "Started"),
      Triple("steer", "스티어링", "Steered"), Triple("stop", "중단", "Stopped"), Triple("compact", "문맥 정리", "Compacted"),
      Triple("extend", "확장", "Extended"), Triple("hand_off", "검토로 인계", "Handed to review"),
      Triple("criteria_approve", "기준 승인", "Criteria approved"), Triple("criteria_reject", "기준 거절", "Criteria rejected"),
      Triple("complete", "완료", "Completed"), Triple("reopen", "완료 되돌림", "Reopened"),
      Triple("hand_to_person", "사람에게 넘김", "Handed to you"), Triple("followup_retry", "후속 재시도", "Follow-up retried"),
      Triple("followup_abandon", "후속 포기", "Follow-up abandoned"), Triple("followup_discard", "후속 버림", "Follow-up discarded"),
      Triple("consult_answer", "자문 답변", "Consultation answered"), Triple("decision_update", "결정 기록", "Decision recorded"),
      Triple("edit", "보드 편집", "Edited"), Triple("archive", "보관됨", "Archived"), Triple("restore", "복원됨", "Restored"),
      Triple("merge", "합침", "Merged"),
    )
    val ids = actions.indices.map { if (it % 2 == 0) OBJ_ID_2 else OBJ_ID_1 }
    val targets = actions.indices.joinToString { i ->
      """{"id":"${ids[i]}","title":"Same","state":"${actions[i].first}"}"""
    }
    val reply = replies(
      """{"seq":1,"at":1,"kind":"text","text":"done","report":{"blockId":"r","objectives":[$targets]}}""",
    ).single()
    val goals = reply.reportObjectives
    assertFalse(reply.isStreaming)
    assertEquals(ids, goals.map { it.openableObjectiveId })
    assertEquals(actions.map { it.first }, goals.map { it.state })
    assertEquals(actions.map { "Same · ${it.second}" }, goals.map(ConversationStrings(Locale.KOREAN)::reportObjectiveText))
    assertEquals(actions.map { "Same · ${it.third}" }, goals.map(ConversationStrings(Locale.ENGLISH)::reportObjectiveText))
  }

  @Test
  fun mentionsUnknownActionsAndMalformedStates_keepTheTitleAndTarget() {
    for (state in listOf(null, "null", "42", "{}", "\"archived\"", "\"future\"", "\"edit_title\"", "\" archive \"")) {
      val field = state?.let { ",\"state\":$it" }.orEmpty()
      val reply = replies(
        """{"seq":1,"at":1,"kind":"text","text":"reply","report":{"blockId":"r","objectives":[
          {"id":"$OBJ_ID_1","title":"Only"$field}]}}""",
      ).single()
      val goal = reply.reportObjectives.single()
      assertEquals(OBJ_ID_1, goal.openableObjectiveId)
      assertEquals("Only", ConversationStrings(Locale.KOREAN).reportObjectiveText(goal))
      assertEquals("Only", ConversationStrings(Locale.ENGLISH).reportObjectiveText(goal))
    }
  }

  @Test
  fun legacyArchive_mergesOnlyUnstatedGoalsAndPreservesLaterActions() {
    val goals = replies(
      """{"seq":1,"at":1,"kind":"tool","action":"remove","deletedCount":0,"archived":[
        {"id":"$OBJ_ID_1","title":"Old"},{"id":"$THREAD_UUID","title":"Old"},
        {"id":"$OBJ_ID_2","title":"Old"},{"id":"$BLOCK_UUID","title":"Append"},
        {"id":"$BLOCK_UUID","title":"Duplicate"},{"id":"bad","title":"Invalid"}]}""",
      """{"seq":2,"at":2,"kind":"text","text":"reply","report":{"blockId":"kept","objectives":[
        {"id":"$OBJ_ID_2","title":"New","state":"restore"},{"id":"$OBJ_ID_1","title":"New"},
        {"id":"$THREAD_UUID","title":"Future","state":"future"}]}}""",
    ).single().reportObjectives
    assertEquals(listOf(OBJ_ID_2, OBJ_ID_1, THREAD_UUID, BLOCK_UUID), goals.map { it.openableObjectiveId })
    assertEquals(
      listOf("New · 복원됨", "New · 보관됨", "Future", "Append · 보관됨"),
      goals.map(ConversationStrings(Locale.KOREAN)::reportObjectiveText),
    )
  }

  @Test
  fun legacyArchive_neverCrossesTurnsOrInfersSuccessFromAnActionName() {
    fun tool(fields: String) = """{"seq":1,"at":1,"kind":"tool",$fields,"archived":[{"id":"$OBJ_ID_1","title":"A"}]}"""
    val reply = """{"seq":3,"at":3,"kind":"text","text":"next"}"""
    val middle = """{"seq":2,"at":2,"kind":"thinking"}"""
    val invalid = listOf(
      "\"action\":\"archive\",\"ok\":false", "\"action\":\"remove\",\"deletedCount\":1", "\"action\":\"edit\"",
      "\"action\":\"archive\",\"ok\":\"yes\"", "\"action\":\"remove\",\"deletedCount\":{}",
    )
    for (fields in invalid) {
      assertTrue(replies(tool(fields), middle, reply).single().reportObjectives.isEmpty())
    }
    val archive = tool("\"action\":\"archive\",\"ok\":true")
    assertTrue(replies(archive, reply).single().reportObjectives.isEmpty()) // missing seq could be a turn boundary
    val sameTurn = replies(archive, middle, reply).single()
    assertEquals("archive", sameTurn.reportObjectives.single().state)
    assertEquals("next", sameTurn.text)
    for (kind in listOf("session", "wake", "error", "result")) {
      val rows = replies(archive, """{"seq":2,"at":2,"kind":"$kind"}""", reply)
      assertEquals(listOf(1L, 3L), rows.map { it.seq })
      assertEquals("archive", rows.first().reportObjectives.single().state)
      assertEquals(OBJ_ID_1, rows.first().reportObjectives.single().openableObjectiveId)
      assertTrue(rows.last().reportObjectives.isEmpty())
    }
  }

  @Test
  fun liveTextDelta_doesNotExposeOpenableReportObjectives() {
    val liveJson = """
      {
        "op": "live",
        "commodoreId": "$COMMODORE_ID",
        "live": {
          "kind": "text-delta",
          "text": "Working on it",
          "report": {
            "blockId": "$BLOCK_UUID",
            "objectives": [
              { "id": "$OBJ_ID_1", "title": "Live Goal", "state": "started" }
            ]
          }
        }
      }
    """.trimIndent()

    val event = ConversationJsonParser.parseStreamEvent(liveJson) as CommodoreStreamEvent.LiveTextDelta
    assertEquals("Working on it", event.text)
    val goal = event.reportObjectives.single()
    assertEquals(OBJ_ID_1, goal.id)
    assertEquals("Live Goal · 시작됨", ConversationStrings(Locale.KOREAN).reportObjectiveText(goal))
    assertNull(goal.openableObjectiveId)
  }

  @Test
  fun dispatchOpenObjectiveIfAllowed_enforcesAllActiveFullVerifiedOwnerGuards() {
    val opened = mutableListOf<String>()
    val cb: (String) -> Unit = { opened.add(it) }

    // Happy path
    assertTrue(
      dispatchOpenObjectiveIfAllowed(
        objectiveId = OBJ_ID_1,
        isStreaming = false,
        isActive = true,
        resumed = true,
        historyVerified = true,
        historyEpochMatches = true,
        sessionValid = true,
        isFullAccess = true,
        ownerMatches = true,
        onOpenObjective = cb,
      ),
    )
    assertEquals(listOf(OBJ_ID_1), opened)

    // Every single guard failure blocks callback.
    assertFalse(dispatchOpenObjectiveIfAllowed(OBJ_ID_1, false, true, true, true, true, true, true, true, null))
    assertFalse(dispatchOpenObjectiveIfAllowed(OBJ_ID_1, true, true, true, true, true, true, true, true, cb))
    assertFalse(dispatchOpenObjectiveIfAllowed(OBJ_ID_1, false, false, true, true, true, true, true, true, cb))
    assertFalse(dispatchOpenObjectiveIfAllowed(OBJ_ID_1, false, true, false, true, true, true, true, true, cb))
    assertFalse(dispatchOpenObjectiveIfAllowed(OBJ_ID_1, false, true, true, false, true, true, true, true, cb))
    assertFalse(dispatchOpenObjectiveIfAllowed(OBJ_ID_1, false, true, true, true, false, true, true, true, cb))
    assertFalse(dispatchOpenObjectiveIfAllowed(OBJ_ID_1, false, true, true, true, true, false, true, true, cb))
    assertFalse(dispatchOpenObjectiveIfAllowed(OBJ_ID_1, false, true, true, true, true, true, false, true, cb))
    assertFalse(dispatchOpenObjectiveIfAllowed(OBJ_ID_1, false, true, true, true, true, true, true, false, cb))
    assertFalse(dispatchOpenObjectiveIfAllowed("not-a-uuid", false, true, true, true, true, true, true, true, cb))
    assertFalse(dispatchOpenObjectiveIfAllowed("", false, true, true, true, true, true, true, true, cb))
    assertFalse(dispatchOpenObjectiveIfAllowed(null, false, true, true, true, true, true, true, true, cb))

    assertEquals(listOf(OBJ_ID_1), opened)
  }

  @Test
  fun referenceDocument_serializesCommodoreReferencesEnforcesCapsAndDetectsSlash() {
    val ownedObj = ReferenceCandidate(OBJ_ID_1, "Own Goal", kind = ReferenceCandidateKind.OBJECTIVE, ownerCommodoreId = COMMODORE_ID)
    val peer = ReferenceCandidate(PEER_UUID, "Peer Comm", kind = ReferenceCandidateKind.COMMODORE)
    val peerObj = ReferenceCandidate(OBJ_ID_2, "Peer Goal", kind = ReferenceCandidateKind.PEER_OBJECTIVE, ownerCommodoreId = PEER_UUID)
    val extraEntity = ReferenceCandidate(THREAD_UUID, "Fourth Entity", kind = ReferenceCandidateKind.OBJECTIVE, ownerCommodoreId = COMMODORE_ID)
    val plugin = ReferenceCandidate("plug/tool@mkt", "Tool", kind = ReferenceCandidateKind.PLUGIN)
    val limits = COMMODORE_REFERENCE_LIMITS

    var doc = ReferenceDocument.fromPlainText("Check ")
    doc = doc.startReference().select(ownedObj, limits)
    doc = doc.startReference().select(peer, limits)
    doc = doc.startReference().select(peerObj, limits)
    // 4th entity is blocked by MAX_COMMODORE_ENTITY_REFERENCES = 3
    assertFalse(doc.canSelect(extraEntity, limits))
    // Non-entity plugin is still allowed up to MAX_COMMODORE_REFERENCES = 12
    assertTrue(doc.canSelect(plugin, limits))
    doc = doc.startReference().select(plugin, limits)

    val (wireText, refs) = doc.serializeCommodoreMessage()
    assertEquals(4, wireText.count { it == REFERENCE_MARK })
    assertEquals(
      listOf(
        CommodoreOutgoingReference.OwnedObjective(OBJ_ID_1),
        CommodoreOutgoingReference.Commodore(PEER_UUID),
        CommodoreOutgoingReference.PeerObjective(OBJ_ID_2, PEER_UUID),
        CommodoreOutgoingReference.Plugin("plug/tool@mkt"),
      ),
      refs,
    )

    // Slash command token triggers only at index 0 with no whitespace
    assertEquals(SlashCommandToken("mo", 3), ReferenceDocument.fromPlainText("/mo").slashToken())
    assertNull(ReferenceDocument.fromPlainText("hello /mo").slashToken())
    assertNull(ReferenceDocument.fromPlainText("/model gpt").slashToken())
  }

  @Test
  fun b3AndB4_projectPeerRelayConsultationsReadMediaAsksFallbackAndCliBlocked() {
    val json = """
      {
        "commodoreId": "$COMMODORE_ID",
        "hasMore": false,
        "clearedThrough": 0,
        "entries": [
          {"seq": 1, "at": 1000, "kind": "sent", "messageId": "m1", "to": {"id": "$PEER_UUID", "alias": "서윤"}, "text": "현황 공유", "ok": true},
          {"seq": 2, "at": 2000, "kind": "received", "messageId": "m2", "from": {"id": "$PEER_UUID", "alias": "서윤"}, "text": "확인 완료"},
          {"seq": 3, "at": 3000, "kind": "text", "turnId": "t1", "text": "차트를 봤습니다."},
          {"seq": 4, "at": 3100, "kind": "read-media", "turnId": "t1", "id": "img-1", "recording": false},
          {"seq": 5, "at": 4000, "kind": "ask", "askId": "ask-1", "reason": "진행 방향", "objective": {"id": "$OBJ_ID_1", "title": "모바일"}, "questions": [{"text": "선택?", "options": ["A", "B"], "multiSelect": false}]},
          {"seq": 6, "at": 5000, "kind": "ask-answered", "askId": "ask-1", "answers": [{"question": "선택?", "selected": ["A"], "text": ""}]},
          {"seq": 7, "at": 6000, "kind": "session", "event": "opened", "reason": "fallback:model_off:claude-sonnet"},
          {"seq": 8, "at": 7000, "kind": "message", "text": "실패할 메시지"},
          {"seq": 9, "at": 7100, "kind": "undelivered", "seqs": [8]},
          {"seq": 10, "at": 7200, "kind": "error", "code": "agent_signed_out"}
        ]
      }
    """.trimIndent()
    val page = ConversationJsonParser.parseTranscriptPage(json, COMMODORE_ID)
    val consults = listOf(
      ConversationConsultation(
        id = "c-1",
        objectiveId = OBJ_ID_1,
        objectiveTitle = "모바일",
        question = "기준 확인 부탁",
        askedAt = 2500L,
        replyText = "승인 기준 유지",
        repliedAt = 2600L,
      ),
    )
    val items = ConversationTimelineProjector.project(page.entries, ConversationStrings(Locale.KOREAN), Locale.KOREAN, consultations = consults)

    assertEquals(2, items.filterIsInstance<ConversationTimelineItem.PeerRelayCard>().size)
    assertEquals(2, items.filterIsInstance<ConversationTimelineItem.ConsultationCard>().size)
    assertEquals(1, items.filterIsInstance<ConversationTimelineItem.AskRecordCard>().size)
    assertEquals(1, items.filterIsInstance<ConversationTimelineItem.AskAnswerCard>().size)
    val textBubble = items.filterIsInstance<ConversationTimelineItem.MessageBubble>().first { !it.isHuman }
    assertEquals(1, textBubble.readMedia.size)
    assertTrue(items.filterIsInstance<ConversationTimelineItem.SystemNote>().any { it.text.contains("claude-sonnet") })
    // CLI error suppresses duplicate generic error SystemNote and marks message seq 8 as CLI_BLOCKED
    assertFalse(items.filterIsInstance<ConversationTimelineItem.SystemNote>().any { it.isWarning })
    val blockedHuman = items.filterIsInstance<ConversationTimelineItem.MessageBubble>().first { it.seq == 8L }
    assertEquals(MessageDeliveryState.CLI_BLOCKED, blockedHuman.deliveryState)
    assertEquals(CommodoreCliFailureCause.SIGNED_OUT, ConversationTimelineProjector.trailingCliFailure(page.entries))
  }
}

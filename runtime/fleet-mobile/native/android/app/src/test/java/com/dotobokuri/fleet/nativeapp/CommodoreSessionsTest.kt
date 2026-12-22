package com.dotobokuri.fleet.nativeapp

import com.dotobokuri.fleet.nativeapp.attention.AttentionAccessGrade
import com.dotobokuri.fleet.nativeapp.attention.AttentionDestination
import com.dotobokuri.fleet.nativeapp.attention.AttentionEntry
import com.dotobokuri.fleet.nativeapp.attention.AttentionItemStatus
import com.dotobokuri.fleet.nativeapp.attention.AttentionProjection
import com.dotobokuri.fleet.nativeapp.attention.AttentionRequest
import com.dotobokuri.fleet.nativeapp.attention.AttentionRow
import com.dotobokuri.fleet.nativeapp.attention.AttentionScope
import com.dotobokuri.fleet.nativeapp.attention.AttentionSelection
import com.dotobokuri.fleet.nativeapp.attention.AttentionStoreState
import com.dotobokuri.fleet.nativeapp.attention.rowId
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesResponseParser
import com.dotobokuri.fleet.nativeapp.ui.home.CommodoreSessionsLabels
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeObjectiveTone
import com.dotobokuri.fleet.nativeapp.ui.home.SessionFilter
import com.dotobokuri.fleet.nativeapp.ui.home.SessionReadStore
import com.dotobokuri.fleet.nativeapp.ui.home.commodoreAttentionRows
import com.dotobokuri.fleet.nativeapp.ui.home.sessionSections
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CommodoreSessionsTest {
  @Test fun sessionAttentionStaysOnItsOwner() {
    val login = AttentionScope("local", "person", "generation")
    val owner = CommodoreItem("owner", "Owner", CommodoreStatus.IDLE)
    val other = CommodoreItem("other", "Other", CommodoreStatus.IDLE)
    val boards = listOf(owner, other).map {
      HomeActiveObjectiveItem("${it.id}-op", it.id, it.name, "Op", HomeObjectiveTone.RUNNING, null, 1, waitingParticipant = "${it.id}-op")
    }
    // Description approvals carry no owner on their row; they must still land on their own commodore.
    val requests = listOf(owner, other).flatMap {
      listOf(
        AttentionRequest("${it.id}-ask", it.id, AttentionRequest.Payload.Ask("Next?", emptyList())),
        AttentionRequest("${it.id}-desc", it.id, AttentionRequest.Payload.Description(it.id, "", "new", false)),
      )
    }
    val state = AttentionStoreState(login, AttentionAccessGrade.FULL, true,
      requests.map { AttentionEntry(AttentionSelection(login, it, 1), AttentionItemStatus.PENDING) }, requests, emptyMap(), false, true)
    val projection = AttentionProjection(state, boards, listOf(owner, other), 1, false)
    val mine = commodoreAttentionRows(projection.rows, projection.entries, owner.id)
    assertEquals(projection.rowsFor(owner.id), mine)
    assertEquals(3, mine.size)
  }

  private val saved = mutableMapOf<String, Long>()
  private fun reads() = SessionReadStore(saved::get, saved::putAll)
  private fun SessionReadStore.unread(objective: ObjectiveItem, viewing: Boolean = false) =
    objective.id in unreadIds(listOf(objective), objective.id.takeIf { viewing })
  private fun objective(fields: String = "") = ObjectivesResponseParser.parseStateResponse(
    """{"objectives":[{"id":"a","commodoreId":"owner","title":"Inbox review"$fields}]}""", "owner",
  ).objectives.single()

  private fun consultation(at: Long) = objective(""","consultations":[{"id":"q","question":"Next?","at":$at}]""")
  private fun action(kind: String, by: String = "commodore") =
    objective(""","actions":[{"id":"x","by":{"kind":"$by"},"kind":"$kind","at":22}]""")

  @Test fun onlyNewConsultationsRepliesAndActiveCommodoreActionsAreUnread() {
    val store = reads()
    assertFalse(store.unread(consultation(10)))
    assertTrue(store.unread(consultation(11)))
    assertTrue(store.unread(objective(
      ""","consultations":[{"id":"q","question":"Next?","at":8,"reply":{"kind":"answer","at":12}}]""",
    )))
    assertTrue(store.unread(action("decision")))
    assertFalse(store.unread(action("edit")))
    assertFalse(store.unread(action("mission-reopened")))
    assertFalse(store.unread(action("plan", "commander")))
  }

  @Test fun openingAndContinuingToViewMarkReadWithoutRewinding() {
    val store = reads()
    store.unread(consultation(10))
    assertTrue(store.unread(consultation(12)))
    assertFalse(store.unread(consultation(12), viewing = true))
    assertFalse(store.unread(action("steer"), viewing = true))
    store.unread(consultation(11), viewing = true)
    assertFalse(store.unread(action("steer")))
    assertEquals(22L, saved["a"])
  }

  @Test fun completedObjectiveNeverShowsUnread() {
    val store = reads()
    store.unread(objective())
    assertFalse(store.unread(action("complete").copy(doneAt = 22)))
  }

  @Test fun firstEncounterSeedsServerActivityOrZero() {
    val store = reads()
    assertFalse(store.unread(consultation(7)))
    assertEquals(7L, saved["a"])
    assertFalse(store.unread(objective().copy(id = "b", boardUpdatedAt = 999)))
    assertEquals(0L, saved["b"])
  }

  @Test fun restartingRetainsTheReadCursorAndDetectsLaterActivity() {
    val first = reads()
    first.unread(objective())
    first.unread(consultation(10), viewing = true)
    val restarted = reads()
    assertFalse(restarted.unread(consultation(10)))
    assertTrue(restarted.unread(consultation(11)))
    assertTrue(reads().unread(consultation(11)))
  }

  @Test fun deduplicationUsesTheWholeBoardBeforeSearchAndKeepsUnlistedRequests() {
    val ask = AttentionRequest("ask", "owner", AttentionRequest.Payload.Ask("Review?", emptyList(), "a"))
    val approval = AttentionRequest("approval", "owner", AttentionRequest.Payload.Computer("b", listOf("tool"), emptyList(), 999))
    val rows = listOf(
      AttentionRow(ask.rowId, "Owner", "Question", null, AttentionDestination.Question("owner", ask.id)),
      AttentionRow(approval.rowId, "Owner", "Approval", null, AttentionDestination.Approvals),
      AttentionRow("outside", "Owner", "Question", null, AttentionDestination.Information("owner", "unlisted")),
      AttentionRow("direct", "Direct", "Personal", null, AttentionDestination.Question("owner", "other")),
    )
    val board = listOf(objective(), objective().copy(id = "b"))
    fun render(filter: SessionFilter, query: String = "") = sessionSections(board, rows, listOf(ask, approval), query, filter)
    val all = render(SessionFilter.ALL)
    assertEquals(listOf("outside", "direct"), all.band.map { it.id })
    assertEquals(listOf("a", "b"), all.active.filter { it.waiting }.map { it.objectiveId })
    assertTrue(all.fresh.isEmpty())
    assertEquals(listOf("outside"), render(SessionFilter.WAITING, "  qUesT ").band.map { it.id })
    assertTrue(render(SessionFilter.ALL, "approval").empty)
    assertTrue(render(SessionFilter.ACTIVE).band.isEmpty())
    assertEquals(2, render(SessionFilter.ACTIVE, " INBOX ").active.size)
  }

  @Test fun reviewThenProgressThenRecencyAndIdDetermineActiveOrder() {
    val progressing = objective(""","commenced":true,"missions":[{"id":"1","done":true},{"id":"2"}]""")
    val active = objective().copy(commenced = true, boardUpdatedAt = 100)
    val board = listOf(
      active.copy(id = "c"), active.copy(id = "b"), active.copy(id = "old", boardUpdatedAt = 90),
      progressing, objective().copy(id = "review", awaitingReview = true), objective().copy(id = "fresh"),
      active.copy(id = "done", doneAt = 10), active.copy(id = "recent", doneAt = 12),
    )
    fun render(filter: SessionFilter) = sessionSections(board, emptyList(), emptyList(), "", filter)
    val all = render(SessionFilter.ALL)
    assertEquals(listOf("review", "a", "b", "c", "old"), all.active.map { it.objectiveId })
    assertEquals("fresh", all.fresh.single().objectiveId)
    assertEquals(listOf("recent", "done"), all.done.map { it.objectiveId })
    assertEquals("review", render(SessionFilter.WAITING).active.single().objectiveId)
    assertTrue(render(SessionFilter.ACTIVE).done.isEmpty())
  }

  @Test fun statusLabelDistinguishesReviewFromReplyWait() {
    val review = objective().copy(id = "r", awaitingReview = true)
    val question = objective().copy(id = "q", commenced = true)
    val criteria = objective(""","criteriaProposals":[{"id":"p1","kind":"add","text":"Rule"}],"personHolds":[{"target":"criteria","reason":"Approve","at":1}]""").copy(id = "c")
    val both = objective(""","criteriaProposals":[{"id":"p1","kind":"add","text":"Rule"}],"personHolds":[{"target":"criteria","reason":"Approve","at":1}]""").copy(id = "b", awaitingReview = true)
    val ask = AttentionRequest("ask", "owner", AttentionRequest.Payload.Ask("Answer?", emptyList(), "q"))
    val askRow = AttentionRow(ask.rowId, "Owner", "Question", null, AttentionDestination.Question("owner", ask.id))
    val sections = sessionSections(listOf(review, question, criteria, both), listOf(askRow), listOf(ask), "", SessionFilter.ALL)
    val byId = sections.active.associateBy { it.objectiveId }
    val ko = CommodoreSessionsLabels(korean = true)
    val en = CommodoreSessionsLabels(korean = false)

    assertEquals("검토 대기", ko.state(byId.getValue("r").state))
    assertEquals("Awaiting review", en.state(byId.getValue("r").state))
    assertEquals("응답 대기", ko.state(byId.getValue("q").state))
    assertEquals("Awaiting reply", en.state(byId.getValue("q").state))
    assertEquals("응답 대기", ko.state(byId.getValue("c").state))
    assertEquals("Awaiting reply", en.state(byId.getValue("c").state))
    assertEquals("검토 대기", ko.state(byId.getValue("b").state))
    assertEquals("Awaiting review", en.state(byId.getValue("b").state))
    assertTrue(byId.values.all { it.waiting })
  }
}

package com.dotobokuri.fleet.nativeapp

import com.dotobokuri.fleet.nativeapp.attention.AttentionAccessGrade
import com.dotobokuri.fleet.nativeapp.attention.AttentionEntry
import com.dotobokuri.fleet.nativeapp.attention.AttentionItemStatus
import com.dotobokuri.fleet.nativeapp.attention.AttentionProjection
import com.dotobokuri.fleet.nativeapp.attention.AttentionRequest
import com.dotobokuri.fleet.nativeapp.attention.AttentionScope
import com.dotobokuri.fleet.nativeapp.attention.AttentionSelection
import com.dotobokuri.fleet.nativeapp.attention.AttentionStoreState
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesResponseParser
import com.dotobokuri.fleet.nativeapp.profile.ProfileRunStatus
import com.dotobokuri.fleet.nativeapp.ui.home.CommodoreLogCodec
import com.dotobokuri.fleet.nativeapp.ui.home.CommodoreLogLabels
import com.dotobokuri.fleet.nativeapp.ui.home.CommodoreLogLine
import com.dotobokuri.fleet.nativeapp.ui.home.CommodoreLogWindow
import com.dotobokuri.fleet.nativeapp.ui.home.CommodoreLogWords
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeObjectiveTone
import com.dotobokuri.fleet.nativeapp.ui.home.commodoreAttentionRows
import com.dotobokuri.fleet.nativeapp.ui.home.commodoreLogValue
import com.dotobokuri.fleet.nativeapp.ui.home.commodoreSessionsValue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** The commodore detail's sessions and log rows: what they summarize and that they stay scoped to one commodore. */
class CommodoreSessionsLogTest {
  @Test fun sessionsValueIsScopedToTheCommodoreAndPrefersAttentionThenRunningThenLiveCount() {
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

    val objectives = ObjectivesResponseParser.parseStateResponse(
      """{"objectives":[
        {"id":"run","commodoreId":"owner","title":"Run","commander":{"started":true}},
        {"id":"review","commodoreId":"owner","title":"Review","commander":{"started":true},"awaitingReview":true},
        {"id":"fresh","commodoreId":"owner","title":"Fresh"},
        {"id":"done","commodoreId":"owner","title":"Done","commander":{"started":true},"done":{"at":5}}
      ]}""",
      owner.id,
    ).objectives
    assertEquals("확인 필요 3", commodoreSessionsValue(mine.size, objectives, korean = true))
    assertEquals("In progress 1", commodoreSessionsValue(0, objectives, korean = false))
    assertEquals("2개", commodoreSessionsValue(0, objectives.filter { it.id != "run" }, korean = true))
    assertNull(commodoreSessionsValue(0, objectives.filter { it.id == "done" }, korean = true))
    // Needs-you does not wait for the board: it shows while the board is loading or failed.
    assertEquals("Needs you 2", commodoreSessionsValue(2, emptyList(), korean = false))
  }

  @Test fun logValueFollowsRunStateAndTheLedgerStaysOnItsOwner() {
    fun run(phase: String, wake: Long? = null, actions: Int = 4) = ProfileRunStatus(phase, null, null, wake, 1, 0.0, actions)
    val clock = { at: Long -> "t$at" }
    assertEquals("판단 중", commodoreLogValue(run("turn"), true, clock))
    assertEquals("error", commodoreLogValue(run("error"), false, clock))
    assertEquals("t9 재시도", commodoreLogValue(run("retrying", 9), true, clock))
    assertEquals("handled 4", commodoreLogValue(run("retrying"), false, clock))
    assertNull(commodoreLogValue(run("idle", actions = 0), true, clock))
    assertNull(commodoreLogValue(null, true, clock))

    val page = CommodoreLogCodec.decode(
      """{"commodoreId":"owner","hasMore":true,"clearedThrough":0,"entries":[
        {"kind":"wake","seq":3,"at":1,"reasons":["message","review:2"]},
        {"kind":"thinking","seq":4,"at":1,"text":"hidden"},
        {"kind":"tool","seq":5,"at":1,"name":"mcp__fleet-commodore__objective_manage","action":"add","objectiveId":"op","title":"Op"},
        {"kind":"error","seq":6,"at":1,"code":"rate_limited","retryAt":9}
      ]}""",
      "owner",
    )
    assertEquals(listOf(3L, 5L, 6L), page.lines.map { it.seq })
    assertEquals(3L to 6L, page.oldestSeq to page.newestSeq)
    // The web's words, not transcript identifiers.
    val ko = CommodoreLogLabels(korean = true)
    assertEquals("깨어남 · 사람의 메시지 · 검토 대기 2", ko.wake((page.lines[0] as CommodoreLogLine.Wake).reasons))
    val tool = page.lines[1] as CommodoreLogLine.Tool
    assertEquals("op", tool.objective?.objectiveId)
    assertEquals("보드" to "목표 추가 · Op", CommodoreLogWords.toolLabel(tool.name, true) to ko.toolDetail(tool))
    assertTrue(ko.failure(page.lines[2] as CommodoreLogLine.Failure).startsWith("오류 · 요청 한도 · "))
    assertThrows(FleetException::class.java) { CommodoreLogCodec.decode("""{"commodoreId":"other","entries":[]}""", "owner") }
  }

  @Test fun logWindowHonorsClearsGapsAndStaleOlderPages() {
    fun entries(vararg seqs: Long) = seqs.joinToString(",") { """{"kind":"text","seq":$it,"at":1,"text":"t$it"}""" }
    fun page(cleared: Long, hasMore: Boolean, vararg seqs: Long) =
      CommodoreLogCodec.decode("""{"commodoreId":"o","hasMore":$hasMore,"clearedThrough":$cleared,"entries":[${entries(*seqs)}]}""", "o")
    val first = CommodoreLogWindow.of(page(0, true, 10, 11, 12))

    // An older page for this window stitches below; duplicates and lines above the floor are not doubled.
    val older = first.older(page(0, false, 8, 9, 10, 11), first.epoch)
    assertEquals(listOf(8L, 9L, 10L, 11L, 12L), older.lines.map { it.seq })
    assertEquals(false, older.hasMore)

    // A clear on another device hides everything through its boundary, and nothing older is offered.
    val cleared = older.latest(page(11, true, 12, 13))
    assertEquals(listOf(12L, 13L), cleared.lines.map { it.seq })
    assertEquals(false, cleared.hasMore)

    // A reconnect that missed more than a page restarts the window; an older answer for the old one is dropped.
    val gapped = first.latest(page(0, true, 70, 71))
    assertEquals(listOf(70L, 71L), gapped.lines.map { it.seq })
    assertTrue(gapped.epoch != first.epoch)
    assertEquals(gapped, gapped.older(page(0, true, 8, 9), first.epoch))
  }
}

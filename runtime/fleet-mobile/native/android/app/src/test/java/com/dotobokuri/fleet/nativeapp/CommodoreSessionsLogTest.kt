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
import com.dotobokuri.fleet.nativeapp.ui.home.CommodoreLogCodec
import com.dotobokuri.fleet.nativeapp.ui.home.CommodoreLogLine
import com.dotobokuri.fleet.nativeapp.ui.home.CommodoreLogWindow
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeObjectiveTone
import com.dotobokuri.fleet.nativeapp.ui.home.commodoreAttentionRows
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class CommodoreSessionsLogTest {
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

  @Test fun ledgerRejectsForeignPagesAndKeepsHistoryBoundaries() {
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
    val tool = page.lines[1] as CommodoreLogLine.Tool
    assertEquals("op", tool.objective?.objectiveId)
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

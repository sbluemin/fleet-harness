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
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeObjectiveTone
import com.dotobokuri.fleet.nativeapp.ui.home.commodoreAttentionRows
import org.junit.Assert.assertEquals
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
}

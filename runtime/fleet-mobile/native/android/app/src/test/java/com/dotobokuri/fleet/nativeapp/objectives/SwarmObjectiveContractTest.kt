package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.admiral.collectAsks
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveAuthorityContext
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveRecordsApi
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveRecordsRequest
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.conversation.objectiveChange
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectivesCodec
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SwarmObjectiveContractTest {

  private fun sampleObjective(
    executionMode: String?,
    commanderStarted: Boolean = true,
    commenced: Boolean = true,
    awaitingHandoff: Boolean = false,
    awaitingReview: Boolean = false,
    doneAt: Long? = null,
    stoppedAt: Long? = null,
  ): ObjectiveItem = ObjectiveItem(
    id = "00000000-0000-4000-8000-000000000001",
    commodoreId = "cmd-1",
    theaterId = "th-1",
    title = "Swarm test objective",
    note = "",
    createdAt = 1_000L,
    boardUpdatedAt = 2_000L,
    dueDate = null,
    today = false,
    archived = false,
    hasSession = true,
    commenced = commenced,
    planning = false,
    awaitingHandoff = awaitingHandoff,
    awaitingReview = awaitingReview,
    doneAt = doneAt,
    stoppedAt = stoppedAt,
    commanderStarted = commanderStarted,
    commanderModel = null,
    commanderEffort = null,
    hasLivePersonHold = false,
    missions = emptyList(),
    criteria = emptyList(),
    criteriaProposals = emptyList(),
    members = emptyList(),
    decisions = emptyList(),
    results = emptyList(),
    handoff = null,
    executionMode = executionMode,
  )

  @Test
  fun swarmVisibilityMatchesOnlyExactSwarmString() {
    assertTrue(isSwarmExecutionMode("swarm"))
    assertFalse(isSwarmExecutionMode("solo"))
    assertFalse(isSwarmExecutionMode("members"))
    assertFalse(isSwarmExecutionMode(null))
    assertFalse(isSwarmExecutionMode(""))
    assertFalse(isSwarmExecutionMode("SWARM"))
    assertFalse(isSwarmExecutionMode("custom"))
  }

  @Test
  fun swarmHidesPlanHandOffAndExtendWhilePreservingOtherActionsAndRestoresOnPromotion() {
    val swarmReview = sampleObjective(
      executionMode = "swarm",
      awaitingHandoff = true,
      awaitingReview = true,
    )
    val swarmActions = swarmReview.allowedDetailActions()
    assertTrue(swarmReview.isSwarm)
    assertFalse(swarmActions.showPlan)
    assertFalse(swarmActions.showHandOff)
    assertFalse(swarmActions.showExtend)
    assertTrue(swarmActions.showSteer)
    assertTrue(swarmActions.showComplete)
    assertTrue(swarmActions.showStop)
    assertTrue(swarmActions.showEdit)

    val swarmDone = sampleObjective(executionMode = "swarm", doneAt = 3_000L)
    val swarmDoneActions = swarmDone.allowedDetailActions()
    assertFalse(swarmDoneActions.showExtend)
    assertFalse(swarmDoneActions.showPlan)
    assertTrue(swarmDoneActions.showReopen)

    val swarmStopped = sampleObjective(executionMode = "swarm", stoppedAt = 2_500L)
    assertTrue(swarmStopped.isStopped)
    assertTrue(swarmStopped.allowedDetailActions().showCommenceOrResume)

    // Live promotion from swarm -> solo / members restores Plan, Hand Off, and Extend immediately.
    val promotedSolo = swarmReview.copy(executionMode = "solo")
    val soloActions = promotedSolo.allowedDetailActions()
    assertFalse(promotedSolo.isSwarm)
    assertTrue(soloActions.showPlan)
    assertTrue(soloActions.showHandOff)
    assertTrue(soloActions.showExtend)

    val promotedDone = swarmDone.copy(executionMode = "members")
    assertTrue(promotedDone.allowedDetailActions().showExtend)
  }

  @Test
  fun decodesExecutionModeAcrossHomeBoardReviewRetroWsArchiveAndAdmiral() = runBlocking {
    val objId = "11111111-1111-4111-8111-111111111111"
    val stateJson = """
      {
        "objectives": [
          {
            "id": "$objId",
            "commodoreId": "cmd-1",
            "theaterId": "th-1",
            "title": "Build swarm view",
            "recorded": true,
            "commenced": true,
            "commander": {"started": true},
            "executionMode": "swarm",
            "createdAt": 1000,
            "boardUpdatedAt": 2000
          }
        ]
      }
    """.trimIndent()

    val decodedHome = HomeActiveObjectivesCodec.decodeAll(stateJson.toByteArray(), "cmd-1", "Alpha")
    assertEquals("swarm", decodedHome.active.single().executionMode)
    assertEquals("swarm", decodedHome.remoteControlBoards.single().executionMode)

    val parsedBoard = ObjectivesResponseParser.parseStateResponse(stateJson.toByteArray(), "cmd-1")
    assertTrue(parsedBoard.objectives.single().isSwarm)

    // BoardReview ask parsing
    val askJson = """
      {
        "commodoreId": "cmd-1",
        "state": {
          "asks": [
            {
              "id": "ask-1",
              "at": 5000,
              "objectiveId": "$objId",
              "reason": "Confirm",
              "questions": [{"text": "Proceed?"}]
            }
          ]
        },
        "asks": {
          "objectives": {
            "$objId": {"title": "Build swarm view", "executionMode": "swarm"}
          }
        }
      }
    """.trimIndent()
    val asks = parseBoardAsks(askJson, "cmd-1")
    assertEquals("swarm", asks.single().executionMode)

    // RetroSource parsing
    val retroObj = JSONObject(
      """
      {
        "id": "$objId",
        "commodoreId": "cmd-1",
        "title": "Past swarm goal",
        "archived": false,
        "executionMode": "swarm",
        "handoff": {
          "by": "commander",
          "at": 100,
          "retrospective": {
            "fellShort": [{"point": "Missed check", "ifOnly": "Run check earlier"}]
          }
        }
      }
      """.trimIndent(),
    )
    val retro = resolveRetroSource(
      ObjectiveSelectionKey("cmd-1", "22222222-2222-4222-8222-222222222222"),
      listOf(RetrospectiveRef(sourceObjectiveId = objId, handoffAt = 100L, index = 0)),
      retroObj,
    )
    assertTrue(retro is RetroSource.Found)
    assertEquals("swarm", (retro as RetroSource.Found).executionMode)

    // WS objectives:objective event parsing (upsert & remove)
    val wsUpsert = objectiveChange(
      JSONObject(
        """
        {
          "commodoreId": "cmd-1",
          "objectiveId": "$objId",
          "op": "upsert",
          "objective": {"id": "$objId", "commodoreId": "cmd-1", "executionMode": "swarm"}
        }
        """.trimIndent(),
      ),
    )
    assertEquals("swarm", wsUpsert?.executionMode)
    val wsRemove = objectiveChange(
      JSONObject(
        """
        {
          "commodoreId": "cmd-1",
          "objectiveId": "$objId",
          "op": "remove",
          "objective": {"id": "$objId", "commodoreId": "cmd-1", "executionMode": "swarm"}
        }
        """.trimIndent(),
      ),
    )
    assertNull(wsRemove?.executionMode)

    // ArchiveRecordsApi parsing (palette, active, snapshot, finished)
    val auth = ArchiveAuthorityContext(
      consoleId = "con-1",
      accountKey = "acc-1",
      loginGeneration = 1L,
      hasFullAccess = true,
      isConnected = true,
      knownCommodoreIds = setOf("cmd-1"),
    )
    val api = ArchiveRecordsApi(
      identity = auth.identity,
      context = { auth },
      refreshObjectives = {},
      refreshSnapshot = {},
      send = { req ->
        val payload = when (req.path) {
          "/api/v1/objectives/palette-search" ->
            """{"objectives":[{"id":"$objId","commodoreId":"cmd-1","title":"Palette Swarm","done":false,"archived":false,"executionMode":"swarm"}]}"""
          "/api/v1/objectives/records" ->
            """{"objectiveRecords":[{"id":"$objId","commodoreId":"cmd-1","title":"Active Swarm","executionMode":"swarm","ts":{"updatedAt":1234}}]}"""
          "/api/v1/objectives/records/archive" ->
            """{"revision":1,"total":1,"entries":[{"rootObjectiveId":"$objId","location":"archived","archivedAt":5678,"objectiveRecord":{"id":"$objId","commodoreId":"cmd-1","title":"Archived Swarm","theaterId":"th-1","executionMode":"swarm"}}]}"""
          "/api/v1/objectives/finished" ->
            """{"objectives":[{"id":"$objId","commodoreId":"cmd-1","title":"Finished Swarm","archived":true,"done":{"at":9999},"executionMode":"swarm"}]}"""
          else -> "{}"
        }
        ConsoleJSONResponse(200, payload.toByteArray())
      },
    )
    assertEquals("swarm", api.paletteSearch("cmd-1", "ko", "Swarm").single().executionMode)
    assertEquals("swarm", api.activeRecords().single().executionMode)
    assertEquals("swarm", api.snapshot().entries.single().executionMode)
    assertEquals("swarm", api.finished("cmd-1", emptySet()).single().executionMode)

    // Admiral collectAsks parsing (objectives[] and single objectiveExecutionMode fallback)
    val admiralRow = JSONObject(
      """
      {
        "id": "del-1",
        "commodoreId": "cmd-1",
        "commodoreAlias": "Alpha",
        "objectiveId": "$objId",
        "objectiveTitle": "Single Swarm",
        "objectiveExecutionMode": "swarm",
        "openAsks": [
          {
            "id": "ask-a",
            "reason": "Check",
            "questions": [{"id": "q1", "text": "Continue?", "options": [{"id": "o1", "label": "Yes"}]}]
          }
        ]
      }
      """.trimIndent(),
    )
    assertEquals("swarm", collectAsks(listOf(admiralRow)).single().objectiveExecutionMode)
  }
}

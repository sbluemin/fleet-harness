package com.dotobokuri.fleet.nativeapp.attention

import com.dotobokuri.fleet.nativeapp.admiral.collectAsks
import org.json.JSONObject
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeObjectiveTone
import com.dotobokuri.fleet.nativeapp.ui.home.homeAvatarState
import com.dotobokuri.fleet.nativeapp.remote.RemoteFeed
import com.dotobokuri.fleet.nativeapp.remote.decode
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AttentionTest {
  @Test fun admiralTaskForceDecisionKeepsAskingOwnerAndRequiresAllAnswers() {
    val delegation = JSONObject("""
      {"id":"d1","commodoreId":"lead","taskforceId":"room","openAsks":[
        {"id":"a1","commodoreId":"member","questions":[
          {"id":"q1","multiSelect":true,"options":[{"id":"a"},{"id":"b"}]},
          {"id":"q2","options":[]}
        ]}
      ]}
    """)
    val ask = collectAsks(listOf(delegation)).single()
    assertEquals("member", ask.owner)
    val choices = AttentionAnswer("q1", listOf("a", "b"), "")
    assertNull(ask.answerBody(AttentionDecision.Answers(listOf(choices))))
    val body = requireNotNull(ask.answerBody(AttentionDecision.Answers(listOf(
      choices, AttentionAnswer("q2", emptyList(), "  done  "),
    ))))
    assertEquals(setOf("delegationId", "askId", "answers"), body.keys().asSequence().toSet())
    assertEquals("d1", body.getString("delegationId"))
    assertEquals("a1", body.getString("askId"))
    assertEquals(2, body.getJSONArray("answers").getJSONObject(0).getJSONArray("selectedOptionIds").length())
    assertEquals("  done  ", body.getJSONArray("answers").getJSONObject(1).getString("text"))
    assertTrue(collectAsks(listOf(delegation.put("excludedAt", 1))).isEmpty())
  }

  @Test fun homeProjectsValidatedMemberAskAndReviewWithoutInventingAnApproval() {
    val login = AttentionScope("local", "person", "generation")
    val owner = CommodoreItem("owner", "Owner", CommodoreStatus.IDLE)
    val board = HomeActiveObjectiveItem("root", owner.id, owner.name, "Review", HomeObjectiveTone.AWAITING, null, 1,
      memberRoles = mapOf("member" to "Designer"), needsReview = true)
    val ask = AttentionRequest("ask", owner.id, AttentionRequest.Payload.Ask("Next?", emptyList()))
    val use = AttentionRequest("request", owner.id, AttentionRequest.Payload.Computer(board.id, listOf("tool"), listOf("member"), 50))
    val items = listOf(ask, use).map { AttentionEntry(AttentionSelection(login, it, 1), AttentionItemStatus.PENDING) }
    val state = AttentionStoreState(login, AttentionAccessGrade.FULL, true, items, listOf(ask, use), emptyMap(), false, true)
    val projection = AttentionProjection(state, listOf(board.withWaitingSessions(setOf("member"))), listOf(owner), 1, true)
    assertEquals(listOf(AttentionDestination.Approvals,
      AttentionDestination.Question(owner.id, ask.id), AttentionDestination.Information(owner.id, board.id)),
      projection.rows.map { it.destination })
    assertEquals("Designer", projection.entries.single().requestedByLabels["member"])
    val expired = AttentionProjection(state, listOf(board.withWaitingSessions(setOf("member"))), listOf(owner), 50, true)
    assertEquals(listOf(AttentionDestination.Question(owner.id, ask.id), AttentionDestination.Information(owner.id, board.id),
      AttentionDestination.Commander(owner.id, board.id)),
      expired.rows.map { it.destination })
    assertTrue(expired.entries.isEmpty())
    assertTrue(AttentionProjection(state, listOf(board), emptyList(), 1, true).rows.isEmpty())
    assertTrue(AttentionProjection(state.copy(scope = login.copy(sessionKey = "new")), listOf(board), listOf(owner), 1, true).entries.isEmpty())
  }

  @Test fun computerRequestsFromEitherSourcePrecedeUnrelatedSessionWaits() {
    val board = AttentionObjective("obj-1", "owner-1", "Build", AttentionObjective.Wait.Commander)
    val other = board.copy(id = "obj-2", title = "Test")
    val waiting = board.copy(id = "obj-3", title = "Deploy")
    val feed = AttentionFeed(
      objectives = listOf(waiting, board, other),
      approvals = listOf(descriptionReq(), computerReq("later", expiresAt = 9_000)),
      uses = listOf(computerReq("first", expiresAt = 4_000, objectiveId = other.id)),
      entries = emptyList(),
    )
    val rows = feed.rows(now = 1_000, english = true)
    assertEquals(listOf("approval:first", "approval:later"), rows.take(2).map { it.id })
    assertEquals(listOf(4_000L, 9_000L), rows.take(2).map { it.expiresAt })
    assertEquals(listOf(other.title, board.title), rows.take(2).map { it.title })
    assertTrue(rows.take(2).all { it.destination == AttentionDestination.Approvals && it.ownerId == board.ownerId })
    assertEquals(listOf("approval:desc-1", "op:${waiting.id}"), rows.drop(2).map { it.id })
    assertEquals(waiting.destination, rows.last().destination)
    assertTrue(rows.all { it.ownerId == board.ownerId })
  }


  @Test fun browserHandoffsJoinApprovalsAndExpireFromListAndBadges() {
    val owner = CommodoreItem("owner-1", "Owner", CommodoreStatus.WORKING)
    val board = HomeActiveObjectiveItem("obj-1", owner.id, owner.name, "Build", HomeObjectiveTone.RUNNING, null, 1)
    val request = computerReq(expiresAt = 4_000)
    val entry = AttentionEntry(AttentionSelection(scopeA, request, 1), AttentionItemStatus.PENDING)
    val state = AttentionStoreState(scopeA, AttentionAccessGrade.FULL, true, listOf(entry), listOf(request), emptyMap(), false, true)
    val browser = JSONObject("""{"browserId":"global","tabs":[{"id":"t","title":"Inbox"}],"spaces":[
      {"id":"commodore:owner-1","control":"user","attention":{"reason":"Sign in","tabId":"t","expiresAt":2000}},
      {"id":"other","control":"agent","attention":{"reason":"Ignored"}},
      {"id":"blank","control":"user","attention":{"reason":" "}},
      {"id":"default","control":"user","attention":{"reason":"Check","actor":"Guest"}}]}""")
    val handoffs = RemoteFeed.BROWSER.decode(browser, true)!!.handoffs
    assertNull(RemoteFeed.BROWSER.decode(browser.put("browserId", "local"), true))
    fun projection(now: Long) = AttentionProjection(state, listOf(board), listOf(owner), now, true, handoffs)
    val pending = projection(1_001)
    assertEquals(listOf("Sign in", "Build", "Check"), pending.rows.map { it.title })
    assertEquals("Owner", pending.rows.first().ownerName)
    assertEquals("Inbox", pending.rows.first().detail)
    assertEquals("Guest", pending.rows.last().ownerName)
    assertEquals(3, pending.counts.approvalsOnly)
    assertEquals(2, pending.counts.byOwnerId[owner.id])
    val expired = projection(2_000)
    assertEquals(2, expired.counts.total)
    assertEquals(1, expired.counts.byOwnerId[owner.id])
    assertEquals(listOf("Build", "Check"), expired.rows.map { it.title })
  }

  @Test fun queueUsesShownOrderAndCountsEachDecisionInTheRightPlaces() {
    val owner = CommodoreItem("owner-1", "Owner", CommodoreStatus.WORKING)
    val board = HomeActiveObjectiveItem("obj-1", owner.id, owner.name, "Build", HomeObjectiveTone.AWAITING,
      null, 1, needsReview = true, hasPersonHold = true, waitingParticipant = "member")
    val boards = listOf(
      board.copy(id = "review", hasPersonHold = false, dueDate = "1999-01-01", waitingParticipant = null),
      board.copy(id = "future", dueDate = "2050-01-01", waitingParticipant = null),
      board.copy(id = "later", dueDate = "2000-01-01", waitingParticipant = null),
      board.copy(id = "newer", dueDate = "2000-01-01", activityAt = 10, waitingParticipant = null),
      board,
      board.copy(id = "late", dueDate = "2000-01-01", needsReview = false, hasPersonHold = false,
        waitingParticipant = null, flowOnly = true),
      board.copy(id = "wait", needsReview = false, hasPersonHold = false),
    )
    val asks = AttentionWire.questions("""{"commodoreId":"owner-1","state":{"asks":[
      {"id":"c","at":3,"reason":"","questions":[{"id":"q","text":"C","options":[],"multiSelect":false}]},
      {"id":"b","at":1,"reason":"","questions":[{"id":"q","text":"B","options":[],"multiSelect":false}]},
      {"id":"a","at":1,"reason":"","questions":[{"id":"q","text":"A","options":[],"multiSelect":false}]}
    ]}}""", owner.id)
    val requests = asks + listOf(descriptionReq("z"), computerReq(expiresAt = Long.MAX_VALUE), descriptionReq("d"))
    val entries = requests.map { AttentionEntry(AttentionSelection(scopeA, it, 1), AttentionItemStatus.PENDING) }
    val state = AttentionStoreState(scopeA, AttentionAccessGrade.FULL, true, entries, requests, emptyMap(), false, true)
    val projection = AttentionProjection(state, boards, listOf(owner), 1_750_000_000_000, true)
    val rows = projection.rows
    assertEquals(listOf("req-1", "z", "d", "a", "b", "c", "newer", "later", "future", "obj-1", "review", "wait"),
      rows.map { it.id.substringAfterLast(':') })
    val counts = projection.counts
    assertEquals(AttentionCountsSnapshot(12, 9, 3, mapOf(owner.id to 11), true), counts)
    assertEquals(0, counts.moreTab(summaryVisible = true))
    assertEquals(12, counts.moreTab(summaryVisible = false))
    assertEquals("decision", owner.homeAvatarState(11))
    assertEquals("error", owner.copy(runPhase = "retrying").homeAvatarState(11))
    assertEquals("running", owner.homeAvatarState(0))

    val queue = requireNotNull(AttentionQueue.start(rows, rows[4]))
    val survivors = listOf(rows[1], rows[7], rows[6])
    assertTrue(queue.resume(survivors, submitting = true) === queue)
    val next = requireNotNull(queue.resume(survivors, submitting = false))
    assertEquals(rows[6], next.row)
    assertTrue(next.resume(emptyList(), submitting = false, boardReady = false) === next)
    assertEquals(rows[1], next.resume(listOf(rows[1]), submitting = false)?.row)
    assertNull(next.resume(emptyList(), submitting = false))
    val guard = AttentionTransitionGuard(1_000)
    assertEquals(1L, guard.remainingMillis(1_499))
    assertEquals(0L, guard.remainingMillis(1_500))
  }

  @Test fun queueContinuesWithNewArrivalsAfterOriginalKeysAreExhausted() {
    fun row(id: String) = AttentionRow(id, id, "", null, AttentionDestination.Approvals)
    val original = listOf(row("a"), row("b"))
    val arrivals = listOf(row("c"), row("d"))
    val queue = requireNotNull(AttentionQueue.start(original, original.first()))
    val last = requireNotNull(queue.resume(arrivals + original.last(), submitting = false))
    assertEquals(original.last(), last.row)
    val renewed = requireNotNull(last.resume(arrivals, submitting = false))
    assertEquals(arrivals.first(), renewed.row)
    val next = requireNotNull(renewed.resume(listOf(row("e"), arrivals.last()), submitting = false))
    assertEquals(arrivals.last(), next.row)
    assertNull(next.resume(emptyList(), submitting = false))
  }

  @Test fun failedSendKeepsDraftThroughReconciliationUntilRemoteSettlement() = runBlocking {
    val transport = FakeTransport()
    val request = askReq()
    val store = AttentionStore(AttentionSession(scopeA, AttentionAccessGrade.FULL), transport)
    store.applyOwnerQuestions(scopeA, request.ownerId, listOf(request))
    val responses = AttentionResponses()
    val draft = responses.draftFor(request)
    draft.selected["q1"] = listOf("yes")
    draft.text["q1"] = "Keep this"
    val decision = AttentionDecision.Answers(listOf(AttentionAnswer("q1", listOf("yes"), "Keep this")))
    val first = store.state.value.entries.single().selection
    assertTrue(responses.begin(AttentionCardEntry(first)))
    assertFalse(responses.begin(AttentionCardEntry(first)))
    transport.onRespond = { _, _ -> AttentionRespondResult.Uncertain() }
    transport.onFetchOwnerQuestions = { _, _ -> AttentionFetchResult.Success(listOf(request)) }
    responses.finish(first, store.submit(first, decision))
    val retry = store.state.value.entries.single().selection
    assertTrue(retry.revision != first.revision)
    val card = responses.display(AttentionCardEntry(retry), "failed")
    assertNotNull(card.errorMessage)
    responses.retain(store.state.value.activeRequests)
    assertEquals("Keep this", responses.draftFor(retry.request).text["q1"])
    assertEquals(listOf("yes"), responses.draftFor(retry.request).selected["q1"])
    assertTrue(responses.begin(card))
    transport.onRespond = { _, _ -> AttentionRespondResult.ConflictOrMissing(409) }
    responses.finish(retry, store.submit(retry, decision))
    assertTrue(store.state.value.entries.isEmpty())
    assertNull(responses.pending(request.rowId))
    assertNull(responses.display(card.copy(errorMessage = null), "failed").errorMessage)

    val description = descriptionReq()
    store.applyApprovalSnapshot(scopeA, listOf(description))
    // Recoverable approval 409 (e.g. experiment_disabled) reconciles without retiring the request.
    transport.onFetchApprovals = { AttentionFetchResult.Success(listOf(description)) }
    transport.onRespond = { _, _ -> AttentionRespondResult.ConflictOrMissing(409) }
    val firstApproval = store.state.value.entries.single().selection
    store.submit(firstApproval, AttentionDecision.Approve)
    val reconciledApproval = store.state.value.entries.single().selection
    assertTrue(reconciledApproval.revision != firstApproval.revision)
    transport.onFetchApprovals = { AttentionFetchResult.Failure() }
    transport.onRespond = { _, _ -> AttentionRespondResult.ConflictOrMissing(404) }
    store.submit(reconciledApproval, AttentionDecision.Reject)
    store.applyApprovalSnapshot(scopeA, listOf(description))
    assertTrue(store.state.value.entries.isEmpty())
  }

  @Test fun reuseRequiresConsistentHumanAnswersAndNeverOverwritesTouchedQuestions() {
    val previous = JSONObject("""{"id":"old","objectiveId":"o","at":1,"reason":"Earlier",
      "questions":[{"id":"old-q","text":"Pick","multiSelect":false,
        "options":[{"id":"x","label":"X","description":"Info"},{"id":"y","label":"Y"}]}],
      "settled":{"by":"human","outcome":"answered","at":2,"answers":[
        {"questionId":"old-q","selectedOptionIds":["x"],"text":""}]}}""")
    val current = JSONObject("""{"id":"new","objectiveId":"o","at":3,"reason":"Current",
      "questions":[{"id":"q","previousAskId":"old","text":"Pick","multiSelect":false,
        "options":[{"id":"new-y","label":"Y"},{"id":"new-x","label":"X","description":"Info"}]}]}""")
    fun decode(vararg past: JSONObject): AttentionQuestion {
      val json = """{"commodoreId":"owner","state":{"asks":[${past.joinToString()},$current]}}"""
      return (AttentionWire.questions(json, "owner").single().payload as AttentionRequest.Payload.Ask).questions.single()
    }
    val q = decode(previous)
    assertEquals(AttentionQuestion.Evidence(listOf("new-x"), 2, "Earlier"), q.evidence)
    val draft = QuestionDraft()
    draft.text["typed"] = "manual"
    draft.selected["cleared"] = emptyList()
    draft.fillPrevious(listOf(q, q.copy(id = "typed"), q.copy(id = "cleared")))
    assertEquals(listOf("new-x"), draft.selected[q.id])
    assertNull(draft.selected["typed"])
    assertEquals(emptyList<String>(), draft.selected["cleared"])
    val conflict = JSONObject(previous.toString()).put("id", "other")
    conflict.getJSONObject("settled").getJSONArray("answers").getJSONObject(0)
      .getJSONArray("selectedOptionIds").put(0, "y")
    assertNull(decode(previous, conflict).evidence)
    assertNull(decode(conflict).evidence)
    conflict.getJSONObject("settled").put("by", "agent")
    assertNotNull(decode(previous, conflict).evidence)
    assertNull(decode(previous.put("objectiveId", "another")).evidence)
    previous.put("objectiveId", "o")
    previous.getJSONArray("questions").getJSONObject(0).getJSONArray("options")
      .getJSONObject(0).put("description", "Changed")
    assertNull(decode(previous).evidence)
  }

  private class FakeClock(var now: Long = 1_000L) {
    operator fun invoke(): Long = now
  }

  private class FakeTransport : AttentionTransport {
    val respondCalls = mutableListOf<Pair<AttentionSelection, AttentionDecision>>()
    val fetchApprovalScopes = mutableListOf<AttentionScope>()
    val fetchOwnerCalls = mutableListOf<Pair<AttentionScope, String>>()

    var onRespond: suspend (AttentionSelection, AttentionDecision) -> AttentionRespondResult =
      { _, _ -> AttentionRespondResult.Resolved(AttentionTerminalReason.APPROVED) }
    var onFetchApprovals: suspend (AttentionScope) -> AttentionFetchResult =
      { AttentionFetchResult.Success(emptyList()) }
    var onFetchOwnerQuestions: suspend (AttentionScope, String) -> AttentionFetchResult =
      { _, _ -> AttentionFetchResult.Success(emptyList()) }

    override suspend fun respond(
      selection: AttentionSelection,
      decision: AttentionDecision,
    ): AttentionRespondResult {
      synchronized(respondCalls) { respondCalls.add(selection to decision) }
      return onRespond(selection, decision)
    }

    override suspend fun fetchApprovals(scope: AttentionScope): AttentionFetchResult {
      synchronized(fetchApprovalScopes) { fetchApprovalScopes.add(scope) }
      return onFetchApprovals(scope)
    }

    override suspend fun fetchOwnerQuestions(scope: AttentionScope, ownerId: String): AttentionFetchResult {
      synchronized(fetchOwnerCalls) { fetchOwnerCalls.add(scope to ownerId) }
      return onFetchOwnerQuestions(scope, ownerId)
    }
  }

  private val scopeA = AttentionScope("console-1", "acct-1", "sess-1")
  private val scopeB = AttentionScope("console-1", "acct-1", "sess-2")

  private fun computerReq(
    id: String = "req-1",
    ownerId: String = "owner-1",
    tools: List<String> = listOf("shell"),
    requestedBy: List<String> = listOf("member-1"),
    expiresAt: Long = 10_000L,
    objectiveId: String = "obj-1",
  ) = AttentionRequest(
    id = id,
    ownerId = ownerId,
    payload = AttentionRequest.Payload.Computer(
      objectiveId = objectiveId,
      tools = tools,
      requestedBy = requestedBy,
      expiresAt = expiresAt,
    ),
  )

  private fun descriptionReq(
    id: String = "desc-1",
    ownerId: String = "owner-1",
    before: String? = "old",
    after: String = "new",
  ) = AttentionRequest(
    id = id,
    ownerId = ownerId,
    payload = AttentionRequest.Payload.Description(
      proposerId = "commander",
      before = before,
      after = after,
      replaced = false,
    ),
  )

  private fun askReq(
    id: String = "ask-1",
    ownerId: String = "owner-1",
  ) = AttentionRequest(
    id = id,
    ownerId = ownerId,
    payload = AttentionRequest.Payload.Ask(
      reason = "Clarify",
      questions = listOf(
        AttentionQuestion(
          id = "q1",
          header = "Scope",
          text = "Proceed?",
          options = listOf(AttentionQuestion.Option("yes", "Yes", null)),
          multiSelect = false,
        ),
      ),
    ),
  )

  private fun askDecision() = AttentionDecision.Answers(
    listOf(AttentionAnswer(questionId = "q1", selectedOptionIds = listOf("yes"), text = "")),
  )

  @Test
  fun monitoringModeBlocksAllFetchesAndRespondsAnd403KeepsLogin() = runBlocking {
    val clock = FakeClock()
    val transport = FakeTransport()
    val unauthorizedScopes = mutableListOf<AttentionScope>()
    val downgradedScopes = mutableListOf<AttentionScope>()

    val monitoringStore = AttentionStore(
      initialSession = AttentionSession(scopeA, AttentionAccessGrade.MONITORING),
      transport = transport,
      clock = clock::invoke,
      onUnauthorized = { unauthorizedScopes.add(it) },
    )
    monitoringStore.handleEvent(scopeA, AttentionHubEvent.ApprovalSnapshot(listOf(computerReq())))
    monitoringStore.handleEvent(scopeA, AttentionHubEvent.OwnerQuestions("owner-1", listOf(askReq())))

    val compSel = monitoringStore.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-1")!!
    val askSel = monitoringStore.state.value.selectionFor(AttentionRequest.Kind.ASK, "ask-1")!!

    assertEquals(AttentionFetchResult.Forbidden, monitoringStore.refreshApprovals())
    assertEquals(AttentionFetchResult.Forbidden, monitoringStore.refreshOwnerQuestions("owner-1"))
    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.PERMISSION_DENIED),
      monitoringStore.submit(compSel, AttentionDecision.Always),
    )
    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.PERMISSION_DENIED),
      monitoringStore.submit(askSel, askDecision()),
    )
    monitoringStore.handleEvent(
      scopeA,
      AttentionHubEvent.TerminalNotice(AttentionRequest.Kind.ASK, "ask-1", "owner-1", AttentionTerminalReason.WITHDRAWN),
    )
    monitoringStore.handleEvent(scopeA, AttentionHubEvent.Reconnected)
    assertEquals(0, transport.fetchApprovalScopes.size)
    assertEquals(0, transport.fetchOwnerCalls.size)
    assertEquals(0, transport.respondCalls.size)

    // 403 on a full session downgrades permission only and preserves login.
    val fullStore = AttentionStore(
      initialSession = AttentionSession(scopeA, AttentionAccessGrade.FULL),
      transport = transport,
      clock = clock::invoke,
      onUnauthorized = { unauthorizedScopes.add(it) },
      onPermissionDowngraded = { downgradedScopes.add(it) },
    )
    fullStore.handleEvent(scopeA, AttentionHubEvent.ApprovalSnapshot(listOf(computerReq())))
    val fullSel = fullStore.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-1")!!
    transport.onRespond = { _, _ -> AttentionRespondResult.Forbidden }

    assertEquals(AttentionSubmitOutcome.Forbidden, fullStore.submit(fullSel, AttentionDecision.Always))
    assertTrue(fullStore.state.value.isSessionValid)
    assertEquals(AttentionAccessGrade.MONITORING, fullStore.state.value.accessGrade)
    assertTrue(unauthorizedScopes.isEmpty())
    assertEquals(listOf(scopeA), downgradedScopes)

    assertEquals(AttentionFetchResult.Forbidden, fullStore.refreshApprovals())
    assertEquals(AttentionFetchResult.Forbidden, fullStore.refreshOwnerQuestions("owner-1"))
    assertEquals(0, transport.fetchApprovalScopes.size)
    assertEquals(0, transport.fetchOwnerCalls.size)
    assertEquals(1, transport.respondCalls.size)
  }

  @Test
  fun unauthorized401AndSessionSwitchBlockStaleEventsFollowUpsAnd401() = runBlocking {
    val clock = FakeClock()
    val transport = FakeTransport()
    val unauthorizedScopes = mutableListOf<AttentionScope>()
    val store = AttentionStore(
      initialSession = AttentionSession(scopeA, AttentionAccessGrade.FULL),
      transport = transport,
      clock = clock::invoke,
      onUnauthorized = { unauthorizedScopes.add(it) },
    )

    store.handleEvent(scopeA, AttentionHubEvent.ApprovalSnapshot(listOf(computerReq())))
    val oldSelection = store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-1")!!

    val respondEntered = CompletableDeferred<Unit>()
    val releaseRespond = CompletableDeferred<Unit>()
    transport.onRespond = { _, _ ->
      respondEntered.complete(Unit)
      releaseRespond.await()
      AttentionRespondResult.Unauthorized
    }

    val staleJob = async(Dispatchers.Default) { store.submit(oldSelection, AttentionDecision.Always) }
    respondEntered.await()

    store.replaceSession(AttentionSession(scopeB, AttentionAccessGrade.FULL))
    assertTrue(store.state.value.activeRequests.isEmpty())

    // Old-generation hub events and scoped follow-up fetches cannot touch the new session.
    store.handleEvent(scopeA, AttentionHubEvent.ApprovalSnapshot(listOf(computerReq(id = "stale-req"))))
    assertEquals(AttentionFetchResult.Unauthorized, store.refreshApprovals(expectedScope = scopeA))
    assertEquals(AttentionFetchResult.Unauthorized, store.refreshOwnerQuestions("owner-1", expectedScope = scopeA))
    assertTrue(store.state.value.activeRequests.isEmpty())
    assertEquals(0, transport.fetchApprovalScopes.size)
    assertEquals(0, transport.fetchOwnerCalls.size)

    releaseRespond.complete(Unit)
    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.SESSION_INVALID),
      staleJob.await(),
    )
    assertTrue(store.state.value.isSessionValid)
    assertEquals(scopeB, store.state.value.scope)
    assertTrue(unauthorizedScopes.isEmpty())

    // Matching session 401 invalidates only that session.
    store.handleEvent(scopeB, AttentionHubEvent.ApprovalSnapshot(listOf(computerReq(id = "req-b"))))
    val newSelection = store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-b")!!
    transport.onRespond = { _, _ -> AttentionRespondResult.Unauthorized }

    assertEquals(AttentionSubmitOutcome.Unauthorized, store.submit(newSelection, AttentionDecision.Always))
    assertFalse(store.state.value.isSessionValid)
    assertEquals(listOf(scopeB), unauthorizedScopes)
  }

  @Test
  fun crossWindowLockDeduplicatesSameKeyAndAllowsDistinctId() = runBlocking {
    val clock = FakeClock()
    val transport = FakeTransport()
    val store = AttentionStore(
      initialSession = AttentionSession(scopeA, AttentionAccessGrade.FULL),
      transport = transport,
      clock = clock::invoke,
    )
    store.handleEvent(scopeA, AttentionHubEvent.ApprovalSnapshot(listOf(computerReq(id = "req-1"), computerReq(id = "req-2"))))

    val sel1 = store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-1")!!
    val sel2 = store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-2")!!

    val gate = CompletableDeferred<Unit>()
    val entered = AtomicInteger(0)
    transport.onRespond = { sel, _ ->
      if (sel.request.id == "req-1") {
        entered.incrementAndGet()
        gate.await()
      }
      AttentionRespondResult.Resolved(AttentionTerminalReason.APPROVED)
    }

    val first = async(Dispatchers.Default) { store.submit(sel1, AttentionDecision.Always) }
    while (entered.get() == 0) Thread.yield()
    val second = async(Dispatchers.Default) { store.submit(sel1, AttentionDecision.Always) }

    assertEquals(AttentionSubmitOutcome.Rejected(AttentionRejectReason.ALREADY_IN_FLIGHT), second.await())
    gate.complete(Unit)
    assertEquals(AttentionSubmitOutcome.Resolved(AttentionTerminalReason.APPROVED), first.await())

    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.ALREADY_RESOLVED),
      store.submit(sel1, AttentionDecision.Always),
    )
    assertEquals(
      AttentionSubmitOutcome.Resolved(AttentionTerminalReason.APPROVED),
      store.submit(sel2, AttentionDecision.Declined),
    )
    assertEquals(2, transport.respondCalls.size)
    assertNull(store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-1"))
  }

  @Test
  fun selectionInvalidatesOnRevertedMutationsPermissionRoundTripExpiryAndInvalidDecision() = runBlocking {
    val clock = FakeClock(now = 5_000L)
    val transport = FakeTransport()
    val store = AttentionStore(
      initialSession = AttentionSession(scopeA, AttentionAccessGrade.FULL),
      transport = transport,
      clock = clock::invoke,
    )

    val original = computerReq(tools = listOf("shell"), requestedBy = listOf("m1"), expiresAt = 10_000L)
    store.handleEvent(scopeA, AttentionHubEvent.ApprovalSnapshot(listOf(original)))
    val capturedOriginal = store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-1")!!

    // A -> B -> A must still invalidate the first tap.
    store.handleEvent(
      scopeA,
      AttentionHubEvent.ApprovalSnapshot(
        listOf(computerReq(tools = listOf("shell", "browser"), requestedBy = listOf("m2"), expiresAt = 20_000L)),
      ),
    )
    store.handleEvent(scopeA, AttentionHubEvent.ApprovalSnapshot(listOf(original)))
    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.STALE_SELECTION),
      store.submit(capturedOriginal, AttentionDecision.Always),
    )

    // Permission round-trip FULL -> MONITORING -> FULL invalidates prior selection.
    val beforeDowngrade = store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-1")!!
    store.updateAccessGrade(AttentionAccessGrade.MONITORING)
    store.updateAccessGrade(AttentionAccessGrade.FULL)
    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.STALE_SELECTION),
      store.submit(beforeDowngrade, AttentionDecision.Always),
    )

    // Invalid decision and Description with null `before` are blocked via accepts().
    val freshComp = store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-1")!!
    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.INVALID_DECISION),
      store.submit(freshComp, AttentionDecision.Approve),
    )
    store.handleEvent(scopeA, AttentionHubEvent.ApprovalSnapshot(listOf(original, descriptionReq(before = null))))
    val missingBeforeSel = store.state.value.selectionFor(AttentionRequest.Kind.DESCRIPTION, "desc-1")!!
    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.INVALID_DECISION),
      store.submit(missingBeforeSel, AttentionDecision.Approve),
    )

    // Expiry via injected clock blocks submission and records EXPIRED.
    clock.now = 10_000L
    val expiringSel = store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-1")!!
    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.EXPIRED),
      store.submit(expiringSel, AttentionDecision.Always),
    )
    assertEquals(
      AttentionTerminalReason.EXPIRED,
      store.state.value.terminalRecords[AttentionRequestKey(AttentionRequest.Kind.COMPUTER, "req-1")]?.reason,
    )
    assertEquals(0, transport.respondCalls.size)
  }

  @Test
  fun dualSourceAppliesOnlyToComputerAndLateFetchCannotReviveResolvedOrNoticed() = runBlocking {
    val clock = FakeClock()
    val transport = FakeTransport()
    val store = AttentionStore(
      initialSession = AttentionSession(scopeA, AttentionAccessGrade.FULL),
      transport = transport,
      clock = clock::invoke,
    )

    val compV1 = computerReq(id = "comp-1", tools = listOf("shell"))
    val compV2 = computerReq(id = "comp-1", tools = listOf("shell", "desktop"))
    val desc = descriptionReq(id = "desc-1")

    // Description is absent from UsageSnapshot by design and must NOT be marked conflicting.
    store.applyApprovalSnapshot(scopeA, listOf(compV1, desc))
    val actions = store.applyUsageSnapshot(scopeA, listOf(compV2))
    assertEquals(listOf(AttentionReconcileAction.FetchApprovals(scopeA)), actions)
    assertTrue(store.state.value.hasConflict)

    val descSel = store.state.value.selectionFor(AttentionRequest.Kind.DESCRIPTION, "desc-1")!!
    assertTrue(store.state.value.canSubmit(descSel, AttentionDecision.Approve, clock()))
    val compSel = store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "comp-1")!!
    assertEquals(compV2, compSel.request)
    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.CONFLICT_OR_RECONCILING),
      store.submit(compSel, AttentionDecision.Always),
    )

    // Authoritative refresh reconciles computer conflict without copying approvalSource into usageSource.
    transport.onFetchApprovals = { AttentionFetchResult.Success(listOf(compV2, desc)) }
    store.refreshApprovals(scopeA)
    assertFalse(store.state.value.hasConflict)

    // Late fetch started before approval resolution or terminal notice must not revive removed items.
    val fetchStarted = CompletableDeferred<Unit>()
    val releaseFetch = CompletableDeferred<Unit>()
    transport.onFetchApprovals = {
      fetchStarted.complete(Unit)
      releaseFetch.await()
      AttentionFetchResult.Success(listOf(compV2, desc))
    }
    val lateFetch = async(Dispatchers.Default) { store.refreshApprovals(scopeA) }
    fetchStarted.await()

    val readyDescSel = store.state.value.selectionFor(AttentionRequest.Kind.DESCRIPTION, "desc-1")!!
    assertEquals(AttentionSubmitOutcome.Resolved(AttentionTerminalReason.APPROVED), store.submit(readyDescSel, AttentionDecision.Approve))
    store.applyTerminalNotice(scopeA, AttentionRequest.Kind.COMPUTER, "comp-1", "owner-1", AttentionTerminalReason.WITHDRAWN)

    releaseFetch.complete(Unit)
    lateFetch.await()

    assertNull(store.state.value.selectionFor(AttentionRequest.Kind.DESCRIPTION, "desc-1"))
    assertEquals(
      AttentionItemStatus.RECONCILING,
      store.state.value.entries.first { it.request.id == "comp-1" }.status,
    )
  }

  @Test
  fun reconnectInvalidatesSelectionsAndPostSnapshotNoticeUpdatesOutcome() = runBlocking {
    val clock = FakeClock()
    val transport = FakeTransport()
    val store = AttentionStore(
      initialSession = AttentionSession(scopeA, AttentionAccessGrade.FULL),
      transport = transport,
      clock = clock::invoke,
    )

    val req = computerReq(id = "req-r")
    store.handleEvent(scopeA, AttentionHubEvent.ApprovalSnapshot(listOf(req)))
    val preReconnectSel = store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-r")!!

    // Uncertain response does not auto-retry.
    transport.onRespond = { _, _ -> AttentionRespondResult.Uncertain("dropped") }
    transport.onFetchApprovals = { AttentionFetchResult.Failure("offline") }
    assertEquals(AttentionSubmitOutcome.Uncertain, store.submit(preReconnectSel, AttentionDecision.Always))
    assertEquals(1, transport.respondCalls.size)

    // Reconnect immediately invalidates all old selections and blocks submission before server reconciliation.
    val actions = store.applyReconnected(scopeA)
    assertEquals(listOf(AttentionReconcileAction.FetchApprovals(scopeA)), actions)
    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.CONFLICT_OR_RECONCILING),
      store.submit(preReconnectSel, AttentionDecision.Always),
    )
    assertEquals(1, transport.respondCalls.size)

    // Plain disappearance records UNKNOWN (never guesses WITHDRAWN or APPROVED).
    transport.onFetchApprovals = { AttentionFetchResult.Success(emptyList()) }
    store.refreshApprovals(scopeA)
    assertEquals(
      AttentionTerminalReason.UNKNOWN,
      store.state.value.terminalRecords[AttentionRequestKey(AttentionRequest.Kind.COMPUTER, "req-r")]?.reason,
    )

    // TerminalNotice arriving after snapshot removal records the real outcome.
    store.handleEvent(
      scopeA,
      AttentionHubEvent.TerminalNotice(AttentionRequest.Kind.COMPUTER, "req-r", "owner-1", AttentionTerminalReason.REJECTED),
    )
    assertEquals(
      AttentionTerminalReason.REJECTED,
      store.state.value.terminalRecords[AttentionRequestKey(AttentionRequest.Kind.COMPUTER, "req-r")]?.reason,
    )
    assertEquals(1, transport.respondCalls.size)
  }

  @Test
  fun terminatedOrMissingAskRefetchesOwnerOnceWithoutResendingAndStaleNoticeDoesNotOverwrite() = runBlocking {
    val clock = FakeClock()
    val transport = FakeTransport()
    val store = AttentionStore(
      initialSession = AttentionSession(scopeA, AttentionAccessGrade.FULL),
      transport = transport,
      clock = clock::invoke,
    )

    val ask = askReq(id = "ask-1", ownerId = "owner-1")
    store.handleEvent(scopeA, AttentionHubEvent.OwnerQuestions("owner-1", listOf(ask), version = 5L))

    // Stale terminal notice (older version) must not overwrite newer pending ask.
    store.handleEvent(
      scopeA,
      AttentionHubEvent.TerminalNotice(
        kind = AttentionRequest.Kind.ASK,
        id = "ask-1",
        ownerId = "owner-1",
        reason = AttentionTerminalReason.WITHDRAWN,
        version = 4L,
      ),
    )
    assertNotNull(store.state.value.selectionFor(AttentionRequest.Kind.ASK, "ask-1"))
    assertEquals(0, transport.fetchOwnerCalls.size)

    // Repeated terminal notices for the same ask trigger owner refetch at most once.
    transport.onFetchOwnerQuestions = { _, _ -> AttentionFetchResult.Failure("temporary") }
    store.handleEvent(
      scopeA,
      AttentionHubEvent.TerminalNotice(AttentionRequest.Kind.ASK, "ask-1", "owner-1", AttentionTerminalReason.WITHDRAWN, 6L),
    )
    store.handleEvent(
      scopeA,
      AttentionHubEvent.TerminalNotice(AttentionRequest.Kind.ASK, "ask-1", "owner-1", AttentionTerminalReason.WITHDRAWN, 6L),
    )
    assertEquals(1, transport.fetchOwnerCalls.size)

    // Missing ask submit triggers single owner refetch and 0 respond calls.
    val missingSel = AttentionSelection(scopeA, askReq(id = "ask-missing", ownerId = "owner-2"), revision = 1L)
    transport.onFetchOwnerQuestions = { _, _ -> AttentionFetchResult.Success(emptyList()) }
    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.NOT_PENDING),
      store.submit(missingSel, askDecision()),
    )
    assertEquals(
      AttentionSubmitOutcome.Rejected(AttentionRejectReason.NOT_PENDING),
      store.submit(missingSel, askDecision()),
    )
    assertEquals(0, transport.respondCalls.size)
    assertEquals(listOf(scopeA to "owner-1", scopeA to "owner-2"), transport.fetchOwnerCalls)
  }
}

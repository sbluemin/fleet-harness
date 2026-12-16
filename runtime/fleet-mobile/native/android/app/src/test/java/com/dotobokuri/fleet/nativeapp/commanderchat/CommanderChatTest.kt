package com.dotobokuri.fleet.nativeapp.commanderchat

import com.dotobokuri.fleet.nativeapp.commanderchat.ui.CommanderChatStrings
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveBoardActionItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveConsultationItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveConsultationReplyItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveMemberHistoryItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveMemberItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveMissionItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

class CommanderChatTest {
  @Test
  fun objectiveDecisionAndConsultationLabelsPreserveJournalAndAuthoredText() {
    val ko = CommanderChatStrings.KO
    val en = CommanderChatStrings.EN
    val decision = "Read updated decisions in objective_read."
    val prefix = "Consultation ${java.util.UUID.randomUUID()}: "
    val cases = listOf(
      Triple(decision, "목표의 결정 사항이 변경됐습니다.", "The objective’s decisions have been updated."),
      Triple(prefix + "No additional advice.", "자문에 대한 추가 의견은 없습니다.", "No additional advice on this consultation."),
      Triple(prefix + "No additional advice. " + decision, "추가 의견은 없습니다. 목표의 결정 사항이 변경됐습니다.", "No additional advice. The objective’s decisions have been updated."),
      Triple(prefix + "Read the reply, sources, and any updated decisions in objective_read.", "자문 답변과 출처, 결정 변경 여부를 확인해 주세요.", "Check the consultation reply, its sources, and any decision updates."),
    )
    fun row(text: String, origin: ChatEventOrigin?): CommanderTimelineEntry {
      val prompt = ChatJournalEventKind.Prompt(true, text, true, emptyList(), origin)
      return ParticipantJournalReducer.reduce(ParticipantJournalState.Empty, ChatJournalRow(1.0, 100L, prompt), "root").entries.single()
    }
    val host = ChatEventOrigin.Plugin("objectives")
    val authored = ChatEventOrigin.Plugin("objectives", ChatHumanInputMeta("human", copy = true))
    for ((raw, korean, english) in cases) {
      val notice = row(raw, host) as CommanderTimelineEntry.PluginNotice
      assertEquals(korean, ko.pluginNotice(notice))
      assertEquals(english, en.pluginNotice(notice))
      assertEquals(raw, notice.text)
      for (origin in listOf(null, authored)) {
        assertEquals(raw, (row(raw, origin) as CommanderTimelineEntry.Message).text)
      }
      val other = row(raw, ChatEventOrigin.Plugin("other")) as CommanderTimelineEntry.PluginNotice
      assertEquals(raw, ko.pluginNotice(other))
      assertEquals(raw, en.pluginNotice(other))
    }
    for (raw in listOf("Consultation unknown: No additional advice.", prefix + "Future response.", decision + "\n<error-data>raw_code</error-data>", "> " + decision)) {
      val notice = row(raw, host) as CommanderTimelineEntry.PluginNotice
      assertEquals(raw, ko.pluginNotice(notice))
      assertEquals(raw, en.pluginNotice(notice))
    }
    assertEquals("참여자 상태를 불러오지 못했습니다.", ko.sessionsLoadError)
    assertEquals("Could not load participant status.", en.sessionsLoadError)
  }

  private suspend fun waitUntil(timeoutMs: Long = 2_000L, predicate: () -> Boolean) {
    val deadline = System.currentTimeMillis() + timeoutMs
    while (!predicate()) {
      if (System.currentTimeMillis() >= deadline) {
        throw AssertionError("Timed out waiting for condition after ${timeoutMs}ms")
      }
      delay(5)
    }
  }

  private class FakeCommanderChatSession(
    override val consoleId: String = "console-1",
    override val accountKey: String = "acct-1",
    override val sessionKey: String = "sess-1",
    override val accessGrade: String = "full",
  ) : CommanderChatSession {
    @Volatile
    override var isValid: Boolean = true

    private val invalidationListeners = CopyOnWriteArrayList<() -> Unit>()
    var sessionsProvider: suspend () -> List<AgentSessionSnapshot> = { emptyList() }
    var historyProvider: suspend (String) -> CommanderChatHistoryResponse = {
      CommanderChatHistoryResponse(emptyList(), truncated = false)
    }
    val frameChannels = LinkedHashMap<String, MutableList<Channel<CommanderChatFrame>>>()
    val chatFramesCalls = LinkedHashMap<String, AtomicInteger>()
    val historyCalls = LinkedHashMap<String, AtomicInteger>()
    val getSessionsCalls = AtomicInteger(0)
    val sentDirect = CopyOnWriteArrayList<Triple<String, String?, String>>()
    val sentBroadcast = CopyOnWriteArrayList<Pair<String, String>>()
    val sentCommodore = CopyOnWriteArrayList<Triple<String, String, String>>()
    val stopAllCalls = AtomicInteger(0)

    var directSendHandler: suspend (String, String?, String, List<String>, String) -> CommanderSendWireResult =
      { rootId, memberId, _, _, _ ->
        CommanderSendWireResult(
          targets = listOf(CommanderTargetWriteResult(memberId ?: rootId, CommanderTargetOutcome.SENT)),
          humanId = "00000000-0000-4000-8000-000000000001",
          commanderNotified = if (memberId != null) true else null,
        )
      }
    var broadcastHandler: suspend (String, String, String) -> CommanderSendWireResult = { _, _, _ ->
      CommanderSendWireResult(targets = emptyList())
    }
    var commodoreSendHandler: suspend (String, String, String, List<String>, String) -> CommanderSendWireResult =
      { commodoreId, _, _, _, _ ->
        CommanderSendWireResult(
          targets = listOf(CommanderTargetWriteResult("commodore:$commodoreId", CommanderTargetOutcome.SENT)),
        )
      }
    var stopAllHandler: suspend (String) -> CommanderSendWireResult = { _ ->
      CommanderSendWireResult(targets = emptyList())
    }

    fun invalidate() {
      isValid = false
      for (cb in invalidationListeners) cb()
    }

    fun chatFramesCount(objectiveId: String): Int = chatFramesCalls[objectiveId]?.get() ?: 0
    fun historyCount(objectiveId: String): Int = historyCalls[objectiveId]?.get() ?: 0

    fun latestChannel(objectiveId: String): Channel<CommanderChatFrame> =
      frameChannels.getValue(objectiveId).last()

    override fun onInvalidate(callback: () -> Unit): () -> Unit {
      invalidationListeners.add(callback)
      return { invalidationListeners.remove(callback) }
    }

    override suspend fun getSessions(): List<AgentSessionSnapshot> {
      getSessionsCalls.incrementAndGet()
      return sessionsProvider()
    }

    override suspend fun getChatHistory(objectiveId: String): CommanderChatHistoryResponse {
      historyCalls.getOrPut(objectiveId) { AtomicInteger(0) }.incrementAndGet()
      return historyProvider(objectiveId)
    }

    override fun chatFrames(objectiveId: String): Flow<CommanderChatFrame> {
      chatFramesCalls.getOrPut(objectiveId) { AtomicInteger(0) }.incrementAndGet()
      val ch = Channel<CommanderChatFrame>(Channel.UNLIMITED)
      frameChannels.getOrPut(objectiveId) { mutableListOf() }.add(ch)
      return flow {
        for (frame in ch) emit(frame)
      }
    }

    override suspend fun sendToCommanderOrMember(
      rootObjectiveId: String,
      memberId: String?,
      text: String,
      attachmentIds: List<String>,
      clientSendId: String,
      language: String,
    ): CommanderSendWireResult {
      sentDirect.add(Triple(rootObjectiveId, memberId, text))
      return directSendHandler(rootObjectiveId, memberId, text, attachmentIds, clientSendId)
    }

    override suspend fun broadcast(
      rootObjectiveId: String,
      text: String,
      clientSendId: String,
      language: String,
    ): CommanderSendWireResult {
      sentBroadcast.add(rootObjectiveId to text)
      return broadcastHandler(rootObjectiveId, text, clientSendId)
    }

    override suspend fun sendToExplicitCommodore(
      commodoreId: String,
      rootObjectiveId: String,
      text: String,
      attachmentIds: List<String>,
      clientSendId: String,
      language: String,
    ): CommanderSendWireResult {
      sentCommodore.add(Triple(commodoreId, rootObjectiveId, text))
      return commodoreSendHandler(commodoreId, rootObjectiveId, text, attachmentIds, clientSendId)
    }

    override suspend fun stopAll(
      rootObjectiveId: String,
      language: String,
    ): CommanderSendWireResult {
      stopAllCalls.incrementAndGet()
      return stopAllHandler(rootObjectiveId)
    }
  }

  private fun sampleObjective(
    id: String,
    commodoreId: String = "cmd-1",
    title: String = "Same Title",
    members: List<ObjectiveMemberItem> = emptyList(),
    missions: List<ObjectiveMissionItem> = emptyList(),
    actions: List<ObjectiveBoardActionItem> = emptyList(),
    actionCounts: Map<String, Int> = emptyMap(),
    memberHistory: List<ObjectiveMemberHistoryItem> = emptyList(),
    consultations: List<ObjectiveConsultationItem> = emptyList(),
    commanderFailed: Boolean = false,
  ): ObjectiveItem = ObjectiveItem(
    id = id,
    commodoreId = commodoreId,
    theaterId = "theater-1",
    title = title,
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
    doneAt = null,
    stoppedAt = null,
    commanderStarted = true,
    commanderModel = null,
    commanderEffort = null,
    hasLivePersonHold = false,
    missions = missions,
    criteria = emptyList(),
    criteriaProposals = emptyList(),
    members = members,
    decisions = emptyList(),
    results = emptyList(),
    handoff = null,
    actions = actions,
    actionCounts = actionCounts,
    memberHistory = memberHistory,
    consultations = consultations,
    addedByCommodore = false,
    addedByWhy = null,
    commanderFailed = commanderFailed,
    recorded = true,
  )

  private fun member(id: String, role: String, failed: Boolean = false) = ObjectiveMemberItem(
    id = id,
    role = role,
    brief = null,
    sessionName = null,
    model = null,
    effort = null,
    failed = failed,
  )

  private fun mission(
    id: String,
    done: Boolean = false,
    memberId: String? = null,
    unplaced: Boolean = false,
    prerequisites: List<String> = emptyList(),
  ) = ObjectiveMissionItem(
    id = id,
    title = id,
    text = id,
    done = done,
    memberId = memberId,
    unplaced = unplaced,
    records = emptyList(),
    seen = 0,
    prerequisites = prerequisites,
  )

  @Test
  fun j1_sameSeqAcrossParticipants_dormantNoWake_boardOrigin_andDraftIsolation() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val store = CommanderChatMemoryStore()
    val session = FakeCommanderChatSession()

    val memAId = "11111111-1111-4111-8111-111111111111"
    val memBId = "22222222-2222-4222-8222-222222222222"
    val objG = sampleObjective(
      id = "obj-G",
      title = "Duplicate Objective",
      members = listOf(
        member(memAId, "Member Ga"),
        member(memBId, "Member Na"),
      ),
      actions = listOf(
        ObjectiveBoardActionItem(
          id = "act-1",
          at = 5_000L,
          kind = "criteria-approved",
          byCommodore = true,
          byWhy = null,
          proposalText = "Keep participant origins intact",
          proposalReason = null,
        ),
      ),
      consultations = listOf(
        ObjectiveConsultationItem(
          id = "cons-1",
          question = "Proceed with merge?",
          at = 6_000L,
          missionId = null,
          reply = ObjectiveConsultationReplyItem(kind = "advice", text = "Yes, after tests.", at = 6_500L),
        ),
      ),
    )
    val objH = sampleObjective(id = "obj-H", title = "Duplicate Objective")

    session.sessionsProvider = {
      listOf(
        AgentSessionSnapshot("obj-G", status = "registered", turnState = "running", chatActive = true, modelActivity = "working", generation = "g-cmd-1"),
        AgentSessionSnapshot(memAId, status = "registered", turnState = "ended", chatActive = true, modelActivity = "not-working", generation = "g-a-1"),
        AgentSessionSnapshot(memBId, status = "dormant", turnState = "none", chatActive = false, generation = null),
      )
    }
    session.historyProvider = { id ->
      assertEquals(memBId, id)
      CommanderChatHistoryResponse(
        entries = listOf(
          """{"seq":7,"at":7300,"event":{"kind":"text","text":"Line from dormant Na at seq 7"}}""",
        ),
        truncated = true,
      )
    }

    val controllerG = CommanderChatController(
      coroutineScope = scope,
      session = session,
      initialObjective = objG,
      commodoreDisplayName = "Admiral Kim",
      memoryStore = store,
      ioDispatcher = Dispatchers.Unconfined,
    )
    controllerG.start()
    waitUntil { session.chatFramesCount("obj-G") == 1 && session.chatFramesCount(memAId) == 1 && session.historyCount(memBId) == 1 }

    // Dormant Member B must NEVER open chatFrames (0 forced wakes).
    assertEquals(0, session.chatFramesCount(memBId))
    assertEquals(1, session.historyCount(memBId))

    // Replay on Commander (obj-G): seq 3 replay-start (>1 => truncated), seq 7 text, delegation tool, received (ignored), snapshot-end at seq 9.5.
    val chCmd = session.latestChannel("obj-G")
    chCmd.trySend(CommanderChatFrame.Opened)
    chCmd.trySend(CommanderChatFrame.Text("""{"seq":3,"at":7000,"event":{"kind":"replay-start"}}"""))
    chCmd.trySend(CommanderChatFrame.Text("""{"seq":7,"at":7100,"event":{"kind":"text","text":"Line from Commander at seq 7"}}"""))
    chCmd.trySend(
      CommanderChatFrame.Text(
        """{"seq":8,"at":7150,"event":{"kind":"tool","id":"tool-1","name":"mcp__fleet-objectives__message","toolDetail":{"sections":[{"kind":"message","text":"→ $memAId\nStart task"}]}}}""",
      ),
    )
    chCmd.trySend(
      CommanderChatFrame.Text(
        """{"seq":9,"at":7160,"event":{"kind":"received","id":"recv-1","from":"Member Ga","text":"Should not become delegation","inTurn":false}}""",
      ),
    )
    // Before snapshot-end, staged Commander line is NOT yet committed.
    assertFalse(controllerG.uiState.value.allEntries.any { it.id == "message:obj-G:7" })

    chCmd.trySend(CommanderChatFrame.Text("""{"seq":9.5,"event":{"kind":"snapshot-end","turns":1}}"""))

    // Replay on Member A also at seq 7.
    val chA = session.latestChannel(memAId)
    chA.trySend(CommanderChatFrame.Opened)
    chA.trySend(CommanderChatFrame.Text("""{"seq":1,"at":7000,"event":{"kind":"replay-start"}}"""))
    chA.trySend(CommanderChatFrame.Text("""{"seq":7,"at":7200,"event":{"kind":"text","text":"Line from Member Ga at seq 7"}}"""))
    chA.trySend(CommanderChatFrame.Text("""{"seq":7.5,"event":{"kind":"snapshot-end","turns":1}}"""))

    waitUntil {
      val ids = controllerG.uiState.value.allEntries.map { it.id }.toSet()
      "message:obj-G:7" in ids && "message:$memAId:7" in ids && "message:$memBId:7" in ids
    }

    val stateG = controllerG.uiState.value
    assertTrue(stateG.truncated)
    val seq7Messages = stateG.allEntries
      .filterIsInstance<CommanderTimelineEntry.Message>()
      .filter { it.seq == 7.0 }
    assertEquals(3, seq7Messages.size)
    assertEquals(
      setOf(CommanderSpeakerKind.COMMANDER, CommanderSpeakerKind.MEMBER),
      seq7Messages.map { it.speaker.kind }.toSet(),
    )
    assertTrue(stateG.allEntries.any { it is CommanderTimelineEntry.BoardAction && it.speaker.name == "Admiral Kim" })
    assertTrue(stateG.allEntries.any { it is CommanderTimelineEntry.Delegation && it.id == "delegation:obj-G:tool-1" && it.recipients.firstOrNull()?.objectiveId == memAId })
    assertFalse(stateG.allEntries.any { it.id.contains("recv-1") })

    // Draft & reading anchor isolation: G root -> Member A ledger -> back to G -> H -> G.
    controllerG.updateDraft("Draft for G root")
    controllerG.saveReadingAnchor(CommanderReadingAnchor(anchorKey = "message:obj-G:7", offsetDp = 12f, pinnedToBottom = false))

    controllerG.selectFilter(CommanderTimelineFilter.Participant(memAId))
    assertEquals("", controllerG.uiState.value.draftText)
    assertTrue(controllerG.uiState.value.visibleEntries.any { it.id == "message:$memAId:7" })
    assertFalse(controllerG.uiState.value.visibleEntries.any { it.id == "message:$memBId:7" })
    controllerG.updateDraft("Draft for Member Ga ledger")

    controllerG.selectFilter(CommanderTimelineFilter.All)
    assertEquals("Draft for G root", controllerG.uiState.value.draftText)
    assertEquals("message:obj-G:7", controllerG.loadReadingAnchor().anchorKey)

    val controllerH = CommanderChatController(
      coroutineScope = scope,
      session = session,
      initialObjective = objH,
      memoryStore = store,
      ioDispatcher = Dispatchers.Unconfined,
    )
    assertEquals("", controllerH.uiState.value.draftText)

    controllerG.dispose()
    controllerH.dispose()
    scope.cancel()
  }

  @Test
  fun loginReplacementAndRemovedLedgerCannotReuseBroadcast() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val store = CommanderChatMemoryStore()
    val board = sampleObjective("root", members = listOf(member("member", "Reviewer")))
    val ledger = CommanderTimelineFilter.Participant("member")
    fun controller(session: FakeCommanderChatSession) = CommanderChatController(
      scope, session, board, memoryStore = store, ioDispatcher = Dispatchers.Unconfined,
    )
    val first = FakeCommanderChatSession()
    val old = controller(first)
    old.selectRecipient(CommanderSendTarget.All)
    old.updateDraft("group")
    old.selectFilter(ledger)
    old.selectRecipient(CommanderSendTarget.All)
    old.updateDraft("private draft")
    val restored = controller(first)
    restored.selectFilter(ledger)
    assertEquals(CommanderSendTarget.All, restored.uiState.value.selectedRecipient)
    assertEquals("private draft", restored.uiState.value.draftText)
    first.invalidate()

    val next = FakeCommanderChatSession(sessionKey = "next")
    next.sessionsProvider = { listOf("root", "member").map { AgentSessionSnapshot(it, "registered", "ended", true) } }
    val current = controller(next)
    assertEquals(CommanderSendTarget.Commander, current.uiState.value.selectedRecipient)
    assertTrue(current.uiState.value.draftText.isEmpty())
    current.selectFilter(ledger)
    current.start()
    waitUntil { current.uiState.value.sessionsVerified }
    assertEquals(CommanderSendTarget.Member("member"), current.uiState.value.selectedRecipient)
    assertTrue(current.uiState.value.draftText.isEmpty())
    assertEquals(CommanderSendAvailability.AVAILABLE, current.uiState.value.targetAvailability)
    current.send()
    current.selectRecipient(CommanderSendTarget.All)
    current.updateDraft("must not be broadcast")
    current.updateObjective(board.copy(members = emptyList()))
    current.send()
    assertEquals(CommanderSendAvailability.UNKNOWN_MEMBER, current.uiState.value.targetAvailability)
    current.selectFilter(CommanderTimelineFilter.All)
    current.selectRecipient(CommanderSendTarget.All)
    current.selectFilter(ledger)
    assertEquals(CommanderSendTarget.Member("member"), current.uiState.value.selectedRecipient)
    assertEquals("must not be broadcast", current.uiState.value.draftText)
    current.send()
    assertTrue(next.sentDirect.isEmpty() && next.sentBroadcast.isEmpty() && next.sentCommodore.isEmpty())
    current.dispose()
    scope.cancel()
  }

  @Test
  fun generationChange_streamCancel_andLogoutInvalidation_failClosedAndDropLateFrames() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val session = FakeCommanderChatSession()
    val obj = sampleObjective(id = "obj-G")

    var currentGen: String? = null
    session.sessionsProvider = {
      listOf(
        AgentSessionSnapshot("obj-G", status = "registered", turnState = "running", chatActive = true, generation = currentGen),
      )
    }

    val controller = CommanderChatController(
      coroutineScope = scope,
      session = session,
      initialObjective = obj,
      memoryStore = CommanderChatMemoryStore(),
      ioDispatcher = Dispatchers.Unconfined,
    )
    controller.start()
    waitUntil { session.chatFramesCount("obj-G") == 1 }

    val nullGenChannel = session.latestChannel("obj-G")
    nullGenChannel.trySend(CommanderChatFrame.Opened)
    nullGenChannel.trySend(CommanderChatFrame.Text("""{"seq":1,"at":1000,"event":{"kind":"text","text":"NullGen line"}}"""))
    nullGenChannel.trySend(CommanderChatFrame.Text("""{"seq":1.5,"event":{"kind":"snapshot-end","turns":1}}"""))
    waitUntil { controller.uiState.value.allEntries.any { it.id == "message:obj-G:1" } }

    // null -> real generation must replace the open stream and drop late frames from null-gen.
    currentGen = "gen-2"
    controller.refresh()
    waitUntil { session.chatFramesCount("obj-G") == 2 }
    assertFalse(controller.uiState.value.allEntries.any { it.id == "message:obj-G:1" })

    // Late frame on nullGen must be ignored.
    nullGenChannel.trySend(CommanderChatFrame.Text("""{"seq":2,"at":2000,"event":{"kind":"text","text":"Stale Gen1"}}"""))
    val gen2Channel = session.latestChannel("obj-G")
    gen2Channel.trySend(CommanderChatFrame.Opened)
    gen2Channel.trySend(CommanderChatFrame.Text("""{"seq":1,"at":3000,"event":{"kind":"text","text":"Gen2 line"}}"""))
    gen2Channel.trySend(CommanderChatFrame.Text("""{"seq":1.5,"event":{"kind":"snapshot-end","turns":1}}"""))
    waitUntil {
      controller.uiState.value.allEntries
        .filterIsInstance<CommanderTimelineEntry.Message>()
        .any { it.text == "Gen2 line" }
    }
    assertFalse(
      controller.uiState.value.allEntries
        .filterIsInstance<CommanderTimelineEntry.Message>()
        .any { it.text == "Stale Gen1" || it.text == "NullGen line" },
    )

    // Invalidate (logout / account switch): pending replay or late snapshot-end must display 0 entries.
    val lateHistoryGate = CompletableDeferred<CommanderChatHistoryResponse>()
    session.invalidate()
    waitUntil { controller.uiState.value.isRevoked }
    gen2Channel.trySend(CommanderChatFrame.Text("""{"seq":2,"at":4000,"event":{"kind":"text","text":"After logout"}}"""))
    gen2Channel.trySend(CommanderChatFrame.Text("""{"seq":2.5,"event":{"kind":"snapshot-end","turns":2}}"""))
    lateHistoryGate.complete(CommanderChatHistoryResponse(listOf("""{"seq":9,"at":5000,"event":{"kind":"text","text":"Late"}}"""), false))
    assertTrue(controller.uiState.value.allEntries.isEmpty())
    assertFalse(controller.uiState.value.canCompose)

    controller.dispose()
    scope.cancel()
  }

  @Test
  fun refreshDoesNotDuplicateActiveSocketsOrDormantHistoryFetches() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val session = FakeCommanderChatSession()
    val obj = sampleObjective(
      id = "obj-G",
      members = listOf(member("mem-B", "Dormant Member")),
    )
    session.sessionsProvider = {
      listOf(
        AgentSessionSnapshot("obj-G", status = "registered", turnState = "running", chatActive = true, generation = "gen-1"),
        AgentSessionSnapshot("mem-B", status = "dormant", turnState = "none", chatActive = false, generation = null),
      )
    }
    session.historyProvider = {
      CommanderChatHistoryResponse(
        entries = listOf("""{"seq":1,"at":1000,"event":{"kind":"text","text":"Saved"}}"""),
        truncated = false,
      )
    }

    val controller = CommanderChatController(
      coroutineScope = scope,
      session = session,
      initialObjective = obj,
      memoryStore = CommanderChatMemoryStore(),
      ioDispatcher = Dispatchers.Unconfined,
    )
    controller.start()
    waitUntil { session.chatFramesCount("obj-G") == 1 && session.historyCount("mem-B") == 1 }

    // Repeated refreshes with unchanged generation must NOT open duplicate sockets or re-fetch history.
    controller.refresh()
    controller.refresh()
    delay(20)

    assertEquals(1, session.chatFramesCount("obj-G"))
    assertEquals(1, session.historyCount("mem-B"))
    assertEquals(0, session.chatFramesCount("mem-B"))

    controller.dispose()
    scope.cancel()
  }

  @Test
  fun j2_sixNodeMissionStates_andBoardOnlyUpdateWithoutNewChat() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val session = FakeCommanderChatSession()
    val m1 = mission("M1", done = true, memberId = "mem-A")
    val m2 = mission("M2", done = false, memberId = "mem-A", prerequisites = listOf("M1"))
    val m3 = mission("M3", done = false, memberId = "mem-A", prerequisites = listOf("M1"))
    val m4 = mission("M4", done = false, memberId = "mem-A", prerequisites = listOf("M2"))
    val m5 = mission("M5", done = false, memberId = null, unplaced = true)
    val m6 = mission("M6", done = false, memberId = "mem-F", prerequisites = listOf("M1"))

    val obj = sampleObjective(
      id = "obj-G",
      members = listOf(
        member("mem-A", "Worker A", failed = false),
        member("mem-F", "Failed B", failed = true),
      ),
      missions = listOf(m1, m2, m3, m4, m5, m6),
    )
    session.sessionsProvider = {
      listOf(
        AgentSessionSnapshot("obj-G", status = "registered", turnState = "ended", chatActive = true, modelActivity = "not-working", generation = "g1"),
        AgentSessionSnapshot("mem-A", status = "registered", turnState = "running", chatActive = true, modelActivity = "working", generation = "g2"),
        AgentSessionSnapshot("mem-F", status = "dormant", turnState = "none", chatActive = false, generation = null),
      )
    }

    val controller = CommanderChatController(
      coroutineScope = scope,
      session = session,
      initialObjective = obj,
      memoryStore = CommanderChatMemoryStore(),
      ioDispatcher = Dispatchers.Unconfined,
    )
    controller.start()
    waitUntil { controller.uiState.value.missionStates["M2"] == CommanderMissionVisualState.RUNNING }

    val before = controller.uiState.value.missionStates
    assertEquals(CommanderMissionVisualState.DONE, before["M1"])
    assertEquals(CommanderMissionVisualState.RUNNING, before["M2"])
    assertEquals(CommanderMissionVisualState.READY, before["M3"])
    assertEquals(CommanderMissionVisualState.BLOCKED, before["M4"])
    assertEquals(CommanderMissionVisualState.UNPLACED, before["M5"])
    assertEquals(CommanderMissionVisualState.ERROR, before["M6"])

    // Board-only update (no new chat): M2 finishes -> M4 becomes READY and M3 takes RUNNING for mem-A.
    val updatedObj = obj.copy(
      missions = listOf(m1, m2.copy(done = true), m3, m4, m5, m6),
    )
    controller.updateObjective(updatedObj)

    val after = controller.uiState.value.missionStates
    assertEquals(CommanderMissionVisualState.DONE, after["M2"])
    assertEquals(CommanderMissionVisualState.RUNNING, after["M3"])
    assertEquals(CommanderMissionVisualState.READY, after["M4"])
    assertEquals(CommanderMissionVisualState.UNPLACED, after["M5"])
    assertEquals(CommanderMissionVisualState.ERROR, after["M6"])

    controller.dispose()
    scope.cancel()
  }

  @Test
  fun wireParser_handlesSessionsHistoryBroadcastAndStopObjectiveId() {
    val sessions = CommanderChatWireParser.parseSessionsResponse(
      """{"sessions":[{"sessionId":"obj-1","status":"dormant","turnState":"none","chatActive":false},{"sessionId":"obj-2","status":"registered","turnState":"running","chatActive":true,"modelActivity":"working","generation":"gen-9"}]}""",
    )
    assertEquals(2, sessions.size)
    assertEquals(CommanderParticipantLifecycle.DORMANT, sessions[0].toLifecycle())
    assertEquals(CommanderParticipantLifecycle.LIVE, sessions[1].toLifecycle())
    assertEquals(CommanderParticipantActivity.RUNNING, sessions[1].toActivity())
    assertEquals("gen-9", sessions[1].generation)

    val history = CommanderChatWireParser.parseChatHistoryResponse(
      """{"entries":[{"seq":1,"at":1000,"event":{"kind":"text","text":"hi"}}],"truncated":true}""",
    )
    assertEquals(1, history.entries.size)
    assertTrue(history.truncated)

    val cmdMsg = CommanderChatWireParser.parseCommanderMessageResponse(
      """{"notified":false,"humanId":"00000000-0000-4000-8000-000000000010"}""",
      targetId = "mem-1",
    )
    assertEquals(false, cmdMsg.commanderNotified)
    assertEquals("00000000-0000-4000-8000-000000000010", cmdMsg.humanId)

    val broadcast = CommanderChatWireParser.parseBroadcastResponse(
      """{"targets":[{"targetId":"obj-1","outcome":"sent"},{"targetId":"mem-1","outcome":"failed","reason":"offline"},{"targetId":"mem-2","outcome":"skipped","reason":"dormant"}]}""",
    )
    assertEquals(
      listOf(CommanderTargetOutcome.SENT, CommanderTargetOutcome.FAILED, CommanderTargetOutcome.SKIPPED),
      broadcast.targets.map { it.outcome },
    )

    val stop = CommanderChatWireParser.parseStopAllResponse(
      """{"targets":[{"objectiveId":"obj-1","outcome":"interrupted"},{"objectiveId":"mem-2","outcome":"skipped","reason":"idle"}]}""",
    )
    assertEquals(listOf("obj-1", "mem-2"), stop.targets.map { it.targetId })
    assertEquals(listOf(CommanderTargetOutcome.STOPPED, CommanderTargetOutcome.SKIPPED), stop.targets.map { it.outcome })

    // Invalid outcomes or mismatched route outcomes must throw INVALID_RESPONSE (never succeed).
    for (badBroadcast in listOf(
      """{"targets":[]}""",
      """{"targets":[{"targetId":"obj-1","outcome":"bogus"}]}""",
      """{"targets":[{"targetId":"obj-1","outcome":"sent"},{"targetId":"mem-1","outcome":"stopped"}]}""",
    )) {
      val err = runCatching { CommanderChatWireParser.parseBroadcastResponse(badBroadcast) }.exceptionOrNull()
      assertTrue(err is FleetException && err.code == FleetErrorCode.INVALID_RESPONSE)
    }
    val badStop = runCatching {
      CommanderChatWireParser.parseStopAllResponse("""{"targets":[{"objectiveId":"obj-1","outcome":"sent"}]}""")
    }.exceptionOrNull()
    assertTrue(badStop is FleetException && badStop.code == FleetErrorCode.INVALID_RESPONSE)
  }

  @Test
  fun j3_typeaheadAndRecipientChange_partialBroadcast_andLedgerSwitchSettlement() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val store = CommanderChatMemoryStore()
    val session = FakeCommanderChatSession()
    val obj = sampleObjective(
      id = "obj-G",
      commodoreId = "cmd-1",
      members = listOf(member("mem-A", "Member Ga"), member("mem-B", "Member Na")),
    )
    session.sessionsProvider = {
      listOf(
        AgentSessionSnapshot("obj-G", status = "registered", turnState = "ended", chatActive = true, generation = "g1"),
        AgentSessionSnapshot("mem-A", status = "registered", turnState = "ended", chatActive = true, generation = "g2"),
        AgentSessionSnapshot("mem-B", status = "dormant", turnState = "none", chatActive = false, generation = null),
      )
    }

    val gateA = CompletableDeferred<CommanderSendWireResult>()
    session.directSendHandler = { _, _, _, _, _ -> gateA.await() }
    session.broadcastHandler = { _, _, _ ->
      CommanderSendWireResult(
        targets = listOf(
          CommanderTargetWriteResult("obj-G", CommanderTargetOutcome.SENT),
          CommanderTargetWriteResult("mem-A", CommanderTargetOutcome.FAILED, "offline"),
          CommanderTargetWriteResult("mem-B", CommanderTargetOutcome.SKIPPED, "dormant"),
        ),
        humanId = "00000000-0000-4000-8000-0000000000aa",
      )
    }

    val controller = CommanderChatController(scope, session, obj, memoryStore = store, ioDispatcher = Dispatchers.Unconfined)
    controller.start()
    waitUntil { session.chatFramesCount("obj-G") == 1 && session.chatFramesCount("mem-A") == 1 }

    // Send "A" to Member A; while in-flight, type "B" and switch recipient to All.
    controller.selectRecipient(CommanderSendTarget.Member("mem-A"))
    controller.updateDraft("A")
    controller.send()
    assertTrue(controller.uiState.value.isSending)

    controller.updateDraft("B")
    controller.selectRecipient(CommanderSendTarget.All)
    // Duplicate send while in-flight is ignored.
    controller.send()
    assertEquals(1, session.sentDirect.size)

    gateA.complete(
      CommanderSendWireResult(
        targets = listOf(CommanderTargetWriteResult("mem-A", CommanderTargetOutcome.SENT)),
        humanId = "00000000-0000-4000-8000-00000000000a",
        commanderNotified = false,
      ),
    )
    waitUntil { !controller.uiState.value.isSending }

    // Typeahead "B" & new recipient All survive; notify failure distinguished from member receipt.
    assertEquals("B", controller.uiState.value.draftText)
    assertEquals(CommanderSendTarget.All, controller.uiState.value.selectedRecipient)
    assertTrue(controller.uiState.value.lastSendResult?.commanderNotifyFailed == true)
    assertEquals(Triple("obj-G", "mem-A", "A"), session.sentDirect.single())

    // Broadcast "B": commander sent, mem-A failed, mem-B skipped; draft cleared, no auto-resend.
    controller.send()
    waitUntil { !controller.uiState.value.isSending && controller.uiState.value.lastSendResult?.target == CommanderSendTarget.All }
    val bcResult = controller.uiState.value.lastSendResult!!
    assertTrue(bcResult.anySucceeded && bcResult.hasPartialFailure && bcResult.hasSkipped)
    assertEquals("", controller.uiState.value.draftText)
    assertEquals(1, session.sentBroadcast.size)

    // Switch ledger while send "C" is in-flight -> succeeds -> returning to root sees empty draft.
    val gateC = CompletableDeferred<CommanderSendWireResult>()
    session.directSendHandler = { _, _, _, _, _ -> gateC.await() }
    controller.selectRecipient(CommanderSendTarget.Commander)
    controller.updateDraft("C")
    controller.send()
    controller.selectFilter(CommanderTimelineFilter.Participant("mem-A"))
    controller.updateDraft("Member draft")
    gateC.complete(
      CommanderSendWireResult(
        targets = listOf(CommanderTargetWriteResult("obj-G", CommanderTargetOutcome.SENT)),
      ),
    )
    waitUntil { !controller.uiState.value.isSending }
    assertEquals("Member draft", controller.uiState.value.draftText)
    controller.selectFilter(CommanderTimelineFilter.All)
    assertEquals("", controller.uiState.value.draftText)

    // All-failed send preserves draft & recipient; explicit Commodore hits commodore route only.
    session.directSendHandler = { _, _, _, _, _ ->
      CommanderSendWireResult(listOf(CommanderTargetWriteResult("obj-G", CommanderTargetOutcome.FAILED, "busy")))
    }
    controller.selectRecipient(CommanderSendTarget.Commander)
    controller.updateDraft("Keep on failure")
    controller.send()
    waitUntil { !controller.uiState.value.isSending }
    assertTrue(controller.uiState.value.lastSendResult?.allFailed == true)
    assertEquals("Keep on failure", controller.uiState.value.draftText)

    controller.selectRecipient(CommanderSendTarget.ExplicitCommodore("cmd-1"))
    controller.send()
    waitUntil { !controller.uiState.value.isSending }
    assertEquals(Triple("cmd-1", "obj-G", "Keep on failure"), session.sentCommodore.single())

    controller.dispose()
    scope.cancel()
  }

  @Test
  fun j3_forbiddenTargetsAndStates_zeroDisallowedRequests_andRapidStopDedup() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val session = FakeCommanderChatSession()
    val obj = sampleObjective(
      id = "obj-G",
      commodoreId = "cmd-1",
      members = listOf(member("mem-A", "Live"), member("mem-B", "Dormant")),
    )
    session.sessionsProvider = {
      listOf(
        AgentSessionSnapshot("obj-G", status = "registered", turnState = "running", chatActive = true, generation = "g1"),
        AgentSessionSnapshot("mem-A", status = "registered", turnState = "running", chatActive = true, generation = "g2"),
        AgentSessionSnapshot("mem-B", status = "dormant", turnState = "none", chatActive = false, generation = null),
      )
    }

    val controller = CommanderChatController(scope, session, obj, memoryStore = CommanderChatMemoryStore(), ioDispatcher = Dispatchers.Unconfined)
    controller.start()
    waitUntil { session.chatFramesCount("obj-G") == 1 }

    // 1) Broadcast with attachments blocked.
    controller.selectRecipient(CommanderSendTarget.All)
    controller.updateDraft("with file")
    controller.send(attachmentIds = listOf("att-1"))
    assertEquals("broadcast_attachments_unsupported", controller.uiState.value.lastSendResult?.errorCode)

    // 2) Dormant member direct send blocked.
    controller.selectRecipient(CommanderSendTarget.Member("mem-B"))
    controller.send()
    assertEquals("target_dormant", controller.uiState.value.lastSendResult?.errorCode)

    // 3) Wrong commodoreId blocked.
    controller.selectRecipient(CommanderSendTarget.ExplicitCommodore("other-cmd"))
    controller.send()
    assertEquals("commodore_owner_mismatch", controller.uiState.value.lastSendResult?.errorCode)

    // 4) Approval pending (hasLivePersonHold) blocks send & stopAll.
    controller.updateObjective(obj.copy(hasLivePersonHold = true))
    controller.selectRecipient(CommanderSendTarget.Commander)
    controller.send()
    assertEquals("approval_pending", controller.uiState.value.lastSendResult?.errorCode)
    controller.stopAll()

    // 5) Unstarted objective blocks commander AND explicit commodore send.
    controller.updateObjective(obj.copy(hasSession = false, commanderStarted = false))
    controller.selectRecipient(CommanderSendTarget.Commander)
    controller.send()
    assertEquals("session_not_started", controller.uiState.value.lastSendResult?.errorCode)
    controller.selectRecipient(CommanderSendTarget.ExplicitCommodore("cmd-1"))
    controller.send()
    assertEquals("session_not_started", controller.uiState.value.lastSendResult?.errorCode)

    // Done/stopped objective also blocks explicit commodore send.
    controller.updateObjective(obj.copy(doneAt = 9_999L))
    controller.send()
    assertEquals("objective_inactive", controller.uiState.value.lastSendResult?.errorCode)

    // Restore live objective and verify rapid double-tap stopAll issues only 1 request.
    controller.updateObjective(obj)
    val stopGate = CompletableDeferred<CommanderSendWireResult>()
    session.stopAllHandler = { stopGate.await() }
    controller.stopAll()
    controller.stopAll()
    assertEquals(1, session.stopAllCalls.get())
    stopGate.complete(CommanderSendWireResult(listOf(CommanderTargetWriteResult("obj-G", CommanderTargetOutcome.STOPPED))))
    waitUntil { !controller.uiState.value.isStopping }

    // 6) Offline (sessions fetch error) blocks send & never exposes raw exception text.
    session.sessionsProvider = { throw RuntimeException("raw-internal-hostname:8443") }
    controller.refresh()
    waitUntil { controller.uiState.value.loadError == "sessions_load_failed" }
    controller.send()
    assertEquals("offline", controller.uiState.value.lastSendResult?.errorCode)

    assertTrue(session.sentDirect.isEmpty())
    assertTrue(session.sentBroadcast.isEmpty())
    assertTrue(session.sentCommodore.isEmpty())

    // 7) Read-only session blocks send.
    val roSession = FakeCommanderChatSession(accessGrade = "monitoring")
    val roController = CommanderChatController(scope, roSession, obj, memoryStore = CommanderChatMemoryStore(), ioDispatcher = Dispatchers.Unconfined)
    roController.updateDraft("blocked")
    roController.send()
    assertTrue(roSession.sentDirect.isEmpty())

    controller.dispose()
    roController.dispose()
    scope.cancel()
  }

  @Test
  fun j3_backgroundAndRawErrorSanitization_dropsLateResponsesAndHidesRawMessage() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val session = FakeCommanderChatSession()
    val obj = sampleObjective(id = "obj-G")
    session.sessionsProvider = {
      listOf(AgentSessionSnapshot("obj-G", status = "registered", turnState = "ended", chatActive = true, generation = "g1"))
    }
    val sendGate = CompletableDeferred<CommanderSendWireResult>()
    session.directSendHandler = { _, _, _, _, _ -> sendGate.await() }

    val controller = CommanderChatController(scope, session, obj, memoryStore = CommanderChatMemoryStore(), ioDispatcher = Dispatchers.Unconfined)
    controller.start()
    waitUntil { session.chatFramesCount("obj-G") == 1 }

    controller.updateDraft("In flight")
    controller.send()
    assertTrue(controller.uiState.value.isSending)

    // Going to background cancels send, resets isSending/result, and drops late completion.
    controller.setForeground(false)
    assertFalse(controller.uiState.value.isSending)
    assertEquals(null, controller.uiState.value.lastSendResult)
    sendGate.complete(CommanderSendWireResult(listOf(CommanderTargetWriteResult("obj-G", CommanderTargetOutcome.SENT))))
    delay(20)
    assertEquals("In flight", controller.uiState.value.draftText)
    assertEquals(null, controller.uiState.value.lastSendResult)

    // Return to foreground; raw exception message must never leak into errorCode.
    session.directSendHandler = { _, _, _, _, _ -> throw IllegalStateException("Bearer secret-cookie-value") }
    controller.setForeground(true)
    waitUntil { session.chatFramesCount("obj-G") == 2 }
    controller.send()
    waitUntil { !controller.uiState.value.isSending }
    assertEquals("send_failed", controller.uiState.value.lastSendResult?.errorCode)

    controller.dispose()
    scope.cancel()
  }

  @Test
  fun readOnlyZeroSessionRequests_refreshGapBlocksAllTargets_andDisposeRevokeScrubState() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val obj = sampleObjective(
      id = "obj-G",
      commodoreId = "cmd-1",
      members = listOf(member("mem-A", "Member Ga")),
    )

    // 1) Read-only start() and refresh() must make 0 session/stream/history/send calls.
    val roSession = FakeCommanderChatSession(accessGrade = "monitoring")
    val roController = CommanderChatController(scope, roSession, obj, memoryStore = CommanderChatMemoryStore(), ioDispatcher = Dispatchers.Unconfined)
    roController.start()
    roController.refresh()
    roController.updateDraft("blocked")
    for (target in listOf(
      CommanderSendTarget.Commander,
      CommanderSendTarget.Member("mem-A"),
      CommanderSendTarget.All,
      CommanderSendTarget.ExplicitCommodore("cmd-1"),
    )) {
      roController.selectRecipient(target)
      roController.send()
    }
    assertEquals(0, roSession.getSessionsCalls.get())
    assertEquals(0, roSession.chatFramesCount("obj-G"))
    assertEquals(0, roSession.historyCount("obj-G"))
    assertTrue(roSession.sentDirect.isEmpty() && roSession.sentBroadcast.isEmpty() && roSession.sentCommodore.isEmpty())
    roController.dispose()

    // 2) Before verification, during in-flight refresh (no stale snapshot gap), and offline: block ALL targets.
    val session = FakeCommanderChatSession()
    val firstGate = CompletableDeferred<List<AgentSessionSnapshot>>()
    val secondGate = CompletableDeferred<List<AgentSessionSnapshot>>()
    var callNo = 0
    session.sessionsProvider = {
      callNo += 1
      when (callNo) {
        1 -> firstGate.await()
        2 -> secondGate.await()
        else -> throw RuntimeException("offline")
      }
    }
    val controller = CommanderChatController(scope, session, obj, memoryStore = CommanderChatMemoryStore(), ioDispatcher = Dispatchers.Unconfined)
    controller.start()
    controller.updateDraft("Hold until verified")
    val allTargets = listOf(
      CommanderSendTarget.Commander,
      CommanderSendTarget.Member("mem-A"),
      CommanderSendTarget.All,
      CommanderSendTarget.ExplicitCommodore("cmd-1"),
    )
    for (target in allTargets) {
      controller.selectRecipient(target)
      controller.send()
      assertEquals("sessions_unverified", controller.uiState.value.lastSendResult?.errorCode)
    }

    // Complete initial verification, then trigger refresh: stale snapshots must NOT allow a send window.
    firstGate.complete(
      listOf(
        AgentSessionSnapshot("obj-G", status = "registered", turnState = "ended", chatActive = true, generation = "g1"),
        AgentSessionSnapshot("mem-A", status = "registered", turnState = "ended", chatActive = true, generation = "g2"),
      ),
    )
    waitUntil { controller.uiState.value.sessionsVerified }

    controller.refresh()
    assertFalse(controller.uiState.value.sessionsVerified)
    for (target in allTargets) {
      controller.selectRecipient(target)
      controller.send()
      assertEquals("sessions_unverified", controller.uiState.value.lastSendResult?.errorCode)
    }
    secondGate.complete(
      listOf(
        AgentSessionSnapshot("obj-G", status = "registered", turnState = "ended", chatActive = true, generation = "g1"),
        AgentSessionSnapshot("mem-A", status = "registered", turnState = "ended", chatActive = true, generation = "g2"),
      ),
    )
    waitUntil { controller.uiState.value.sessionsVerified }

    // Offline blocks ALL targets including ExplicitCommodore.
    controller.refresh()
    waitUntil { controller.uiState.value.loadError == "sessions_load_failed" }
    for (target in allTargets) {
      controller.selectRecipient(target)
      controller.send()
      assertEquals("offline", controller.uiState.value.lastSendResult?.errorCode)
    }
    assertTrue(session.sentDirect.isEmpty() && session.sentBroadcast.isEmpty() && session.sentCommodore.isEmpty())

    // 3) dispose() scrubs residual entries, draft, and results from uiState.
    controller.dispose()
    val afterDispose = controller.uiState.value
    assertEquals("", afterDispose.draftText)
    assertEquals(null, afterDispose.lastSendResult)
    assertEquals(null, afterDispose.lastStopResult)
    assertTrue(afterDispose.allEntries.isEmpty() && afterDispose.visibleEntries.isEmpty())

    // 4) revoke() (logout / permission loss) also scrubs draft, entries, and results.
    val revokeSession = FakeCommanderChatSession()
    val revokeController = CommanderChatController(scope, revokeSession, obj, memoryStore = CommanderChatMemoryStore(), ioDispatcher = Dispatchers.Unconfined)
    revokeController.updateDraft("Secret draft before logout")
    revokeSession.invalidate()
    waitUntil { revokeController.uiState.value.isRevoked }
    val afterRevoke = revokeController.uiState.value
    assertEquals("", afterRevoke.draftText)
    assertEquals(null, afterRevoke.lastSendResult)
    assertEquals(null, afterRevoke.lastStopResult)
    assertTrue(afterRevoke.allEntries.isEmpty() && afterRevoke.visibleEntries.isEmpty())

    scope.cancel()
  }

  @Test
  fun realWireStructure_memberCopyInLedger_emptyPluginNoticeOmitted_andDormantVsInactiveAvailability() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val session = FakeCommanderChatSession()
    val memAId = "11111111-1111-4111-8111-111111111111"
    val memBId = "22222222-2222-4222-8222-222222222222"
    val memCId = "33333333-3333-4333-8333-333333333333"
    val humanM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"
    val humanB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2"

    val obj = sampleObjective(
      id = "obj-G",
      commodoreId = "cmd-1",
      members = listOf(
        member(memAId, "Live A"),
        member(memBId, "Dormant B"),
        member(memCId, "Inactive C"),
      ),
    )
    session.sessionsProvider = {
      listOf(
        AgentSessionSnapshot("obj-G", status = "registered", turnState = "ended", chatActive = true, generation = "g-cmd"),
        AgentSessionSnapshot(memAId, status = "registered", turnState = "ended", chatActive = true, generation = "g-a"),
        AgentSessionSnapshot(memBId, status = "dormant", turnState = "none", chatActive = false, generation = null),
      )
    }
    session.historyProvider = {
      CommanderChatHistoryResponse(
        entries = listOf("""{"seq":1,"at":1000,"event":{"kind":"text","text":"Dormant prior line"}}"""),
        truncated = false,
      )
    }

    val controller = CommanderChatController(scope, session, obj, memoryStore = CommanderChatMemoryStore(), ioDispatcher = Dispatchers.Unconfined)
    controller.start()
    waitUntil { session.chatFramesCount("obj-G") == 1 && session.chatFramesCount(memAId) == 1 && session.historyCount(memBId) == 1 }

    val chCmd = session.latestChannel("obj-G")
    chCmd.trySend(CommanderChatFrame.Opened)
    // Direct M copy on Commander + Broadcast B original on Commander + plugin notices (empty / valid / attachment-only).
    chCmd.trySend(
      CommanderChatFrame.Text(
        """{"seq":1,"at":2000,"event":{"kind":"dispatch","text":"Direct to A","by":{"kind":"plugin","pluginId":"objectives","humanInput":{"id":"$humanM","targetObjectiveId":"$memAId","copy":true}}}}""",
      ),
    )
    chCmd.trySend(
      CommanderChatFrame.Text(
        """{"seq":2,"at":3000,"event":{"kind":"dispatch","text":"Broadcast B","by":{"kind":"plugin","pluginId":"objectives","humanInput":{"id":"$humanB"}}}}""",
      ),
    )
    chCmd.trySend(
      CommanderChatFrame.Text(
        """{"seq":3,"at":3100,"event":{"kind":"dispatch","text":"   ","by":{"kind":"plugin","pluginId":"objectives"}}}""",
      ),
    )
    chCmd.trySend(
      CommanderChatFrame.Text(
        """{"seq":4,"at":3200,"event":{"kind":"dispatch","text":"Valid notice","by":{"kind":"plugin","pluginId":"objectives"}}}""",
      ),
    )
    chCmd.trySend(
      CommanderChatFrame.Text(
        """{"seq":5,"at":3300,"event":{"kind":"dispatch","text":"","attachments":[{"id":"att-1"}],"by":{"kind":"plugin","pluginId":"objectives"}}}""",
      ),
    )
    chCmd.trySend(CommanderChatFrame.Text("""{"seq":5.5,"event":{"kind":"snapshot-end","turns":2}}"""))

    val chA = session.latestChannel(memAId)
    chA.trySend(CommanderChatFrame.Opened)
    // Direct M original on Member A + Broadcast B copy on Member A.
    chA.trySend(
      CommanderChatFrame.Text(
        """{"seq":1,"at":2000,"event":{"kind":"dispatch","text":"Direct to A","by":{"kind":"plugin","pluginId":"objectives","humanInput":{"id":"$humanM","targetObjectiveId":"$memAId"}}}}""",
      ),
    )
    chA.trySend(
      CommanderChatFrame.Text(
        """{"seq":2,"at":3000,"event":{"kind":"dispatch","text":"Broadcast B","by":{"kind":"plugin","pluginId":"objectives","humanInput":{"id":"$humanB","copy":true}}}}""",
      ),
    )
    chA.trySend(CommanderChatFrame.Text("""{"seq":2.5,"event":{"kind":"snapshot-end","turns":2}}"""))

    waitUntil {
      val ids = controller.uiState.value.allEntries.map { it.id }.toSet()
      "human:$humanM" in ids && "human:$humanB" in ids && "message:obj-G:5" in ids
    }

    // 1) Unified timeline keeps original once (M from memA, B from obj-G) and omits empty plugin notice.
    val allEntries = controller.uiState.value.allEntries
    val unifiedM = allEntries.filterIsInstance<CommanderTimelineEntry.Message>().filter { it.id == "human:$humanM" }.single()
    assertFalse(unifiedM.isCopied)
    assertEquals(memAId, unifiedM.sourceObjectiveId)

    val unifiedB = allEntries.filterIsInstance<CommanderTimelineEntry.Message>().filter { it.id == "human:$humanB" }.single()
    assertFalse(unifiedB.isCopied)
    assertEquals("obj-G", unifiedB.sourceObjectiveId)

    val notices = allEntries.filterIsInstance<CommanderTimelineEntry.PluginNotice>()
    assertEquals(2, notices.size)
    assertFalse(notices.any { it.id == "message:obj-G:3" })
    assertTrue(notices.any { it.id == "message:obj-G:4" && it.text == "Valid notice" })
    assertTrue(notices.any { it.id == "message:obj-G:5" && it.attachments.single() == CommanderChatAttachment.Image("att-1") })

    // 2) Member A ledger keeps M original AND B copy (once each, preserving copy mark & source).
    controller.selectFilter(CommanderTimelineFilter.Participant(memAId))
    val memAEntries = controller.uiState.value.visibleEntries.filterIsInstance<CommanderTimelineEntry.Message>()
    val memAM = memAEntries.single { it.id == "human:$humanM" }
    assertFalse(memAM.isCopied)
    assertEquals(memAId, memAM.sourceObjectiveId)
    val memAB = memAEntries.single { it.id == "human:$humanB" }
    assertTrue(memAB.isCopied)
    assertEquals(memAId, memAB.sourceObjectiveId)

    // 3) Commander ledger keeps M copy AND B original (once each).
    controller.selectFilter(CommanderTimelineFilter.Participant("obj-G"))
    val cmdEntries = controller.uiState.value.visibleEntries.filterIsInstance<CommanderTimelineEntry.Message>()
    val cmdM = cmdEntries.single { it.id == "human:$humanM" }
    assertTrue(cmdM.isCopied)
    assertEquals("obj-G", cmdM.sourceObjectiveId)
    val cmdB = cmdEntries.single { it.id == "human:$humanB" }
    assertFalse(cmdB.isCopied)
    assertEquals("obj-G", cmdB.sourceObjectiveId)

    // 4) Dormant Member B ledger does NOT receive B copy (only its own saved history).
    controller.selectFilter(CommanderTimelineFilter.Participant(memBId))
    assertFalse(controller.uiState.value.visibleEntries.any { it.id == "human:$humanB" })

    // 5) Dormant vs Inactive send availability exposed without auto-substituting selectedRecipient.
    controller.selectFilter(CommanderTimelineFilter.All)
    val avail = controller.uiState.value.participantSendAvailability
    assertEquals(CommanderSendAvailability.AVAILABLE, avail["obj-G"])
    assertEquals(CommanderSendAvailability.AVAILABLE, avail[memAId])
    assertEquals(CommanderSendAvailability.TARGET_DORMANT, avail[memBId])
    assertEquals(CommanderSendAvailability.TARGET_INACTIVE, avail[memCId])

    controller.updateDraft("Hello")
    controller.selectRecipient(CommanderSendTarget.Member(memBId))
    assertEquals(CommanderSendTarget.Member(memBId), controller.uiState.value.selectedRecipient)
    assertEquals(CommanderSendAvailability.TARGET_DORMANT, controller.uiState.value.targetAvailability)
    assertFalse(controller.uiState.value.canSendNow)

    controller.selectRecipient(CommanderSendTarget.Member(memCId))
    assertEquals(CommanderSendTarget.Member(memCId), controller.uiState.value.selectedRecipient)
    assertEquals(CommanderSendAvailability.TARGET_INACTIVE, controller.uiState.value.targetAvailability)
    assertFalse(controller.uiState.value.canSendNow)

    controller.dispose()
    scope.cancel()
  }

  @Test
  fun nonChatActiveSnapshot_isUnknownNotLive_blocksDirectAndBroadcastWithoutFallback() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val session = FakeCommanderChatSession()
    val memClosedId = "44444444-4444-4444-8444-444444444444"
    val memDormantId = "55555555-5555-4555-8555-555555555555"

    val obj = sampleObjective(
      id = "obj-G",
      commodoreId = "cmd-1",
      members = listOf(
        member(memClosedId, "Closed Member"),
        member(memDormantId, "Dormant Member"),
      ),
    )

    val closedSnap = AgentSessionSnapshot(memClosedId, status = "closed", turnState = "none", chatActive = false)
    val registeredInactiveSnap = AgentSessionSnapshot("obj-G", status = "registered", turnState = "none", chatActive = false)
    val dormantSnap = AgentSessionSnapshot(memDormantId, status = "dormant", turnState = "none", chatActive = false)
    assertEquals(CommanderParticipantLifecycle.UNKNOWN, closedSnap.toLifecycle())
    assertEquals(CommanderParticipantActivity.UNKNOWN, closedSnap.toActivity())
    assertEquals(CommanderParticipantLifecycle.UNKNOWN, registeredInactiveSnap.toLifecycle())
    assertEquals(CommanderParticipantLifecycle.DORMANT, dormantSnap.toLifecycle())

    session.sessionsProvider = { listOf(registeredInactiveSnap, closedSnap, dormantSnap) }

    val controller = CommanderChatController(scope, session, obj, memoryStore = CommanderChatMemoryStore(), ioDispatcher = Dispatchers.Unconfined)
    controller.start()
    waitUntil { controller.uiState.value.sessionsVerified }

    val avail = controller.uiState.value.participantSendAvailability
    assertEquals(CommanderSendAvailability.TARGET_INACTIVE, avail["obj-G"])
    assertEquals(CommanderSendAvailability.TARGET_INACTIVE, avail[memClosedId])
    assertEquals(CommanderSendAvailability.TARGET_DORMANT, avail[memDormantId])

    // Selecting non-chatActive member must NOT fall back to another target and must block send.
    controller.updateDraft("Should not send")
    controller.selectRecipient(CommanderSendTarget.Member(memClosedId))
    assertEquals(CommanderSendTarget.Member(memClosedId), controller.uiState.value.selectedRecipient)
    assertEquals(CommanderSendAvailability.TARGET_INACTIVE, controller.uiState.value.targetAvailability)
    assertFalse(controller.uiState.value.canSendNow)
    controller.send()
    assertEquals("target_unavailable", controller.uiState.value.lastSendResult?.errorCode)

    // Broadcast All when no participant has chatActive==true must also be blocked (0 requests).
    controller.selectRecipient(CommanderSendTarget.All)
    assertEquals(CommanderSendTarget.All, controller.uiState.value.selectedRecipient)
    assertEquals(CommanderSendAvailability.NO_LIVE_TARGETS, controller.uiState.value.targetAvailability)
    controller.send()
    assertEquals("no_live_targets", controller.uiState.value.lastSendResult?.errorCode)

    assertEquals(0, session.chatFramesCount("obj-G"))
    assertEquals(0, session.chatFramesCount(memClosedId))
    assertTrue(session.sentDirect.isEmpty() && session.sentBroadcast.isEmpty() && session.sentCommodore.isEmpty())

    controller.dispose()
    scope.cancel()
  }

  @Test
  fun commanderLocalization_ledgerExcludesBoard_andObjectivesTurnNoticesSanitized() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val session = FakeCommanderChatSession()
    val objId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    val memId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    val obj = sampleObjective(
      id = objId,
      commodoreId = "cmd-1",
      members = listOf(member(memId, "Compose 화면")),
      actions = listOf(
        ObjectiveBoardActionItem("act-1", 1_000L, "plan", true, "Plan started", null, null),
      ),
    )
    session.sessionsProvider = {
      listOf(
        AgentSessionSnapshot(objId, status = "registered", turnState = "ended", chatActive = true, generation = "g1"),
        AgentSessionSnapshot(memId, status = "registered", turnState = "ended", chatActive = true, generation = "g2"),
      )
    }

    val koController = CommanderChatController(
      scope, session, obj, memoryStore = CommanderChatMemoryStore(), ioDispatcher = Dispatchers.Unconfined, language = "ko-KR",
    )
    val enController = CommanderChatController(
      scope, session, obj, memoryStore = CommanderChatMemoryStore(), ioDispatcher = Dispatchers.Unconfined, language = "en-US",
    )
    assertEquals("지휘관", koController.uiState.value.participants.first().speaker.name)
    assertEquals("Commander", enController.uiState.value.participants.first().speaker.name)

    koController.start()
    waitUntil { session.chatFramesCount(objId) == 1 }
    val chCmd = session.latestChannel(objId)
    chCmd.trySend(CommanderChatFrame.Opened)

    val koFail = "목표 $objId 구성원 「Compose 화면」($memId)의 직전 턴은 실패로 끝났습니다. 연속 실패 2회입니다. 같은 턴의 idle 알림이 와도 성공이 아닙니다.\n사유: rate_limit_429\n배정 임무:\n1. UI\n\n<error-data>\nsecret\n</error-data>"
    val enFail = "The last turn of member \"Compose 화면\" ($memId) in objective $objId ended in failure. Consecutive failures: 3. An idle notice for the same turn does not mean success.\nReason: tool_timeout\n<error-data>\nstack\n</error-data>"
    val koUnrep = "목표 $objId 구성원 「Compose 화면」($memId)의 직전 턴은 실패 없이 닫혔지만, 그 턴에서 전달된 메시지가 없습니다. 배정 임무를 끝내지 못하고 멈췄을 수 있습니다.\n사유: max_turns\n<reason-data>\ndetail\n</reason-data>"
    val enUnrep = "The last turn of member \"Compose 화면\" ($memId) in objective $objId closed without failure, but no message from that turn was delivered.\nReason: silent_exit\n<last-message>\ninternal\n</last-message>"

    listOf(koFail, enFail, koUnrep, enUnrep).forEachIndexed { idx, raw ->
      val escaped = org.json.JSONObject.quote(raw)
      chCmd.trySend(
        CommanderChatFrame.Text(
          """{"seq":${idx + 1},"at":${2000 + idx},"event":{"kind":"dispatch","text":$escaped,"by":{"kind":"plugin","pluginId":"objectives"}}}""",
        ),
      )
    }
    chCmd.trySend(CommanderChatFrame.Text("""{"seq":4.5,"event":{"kind":"snapshot-end","turns":1}}"""))
    waitUntil { koController.uiState.value.allEntries.filterIsInstance<CommanderTimelineEntry.PluginNotice>().size == 4 }

    val notices = koController.uiState.value.allEntries.filterIsInstance<CommanderTimelineEntry.PluginNotice>()
    assertEquals(CommanderPluginNoticeKind.MEMBER_TURN_FAILED, notices[0].noticeKind)
    assertEquals("Compose 화면", notices[0].memberRole)
    assertEquals(2, notices[0].consecutiveFailures)
    assertEquals("", notices[0].text)

    assertEquals(CommanderPluginNoticeKind.MEMBER_TURN_FAILED, notices[1].noticeKind)
    assertEquals("Compose 화면", notices[1].memberRole)
    assertEquals(3, notices[1].consecutiveFailures)
    assertEquals("", notices[1].text)

    assertEquals(CommanderPluginNoticeKind.MEMBER_TURN_UNREPORTED, notices[2].noticeKind)
    assertEquals("Compose 화면", notices[2].memberRole)
    assertEquals("", notices[2].text)

    assertEquals(CommanderPluginNoticeKind.MEMBER_TURN_UNREPORTED, notices[3].noticeKind)
    assertEquals("Compose 화면", notices[3].memberRole)
    assertEquals("", notices[3].text)

    // Individual ledger uses own journal only and excludes board actions.
    assertTrue(koController.uiState.value.allEntries.any { it is CommanderTimelineEntry.BoardAction })
    koController.selectFilter(CommanderTimelineFilter.Participant(objId))
    assertFalse(koController.uiState.value.visibleEntries.any { it is CommanderTimelineEntry.BoardAction })
    assertEquals(4, koController.uiState.value.visibleEntries.filterIsInstance<CommanderTimelineEntry.PluginNotice>().size)

    koController.dispose()
    enController.dispose()
    scope.cancel()
  }

  @Test
  fun f11_attachmentAcceptedCallbackOnlyFiresOnConfirmedServerSuccessAndBroadcastRejectsExplicitly() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val obj = sampleObjective(id = "obj-f11")
    val session = FakeCommanderChatSession().apply {
      sessionsProvider = {
        listOf(AgentSessionSnapshot(obj.id, "running", turnState = "idle", chatActive = true))
      }
    }
    val controller = CommanderChatController(
      scope, session, obj, memoryStore = CommanderChatMemoryStore(), ioDispatcher = Dispatchers.Unconfined,
    )
    controller.setForeground(true)
    controller.start()
    waitUntil { controller.uiState.value.sessionsVerified }

    // 1) Explicit broadcast attachment rejection surfaces broadcast_attachments_unsupported without sending.
    controller.selectRecipient(CommanderSendTarget.All)
    controller.rejectBroadcastAttachments()
    assertEquals("broadcast_attachments_unsupported", controller.uiState.value.lastSendResult?.errorCode)
    assertTrue(session.sentBroadcast.isEmpty())

    // 2) Failed direct send must NOT invoke onAccepted (preserves draft attachments for retry).
    controller.selectRecipient(CommanderSendTarget.Commander)
    var acceptedCount = 0
    session.directSendHandler = { _, _, _, _, _ ->
      CommanderSendWireResult(listOf(CommanderTargetWriteResult(obj.id, CommanderTargetOutcome.FAILED, "busy")))
    }
    controller.updateDraft("retry me")
    controller.send(attachmentIds = listOf("att-1"), onAccepted = { acceptedCount++ })
    waitUntil { !controller.uiState.value.isSending && controller.uiState.value.lastSendResult?.allFailed == true }
    assertEquals(0, acceptedCount)

    // 3) Confirmed server success invokes onAccepted exactly once.
    session.directSendHandler = { _, _, _, _, _ ->
      CommanderSendWireResult(listOf(CommanderTargetWriteResult(obj.id, CommanderTargetOutcome.SENT)))
    }
    controller.send(attachmentIds = listOf("att-1"), onAccepted = { acceptedCount++ })
    waitUntil { !controller.uiState.value.isSending && controller.uiState.value.lastSendResult?.anySucceeded == true }
    assertEquals(1, acceptedCount)

    controller.dispose()
    scope.cancel()
  }

  @Test
  fun f11_clearSentAttachmentsRemovesOnlyClaimedIdsPreservingNewerDrafts() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val png = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0)
    val uploadCalls = AtomicInteger(0)
    val secondStarted = CompletableDeferred<Unit>()
    val secondGate = CompletableDeferred<Unit>()
    val thirdStarted = CompletableDeferred<Unit>()
    val thirdGate = CompletableDeferred<Unit>()
    val discardedIds = CopyOnWriteArrayList<String>()
    val transport = object : com.dotobokuri.fleet.nativeapp.attachments.AttachmentTransport {
      override suspend fun uploadAttachment(bytes: ByteArray, mimeType: String): String {
        return when (val n = uploadCalls.incrementAndGet()) {
          1 -> "att-1"
          2 -> {
            secondStarted.complete(Unit)
            secondGate.await()
            "att-2"
          }
          3 -> {
            thirdStarted.complete(Unit)
            kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
              thirdGate.await()
            }
            "att-3-late"
          }
          else -> error("unexpected extra upload call #$n")
        }
      }
      override suspend fun discardAttachment(id: String) {
        discardedIds.add(id)
      }
      override suspend fun fetchAttachmentPreview(target: com.dotobokuri.fleet.nativeapp.attachments.AttachmentPreviewTarget) =
        com.dotobokuri.fleet.nativeapp.attachments.AttachmentPreviewData(png)
    }
    val composer = com.dotobokuri.fleet.nativeapp.attachments.AttachmentComposerState(
      scope = scope,
      transport = transport,
    )
    try {
      kotlinx.coroutines.withTimeout(5_000L) {
        composer.addRawImages(listOf(png to "first.png"))
        val firstPrepared = composer.prepareAttachmentIdsForSend()
        assertEquals(listOf("att-1"), firstPrepared)

        // Simulate a late-picked / newly added attachment in flight when clearSentAttachments runs.
        composer.addRawImages(listOf(png to "second.png"))
        assertEquals(2, composer.count)
        secondStarted.await()

        composer.clearSentAttachments(firstPrepared)
        assertEquals(listOf("second.png"), composer.items.value.map { it.fileName })
        secondGate.complete(Unit)
        assertEquals(listOf("att-2"), composer.prepareAttachmentIdsForSend())
        assertEquals(2, uploadCalls.get())
        assertTrue(discardedIds.isEmpty())

        // retryUpload on an already-uploaded draft must be a no-op.
        composer.retryUpload(composer.items.value.single().id)
        assertEquals(2, uploadCalls.get())

        // Late completion after removal must not resurrect the removed draft or discard claimed IDs.
        val third = composer.addRawImages(listOf(png to "third.png")).single()
        thirdStarted.await()
        composer.remove(third.id)
        thirdGate.complete(Unit)
        waitUntil { "att-3-late" in discardedIds }
        assertEquals(listOf("second.png"), composer.items.value.map { it.fileName })
        assertEquals(listOf("att-3-late"), discardedIds.toList())
        assertEquals(3, uploadCalls.get())
      }
    } finally {
      secondGate.complete(Unit)
      thirdGate.complete(Unit)
      scope.cancel()
    }
  }

  @Test
  fun openUiAnswerGoesToItsSpeakerLeavesTheDraftAndOpensOnlyThisObjective() = runBlocking {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val memberId = "00000000-0000-4000-8000-0000000000b1"
    val obj = sampleObjective(
      id = "00000000-0000-4000-8000-0000000000a1",
      commodoreId = "cmd-1",
      members = listOf(member(memberId, "builder")),
      missions = listOf(mission("m-1"), mission("m-2")),
    )
    val session = FakeCommanderChatSession().apply {
      sessionsProvider = {
        listOf(
          AgentSessionSnapshot(obj.id, "running", turnState = "idle", chatActive = true),
          AgentSessionSnapshot(memberId, "running", turnState = "idle", chatActive = true),
        )
      }
    }
    val controller = CommanderChatController(
      scope, session, obj, memoryStore = CommanderChatMemoryStore(), ioDispatcher = Dispatchers.Unconfined,
    )
    controller.setForeground(true)
    controller.start()
    waitUntil { controller.uiState.value.sessionsVerified }

    // Send carries only the button text, to the speaker; the draft and chosen recipient stay.
    controller.selectRecipient(CommanderSendTarget.Member(memberId))
    controller.updateDraft("내가 쓰던 글")
    controller.sendOpenUiReply("병합해 줘", toCommodore = false)
    waitUntil { !controller.uiState.value.isSending && controller.uiState.value.lastSendResult != null }
    assertEquals(listOf(Triple(obj.id, null as String?, "병합해 줘")), session.sentDirect.toList())
    controller.sendOpenUiReply("사령관에게", toCommodore = true)
    waitUntil { session.sentCommodore.isNotEmpty() && !controller.uiState.value.isSending }
    assertEquals(Triple("cmd-1", obj.id, "사령관에게"), session.sentCommodore.single())
    assertEquals("내가 쓰던 글", controller.uiState.value.draftText)
    assertEquals(CommanderSendTarget.Member(memberId), controller.uiState.value.selectedRecipient)

    // Draft replaces the composer text without sending.
    controller.fillDraftFromOpenUi("초안으로 채움")
    assertEquals("초안으로 채움", controller.uiState.value.draftText)
    assertEquals(1, session.sentDirect.size)

    // Inside a member ledger the answer ports are off (web passes none to MemberLedger).
    controller.selectFilter(CommanderTimelineFilter.Participant(memberId))
    assertFalse(commanderOpenUiActionsEnabled(controller.uiState.value, CommanderSpeakerKind.COMMANDER, isStreaming = false))
    controller.sendOpenUiReply("원장에서", toCommodore = false)
    controller.fillDraftFromOpenUi("원장 초안")
    assertEquals(1, session.sentDirect.size)
    controller.selectFilter(CommanderTimelineFilter.All)
    val root = controller.uiState.value
    assertTrue(commanderOpenUiActionsEnabled(root, CommanderSpeakerKind.COMMODORE, isStreaming = false))
    assertFalse(commanderOpenUiActionsEnabled(root, CommanderSpeakerKind.MEMBER, isStreaming = false))
    assertFalse(commanderOpenUiActionsEnabled(root, CommanderSpeakerKind.COMMANDER, isStreaming = true))

    // Open: missions of this objective and this objective only.
    val opened = mutableListOf<String?>()
    val navigator = CommanderOpenUiNavigator(
      objective = { obj },
      openMission = { opened += it },
      openObjectiveInfo = { opened += null },
    )
    assertTrue(navigator.canOpen("mission:2"))
    assertFalse(navigator.canOpen("mission:3"))
    assertTrue(navigator.canOpen("objective:${obj.id}"))
    assertFalse(navigator.canOpen("objective:00000000-0000-4000-8000-0000000000ff"))
    assertFalse(navigator.canOpen("commodore:00000000-0000-4000-8000-0000000000c1"))
    navigator.open("mission:2")
    navigator.open("objective:${obj.id}")
    navigator.open("mission:3")
    assertEquals(listOf<String?>("m-2", null), opened)

    // Revoked sessions send nothing.
    session.invalidate()
    controller.sendOpenUiReply("만료 후", toCommodore = false)
    assertEquals(1, session.sentDirect.size)

    controller.dispose()
    scope.cancel()
  }
}

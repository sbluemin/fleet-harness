package com.dotobokuri.fleet.nativeapp.taskforce

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceCandidate
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceDocument
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskForceRoomTests {

  private val roomId = "aaaa1111-1111-4111-8111-aaaaaaaa1111"
  private val cmAlpha = "11111111-1111-4111-8111-111111111111"
  private val cmBeta = "22222222-2222-4222-8222-222222222222"
  private val cmGamma = "33333333-3333-4333-8333-333333333333"

  private fun summary(
    id: String = roomId,
    name: String = "Squad",
    topic: String = "Topic",
    members: List<String> = listOf(cmAlpha, cmBeta, cmGamma),
    createdAt: Long = 1_000L,
    lastSeq: Long = 2L,
    judging: List<String> = emptyList(),
    preview: TaskForcePreview? = TaskForcePreview(at = 2_000L, text = "preview"),
  ) = TaskForceSummary(id, name, topic, members, createdAt, lastSeq, judging, preview)

  private fun entry(
    seq: Long,
    at: Long = seq * 1_000L,
    kind: String = "person",
    commodoreId: String? = null,
    code: String? = null,
    text: String = "msg-$seq",
    mentions: List<String> = emptyList(),
    actions: List<TaskForceAction> = emptyList(),
    images: List<TaskForceLedgerImage> = emptyList(),
  ) = TaskForceEntry(seq, at, kind, commodoreId, code, text, mentions, actions, images)

  private fun TaskForceRoomStore.mention(id: String, name: String = "Alpha") {
    edit(state.value.document.startReference().select(ReferenceCandidate(id, name)))
  }

  private data class PostedCall(
    val id: String, val text: String, val mentions: List<String>, val clientSendId: UUID, val supersedes: Long?,
  )

  private class SyntheticTaskForceApi(
    var readHandler: suspend (String, Long?) -> TaskForcePage = { id, _ ->
      TaskForcePage(
        room = TaskForceSummary(id, "Room", "Topic", listOf("11111111-1111-4111-8111-111111111111"), 100L, 0L, emptyList(), null),
        entries = emptyList(), hasMore = false, judgingAt = 100L,
      )
    },
    var postHandler: suspend (String, String, List<String>, UUID) -> TaskForceReceipt = { _, _, _, _ ->
      throw TaskForceException(TaskForceFailure.FAILED)
    },
  ) : TaskForceAPI {
    val posted = mutableListOf<PostedCall>()
    val readBeforeArgs = mutableListOf<Long?>()
    override suspend fun list(): List<TaskForceSummary> = emptyList()
    override suspend fun read(id: String, before: Long?): TaskForcePage {
      readBeforeArgs += before
      return readHandler(id, before)
    }
    override suspend fun post(
      id: String,
      text: String,
      mentions: List<String>,
      clientSendId: UUID,
      images: List<TaskForcePostImage>, supersedes: Long?,
    ): TaskForceReceipt {
      posted += PostedCall(id, text, mentions, clientSendId, supersedes)
      return postHandler(id, text, mentions, clientSendId)
    }
  }

  @Test
  fun requiresLoadedBeforeSendAndSeparatesDefaultVsExplicitById() = runBlocking {
    val room = summary(members = listOf(cmAlpha, cmBeta, cmGamma))
    val api = SyntheticTaskForceApi(
      readHandler = { _, _ -> TaskForcePage(room, emptyList(), false, 10L) },
      postHandler = { _, text, mentions, _ ->
        val seq = if (mentions.isEmpty()) 1L else 2L
        TaskForceReceipt(room.copy(lastSeq = seq), entry(seq = seq, text = text, mentions = mentions))
      },
    )
    val store = TaskForceRoomStore(room.id, api, isCurrent = { true }, initialSummary = room)

    // initialSummary alone must not enable sending before initial read completes.
    store.updateDraft("before load")
    assertFalse(store.state.value.canSend)
    store.send()
    assertEquals(0, api.posted.size)

    store.loadInitial()
    assertTrue(store.state.value.canSend)

    // Default person send omits mentions even when body contains "@Alpha".
    store.updateDraft("@Alpha check")
    store.send()
    assertEquals(1, api.posted.size)
    assertEquals(emptyList<String>(), api.posted[0].mentions)
    assertEquals("", store.state.value.draftText)

    // Duplicate labels are tracked and sent strictly by ID.
    val labels = disambiguateMemberLabels(room.members) { if (it == cmGamma) "Gamma" else "Alpha" }
    assertTrue(labels[cmAlpha] != labels[cmBeta])

    store.updateDraft("only beta")
    store.mention(cmBeta)
    store.send()
    assertEquals(2, api.posted.size)
    assertEquals(listOf(cmBeta), api.posted[1].mentions)
    assertEquals(emptyList<String>(), store.state.value.selectedRecipientIds)

    assertFalse(shouldShowCommodoreRecipients(cmAlpha, emptyList(), room.members))
    assertFalse(shouldShowCommodoreRecipients(cmAlpha, listOf(cmBeta, cmGamma), room.members))
    assertTrue(shouldShowCommodoreRecipients(cmAlpha, listOf(cmBeta), room.members))
  }

  @Test
  fun staleRecipientBlocksSendAndLateReadDoesNotRestoreDepartedMember() = runBlocking {
    val initialRoom = summary(members = listOf(cmAlpha, cmBeta, cmGamma), lastSeq = 4L)
    val lateReadGate = CompletableDeferred<TaskForcePage>()
    var readCalls = 0
    val api = SyntheticTaskForceApi(
      readHandler = { _, _ ->
        readCalls += 1
        if (readCalls == 1) TaskForcePage(initialRoom, emptyList(), false, 10L)
        else lateReadGate.await()
      },
      postHandler = { _, text, mentions, _ ->
        TaskForceReceipt(initialRoom.copy(members = listOf(cmAlpha, cmGamma), lastSeq = 5L), entry(seq = 5L, text = text, mentions = mentions))
      },
    )
    val store = TaskForceRoomStore(initialRoom.id, api, isCurrent = { true })
    store.loadInitial()
    store.updateDraft("ping beta")
    store.mention(cmBeta)
    store.mention(cmGamma, "Gamma")

    // Start a refresh, then receive a newer State removing cmBeta at the same lastSeq.
    val refreshJob = launch(start = CoroutineStart.UNDISPATCHED) { store.reconnectRefresh() }
    store.receive(TaskForceEvent.State(initialRoom.copy(members = listOf(cmAlpha, cmGamma), preview = null)))
    // Complete late read carrying stale members at same lastSeq: must NOT resurrect cmBeta.
    lateReadGate.complete(TaskForcePage(initialRoom, emptyList(), false, 10L))
    refreshJob.join()

    assertEquals(listOf(cmAlpha, cmGamma), store.state.value.members)
    assertEquals(setOf(cmBeta), store.state.value.staleRecipientIds)
    assertFalse(store.state.value.canSend)
    assertEquals("preview", store.state.value.room?.preview?.text)

    store.send()
    assertEquals(0, api.posted.size)
    assertEquals("ping beta @Alpha @Gamma", store.state.value.document.serialize { it.name })
    store.edit(store.state.value.document.remove(cmBeta))
    assertTrue(store.state.value.canSend)
    assertEquals(listOf(cmGamma), store.state.value.selectedRecipientIds)
    store.send()
    assertEquals(1, api.posted.size)
    assertEquals(listOf(cmGamma), api.posted[0].mentions)
  }

  @Test
  fun delayedPagesAndStaleFailuresDoNotClobberNewerState() = runBlocking {
    val firstReadGate = CompletableDeferred<TaskForcePage>()
    val room = summary(lastSeq = 10L, judging = listOf(cmAlpha))
    var readCalls = 0
    val api = SyntheticTaskForceApi(
      readHandler = { _, before ->
        if (before != null) {
          TaskForcePage(room, listOf(entry(seq = 7L), entry(seq = 8L)), false, 50L)
        } else {
          readCalls += 1
          if (readCalls == 1) firstReadGate.await()
          else TaskForcePage(room, listOf(entry(seq = 9L), entry(seq = 10L)), true, 100L)
        }
      },
    )
    val store = TaskForceRoomStore(room.id, api, isCurrent = { true })

    val oldLoad = launch(start = CoroutineStart.UNDISPATCHED) { store.loadInitial() }
    // Newer reconnectRefresh succeeds before older loadInitial fails.
    store.reconnectRefresh()
    store.receive(TaskForceEvent.Ledger(room.id, entry(seq = 11L), null))
    store.receive(TaskForceEvent.Judging(room.id, listOf(cmBeta), 200L))
    store.receive(TaskForceEvent.Judging(room.id, listOf(cmGamma), 150L))

    firstReadGate.completeExceptionally(TaskForceException(TaskForceFailure.FAILED))
    oldLoad.join()

    assertNull(store.state.value.loadError)
    assertEquals(listOf(9L, 10L, 11L), store.state.value.entries.map { it.seq })
    assertEquals(listOf(cmBeta), store.state.value.judging)
    assertTrue(store.state.value.hasMore)

    assertTrue(store.loadThrough(7L))
    assertEquals(listOf(null, null, 9L), api.readBeforeArgs)
    assertEquals(listOf(7L, 8L, 9L, 10L, 11L), store.state.value.entries.map { it.seq })
    assertFalse(store.state.value.hasMore)

    val cursors = TaskForceCursors()
    cursors.markTaskforceRead(roomId, 6L, 0)
    val later = SyntheticTaskForceApi(readHandler = { _, before ->
      val seq = if (before == null) 10L else 7L
      TaskForcePage(room.copy(counts = TaskForceCounts(0, 2)),
        listOf(entry(seq, kind = "commodore", commodoreId = cmAlpha)), before == null, 100L)
    })
    val paged = TaskForceRoomStore(roomId, later, { true }, cursors = cursors)
    paged.loadInitial()
    assertEquals(7L, paged.loadFirstUnread())
    assertEquals(listOf(null, 10L), later.readBeforeArgs)
  }

  @Test
  fun echoBeforeAckRapidTapCancelAndDraftEditDeduplicateToOneEntry() = runBlocking {
    val sendId1 = UUID.fromString("f1000001-0001-4001-8001-000000000001")
    val sendId2 = UUID.fromString("f1000002-0002-4002-8002-000000000002")
    val sendId3 = UUID.fromString("f1000003-0003-4003-8003-000000000003")
    val ids = mutableListOf(sendId1, sendId2, sendId3)
    val room = summary(lastSeq = 1L)
    val firstPostGate = CompletableDeferred<TaskForceReceipt>()
    val cancelPostGate = CompletableDeferred<TaskForceReceipt>()
    var callCount = 0

    val api = SyntheticTaskForceApi(
      readHandler = { _, _ -> TaskForcePage(room, listOf(entry(seq = 1L)), false, 10L) },
      postHandler = { _, text, mentions, _ ->
        callCount += 1
        when (callCount) {
          1 -> firstPostGate.await()
          2 -> cancelPostGate.await()
          else -> TaskForceReceipt(room.copy(lastSeq = 3L), entry(seq = 3L, text = text, mentions = mentions))
        }
      },
    )
    val store = TaskForceRoomStore(room.id, api, isCurrent = { true }, idGenerator = { ids.removeAt(0) })
    store.loadInitial()

    store.updateDraft("first")
    val sendJob1 = launch(start = CoroutineStart.UNDISPATCHED) { store.send() }
    store.send() // rapid duplicate ignored
    assertEquals(1, api.posted.size)

    store.updateDraft("edited while sending")
    store.mention(cmBeta, "Beta")
    // Non-person echo with matching clientSendId must NOT confirm our send.
    store.receive(TaskForceEvent.Ledger(room.id, entry(seq = 2L, kind = "commodore", commodoreId = cmAlpha, text = "other"), sendId1))
    assertTrue(store.state.value.isSending)

    // Person echo confirms send while preserving edited draft.
    store.receive(TaskForceEvent.Ledger(room.id, entry(seq = 2L, kind = "person", text = "first"), sendId1))
    assertEquals(TaskForceSendStatus.Idle, store.state.value.sendStatus)
    assertEquals("edited while sending @Beta", store.state.value.document.serialize { it.name })
    assertEquals(listOf(cmBeta), store.state.value.selectedRecipientIds)

    firstPostGate.completeExceptionally(TaskForceException(TaskForceFailure.FAILED))
    sendJob1.join()
    assertEquals(TaskForceSendStatus.Idle, store.state.value.sendStatus)
    assertEquals(listOf(1L, 2L), store.state.value.entries.map { it.seq })

    // Cancellation during send must reset sendStatus to Idle (never stuck in Sending).
    val cancelJob = launch(start = CoroutineStart.UNDISPATCHED) { store.send() }
    assertTrue(store.state.value.isSending)
    cancelJob.cancel()
    cancelJob.join()
    assertEquals(TaskForceSendStatus.Idle, store.state.value.sendStatus)

    // Ack-before-echo deduplicates to 1 entry.
    store.send()
    store.receive(TaskForceEvent.Ledger(room.id, entry(seq = 3L, kind = "person", text = "edited while sending"), sendId3))
    assertEquals(listOf(1L, 2L, 3L), store.state.value.entries.map { it.seq })
    assertEquals("", store.state.value.draftText)
  }

  @Test
  fun failedVsUncertainAndLateEchoAfterUncertainPreservesEditedDraft() = runBlocking {
    val sendId1 = UUID.fromString("f1000004-0004-4004-8004-000000000004")
    val sendId2 = UUID.fromString("f1000005-0005-4005-8005-000000000005")
    val ids = mutableListOf(sendId1, sendId2)
    val room = summary()
    var failMode = TaskForceFailure.INVALID

    val api = SyntheticTaskForceApi(
      readHandler = { _, _ -> TaskForcePage(room, emptyList(), false, 1L) },
      postHandler = { _, _, _, _ -> throw TaskForceException(failMode) },
    )
    val store = TaskForceRoomStore(room.id, api, isCurrent = { true }, idGenerator = { ids.removeAt(0) })
    store.loadInitial()

    store.updateDraft("original")
    store.send()
    assertEquals(TaskForceSendStatus.Failed(TaskForceFailure.INVALID), store.state.value.sendStatus)
    assertEquals("original", store.state.value.draftText)

    failMode = TaskForceFailure.FAILED
    store.send()
    assertEquals(TaskForceSendStatus.Uncertain(sendId2), store.state.value.sendStatus)
    assertEquals(2, api.posted.size)

    // User edits draft after Uncertain; late echo must resolve Uncertain WITHOUT wiping the edit.
    store.updateDraft("revised after uncertain")
    store.receive(TaskForceEvent.Ledger(room.id, entry(seq = 9L, kind = "person", text = "original"), sendId2))
    assertEquals(TaskForceSendStatus.Idle, store.state.value.sendStatus)
    assertEquals(listOf(9L), store.state.value.entries.map { it.seq })
    assertEquals("revised after uncertain", store.state.value.draftText)
  }

  @Test
  fun revocationDirectoryCurrentnessAndBackPriority() = runBlocking {
    var authorized = true
    val pageGate = CompletableDeferred<TaskForcePage>()
    val room = summary()
    val api = object : TaskForceAPI {
      override suspend fun list(): List<TaskForceSummary> = listOf(room)
      override suspend fun read(id: String, before: Long?): TaskForcePage = pageGate.await()
      override suspend fun post(
        id: String,
        text: String,
        mentions: List<String>,
        clientSendId: UUID,
        images: List<TaskForcePostImage>, supersedes: Long?,
      ): TaskForceReceipt =
        throw TaskForceException(TaskForceFailure.UNAVAILABLE)
    }
    val directory = TaskForceDirectory(api) { authorized }
    directory.load()
    assertTrue(directory.onOpenTaskForce(room.id, directory.snapshot.value.generation))
    val visit = directory.snapshot.value.visit!!

    val store = TaskForceRoomStore(room.id, api, isCurrent = { directory.isCurrent(visit) }, initialSummary = room)
    store.openSheet(TaskForceSheetTab.MEMBERS)
    assertTrue(store.handleBack())
    assertNull(store.state.value.activeSheetTab)
    assertFalse(store.handleBack())

    val loadJob = launch(start = CoroutineStart.UNDISPATCHED) { store.loadInitial() }
    authorized = false
    directory.hide()
    pageGate.complete(TaskForcePage(room, listOf(entry(seq = 1L)), false, 10L))
    loadJob.join()
    assertTrue(store.state.value.hidden)
    assertTrue(store.state.value.entries.isEmpty())
    assertNull(store.state.value.room)

    val activeApi = SyntheticTaskForceApi(readHandler = { _, _ -> TaskForcePage(room, listOf(entry(seq = 1L)), false, 10L) })
    val activeStore = TaskForceRoomStore(room.id, activeApi, isCurrent = { true })
    activeStore.loadInitial()
    activeStore.updateDraft("private draft")
    activeStore.mention(room.members.first())
    activeStore.receive(TaskForceEvent.Removed(room.id))
    assertEquals("", activeStore.state.value.draftText)
    assertTrue(activeStore.state.value.selectedRecipientIds.isEmpty())
    assertTrue(activeStore.state.value.unavailable)
    assertTrue(activeStore.state.value.hidden)
    assertTrue(activeStore.state.value.entries.isEmpty())
    assertFalse(activeStore.state.value.canSend)
  }

  @Test
  fun homeRowTimestampPreviewFallbackAndMixedRanking() {
    val withPreview = summary(id = roomId, topic = "T1", createdAt = 100L, preview = TaskForcePreview(500L, "**Bold** `x`"))
    val topicOnly = summary(id = "bbbb2222-2222-4222-8222-bbbbbbbb2222", topic = "T2", createdAt = 300L, preview = null)
    val emptyRoom = summary(id = "cccc3333-3333-4333-8333-cccccccc3333", topic = " ", createdAt = 200L, preview = null)

    assertEquals(500L, taskForceRowTimestamp(withPreview))
    assertEquals("Bold x", taskForceRowPreview(withPreview, "empty"))
    assertEquals(300L, taskForceRowTimestamp(topicOnly))
    assertEquals("T2", taskForceRowPreview(topicOnly, "empty"))
    assertEquals("empty", taskForceRowPreview(emptyRoom, "empty"))

    val mixed = listOf<TaskForceHomeMixedItem<String>>(
      TaskForceHomeMixedItem.TaskForce(withPreview),
      TaskForceHomeMixedItem.Commodore(cmAlpha, 400L, cmAlpha),
      TaskForceHomeMixedItem.TaskForce(topicOnly),
    )
    assertEquals(listOf(cmAlpha, topicOnly.id, withPreview.id), sortMixedByRosterOrder(mixed, listOf(cmAlpha, topicOnly.id)).map { it.rosterId })
    assertEquals(listOf(withPreview.id, cmAlpha, topicOnly.id), selectRecentMixedActivity(mixed, 8).map { it.rosterId })
  }

  @Test
  fun inlineImageAttachmentPostsWithImagesAndClearsOnRoomHide() = runBlocking {
    val room = summary(members = listOf(cmAlpha, cmBeta))
    val receivedImages = mutableListOf<List<TaskForcePostImage>>()
    var current = true
    val api = object : TaskForceAPI {
      override suspend fun list(): List<TaskForceSummary> = listOf(room)
      override suspend fun read(id: String, before: Long?): TaskForcePage =
        TaskForcePage(room, emptyList(), false, 10L)
      override suspend fun post(
        id: String,
        text: String,
        mentions: List<String>,
        clientSendId: UUID,
        images: List<TaskForcePostImage>, supersedes: Long?,
      ): TaskForceReceipt {
        receivedImages += images
        val postedEntry = entry(seq = 1L, kind = "person", text = text, mentions = mentions)
        return TaskForceReceipt(room.copy(lastSeq = 1L), postedEntry)
      }
    }
    val store = TaskForceRoomStore(room.id, api, isCurrent = { current }, initialSummary = room)
    store.loadInitial()
    val img = TaskForcePostImage(name = "shot.png", mime = "image/png", dataBase64 = "iVBORw0KGgo=")
    store.setDraftImages(listOf(img))
    // Server taskforcePostSchema requires text.trim().min(1): image-only send must remain disabled.
    assertFalse(store.state.value.canSend)
    store.updateDraft("check screenshot")
    assertTrue(store.state.value.canSend)
    store.send()
    assertEquals(1, receivedImages.size)
    assertEquals(listOf(img), receivedImages[0])
    assertTrue(store.state.value.draftImages.isEmpty())

    // A concealed visit must not retain its visible image state.
    store.setDraftImages(listOf(img))
    assertEquals(1, store.state.value.draftImages.size)
    current = false
    assertFalse(store.enforceCurrent())
    assertTrue(store.state.value.draftImages.isEmpty())
  }

  @Test
  fun hoistedPickCoordinatorIsolatesSessionRoomRequestAndSnapshotSendClearPreservesNewerImage() = runBlocking {
    val coord = TaskForceAttachmentPickCoordinator()
    val req1 = coord.beginPick("s1", "c1", "a1", "room-1")
    assertTrue(req1 != null && coord.isLaunchInFlight)
    // Overlapping launch must be refused while OS picker is in flight.
    assertNull(coord.beginPick("s1", "c1", "a1", "room-1"))

    // Clear (e.g., room close or session change) abandons in-flight launch so late OS callback is dropped.
    coord.clear()
    coord.onLauncherCallback(emptyList())
    assertFalse(coord.isLaunchInFlight)
    assertNull(coord.consumeIfMatching("s1", "c1", "a1", "room-1"))

    // Mismatched session drops completed snapshot; matching session consumes exactly once.
    val req2 = coord.beginPick("s1", "c1", "a1", "room-1")
    assertTrue(req2 != null)
    coord.onLauncherCallback(emptyList())
    assertNull(coord.consumeIfMatching("s2", "c1", "a1", "room-1"))
    assertNull(coord.consumeIfMatching("s1", "c1", "a1", "room-1"))

    val req3 = coord.beginPick("s1", "c1", "a1", "room-1")
    assertTrue(req3 != null)
    coord.onLauncherCallback(emptyList())
    val matched = coord.consumeIfMatching("s1", "c1", "a1", "room-1")
    assertEquals(req3, matched?.requestId)
    assertNull(coord.consumeIfMatching("s1", "c1", "a1", "room-1"))

    // A departed member blocks send until that chip is removed.
    val room = summary(members = listOf(cmAlpha, cmBeta))
    val gate = CompletableDeferred<TaskForceReceipt>()
    var postCalls = 0
    val api = object : TaskForceAPI {
      override suspend fun list() = listOf(room)
      override suspend fun read(id: String, before: Long?) = TaskForcePage(room, emptyList(), false, 10L)
      override suspend fun post(
        id: String, text: String, mentions: List<String>, clientSendId: UUID, images: List<TaskForcePostImage>, supersedes: Long?,
      ): TaskForceReceipt {
        postCalls++
        return gate.await()
      }
    }
    val store = TaskForceRoomStore(room.id, api, isCurrent = { true }, initialSummary = room)
    store.loadInitial()
    store.updateDraft("hello")
    store.mention(cmGamma)
    assertEquals(listOf(cmGamma), store.state.value.selectedRecipientIds)
    assertEquals(setOf(cmGamma), store.state.value.staleRecipientIds)
    assertFalse(store.state.value.canSend)
    store.send()
    assertEquals(0, postCalls)

    // Removing the stale chip unblocks send; snapshot-scoped send clear removes only submitted localId.
    store.edit(store.state.value.document.remove(cmGamma))
    val img1 = TaskForcePostImage("a.png", "image/png", "iVBORw0KGgo=", localId = "loc-1")
    val img2 = TaskForcePostImage("b.png", "image/png", "iVBORw0KGgo=", localId = "loc-2")
    store.setDraftImages(listOf(img1))
    val sendJob = launch(start = CoroutineStart.UNDISPATCHED) { store.send() }
    // User adds a second image while first send is still in flight.
    store.setDraftImages(listOf(img1, img2))
    gate.complete(TaskForceReceipt(room.copy(lastSeq = 1L), entry(seq = 1L, kind = "person", text = "hello")))
    sendJob.join()
    assertEquals(1, postCalls)
    assertEquals(TaskForceSendStatus.Idle, store.state.value.sendStatus)
    assertEquals(listOf(img2), store.state.value.draftImages)
  }
  @Test fun compositionAndAtomicChipEditsSurviveMiddleInsertions() {
    val min = ReferenceCandidate(cmAlpha, "민수")
    val other = ReferenceCandidate(cmBeta, "지연")
    val candidates = listOf(min, other)
    fun input(text: String, caret: Int, start: Int? = null) =
      TextFieldValue(text, TextRange(caret), start?.let { TextRange(it, caret) })
    var doc = ReferenceDocument(input("hi@x", 4))
    assertNull(doc.token())
    doc = doc.edit(input("hi @ㅁ end", 5, 4))
    assertEquals(TextRange(4, 5), doc.value.composition)
    doc = doc.edit(input("hi @민 end", 5, 4))
    assertEquals(input("hi @민 end", 5, 4), doc.value)
    assertEquals(listOf(min), doc.suggestions(candidates))
    val picked = doc.select(min)
    assertEquals("hi @민수  end", picked.serialize { it.name })
    assertEquals(listOf(other), picked.startReference().suggestions(candidates))
    val removed = picked.edit(input(picked.value.text.removeRange(4, 5), 4))
    assertEquals("hi  end", removed.value.text)
    assertTrue(removed.ids.isEmpty())
    val adjacent = picked.edit(input(picked.value.text, 4))
    assertTrue(adjacent.edit(input(adjacent.value.text.removeRange(3, 4), 3)).ids.isEmpty())
    doc = picked.edit(input(picked.value.text.replaceRange(5, 5, "ㅎ"), 6, 5))
    doc = doc.edit(input(doc.value.text.replaceRange(5, 6, "한"), 6, 5))
    assertEquals(TextRange(5, 6), doc.value.composition)
    assertEquals("hi @민수 한 end", doc.serialize { it.name })
    val earlier = doc.edit(input(doc.value.text, 0)).startReference().select(other)
    assertEquals(listOf(cmBeta, cmAlpha), earlier.ids)
    assertEquals("@지연 hi @민수 한 end", earlier.serialize { it.name })
  }

  @Test fun draftSurvivesVisitsFailuresAndMemberChangesWithinOneLogin() = runBlocking {
    val memory = TaskForceMemory()
    val room = summary()
    var failure = TaskForceFailure.INVALID
    val api = SyntheticTaskForceApi(
      readHandler = { _, _ -> TaskForcePage(room, listOf(entry(2)), false, 1) },
      postHandler = { _, _, _, _ -> throw TaskForceException(failure) },
    )
    fun open() = TaskForceRoomStore(roomId, api, { true }, room, draft = memory.draft(roomId))
    val first = open()
    first.loadInitial()
    first.updateDraft("안녕")
    first.mention(cmBeta, "민수")
    first.toggleSupersedes()
    val images = listOf(TaskForcePostImage("photo.png", "image/png", "AA==", "local"))
    first.setDraftImages(images)
    val second = open()
    second.loadInitial()
    assertEquals(first.state.value.document, second.state.value.document)
    assertTrue(memory.draft("another").document.ids.isEmpty())
    for (reason in listOf(TaskForceFailure.INVALID, TaskForceFailure.FAILED)) {
      failure = reason
      second.send(mapOf(cmBeta to "새 이름"))
      assertEquals("안녕 @새 이름", api.posted.last().text)
      assertEquals(2L, api.posted.last().supersedes)
      assertEquals(2L, second.state.value.supersedesSeq)
      assertEquals(images, second.state.value.draftImages)
      assertEquals(first.state.value.document, second.state.value.document)
    }
    val lateId = api.posted.last().clientSendId
    assertEquals(TaskForceSendStatus.Uncertain(lateId), open().state.value.sendStatus)
    second.mention(cmAlpha, "지연")
    memory.confirmAway(TaskForceEvent.Ledger(roomId, entry(3), lateId))
    val restored = open().state.value
    assertEquals(TaskForceSendStatus.Idle, restored.sendStatus)
    assertEquals(listOf(cmBeta, cmAlpha), restored.selectedRecipientIds)
    assertTrue(restored.draftImages.isEmpty())
    assertEquals("안녕 @민수 @지연", restored.document.serialize { it.name })
    memory.remove(roomId)
    assertTrue(open().state.value.draftImages.isEmpty())
    assertTrue(open().state.value.document.ids.isEmpty())
    assertNull(open().state.value.supersedesSeq)
  }

  @Test fun foldedRepliesStatusesAndVisibleCountsUseOnlyRelevantRows() {
    val request = entry(1)
    val answer = entry(2, kind = "commodore", commodoreId = cmAlpha).copy(replyTo = 1, respondingTo = 8)
    val replacement = entry(3).copy(supersedes = 1)
    val followup = entry(4, kind = "commodore", commodoreId = cmBeta).copy(respondingTo = 2)
    val action = entry(5, kind = "commodore", commodoreId = cmGamma, text = "  ").copy(replyTo = 1)
    val admiral = entry(6, kind = "admiral")
    val entries = listOf(request, answer, replacement, followup, action, admiral)
    val folds = analyzeTaskforceSupersedes(entries)
    assertEquals(listOf(answer, followup), folds.groupsByTargetSeq[1L]?.replies)
    assertEquals(listOf(1L, "new-replies", "fold-1", 3L, 5L, 6L),
      folds.rows(entries, emptySet(), 2L).map { it.key })
    assertEquals(listOf(1L, "fold-1", 2L, "new-replies", 4L, 3L, 5L, 6L),
      folds.rows(entries, setOf(1L), 4L).map { it.key })
    assertEquals(1L, computeReadCommodoreCountAtSeq(entries, 2, 2))
    assertEquals("긴 문장", extractTaskforceExcerpt("\n  > **긴**  _문장_\n다음", 4))
    assertEquals("긴 문…", extractTaskforceExcerpt("1. 긴 문장입니다", 4))
    val status = TaskForceJudging(listOf(cmAlpha, cmBeta), listOf(cmBeta), mapOf(
      cmAlpha to TaskForceOutcome("failed", 6000), cmGamma to TaskForceOutcome("silent", 5999)))
    val members = listOf(cmAlpha, cmBeta, cmGamma)
    assertEquals(mapOf(TaskForceProgress.REVIEWING to listOf(cmBeta), TaskForceProgress.FAILED to listOf(cmAlpha)),
      computeTaskforceMemberStatuses(members, entries, status, false))
    assertEquals(mapOf(TaskForceProgress.FAILED to listOf(cmAlpha)), computeTaskforceMemberStatuses(members, entries, status, true))
    assertEquals(mapOf(TaskForceProgress.WAITING to listOf(cmAlpha), TaskForceProgress.REVIEWING to listOf(cmBeta)),
      computeTaskforceMemberStatuses(members, entries, status.copy(outcomes = emptyMap()), false))
  }
}

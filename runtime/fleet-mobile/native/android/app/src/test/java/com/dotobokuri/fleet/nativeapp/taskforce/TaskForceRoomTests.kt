package com.dotobokuri.fleet.nativeapp.taskforce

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

  private data class PostedCall(val id: String, val text: String, val mentions: List<String>, val clientSendId: UUID)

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
      images: List<TaskForcePostImage>,
    ): TaskForceReceipt {
      posted += PostedCall(id, text, mentions, clientSendId)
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

    store.toggleRecipient(cmBeta)
    store.updateDraft("only beta")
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
    store.toggleRecipient(cmBeta)
    store.updateDraft("ping beta")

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
    assertEquals("ping beta", store.state.value.draftText)

    store.removeRecipient(cmBeta)
    store.toggleRecipient(cmGamma)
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

    store.loadEarlier()
    assertEquals(listOf(null, null, 9L), api.readBeforeArgs)
    assertEquals(listOf(7L, 8L, 9L, 10L, 11L), store.state.value.entries.map { it.seq })
    assertFalse(store.state.value.hasMore)
  }

  @Test
  fun echoBeforeAckRapidTapCancelAndDraftEditDeduplicateToOneEntry() = runBlocking {
    val sendId1 = UUID.fromString("f1000001-0001-4001-8001-000000000001")
    val sendId2 = UUID.fromString("f1000002-0002-4002-8002-000000000002")
    val sendId3 = UUID.fromString("f1000003-0003-4003-8003-000000000003")
    val ids = ArrayDeque(listOf(sendId1, sendId2, sendId3))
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
    val store = TaskForceRoomStore(room.id, api, isCurrent = { true }, idGenerator = { ids.removeFirst() })
    store.loadInitial()

    store.updateDraft("first")
    val sendJob1 = launch(start = CoroutineStart.UNDISPATCHED) { store.send() }
    store.send() // rapid duplicate ignored
    assertEquals(1, api.posted.size)

    store.updateDraft("edited while sending")
    // Non-person echo with matching clientSendId must NOT confirm our send.
    store.receive(TaskForceEvent.Ledger(room.id, entry(seq = 2L, kind = "commodore", commodoreId = cmAlpha, text = "other"), sendId1))
    assertTrue(store.state.value.isSending)

    // Person echo confirms send while preserving edited draft.
    store.receive(TaskForceEvent.Ledger(room.id, entry(seq = 2L, kind = "person", text = "first"), sendId1))
    assertEquals(TaskForceSendStatus.Idle, store.state.value.sendStatus)
    assertEquals("edited while sending", store.state.value.draftText)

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
    val ids = ArrayDeque(listOf(sendId1, sendId2))
    val room = summary()
    var failMode = TaskForceFailure.INVALID

    val api = SyntheticTaskForceApi(
      readHandler = { _, _ -> TaskForcePage(room, emptyList(), false, 1L) },
      postHandler = { _, _, _, _ -> throw TaskForceException(failMode) },
    )
    val store = TaskForceRoomStore(room.id, api, isCurrent = { true }, idGenerator = { ids.removeFirst() })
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
        images: List<TaskForcePostImage>,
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
    activeStore.toggleRecipient(room.members.first())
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
        images: List<TaskForcePostImage>,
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

    // Room hide / switch clears draft images so nothing leaks across rooms.
    store.setDraftImages(listOf(img))
    assertEquals(1, store.state.value.draftImages.size)
    current = false
    assertFalse(store.enforceCurrent())
    assertTrue(store.state.value.draftImages.isEmpty())
  }

  @Test
  fun hoistedPickCoordinatorIsolatesSessionRoomRequestAndSnapshotSendClearPreservesNewerImage() = runBlocking {
    val coord = TaskForceAttachmentPickCoordinator()
    val req1 = coord.beginPick("s1", "c1", "a1", "room-1", "draft", emptyList(), listOf(cmAlpha))
    assertTrue(req1 != null && coord.isLaunchInFlight)
    // Overlapping launch must be refused while OS picker is in flight.
    assertNull(coord.beginPick("s1", "c1", "a1", "room-1", "draft2", emptyList(), listOf(cmBeta)))

    // Clear (e.g., room close or session change) abandons in-flight launch so late OS callback is dropped.
    coord.clear()
    coord.onLauncherCallback(emptyList())
    assertFalse(coord.isLaunchInFlight)
    assertNull(coord.consumeIfMatching("s1", "c1", "a1", "room-1"))

    // Mismatched session drops completed snapshot; matching session consumes exactly once.
    val req2 = coord.beginPick("s1", "c1", "a1", "room-1", "draft2", emptyList(), listOf(cmBeta))
    assertTrue(req2 != null)
    coord.onLauncherCallback(emptyList())
    assertNull(coord.consumeIfMatching("s2", "c1", "a1", "room-1"))
    assertNull(coord.consumeIfMatching("s1", "c1", "a1", "room-1"))

    val req3 = coord.beginPick("s1", "c1", "a1", "room-1", "keep text", emptyList(), listOf(cmAlpha))
    assertTrue(req3 != null)
    coord.onLauncherCallback(emptyList())
    val matched = coord.consumeIfMatching("s1", "c1", "a1", "room-1")
    assertEquals("keep text", matched?.savedDraftText)
    assertNull(coord.consumeIfMatching("s1", "c1", "a1", "room-1"))

    // Atomic recipient restore preserves departed member in staleRecipientIds & blocks send (no widening to All).
    val room = summary(members = listOf(cmAlpha, cmBeta))
    val gate = CompletableDeferred<TaskForceReceipt>()
    var postCalls = 0
    val api = object : TaskForceAPI {
      override suspend fun list() = listOf(room)
      override suspend fun read(id: String, before: Long?) = TaskForcePage(room, emptyList(), false, 10L)
      override suspend fun post(
        id: String, text: String, mentions: List<String>, clientSendId: UUID, images: List<TaskForcePostImage>,
      ): TaskForceReceipt {
        postCalls++
        return gate.await()
      }
    }
    val store = TaskForceRoomStore(room.id, api, isCurrent = { true }, initialSummary = room)
    store.loadInitial()
    store.updateDraft("hello")
    store.restoreDraftRecipients(listOf(cmGamma))
    assertEquals(listOf(cmGamma), store.state.value.selectedRecipientIds)
    assertEquals(setOf(cmGamma), store.state.value.staleRecipientIds)
    assertFalse(store.state.value.canSend)
    store.send()
    assertEquals(0, postCalls)

    // Clearing stale recipients unblocks send; snapshot-scoped send clear removes only submitted localId.
    store.clearRecipients()
    val img1 = TaskForcePostImage("a.png", "image/png", "iVBORw0KGgo=", localId = "loc-1")
    val img2 = TaskForcePostImage("b.png", "image/png", "iVBORw0KGgo=", localId = "loc-2")
    store.setDraftImages(listOf(img1))
    val sendJob = launch(start = CoroutineStart.UNDISPATCHED) { store.send() }
    // User adds a second image while first send is still in flight.
    store.setDraftImages(listOf(img1, img2))
    gate.complete(TaskForceReceipt(room.copy(lastSeq = 1L), entry(seq = 1L, kind = "person", text = "hello")))
    sendJob.join()
    assertEquals(1, postCalls)
    assertEquals(1L, store.state.value.confirmedSendNonce)
    assertEquals(listOf("loc-1"), store.state.value.confirmedSentImageIds)
    assertEquals(listOf(img2), store.state.value.draftImages)
  }
}

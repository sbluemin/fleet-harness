package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.attachments.*
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveFollowupCandidate
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveProposalItem
import java.io.IOException
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.ContinuationInterceptor
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConversationSendBoundaryTest {

  private suspend fun waitUntil(timeoutMs: Long = 2_000L, predicate: () -> Boolean) {
    val deadline = System.currentTimeMillis() + timeoutMs
    while (!predicate()) {
      if (System.currentTimeMillis() >= deadline) {
        throw AssertionError("Timed out waiting for condition after ${timeoutMs}ms")
      }
      delay(5)
    }
  }

  private fun emptyTranscript(cid: String, clearedThrough: Long = 0L): String =
    """{"commodoreId":"$cid","entries":[],"hasMore":false,"clearedThrough":$clearedThrough}"""

  private fun receiptJson(cid: String, seq: Long, text: String, at: Long = seq * 1000L): String =
    """{"commodoreId":"$cid","entry":{"seq":$seq,"at":$at,"kind":"message","text":${JSONObject.quote(text)}}}"""

  @Test
  fun editedImageOnlyUploadsOnSendAndRevertRestoresOriginalAfterRepeatedEdits() = runBlocking {
    val uploaded = mutableListOf<ByteArray>()
    val transport = object : AttachmentTransport {
      override suspend fun uploadAttachment(bytes: ByteArray, mimeType: String): String {
        uploaded.add(bytes)
        return "upload-${uploaded.size}"
      }
      override suspend fun discardAttachment(id: String) {}
      override suspend fun fetchAttachmentPreview(target: AttachmentPreviewTarget): AttachmentPreviewData =
        error("unexpected preview")
    }
    val state = AttachmentComposerState(this, AttachmentLimits(1, 16, 16), transport, uploadOnAdd = false)
    val original = byteArrayOf(-1, -40, -1, 1)
    val first = state.addRawImages(listOf(original to "photo.jpg")).single()
    val edited = byteArrayOf(-1, -40, -1, 2)
    assertTrue(state.replaceImage(first.id, edited))
    assertTrue(uploaded.isEmpty())
    assertEquals(listOf("upload-1"), state.prepareAttachmentIdsForSend())
    assertTrue(edited.contentEquals(uploaded.single()))
    val saved = state.items.value.single()
    assertFalse(state.replaceImage(saved.id, edited + ByteArray(16)))
    assertEquals(saved, state.items.value.single())
    assertTrue(state.replaceImage(saved.id, edited + 3.toByte()))
    state.clearSentAttachments(listOf("upload-1"))
    assertTrue(state.replaceImage(state.items.value.single().id, null))
    assertEquals("photo.jpg", state.items.value.single().fileName)
    assertEquals(listOf("upload-2"), state.prepareAttachmentIdsForSend())
    assertTrue(original.contentEquals(uploaded.last()))
  }

  @Test
  fun consecutiveUneditedFailures_reuseSameUuid_noDuplicateUi_andSucceedsOnRetry() = runBlocking {
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    val cs = CoroutineScope(SupervisorJob() + dispatcher)
    val store = ConversationMemoryStore()
    val sentIds = CopyOnWriteArrayList<String>()
    val attempts = AtomicInteger(0)

    val ctrl = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = ConversationScopeKey("c1", "acc1", "a"),
      sessionKey = "s1",
      initialCommodoreName = "Alpha",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { text, clientSendId ->
        sentIds.add(clientSendId)
        val n = attempts.incrementAndGet()
        if (n <= 2) throw IOException("network-$n")
        receiptJson("a", seq = 1L, text = text)
      },
      eventHub = null,
      ioDispatcher = dispatcher,
    )

    ctrl.setActive(true)
    waitUntil { ctrl.uiState.value.historyVerified }

    ctrl.onDraftChanged("원문 메시지")
    ctrl.sendDraft()
    waitUntil { !ctrl.uiState.value.isSending && ctrl.uiState.value.sendError != null }

    // Unedited failure: original remains in draft, no duplicate failedOriginal UI, can retry.
    assertEquals("원문 메시지", ctrl.uiState.value.draftText)
    assertNull(ctrl.uiState.value.failedOriginal)
    assertTrue(ctrl.uiState.value.canSendNow)
    assertEquals(1, sentIds.size)

    // A prompt is single-use. A stale confirm after cancel is not consent.
    assertNull(ctrl.uiState.value.retryPrompt)
    ctrl.sendDraft()
    val cancelled = checkNotNull(ctrl.uiState.value.retryPrompt)
    ctrl.sendDraft()
    assertEquals(cancelled, ctrl.uiState.value.retryPrompt)
    ctrl.cancelRetry(cancelled)
    ctrl.confirmRetry(cancelled)
    assertEquals("원문 메시지", ctrl.uiState.value.draftText)
    assertEquals(1, attempts.get())
    ctrl.sendDraft()
    val current = checkNotNull(ctrl.uiState.value.retryPrompt)
    assertNotEquals(cancelled, current)
    ctrl.confirmRetry(cancelled)
    assertEquals(current, ctrl.uiState.value.retryPrompt)
    ctrl.confirmRetry(current)
    ctrl.confirmRetry(current)
    ctrl.sendDraft()
    waitUntil { attempts.get() == 2 && !ctrl.uiState.value.isSending && ctrl.uiState.value.sendError != null }
    assertEquals(2, sentIds.size)
    assertEquals(sentIds[0], sentIds[1])
    assertEquals("원문 메시지", ctrl.uiState.value.draftText)
    assertNull(ctrl.uiState.value.failedOriginal)
    assertTrue(ctrl.uiState.value.canSendNow)

    // Third attempt succeeds with same UUID and clears draft.
    ctrl.sendDraft()
    ctrl.confirmRetry(checkNotNull(ctrl.uiState.value.retryPrompt))
    waitUntil { attempts.get() == 3 && !ctrl.uiState.value.isSending && ctrl.uiState.value.draftText.isEmpty() }
    assertEquals(sentIds[0], sentIds[2])
    assertNull(ctrl.uiState.value.failedOriginal)
    assertNull(ctrl.uiState.value.sendError)

    ctrl.dispose()
    cs.cancel()
  }

  @Test
  fun retryPromptIsInvalidatedByEditsEchoClearLeaveOrPermissionLoss() = runBlocking {
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    for (action in listOf("edit", "echo", "clear", "leave", "denied", "queuedEdit", "queuedLeave")) {
      val cs = CoroutineScope(SupervisorJob() + dispatcher)
      val store = ConversationMemoryStore()
      val scope = ConversationScopeKey("c", "account", "a")
      val frames = Channel<ConversationEvent>(Channel.UNLIMITED)
      val ids = mutableListOf<String>()
      val valid = AtomicBoolean(true)
      val hub = CommodoreEventHub(
        dispatcher = dispatcher, eventsProvider = { flow { for (frame in frames) emit(frame) } },
        reportRoster = { _, _ -> }, isSessionValid = valid::get, observeInvalidation = { {} },
        ioDispatcher = Dispatchers.Unconfined,
      )
      val lease = hub.acquireForegroundLease()
      frames.send(ConversationEvent.Opened)
      waitUntil { hub.isReady }
      val ctrl = ConversationController(
        coroutineScope = cs, memoryStore = store, scope = scope, sessionKey = "login",
        initialCommodoreName = "A", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
        transcriptFetcher = { _, _ -> emptyTranscript("a") },
        messageSender = { _, id -> ids.add(id); throw IOException("timeout") },
        eventHub = hub, ioDispatcher = dispatcher, access = ConversationAccess(valid::get, { {} }),
      )
      try {
        ctrl.setActive(true)
        waitUntil { ctrl.uiState.value.historyVerified }
        val raw = "  원문\n"
        ctrl.onDraftChanged(raw); ctrl.sendDraft()
        waitUntil { ctrl.uiState.value.sendError != null }
        assertNull(ctrl.uiState.value.retryPrompt)
        ctrl.sendDraft()
        val prompt = checkNotNull(ctrl.uiState.value.retryPrompt)
        when (action) {
          "edit" -> { ctrl.onDraftChanged("다음"); ctrl.onDraftChanged(raw) }
          "echo" -> {
            frames.send(ConversationEvent.Data("""{"op":"transcript","commodoreId":"a","clientSendId":"${ids.single()}","entry":{"seq":1,"at":1,"kind":"message","text":"원문"}}"""))
            waitUntil { ctrl.uiState.value.entries.isNotEmpty() }
          }
          "clear" -> {
            frames.send(ConversationEvent.Data("""{"op":"state","change":"clear","commodoreId":"a","state":{"transcriptClearedThrough":4}}"""))
            waitUntil { ctrl.uiState.value.clearedThrough == 4L }
          }
          "denied" -> valid.set(false)
          "leave" -> { ctrl.setActive(false); ctrl.setActive(true) }
          "queuedEdit" -> { ctrl.confirmRetry(prompt); ctrl.onDraftChanged("new") }
          "queuedLeave" -> { ctrl.confirmRetry(prompt); ctrl.setActive(false) }
        }
        if (action != "denied") assertNull(ctrl.uiState.value.retryPrompt)
        ctrl.confirmRetry(prompt)
        waitUntil { !ctrl.uiState.value.isSending }
        assertNull(ctrl.uiState.value.retryPrompt)
        assertEquals(1, ids.size)
        val expected = when (action) { "echo" -> ""; "queuedEdit" -> "new"; else -> raw }
        assertEquals(expected, ctrl.uiState.value.draftText)
        assertEquals(expected, store.loadDraft(scope))
      } finally {
        ctrl.dispose(); lease(); hub.invalidate(); cs.cancel()
      }
    }
  }

  @Test
  fun onlyDefiniteRejectionsSkipThePromptAndEarlierUncertaintyIsSticky() = runBlocking {
    fun rejected(status: Int, code: String) = runCatching {
      ConsoleJSONResponse(status, """{"error":"$code"}""".encodeToByteArray()).checkedMessageBody()
    }.exceptionOrNull() is ConversationSendRejected
    assertTrue(rejected(400, "invalid_request"))
    assertTrue(rejected(409, "commodore_inactive"))
    assertTrue(rejected(409, "commodore_disabled"))
    assertFalse(rejected(409, "unknown"))
    assertFalse(rejected(500, "invalid_request"))
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    val cs = CoroutineScope(SupervisorJob() + dispatcher)
    val ids = mutableListOf<String>()
    val ctrl = ConversationController(
      coroutineScope = cs, memoryStore = ConversationMemoryStore(),
      scope = ConversationScopeKey("c", "account", "a"), sessionKey = "login",
      initialCommodoreName = "A", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { _, id ->
        ids.add(id)
        if (ids.size == 2) throw IOException("timeout") else throw ConversationSendRejected()
      }, eventHub = null, ioDispatcher = dispatcher,
    )
    try {
      ctrl.setActive(true); waitUntil { ctrl.uiState.value.historyVerified }
      ctrl.onDraftChanged("sent"); ctrl.sendDraft(); waitUntil { ctrl.uiState.value.sendError != null }
      ctrl.sendDraft(); assertNull(ctrl.uiState.value.retryPrompt)
      waitUntil { ids.size == 2 && !ctrl.uiState.value.isSending }
      ctrl.sendDraft(); ctrl.confirmRetry(checkNotNull(ctrl.uiState.value.retryPrompt))
      waitUntil { ids.size == 3 && !ctrl.uiState.value.isSending }
      ctrl.sendDraft(); assertNotNull(ctrl.uiState.value.retryPrompt)
      assertEquals(3, ids.size); assertEquals(1, ids.toSet().size)
    } finally {
      ctrl.dispose(); cs.cancel()
    }
  }

  @Test
  fun editOrDeleteWhileSending_thenFailure_separatesOriginal_blocksNewSend_untilDiscard() = runBlocking {
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    val cs = CoroutineScope(SupervisorJob() + dispatcher)
    val store = ConversationMemoryStore()
    val sentIds = CopyOnWriteArrayList<String>()
    val gate = CompletableDeferred<Unit>()

    val ctrl = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = ConversationScopeKey("c1", "acc1", "a"),
      sessionKey = "s1",
      initialCommodoreName = "Alpha",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { text, clientSendId ->
        sentIds.add(clientSendId)
        if (sentIds.size == 1) {
          gate.await()
          throw IOException("timeout")
        }
        receiptJson("a", seq = 2L, text = text)
      },
      eventHub = null,
      ioDispatcher = dispatcher,
    )

    ctrl.setActive(true)
    waitUntil { ctrl.uiState.value.historyVerified }

    ctrl.onDraftChanged("보내던 원문")
    ctrl.sendDraft()
    waitUntil { ctrl.uiState.value.isSending && sentIds.size == 1 }

    // User explicitly deletes draft while in-flight; failedOriginal stays null while still sending.
    ctrl.onDraftChanged("")
    assertNull(ctrl.uiState.value.failedOriginal)

    // Send fails -> separated failedOriginal appears without overwriting empty draft.
    gate.complete(Unit)
    waitUntil { !ctrl.uiState.value.isSending && ctrl.uiState.value.sendError != null }
    assertEquals("", ctrl.uiState.value.draftText)
    assertEquals("보내던 원문", ctrl.uiState.value.failedOriginal)
    assertFalse(ctrl.uiState.value.canSendNow)

    // User types a new draft -> still blocked from sending until discardFailedOriginal() or confirmation.
    ctrl.onDraftChanged("새 초안")
    assertEquals("새 초안", ctrl.uiState.value.draftText)
    assertEquals("보내던 원문", ctrl.uiState.value.failedOriginal)
    assertFalse(ctrl.uiState.value.canSendNow)

    // Direct sendDraft() call must also be blocked (no silent overwrite of unsettled send).
    ctrl.sendDraft()
    delay(20)
    assertEquals(1, sentIds.size)

    // Explicit discard clears failedOriginal without touching the new draft, and mints a fresh UUID on send.
    ctrl.discardFailedOriginal()
    assertNull(ctrl.uiState.value.failedOriginal)
    assertNull(ctrl.uiState.value.sendError)
    assertEquals("새 초안", ctrl.uiState.value.draftText)
    assertTrue(ctrl.uiState.value.canSendNow)

    ctrl.sendDraft()
    waitUntil { sentIds.size == 2 && !ctrl.uiState.value.isSending }
    assertNotEquals(sentIds[0], sentIds[1])
    assertEquals("", ctrl.uiState.value.draftText)

    ctrl.dispose()
    cs.cancel()
  }

  @Test
  fun editedThenRetypedSameText_oldLateEchoDoesNotEraseNewDraft_andNewSendUsesNewUuid() = runBlocking {
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    val cs = CoroutineScope(SupervisorJob() + dispatcher)
    val store = ConversationMemoryStore()
    val frames = Channel<ConversationEvent>(Channel.UNLIMITED)
    val hub = CommodoreEventHub(
      dispatcher = dispatcher,
      eventsProvider = { flow { for (f in frames) emit(f) } },
      reportRoster = { _, _ -> },
      isSessionValid = { true },
      observeInvalidation = { {} },
      ioDispatcher = Dispatchers.Unconfined,
    )
    val lease = hub.acquireForegroundLease()
    frames.send(ConversationEvent.Opened)
    waitUntil { hub.isReady }

    val sentIds = CopyOnWriteArrayList<String>()
    val ctrl = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = ConversationScopeKey("c1", "acc1", "a"),
      sessionKey = "s1",
      initialCommodoreName = "Alpha",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { text, clientSendId ->
        sentIds.add(clientSendId)
        if (sentIds.size == 1) throw IOException("lost-response")
        receiptJson("a", seq = 2L, text = text)
      },
      eventHub = hub,
      ioDispatcher = dispatcher,
    )

    ctrl.setActive(true)
    waitUntil { ctrl.uiState.value.historyVerified }

    ctrl.onDraftChanged("동일 문구")
    ctrl.sendDraft()
    waitUntil { !ctrl.uiState.value.isSending && ctrl.uiState.value.sendError != null }

    // User modifies draft, then re-types the exact same string.
    ctrl.onDraftChanged("동일 문구 수정")
    assertEquals("동일 문구", ctrl.uiState.value.failedOriginal)
    ctrl.onDraftChanged("동일 문구")

    // Still separated because draft was modified; old send is not an unedited retry.
    assertEquals("동일 문구", ctrl.uiState.value.failedOriginal)
    assertFalse(ctrl.uiState.value.canSendNow)
    ctrl.sendDraft()
    delay(20)
    assertEquals(1, sentIds.size)

    // Late echo for the old send confirms only the old send and MUST NOT erase the re-typed draft.
    frames.send(
      ConversationEvent.Data(
        """{"op":"transcript","commodoreId":"a","clientSendId":"${sentIds[0]}","entry":{"seq":1,"at":1000,"kind":"message","text":"동일 문구"}}""",
      ),
    )
    waitUntil { ctrl.uiState.value.failedOriginal == null && ctrl.uiState.value.entries.any { it.seq == 1L } }
    assertEquals("동일 문구", ctrl.uiState.value.draftText)
    assertTrue(ctrl.uiState.value.canSendNow)

    // Sending the re-typed draft mints a brand new UUID.
    ctrl.sendDraft()
    waitUntil { sentIds.size == 2 && !ctrl.uiState.value.isSending }
    assertNotEquals(sentIds[0], sentIds[1])

    ctrl.dispose()
    lease()
    hub.invalidate()
    cs.cancel()
  }

  @Test
  fun lateEcho_settlesOnlyMatchingClientSendId_andIgnoresOlderDiscardedSend() = runBlocking {
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    val cs = CoroutineScope(SupervisorJob() + dispatcher)
    val store = ConversationMemoryStore()
    val frames = Channel<ConversationEvent>(Channel.UNLIMITED)
    val hub = CommodoreEventHub(
      dispatcher = dispatcher,
      eventsProvider = { flow { for (f in frames) emit(f) } },
      reportRoster = { _, _ -> },
      isSessionValid = { true },
      observeInvalidation = { {} },
      ioDispatcher = Dispatchers.Unconfined,
    )
    val lease = hub.acquireForegroundLease()
    frames.send(ConversationEvent.Opened)
    waitUntil { hub.isReady }

    val sentIds = CopyOnWriteArrayList<String>()
    val ctrl = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = ConversationScopeKey("c1", "acc1", "a"),
      sessionKey = "s1",
      initialCommodoreName = "Alpha",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { _, clientSendId ->
        sentIds.add(clientSendId)
        throw IOException("fail")
      },
      eventHub = hub,
      ioDispatcher = dispatcher,
    )

    ctrl.setActive(true)
    waitUntil { ctrl.uiState.value.historyVerified }

    // First send fails -> edit -> discard -> second send fails -> edit to third draft.
    ctrl.onDraftChanged("첫째")
    ctrl.sendDraft()
    waitUntil { !ctrl.uiState.value.isSending && sentIds.size == 1 }
    ctrl.onDraftChanged("둘째")
    ctrl.discardFailedOriginal()

    ctrl.sendDraft()
    waitUntil { !ctrl.uiState.value.isSending && sentIds.size == 2 }
    assertNotEquals(sentIds[0], sentIds[1])
    ctrl.onDraftChanged("셋째")
    assertEquals("둘째", ctrl.uiState.value.failedOriginal)
    assertFalse(ctrl.uiState.value.canSendNow)

    // Late echo for first (discarded) send must NOT settle the second unsettled send.
    frames.send(
      ConversationEvent.Data(
        """{"op":"transcript","commodoreId":"a","clientSendId":"${sentIds[0]}","entry":{"seq":1,"at":1000,"kind":"message","text":"첫째"}}""",
      ),
    )
    waitUntil { ctrl.uiState.value.entries.any { it.seq == 1L } }
    assertEquals("둘째", ctrl.uiState.value.failedOriginal)
    assertEquals("셋째", ctrl.uiState.value.draftText)
    assertFalse(ctrl.uiState.value.canSendNow)

    // Late echo for second send settles ONLY the second send and preserves "셋째".
    frames.send(
      ConversationEvent.Data(
        """{"op":"transcript","commodoreId":"a","clientSendId":"${sentIds[1]}","entry":{"seq":2,"at":2000,"kind":"message","text":"둘째"}}""",
      ),
    )
    waitUntil { ctrl.uiState.value.failedOriginal == null && ctrl.uiState.value.entries.any { it.seq == 2L } }
    assertEquals("셋째", ctrl.uiState.value.draftText)
    assertTrue(ctrl.uiState.value.canSendNow)

    ctrl.dispose()
    lease()
    hub.invalidate()
    cs.cancel()
  }

  @Test
  fun switchAndRecreate_preservesNewDraftAndPreviousOriginal_sameSessionOnly_hiddenDuringInactiveAndReverify() = runBlocking {
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    val cs = CoroutineScope(SupervisorJob() + dispatcher)
    val store = ConversationMemoryStore()
    val scopeA = ConversationScopeKey("c1", "acc1", "a")
    val scopeB = ConversationScopeKey("c1", "acc1", "b")
    val scopeC = ConversationScopeKey("c1", "acc1", "c")
    val sentIdsA = CopyOnWriteArrayList<String>()
    val sentIdsC = CopyOnWriteArrayList<String>()
    val reopenGate = CompletableDeferred<String>()

    // 1. Commodore A: fail -> edit to new draft -> separated failedOriginal.
    val ctrlA1 = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = scopeA,
      sessionKey = "s1",
      initialCommodoreName = "Alpha",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { _, id -> sentIdsA.add(id); throw IOException("fail") },
      eventHub = null,
      ioDispatcher = dispatcher,
    )
    ctrlA1.setActive(true)
    waitUntil { ctrlA1.uiState.value.historyVerified }
    ctrlA1.onDraftChanged("원문 A")
    ctrlA1.sendDraft()
    waitUntil { !ctrlA1.uiState.value.isSending && ctrlA1.uiState.value.sendError != null }
    ctrlA1.onDraftChanged("새 초안 A")
    assertEquals("원문 A", ctrlA1.uiState.value.failedOriginal)

    // Deactivating hides failedOriginal immediately.
    ctrlA1.setActive(false)
    assertNull(ctrlA1.uiState.value.failedOriginal)
    assertFalse(ctrlA1.uiState.value.canSendNow)
    ctrlA1.dispose()

    // 2. Switching to Commodore B stays isolated.
    val ctrlB = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = scopeB,
      sessionKey = "s1",
      initialCommodoreName = "Beta",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("b") },
      messageSender = { text, _ -> receiptJson("b", 1L, text) },
      eventHub = null,
      ioDispatcher = dispatcher,
    )
    ctrlB.setActive(true)
    waitUntil { ctrlB.uiState.value.historyVerified }
    assertNull(ctrlB.uiState.value.failedOriginal)
    ctrlB.dispose()

    // 3. Returning to Commodore A in SAME sessionKey: hidden while re-verifying, blocked from sending, then restored.
    val ctrlA2 = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = scopeA,
      sessionKey = "s1",
      initialCommodoreName = "Alpha",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> reopenGate.await() },
      messageSender = { _, id -> sentIdsA.add(id); throw IOException("should-not-run") },
      eventHub = null,
      ioDispatcher = dispatcher,
    )
    ctrlA2.setActive(true)
    assertFalse(ctrlA2.uiState.value.historyVerified)
    assertNull(ctrlA2.uiState.value.failedOriginal)
    assertFalse(ctrlA2.uiState.value.canSendNow)
    ctrlA2.sendDraft()
    delay(15)
    assertEquals(1, sentIdsA.size)

    reopenGate.complete(emptyTranscript("a"))
    waitUntil { ctrlA2.uiState.value.historyVerified }
    assertEquals("새 초안 A", ctrlA2.uiState.value.draftText)
    assertEquals("원문 A", ctrlA2.uiState.value.failedOriginal)
    assertFalse(ctrlA2.uiState.value.canSendNow)
    ctrlA2.dispose()

    // 4. Different sessionKey ("s2") for same scopeA MUST NOT inherit s1's failedOriginal.
    val ctrlAOtherSession = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = scopeA,
      sessionKey = "s2",
      initialCommodoreName = "Alpha",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { text, _ -> receiptJson("a", 1L, text) },
      eventHub = null,
      ioDispatcher = dispatcher,
    )
    ctrlAOtherSession.setActive(true)
    waitUntil { ctrlAOtherSession.uiState.value.historyVerified }
    assertNull(ctrlAOtherSession.uiState.value.failedOriginal)
    assertEquals("새 초안 A", ctrlAOtherSession.uiState.value.draftText)
    assertTrue(ctrlAOtherSession.uiState.value.canSendNow)
    ctrlAOtherSession.dispose()

    // 5. Commodore C: unedited draft survives switch and reuses exact same UUID on retry.
    val ctrlC1 = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = scopeC,
      sessionKey = "s1",
      initialCommodoreName = "Gamma",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("c") },
      messageSender = { _, id -> sentIdsC.add(id); throw IOException("fail") },
      eventHub = null,
      ioDispatcher = dispatcher,
    )
    ctrlC1.setActive(true)
    waitUntil { ctrlC1.uiState.value.historyVerified }
    ctrlC1.onDraftChanged("그대로 원문")
    ctrlC1.sendDraft()
    waitUntil { !ctrlC1.uiState.value.isSending && sentIdsC.size == 1 }
    ctrlC1.dispose()

    val ctrlC2 = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = scopeC,
      sessionKey = "s1",
      initialCommodoreName = "Gamma",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("c") },
      messageSender = { text, id -> sentIdsC.add(id); receiptJson("c", 1L, text) },
      eventHub = null,
      ioDispatcher = dispatcher,
    )
    ctrlC2.setActive(true)
    waitUntil { ctrlC2.uiState.value.historyVerified }
    assertNull(ctrlC2.uiState.value.failedOriginal)
    assertEquals("그대로 원문", ctrlC2.uiState.value.draftText)
    assertTrue(ctrlC2.uiState.value.canSendNow)
    ctrlC2.sendDraft()
    assertEquals(1, sentIdsC.size)
    ctrlC2.confirmRetry(checkNotNull(ctrlC2.uiState.value.retryPrompt))
    waitUntil { sentIdsC.size == 2 && !ctrlC2.uiState.value.isSending }
    assertEquals(sentIdsC[0], sentIdsC[1])
    assertEquals("", ctrlC2.uiState.value.draftText)
    ctrlC2.dispose()

    cs.cancel()
  }

  @Test
  fun clearDuringSendCannotResurrectAnOriginalAndLogoutRetiresOffscreenFailure() = runBlocking {
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    val cs = CoroutineScope(SupervisorJob() + dispatcher)
    val store = ConversationMemoryStore()
    val scope = ConversationScopeKey("c", "account", "a")
    val frames = Channel<ConversationEvent>(Channel.UNLIMITED)
    val started = CompletableDeferred<String>()
    val finish = CompletableDeferred<Unit>()
    val completed = CompletableDeferred<Unit>()
    var invalidate: (() -> Unit)? = null
    val hub = CommodoreEventHub(
      dispatcher = dispatcher, eventsProvider = { flow { for (frame in frames) emit(frame) } },
      reportRoster = { _, _ -> }, isSessionValid = { true }, ioDispatcher = Dispatchers.Unconfined,
      observeInvalidation = { cb -> invalidate = cb; {} },
    )
    val lease = hub.acquireForegroundLease()
    frames.send(ConversationEvent.Opened)
    waitUntil { hub.isReady }
    val ctrl = ConversationController(
      coroutineScope = cs, memoryStore = store, scope = scope, sessionKey = "s",
      initialCommodoreName = "A", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { _, id ->
        if (started.complete(id)) { finish.await(); completed.complete(Unit) }
        throw IOException("unconfirmed")
      }, eventHub = hub, ioDispatcher = dispatcher,
    )
    try {
      ctrl.setActive(true)
      waitUntil { ctrl.uiState.value.historyVerified }
      ctrl.onDraftChanged("first"); ctrl.sendDraft()
      val old = started.await()
      ctrl.onDraftChanged("다음")
      frames.send(ConversationEvent.Data("""{"op":"state","change":"clear","commodoreId":"a","state":{"transcriptClearedThrough":4}}"""))
      waitUntil { ctrl.uiState.value.clearedThrough == 4L }
      finish.complete(Unit); completed.await()
      assertNull(ctrl.uiState.value.failedOriginal)
      assertFalse(ctrl.uiState.value.isSending)
      assertEquals("다음", ctrl.uiState.value.draftText)
      ctrl.sendDraft(); waitUntil { ctrl.uiState.value.sendError != null }
      ctrl.onDraftChanged("새 초안")
      ctrl.discardFailedOriginal(old)
      assertEquals("다음", ctrl.uiState.value.failedOriginal)
      ctrl.dispose()
      assertNotNull(store.loadUnsettledSend(scope, "s"))
      invalidate?.invoke()
      assertNull(store.loadUnsettledSend(scope, "s"))
      assertEquals("새 초안", store.loadDraft(scope))
    } finally {
      ctrl.dispose(); lease(); hub.invalidate(); cs.cancel()
    }
  }

  @Test
  fun lateEchoAndClearWhileDisposed_reconcileOnReentryWithoutExtraSocket() = runBlocking {
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    val cs = CoroutineScope(SupervisorJob() + dispatcher)
    val store = ConversationMemoryStore()
    val frames = Channel<ConversationEvent>(Channel.UNLIMITED)
    val attempts = AtomicInteger(0)
    val hub = CommodoreEventHub(
      dispatcher = dispatcher,
      eventsProvider = {
        attempts.incrementAndGet()
        flow { for (f in frames) emit(f) }
      },
      reportRoster = { _, _ -> },
      isSessionValid = { true },
      observeInvalidation = { {} },
      ioDispatcher = Dispatchers.Unconfined,
    )
    val lease = hub.acquireForegroundLease()
    frames.send(ConversationEvent.Opened)
    waitUntil { hub.isReady }

    // Case A: diverged draft + late echo while disposed -> clears failedOriginal, keeps new draft.
    val scopeA = ConversationScopeKey("c1", "acc1", "a")
    val sentIdsA = CopyOnWriteArrayList<String>()
    val ctrlA1 = ConversationController(
      coroutineScope = cs, memoryStore = store, scope = scopeA, sessionKey = "s1",
      initialCommodoreName = "A", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { _, id -> sentIdsA.add(id); throw IOException("fail") },
      eventHub = hub, ioDispatcher = dispatcher,
    )
    ctrlA1.setActive(true)
    waitUntil { ctrlA1.uiState.value.historyVerified }
    ctrlA1.onDraftChanged("원문A")
    ctrlA1.sendDraft()
    waitUntil { !ctrlA1.uiState.value.isSending && sentIdsA.size == 1 }
    ctrlA1.onDraftChanged("새초안A")
    ctrlA1.dispose()

    frames.send(
      ConversationEvent.Data(
        """{"op":"transcript","commodoreId":"a","clientSendId":"${sentIdsA[0]}","entry":{"seq":1,"at":1000,"kind":"message","text":"원문A"}}""",
      ),
    )
    delay(20)

    val ctrlA2 = ConversationController(
      coroutineScope = cs, memoryStore = store, scope = scopeA, sessionKey = "s1",
      initialCommodoreName = "A", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> """{"commodoreId":"a","entries":[{"seq":1,"at":1000,"kind":"message","text":"원문A"}],"hasMore":false,"clearedThrough":0}""" },
      messageSender = { text, _ -> receiptJson("a", 2L, text) },
      eventHub = hub, ioDispatcher = dispatcher,
    )
    ctrlA2.setActive(true)
    waitUntil { ctrlA2.uiState.value.historyVerified }
    assertNull(ctrlA2.uiState.value.failedOriginal)
    assertEquals("새초안A", ctrlA2.uiState.value.draftText)
    assertTrue(ctrlA2.uiState.value.canSendNow)
    ctrlA2.dispose()

    // Case B: unedited draft + late echo while disposed -> clears both unsettled and unchanged draft.
    val scopeB = ConversationScopeKey("c1", "acc1", "b")
    val sentIdsB = CopyOnWriteArrayList<String>()
    val ctrlB1 = ConversationController(
      coroutineScope = cs, memoryStore = store, scope = scopeB, sessionKey = "s1",
      initialCommodoreName = "B", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("b") },
      messageSender = { _, id -> sentIdsB.add(id); throw IOException("fail") },
      eventHub = hub, ioDispatcher = dispatcher,
    )
    ctrlB1.setActive(true)
    waitUntil { ctrlB1.uiState.value.historyVerified }
    ctrlB1.onDraftChanged("원문B")
    ctrlB1.sendDraft()
    waitUntil { !ctrlB1.uiState.value.isSending && sentIdsB.size == 1 }
    ctrlB1.dispose()

    frames.send(
      ConversationEvent.Data(
        """{"op":"transcript","commodoreId":"b","clientSendId":"${sentIdsB[0]}","entry":{"seq":1,"at":1000,"kind":"message","text":"원문B"}}""",
      ),
    )
    delay(20)

    val ctrlB2 = ConversationController(
      coroutineScope = cs, memoryStore = store, scope = scopeB, sessionKey = "s1",
      initialCommodoreName = "B", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> """{"commodoreId":"b","entries":[{"seq":1,"at":1000,"kind":"message","text":"원문B"}],"hasMore":false,"clearedThrough":0}""" },
      messageSender = { text, _ -> receiptJson("b", 2L, text) },
      eventHub = hub, ioDispatcher = dispatcher,
    )
    ctrlB2.setActive(true)
    waitUntil { ctrlB2.uiState.value.historyVerified }
    assertNull(ctrlB2.uiState.value.failedOriginal)
    assertEquals("", ctrlB2.uiState.value.draftText)
    ctrlB2.dispose()

    // Case C: clear while disposed -> removes unsettled failedOriginal, keeps new draft.
    val scopeC = ConversationScopeKey("c1", "acc1", "c")
    val ctrlC1 = ConversationController(
      coroutineScope = cs, memoryStore = store, scope = scopeC, sessionKey = "s1",
      initialCommodoreName = "C", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("c") },
      messageSender = { _, _ -> throw IOException("fail") },
      eventHub = hub, ioDispatcher = dispatcher,
    )
    ctrlC1.setActive(true)
    waitUntil { ctrlC1.uiState.value.historyVerified }
    ctrlC1.onDraftChanged("원문C")
    ctrlC1.sendDraft()
    waitUntil { !ctrlC1.uiState.value.isSending && ctrlC1.uiState.value.sendError != null }
    ctrlC1.onDraftChanged("새초안C")
    ctrlC1.dispose()

    frames.send(ConversationEvent.Data("""{"op":"state","change":"clear","commodoreId":"c","state":{"transcriptClearedThrough":3}}"""))
    delay(20)

    val ctrlC2 = ConversationController(
      coroutineScope = cs, memoryStore = store, scope = scopeC, sessionKey = "s1",
      initialCommodoreName = "C", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("c", clearedThrough = 3L) },
      messageSender = { text, _ -> receiptJson("c", 4L, text) },
      eventHub = hub, ioDispatcher = dispatcher,
    )
    ctrlC2.setActive(true)
    waitUntil { ctrlC2.uiState.value.historyVerified }
    assertNull(ctrlC2.uiState.value.failedOriginal)
    assertEquals("새초안C", ctrlC2.uiState.value.draftText)
    assertTrue(ctrlC2.uiState.value.canSendNow)
    ctrlC2.dispose()

    // An original must be gone even if its owner never comes back to this screen.
    val hidden = ConversationController(
      coroutineScope = cs, memoryStore = store, scope = scopeA, sessionKey = "s1",
      initialCommodoreName = "A", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { _, _ -> throw IOException("offline") },
      eventHub = hub, ioDispatcher = dispatcher,
    )
    hidden.setActive(true)
    waitUntil { hidden.uiState.value.historyVerified }
    hidden.onDraftChanged("first")
    hidden.sendDraft()
    waitUntil { hidden.uiState.value.sendError != null }
    hidden.onDraftChanged("second")
    hidden.dispose()
    assertNotNull(store.loadUnsettledSend(scopeA, "s1"))
    hub.reportDenied("a", notFound = false)
    assertNull(store.loadUnsettledSend(scopeA, "s1"))
    assertEquals("second", store.loadDraft(scopeA))

    // Single hub socket throughout — no extra persistent socket opened.
    assertEquals(1, attempts.get())

    lease()
    hub.invalidate()
    cs.cancel()
  }

  @Test
  fun gapHides_andClearPermissionLossSessionEndRemoveFailedOriginal() = runBlocking {
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    val cs = CoroutineScope(SupervisorJob() + dispatcher)
    val store = ConversationMemoryStore()
    var frames = Channel<ConversationEvent>(Channel.UNLIMITED)
    val attemptCount = AtomicInteger(0)
    val sessionValid = AtomicBoolean(true)
    var onInvalidate: (() -> Unit)? = null

    val hub = CommodoreEventHub(
      dispatcher = dispatcher,
      eventsProvider = {
        val n = attemptCount.incrementAndGet()
        if (n > 1) frames = Channel(Channel.UNLIMITED)
        val ch = frames
        flow { for (f in ch) emit(f) }
      },
      reportRoster = { _, _ -> },
      isSessionValid = { sessionValid.get() },
      observeInvalidation = { cb -> onInvalidate = cb; {} },
      ioDispatcher = Dispatchers.Unconfined,
      initialReconnectDelayMs = 20L,
      maxReconnectDelayMs = 60L,
    )
    val lease = hub.acquireForegroundLease()
    frames.send(ConversationEvent.Opened)
    waitUntil { hub.isReady }

    val accessListeners = CopyOnWriteArrayList<() -> Unit>()
    val access = ConversationAccess(
      valid = { sessionValid.get() },
      observeInvalidation = { cb -> accessListeners.add(cb); { accessListeners.remove(cb) } },
    )

    val scope = ConversationScopeKey("c1", "acc1", "a")
    val ctrl = ConversationController(
      coroutineScope = cs, memoryStore = store, scope = scope, sessionKey = "s1",
      initialCommodoreName = "Alpha", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { _, _ -> throw IOException("fail") },
      eventHub = hub, access = access, ioDispatcher = dispatcher,
      initialReconnectDelayMs = 20L, maxReconnectDelayMs = 60L,
    )
    ctrl.setActive(true)
    waitUntil { ctrl.uiState.value.historyVerified }

    ctrl.onDraftChanged("원문")
    ctrl.sendDraft()
    waitUntil { !ctrl.uiState.value.isSending && ctrl.uiState.value.sendError != null }
    ctrl.onDraftChanged("수정본")
    assertEquals("원문", ctrl.uiState.value.failedOriginal)

    // 1. Gap hides failedOriginal during re-verification, then Ready restores it.
    frames.close()
    waitUntil { !ctrl.uiState.value.historyVerified }
    assertNull(ctrl.uiState.value.failedOriginal)
    assertFalse(ctrl.uiState.value.canSendNow)

    waitUntil { attemptCount.get() >= 2 }
    frames.send(ConversationEvent.Opened)
    waitUntil { ctrl.uiState.value.historyVerified }
    assertEquals("원문", ctrl.uiState.value.failedOriginal)

    // 2. Active clear removes failedOriginal while preserving current draft.
    frames.send(ConversationEvent.Data("""{"op":"state","change":"clear","commodoreId":"a","state":{"transcriptClearedThrough":2}}"""))
    waitUntil { ctrl.uiState.value.clearedThrough == 2L }
    assertNull(ctrl.uiState.value.failedOriginal)
    assertEquals("수정본", ctrl.uiState.value.draftText)
    assertTrue(ctrl.uiState.value.canSendNow)

    // 3. Session end (invalidation) removes unsettled send from memory store.
    ctrl.sendDraft()
    waitUntil { !ctrl.uiState.value.isSending && ctrl.uiState.value.sendError != null }
    ctrl.onDraftChanged("또 수정")
    assertEquals("수정본", ctrl.uiState.value.failedOriginal)

    sessionValid.set(false)
    onInvalidate?.invoke()
    accessListeners.forEach { it() }
    waitUntil { ctrl.uiState.value.readOnly }
    assertNull(ctrl.uiState.value.failedOriginal)
    assertNull(store.loadUnsettledSend(scope, "s1"))

    // 4. Permission loss (readOnly transition) also removes unsettled send.
    val scope2 = ConversationScopeKey("c1", "acc1", "b")
    val ctrl2 = ConversationController(
      coroutineScope = cs, memoryStore = store, scope = scope2, sessionKey = "s2",
      initialCommodoreName = "Beta", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("b") },
      messageSender = { _, _ -> throw IOException("fail") },
      eventHub = null, ioDispatcher = dispatcher,
    )
    ctrl2.setActive(true)
    waitUntil { ctrl2.uiState.value.historyVerified }
    ctrl2.onDraftChanged("권한 원문")
    ctrl2.sendDraft()
    waitUntil { !ctrl2.uiState.value.isSending && ctrl2.uiState.value.sendError != null }
    ctrl2.onDraftChanged("권한 수정")
    assertEquals("권한 원문", ctrl2.uiState.value.failedOriginal)
    ctrl2.updatePresentation("Beta", readOnly = true, strings = ConversationStrings(Locale.KOREAN))
    assertNull(ctrl2.uiState.value.failedOriginal)
    assertNull(store.loadUnsettledSend(scope2, "s2"))

    ctrl2.dispose()
    lease()
    hub.invalidate()
    cs.cancel()
  }

  @Test
  fun redeliveredSequenceClearsUndeliveredWhileKeepingOtherUndeliveredIndependent() {
    val strings = ConversationStrings(Locale.KOREAN)
    val baseEntries = listOf<TranscriptEntry>(
      TranscriptEntry.HumanMessage(seq = 19L, at = 1_000L, text = "F8-A"),
      TranscriptEntry.HumanMessage(seq = 21L, at = 2_000L, text = "F8-B"),
      TranscriptEntry.DeliveryMarker(
        seq = 22L, at = 3_000L, kind = "undelivered", seqs = listOf(19L, 21L), code = null, detail = null,
      ),
    )
    fun stateOf(entries: List<TranscriptEntry>, seq: Long): MessageDeliveryState =
      ConversationTimelineProjector.project(entries, strings, Locale.KOREAN)
        .filterIsInstance<ConversationTimelineItem.MessageBubble>()
        .single { it.seq == seq }
        .deliveryState

    // Step 1: both 19 and 21 are undelivered.
    assertEquals(MessageDeliveryState.UNDELIVERED, stateOf(baseEntries, 19L))
    assertEquals(MessageDeliveryState.UNDELIVERED, stateOf(baseEntries, 21L))

    // Step 2: 19 is requeued -> 19 transitions to PENDING, 21 stays UNDELIVERED.
    val afterRequeue = baseEntries + TranscriptEntry.DeliveryMarker(
      seq = 23L, at = 4_000L, kind = "requeued", seqs = listOf(19L), code = null, detail = null,
    )
    assertEquals(MessageDeliveryState.PENDING, stateOf(afterRequeue, 19L))
    assertEquals(MessageDeliveryState.UNDELIVERED, stateOf(afterRequeue, 21L))

    // Step 3: 19 is delivered -> 19 transitions to NORMAL (clears failure), 21 stays UNDELIVERED.
    val afterDelivered = afterRequeue + TranscriptEntry.DeliveryMarker(
      seq = 24L, at = 5_000L, kind = "delivered", seqs = listOf(19L), code = null, detail = null,
    )
    assertEquals(MessageDeliveryState.NORMAL, stateOf(afterDelivered, 19L))
    assertEquals(MessageDeliveryState.UNDELIVERED, stateOf(afterDelivered, 21L))
  }

  @Test
  fun openUiAnswerUsesTheComposerOutboxAndLeavesDraftQuotesAndAttachments() = runBlocking {
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    val cs = CoroutineScope(SupervisorJob() + dispatcher)
    val sent = CopyOnWriteArrayList<Pair<String, List<String>>>()
    val gate = CompletableDeferred<Unit>()
    val failNext = AtomicBoolean(false)
    val attachmentsSent = AtomicInteger(0)
    val attachmentsDiscarded = AtomicInteger(0)
    val prepared = AtomicInteger(0)
    val ctrl = ConversationController(
      coroutineScope = cs,
      memoryStore = ConversationMemoryStore(),
      scope = ConversationScopeKey("c1", "acc1", "a"),
      sessionKey = "s1",
      initialCommodoreName = "Alpha",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { _, _ -> throw AssertionError("rich sender expected") },
      eventHub = null,
      ioDispatcher = dispatcher,
      richMessageSender = { text, attachmentIds, _ ->
        sent.add(text to attachmentIds)
        gate.await()
        if (failNext.getAndSet(false)) throw ConversationSendRejected()
        receiptJson("a", seq = sent.size.toLong(), text = text)
      },
      prepareAttachments = { prepared.incrementAndGet(); listOf("att-1") },
      onAttachmentsSent = { attachmentsSent.incrementAndGet() },
      onAttachmentsDiscarded = { attachmentsDiscarded.incrementAndGet() },
    )
    ctrl.setActive(true)
    waitUntil { ctrl.uiState.value.historyVerified }

    ctrl.onDraftChanged("작성 중")
    ctrl.addQuote(ConversationQuote(excerpt = "인용", sourceLabel = "문서"))
    assertTrue(ctrl.uiState.value.canUseOpenUiActions)

    // In flight: the composer, a second click and a draft fill all wait on the same outbox.
    ctrl.sendOpenUiReply("승인")
    waitUntil { sent.size == 1 }
    assertTrue(ctrl.uiState.value.isSending)
    assertFalse(ctrl.uiState.value.canSendNow)
    assertFalse(ctrl.uiState.value.canUseOpenUiActions)
    ctrl.sendDraft()
    ctrl.sendOpenUiReply("승인")
    ctrl.fillDraftFromOpenUi("전송 중 초안")
    gate.complete(Unit)
    waitUntil { !ctrl.uiState.value.isSending }
    assertEquals(listOf("승인" to emptyList<String>()), sent.toList())
    assertEquals(0, prepared.get())
    assertEquals(0, attachmentsSent.get())
    assertEquals("작성 중", ctrl.uiState.value.draftText)
    assertEquals(1, ctrl.uiState.value.quotes.size)
    assertEquals("c1", ctrl.uiState.value.recentSentAnchorKey)
    assertTrue(ctrl.uiState.value.entries.any { it is TranscriptEntry.HumanMessage && it.seq == 1L })
    assertTrue(ctrl.uiState.value.canSendNow)

    // A refused answer surfaces as a failed original; discarding it keeps the composer's attachments.
    failNext.set(true)
    ctrl.sendOpenUiReply("거절될 답")
    waitUntil { ctrl.uiState.value.failedOriginal != null }
    assertEquals("거절될 답", ctrl.uiState.value.failedOriginal)
    assertFalse(ctrl.uiState.value.canSendNow)
    assertFalse(ctrl.uiState.value.canUseOpenUiActions)
    ctrl.discardFailedOriginal(ctrl.uiState.value.failedOriginalId)
    assertNull(ctrl.uiState.value.failedOriginal)
    assertEquals(0, attachmentsDiscarded.get())
    assertEquals("작성 중", ctrl.uiState.value.draftText)

    // The composer still sends its own draft, quotes and attachments afterwards.
    ctrl.sendDraft()
    waitUntil { !ctrl.uiState.value.isSending && ctrl.uiState.value.draftText.isEmpty() }
    assertEquals(listOf("att-1"), sent.last().second)
    assertEquals(1, attachmentsSent.get())
    assertTrue(ctrl.uiState.value.quotes.isEmpty())

    // Draft replaces the composer text and asks the editor to resync.
    val nonce = ctrl.uiState.value.draftSyncNonce
    ctrl.fillDraftFromOpenUi("PR 2905를 병합")
    assertEquals("PR 2905를 병합", ctrl.uiState.value.draftText)
    assertTrue(ctrl.uiState.value.draftSyncNonce > nonce)
    val sends = sent.size

    // Message-level gate: final AI replies on a writable, visible conversation only.
    val state = ctrl.uiState.value
    assertTrue(commodoreOpenUiActionsEnabled(state, isHuman = false, isStreaming = false, sessionWritable = true, visible = true))
    assertFalse(commodoreOpenUiActionsEnabled(state, isHuman = true, isStreaming = false, sessionWritable = true, visible = true))
    assertFalse(commodoreOpenUiActionsEnabled(state, isHuman = false, isStreaming = true, sessionWritable = true, visible = true))
    assertFalse(commodoreOpenUiActionsEnabled(state, isHuman = false, isStreaming = false, sessionWritable = false, visible = true))
    assertFalse(commodoreOpenUiActionsEnabled(state.copy(readOnly = true), isHuman = false, isStreaming = false, sessionWritable = true, visible = true))

    // Read-only conversations neither send nor fill.
    ctrl.updatePresentation("Alpha", readOnly = true, strings = ConversationStrings(Locale.KOREAN))
    ctrl.sendOpenUiReply("읽기 전용")
    ctrl.fillDraftFromOpenUi("읽기 전용 초안")
    assertEquals(sends, sent.size)
    assertEquals("PR 2905를 병합", ctrl.uiState.value.draftText)

    ctrl.dispose()
    cs.cancel()
  }

  @Test
  fun commodoreOpenUiOpensOwnedObjectivesAndListedCommodoresOnly() {
    val owned = "00000000-0000-4000-8000-0000000000a1"
    val foreign = "00000000-0000-4000-8000-0000000000a2"
    val listed = "00000000-0000-4000-8000-0000000000c1"
    val opened = mutableListOf<String>()
    var ownership = setOf(owned)
    val navigator = CommodoreOpenUiNavigator(
      ownsObjective = { it in ownership },
      listsCommodore = { it == listed },
      openObjective = { opened += "objective:$it" },
      openCommodore = { opened += "commodore:$it" },
    )
    assertTrue(navigator.canOpen("objective:$owned"))
    assertFalse(navigator.canOpen("objective:$foreign"))
    assertTrue(navigator.canOpen("commodore:$listed"))
    assertFalse(navigator.canOpen("commodore:00000000-0000-4000-8000-0000000000c2"))
    assertFalse(navigator.canOpen("mission:1"))
    assertFalse(navigator.canOpen("https://example.com/"))
    assertFalse(navigator.canOpen("objective:not-a-uuid"))
    navigator.open("commodore:$listed")
    ownership = emptySet()
    navigator.open("objective:$owned") // ownership is re-checked at click time
    assertEquals(listOf("commodore:$listed"), opened)
    val inert = CommodoreOpenUiNavigator({ true }, { true }, openObjective = null, openCommodore = null)
    assertFalse(inert.canOpen("objective:$owned"))
    assertFalse(inert.canOpen("commodore:$listed"))
  }

  @Test
  fun draftReferencesQuotesSelectionPersistAcrossReactivationAndMultiBlockLiveSplitsByStreamKey() = runBlocking {
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    val cs = CoroutineScope(SupervisorJob() + dispatcher)
    val store = ConversationMemoryStore()
    val frames = Channel<ConversationEvent>(Channel.UNLIMITED)
    val hub = CommodoreEventHub(
      dispatcher = dispatcher,
      eventsProvider = { flow { for (frame in frames) emit(frame) } },
      reportRoster = { _, _ -> },
      isSessionValid = { true },
      observeInvalidation = { {} },
      ioDispatcher = Dispatchers.Unconfined,
    )
    val lease = hub.acquireForegroundLease()
    frames.send(ConversationEvent.Opened)
    waitUntil { hub.isReady }

    val scope = ConversationScopeKey("c1", "acc1", "a")
    val submitted = CompletableDeferred<String>()
    val ctrl = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = scope,
      sessionKey = "s1",
      initialCommodoreName = "Helium",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> emptyTranscript("a") },
      messageSender = { text, _ ->
        submitted.complete(text)
        receiptJson("a", seq = 1L, text = text)
      },
      eventHub = hub,
      ioDispatcher = dispatcher,
    )
    ctrl.setActive(true)
    waitUntil { ctrl.uiState.value.historyVerified }

    // S-3: structured draft (text + @ chip + quote + selection) survives commodore/tab switch
    val peer = ReferenceCandidate("peer-1", "서윤", kind = ReferenceCandidateKind.COMMODORE)
    val doc = ReferenceDocument.fromPlainText("체크 ").startReference().select(peer, COMMODORE_REFERENCE_LIMITS)
    ctrl.onDraftDocumentChanged(doc)
    val quote = ConversationQuote(excerpt = "인용 문구", sourceLabel = "Helium")
    ctrl.addQuote(quote)
    ctrl.setQuotes(ConversationQuoteCodec.edit(ctrl.uiState.value.quotes, quote.id, "question", "가".repeat(301)))
    ctrl.setActive(false)
    ctrl.setActive(true)
    waitUntil { ctrl.uiState.value.historyVerified }
    assertEquals(doc, ctrl.uiState.value.draftDocument)
    assertEquals(1, ctrl.uiState.value.quotes.size)
    val edited = quote.copy(kind = "question", note = "가".repeat(299) + "…")
    assertEquals(edited, ctrl.uiState.value.quotes.single())

    // B15: fillDraftFromOpenUi preserves existing when requested and bumps focus nonce
    val focusBefore = ctrl.uiState.value.composerFocusNonce
    ctrl.fillDraftFromOpenUi("추가 문장", preserveExisting = true)
    assertTrue(ctrl.uiState.value.composerFocusNonce > focusBefore)
    assertTrue(ctrl.uiState.value.draftText.contains("추가 문장"))
    assertEquals(1, ctrl.uiState.value.draftDocument.chips.size)

    // B6 + S-2: live deltas split by streamKey, run.step updates, and mid-turn follow-up sets feedback
    frames.send(ConversationEvent.Data("""{"op":"run","commodoreId":"a","run":{"phase":"turn","step":"read"}}"""))
    frames.send(ConversationEvent.Data("""{"op":"live","commodoreId":"a","live":{"kind":"text-delta","turnId":"t1","source":"human","text":"첫 블록 "}}"""))
    frames.send(ConversationEvent.Data("""{"op":"live","commodoreId":"a","live":{"kind":"text-delta","turnId":"t1","source":"human","text":"계속"}}"""))
    frames.send(ConversationEvent.Data("""{"op":"live","commodoreId":"a","live":{"kind":"text-delta","turnId":"t1","source":"human","report":{"blockId":"b2","objectives":[]},"text":"둘째 블록"}}"""))
    waitUntil { ctrl.uiState.value.liveReplies.size == 2 }
    assertEquals("read", ctrl.uiState.value.runStep)
    assertEquals(listOf("첫 블록 계속", "둘째 블록"), ctrl.uiState.value.liveReplies.map { it.text })

    ctrl.onDraftChanged("후속 지시")
    ctrl.sendDraft()
    waitUntil { ctrl.uiState.value.midTurnFollowup != null }
    assertEquals("후속 지시", ctrl.uiState.value.midTurnFollowup?.preview)
    val wire = JSONObject(submitted.await().substringAfter("[Fleet quote] "))
    assertEquals("question", wire.getString("kind"))
    assertEquals(edited.note, wire.getString("note"))
    val sent = ctrl.uiState.value.entries.filterIsInstance<TranscriptEntry.HumanMessage>().single()
    assertEquals("후속 지시", sent.text)
    assertEquals(edited, sent.quotes.single().copy(id = quote.id))
    assertFalse(ctrl.uiState.value.midTurnFollowup?.steered == true)

    lease()
    ctrl.dispose()
    hub.invalidate()
    cs.cancel()
  }

  @Test
  fun decisionCardActionEnforcesSingleVsAllCriteriaAndCompleteGuards() {
    fun sampleObjective(
      doneAt: Long? = null,
      awaitingReview: Boolean = false,
      commanderStarted: Boolean = false,
      editedKinds: List<String> = emptyList(),
      livePersonHoldTargets: List<String> = emptyList(),
      criteriaProposals: List<ObjectiveProposalItem> = emptyList(),
      followups: List<ObjectiveFollowupCandidate> = emptyList(),
    ) = ObjectiveItem(
      id = "11111111-1111-4111-8111-111111111111",
      commodoreId = "c1",
      theaterId = "t1",
      title = "Inbox criteria",
      note = "",
      createdAt = 1L,
      boardUpdatedAt = 1L,
      dueDate = null,
      today = false,
      archived = false,
      hasSession = false,
      commenced = false,
      planning = false,
      awaitingHandoff = false,
      awaitingReview = awaitingReview,
      doneAt = doneAt,
      stoppedAt = null,
      commanderStarted = commanderStarted,
      commanderModel = null,
      commanderEffort = null,
      hasLivePersonHold = livePersonHoldTargets.isNotEmpty(),
      missions = emptyList(),
      criteria = emptyList(),
      criteriaProposals = criteriaProposals,
      members = emptyList(),
      decisions = emptyList(),
      results = emptyList(),
      handoff = null,
      editedKinds = editedKinds,
      livePersonHoldTargets = livePersonHoldTargets,
      followups = followups,
    )

    val p1 = ObjectiveProposalItem("p1", "add", null, "First criterion", "Because")
    val p2 = ObjectiveProposalItem("p2", "retire", "c-old", null, "Outdated")

    // Single criteria proposal -> ApproveSingle (not ApproveAll)
    assertEquals(
      CommodoreObjectiveDecisionAction.ApproveSingle(p1),
      resolveCommodoreObjectiveDecisionAction(
        sampleObjective(livePersonHoldTargets = listOf("criteria"), criteriaProposals = listOf(p1)),
      ),
    )
    // Multiple criteria proposals -> ApproveAll
    assertEquals(
      CommodoreObjectiveDecisionAction.ApproveAll,
      resolveCommodoreObjectiveDecisionAction(
        sampleObjective(livePersonHoldTargets = listOf("criteria"), criteriaProposals = listOf(p1, p2)),
      ),
    )
    // Clean review without open followups, pending edits, or remaining proposals -> Complete
    assertEquals(
      CommodoreObjectiveDecisionAction.Complete,
      resolveCommodoreObjectiveDecisionAction(
        sampleObjective(awaitingReview = true, livePersonHoldTargets = listOf("review")),
      ),
    )
    // Open followups, remaining proposals, pending edits, or done -> no Complete action (Open Objective only)
    assertNull(
      resolveCommodoreObjectiveDecisionAction(
        sampleObjective(
          awaitingReview = true,
          followups = listOf(ObjectiveFollowupCandidate("f1", state = "open", title = "Next")),
        ),
      ),
    )
    assertNull(
      resolveCommodoreObjectiveDecisionAction(
        sampleObjective(awaitingReview = true, criteriaProposals = listOf(p1)),
      ),
    )
    assertNull(
      resolveCommodoreObjectiveDecisionAction(
        sampleObjective(awaitingReview = true, commanderStarted = true, editedKinds = listOf("note")),
      ),
    )
    assertNull(
      resolveCommodoreObjectiveDecisionAction(
        sampleObjective(awaitingReview = true, doneAt = 100L),
      ),
    )
  }
}

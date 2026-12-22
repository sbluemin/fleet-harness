package com.dotobokuri.fleet.nativeapp.taskforce

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.json.JSONObject
import java.util.UUID

class TaskForceDirectoryTest {
  @Test fun selectionIsBoundToAnAccessibleRoomAndTheOriginalLogin() = runBlocking {
    val first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    val second = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    val response = """{"taskforces":[
      {"id":"$first","name":"Crew","topic":"A","members":[],"createdAt":1,"lastSeq":0,"judging":[]},
      {"id":"$second","name":"Crew","topic":"B","members":[],"createdAt":2,"lastSeq":0,"judging":[]}
    ]}""".toByteArray()
    val api = TaskForceWire { route, _, _ ->
      assertEquals(TaskForceWire.Route.LIST, route)
      TaskForceWire.Response(200, response)
    }
    var authorized = true
    val directory = TaskForceDirectory(api) { authorized }
    directory.load()
    val state = directory.snapshot
    val source = state.value.generation
    val selected = state.value.rows.last()
    assertTrue(directory.onOpenTaskForce(second, source))
    val visit = checkNotNull(state.value.visit)
    assertEquals(second, visit.id)
    directory.hide(reconnecting = true)
    assertTrue(state.value.rows.isEmpty())
    directory.load()
    assertFalse(directory.isCurrent(visit))
    assertFalse(directory.onOpenTaskForce(first, source))
    assertEquals(second, state.value.visit?.id)
    directory.receive(TaskForceEvent.Removed(second))
    directory.receive(TaskForceEvent.State(selected))
    val current = state.value.generation
    assertFalse(directory.onOpenTaskForce(second, current))
    assertNull(state.value.visit)
    assertTrue(state.value.unavailable)
    authorized = false
    assertFalse(directory.onOpenTaskForce(first, current))
    assertTrue(state.value.rows.isEmpty())
  }

  @Test fun taskForceImagesParseMetadataBuildPinnedPreviewUrlAndRequireNonBlankText() = runBlocking {
    val rid = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
    val readBody = """{
      "taskforce":{"id":"$rid","name":"Crew","topic":"T","members":[],"createdAt":1,"lastSeq":2,"judging":[]},
      "judging":{"taskforceId":"$rid","judging":[],"at":10},
      "hasMore":false,
      "entries":[{
        "seq":2,"at":20,"speaker":{"kind":"person"},"text":"see image","mentions":[],
        "images":[{"id":"tf-img-1","mime":"image/png","name":"shot.png","size":128}]
      }]
    }""".toByteArray()
    var postCalls = 0
    val api = TaskForceWire { route, _, _ ->
      when (route) {
        TaskForceWire.Route.READ -> TaskForceWire.Response(200, readBody)
        TaskForceWire.Route.POST -> { postCalls++; TaskForceWire.Response(500, ByteArray(0)) }
        else -> TaskForceWire.Response(404, ByteArray(0))
      }
    }
    val page = api.read(rid, null)
    val img = page.entries.single().images.single()
    assertEquals(TaskForceLedgerImage("tf-img-1", "image/png", "shot.png", 128L), img)

    val target = com.dotobokuri.fleet.nativeapp.attachments.AttachmentPreviewTarget.TaskForce(
      taskforceId = rid, seq = 2L, attachmentId = img.id, sessionKey = "sess-a",
    )
    assertEquals(
      "/api/v1/taskforce/image?taskforceId=$rid&seq=2&imageId=tf-img-1",
      com.dotobokuri.fleet.nativeapp.attachments.AttachmentEndpoint.Preview(target).pathAndQuery,
    )
    assertTrue(target.cacheKey.contains("sess-a") && target.cacheKey.contains(rid))

    // Store & wire must both enforce server text.trim().min(1) even when images are attached.
    val store = TaskForceRoomStore(rid, api, isCurrent = { true })
    store.loadInitial()
    store.setDraftImages(listOf(TaskForcePostImage("shot.png", "image/png", "iVBORw0KGgo=")))
    store.updateDraft("   ")
    assertFalse(store.state.value.canSend)
    store.send()
    assertEquals(0, postCalls)

    var wireRejectedBlank = false
    try {
      api.post(rid, "   ", emptyList(), java.util.UUID.randomUUID(), listOf(TaskForcePostImage("shot.png", "image/png", "iVBORw0KGgo=")))
    } catch (e: TaskForceException) {
      wireRejectedBlank = e.reason == TaskForceFailure.INVALID
    }
    assertTrue(wireRejectedBlank)
    assertEquals(0, postCalls)
  }
  @Test fun actualWireDecodesAdmiralStatusAndChecksOptionalPostFields() = runBlocking {
    val id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    val member = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    val other = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
    val status = """{"taskforceId":"$id","judging":["$member"],"reviewing":["$other"],
      "outcomes":{"$member":{"outcome":"failed","at":9}},"at":10}"""
    val room = """{"id":"$id","name":"Room","topic":"T","createdAt":1,"lastSeq":3,"members":["$member"],
      "chain":{"count":2,"limit":null,"paused":true,"pause":{"seq":3,"targets":["$member"]}},
      "counts":{"person":1,"commodore":1},"judging":$status,
      "preview":{"seq":3,"at":30,"text":"OK","speaker":{"kind":"admiral"}}}"""
    val response = """{"taskforce":$room,"hasMore":false,"judging":$status,"entries":[
      {"seq":1,"at":10,"speaker":{"kind":"person"},"text":"request"},
      {"seq":2,"at":20,"speaker":{"kind":"system","code":"topic-changed"},"text":"new","previousTopic":"old"},
      {"seq":3,"at":30,"speaker":{"kind":"admiral"},"text":"OK","replyTo":1,"respondingTo":2,
       "deferred":true,"admiralDelegationId":"delegation"}]}"""
    val requests = mutableListOf<JSONObject>()
    var corrupt = false
    val wire = TaskForceWire { route, bytes, _ ->
      val result = if (route == TaskForceWire.Route.READ) response else {
        val request = JSONObject(String(bytes))
        requests += request
        val receipt = JSONObject(request.toString()).put("seq", 3).put("at", 30)
          .put("speaker", JSONObject().put("kind", "person"))
        if (corrupt) receipt.put("supersedes", 2)
        """{"taskforce":$room,"entry":$receipt}"""
      }
      TaskForceWire.Response(200, result.toByteArray())
    }
    val page = wire.read(id, null)
    val admiral = page.entries.last()
    assertEquals("admiral", admiral.kind)
    assertNull(admiral.commodoreId)
    assertEquals("delegation", admiral.admiralDelegationId)
    assertEquals(true, admiral.deferred)
    assertEquals(1L, replySourceSeq(admiral))
    assertEquals(2L, admiral.respondingTo)
    assertEquals("old", page.entries[1].previousTopic)
    assertTrue(page.room.chainPaused)
    assertNull(page.room.chain?.limit)
    assertEquals(listOf(member), page.room.chain?.pause?.targets)
    assertEquals(TaskForceCounts(1, 1), page.room.counts)
    assertEquals(TaskForceSpeaker("admiral"), page.room.preview?.speaker)
    assertEquals(3L, page.room.preview?.seq)
    assertTrue(page.room.status.reviewing.isEmpty())
    assertEquals(TaskForceOutcome("failed", 9), page.room.status.outcomes[member])
    val frame = JSONObject(status).put("op", "taskforce-judging")
    assertEquals(page.room.status, (TaskForceEvent.decode(frame) as TaskForceEvent.Judging).status)
    frame.remove("reviewing")
    frame.remove("outcomes")
    assertEquals(listOf(member), (TaskForceEvent.decode(frame) as TaskForceEvent.Judging).reviewing)
    wire.post(id, " plain ", emptyList(), UUID.randomUUID())
    assertFalse(requests.single().has("mentions"))
    assertFalse(requests.single().has("supersedes"))
    assertEquals("plain", requests.single().getString("text"))
    wire.post(id, "@민수", listOf(member), UUID.randomUUID(), supersedes = 1)
    assertEquals(member, requests.last().getJSONArray("mentions").getString(0))
    assertEquals(1L, requests.last().getLong("supersedes"))
    corrupt = true
    val failure = runCatching { wire.post(id, "plain", emptyList(), UUID.randomUUID()) }.exceptionOrNull()
    assertEquals(TaskForceFailure.INVALID, (failure as TaskForceException).reason)
  }

  @Test fun cursorSeedsOnceCountsEchoOnceAndAdvancesOnlyForVisibleReplies() = runBlocking {
    val id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    val member = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    val room = """{"id":"$id","name":"Room","topic":"","members":["$member"],"createdAt":1,
      "counts":{"person":2,"commodore":4},"lastSeq":8,"judging":[]}"""
    val wire = TaskForceWire { route, _, _ ->
      val body = if (route == TaskForceWire.Route.LIST) """{"taskforces":[$room]}"""
      else """{"taskforce":$room,"entries":[],"hasMore":false,"judging":{"taskforceId":"$id","judging":[],"at":9}}"""
      TaskForceWire.Response(200, body.toByteArray())
    }
    val memory = TaskForceMemory()
    val directory = TaskForceDirectory(wire, memory) { true }
    directory.load()
    fun row() = directory.snapshot.value.rows.single()
    assertEquals(0L, row().unread)
    val store = TaskForceRoomStore(id, wire, { true }, row(), cursors = memory.cursors, onRead = directory::refreshUnread)
    store.loadInitial()
    val reply = TaskForceEntry(9, 9, "commodore", member, null, "answer", emptyList(), emptyList())
    for (entry in listOf(reply, reply, reply.copy(seq = 10, text = ""), reply.copy(seq = 11))) {
      val event = TaskForceEvent.Ledger(id, entry, null)
      directory.receive(event)
      store.receive(event)
    }
    assertEquals(2L, row().unread)
    store.markVisible(10)
    assertEquals(2L, row().unread)
    store.markVisible(9)
    assertEquals(1L, row().unread)
    assertEquals(TaskforceReadCursor(9, 5), memory.cursors.markTaskforceRead(id, 8, 4))
    store.markVisible(11)
    assertEquals(0L, row().unread)
    directory.receive(TaskForceEvent.Removed(id))
    assertTrue(memory.cursors.ids.isEmpty())
  }
}

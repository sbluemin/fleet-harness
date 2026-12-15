package com.dotobokuri.fleet.nativeapp.taskforce

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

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
}

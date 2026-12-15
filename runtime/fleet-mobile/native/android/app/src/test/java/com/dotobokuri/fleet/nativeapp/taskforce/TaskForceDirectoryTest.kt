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
}

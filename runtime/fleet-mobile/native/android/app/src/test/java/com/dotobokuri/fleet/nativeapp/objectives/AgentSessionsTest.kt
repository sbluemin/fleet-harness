package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Home's waiting marks depend on this session list. */
class AgentSessionsTest {
  @Test
  fun sessionListParsesWaitingSessionsAndRejectsMalformedBodies() {
    val sessions = AgentSessionsParser.parse(
      """{"sessions":[{"sessionId":"obj-1","status":"dormant","turnState":"none","chatActive":false},{"sessionId":"obj-2","status":"registered","turnState":"running","chatActive":true,"attentionPending":true},{"status":"registered"}]}""",
    )
    assertEquals(listOf("obj-1", "obj-2"), sessions.map { it.sessionId })
    assertEquals(listOf(false, true), sessions.map { it.chatActive && it.attentionPending })
    assertEquals("none", sessions[0].turnState)
    for (bad in listOf(null, "not json", """{"items":[]}""")) {
      val error = runCatching { AgentSessionsParser.parse(bad) }.exceptionOrNull()
      assertTrue(error is FleetException && error.code == FleetErrorCode.INVALID_RESPONSE)
    }
  }
}

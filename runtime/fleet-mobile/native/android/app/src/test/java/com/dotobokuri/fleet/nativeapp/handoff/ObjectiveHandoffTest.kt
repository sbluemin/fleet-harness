package com.dotobokuri.fleet.nativeapp.handoff

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.connections.ConsoleTransport
import com.dotobokuri.fleet.nativeapp.connections.RequestLifetime
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreEventHub
import com.dotobokuri.fleet.nativeapp.conversation.ConversationEvent
import com.dotobokuri.fleet.nativeapp.conversation.PhoneHandoffFrame
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveSelectionKey
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.consumeAsFlow
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ObjectiveHandoffTest {
  private fun frame() = JSONObject(
    """{"event":"objectives:phone-handoff","data":{"v":1,"handoffId":"h.1","commodoreId":"c:1",
      "objectiveId":"obj-1","commodoreName":"Owner","objectiveTitle":"Shared title","sentAt":1800000000000}}""",
  )

  @Test
  fun onlyExactVersionOneFramesWithSafeFieldsAreAccepted() {
    val item = ObjectiveHandoffProtocol.parse(frame()) as ObjectiveHandoff
    assertEquals(ObjectiveSelectionKey("c:1", "obj-1"), item.target)
    assertEquals(1_800_000_000_000L, item.sentAt)
    assertEquals(HandoffParseResult.Ignore, ObjectiveHandoffProtocol.parse(frame().put("event", "objectives:objective")))
    assertEquals(HandoffParseResult.Reject, ObjectiveHandoffProtocol.parse(frame().put("extra", 1)))
    val future = frame()
    future.getJSONObject("data").put("v", 2).put("future", true)
    assertEquals(HandoffParseResult.Ignore, ObjectiveHandoffProtocol.parse(future))
    fun reject(key: String, value: Any?) {
      val event = frame()
      event.getJSONObject("data").put(key, value)
      assertEquals(key, HandoffParseResult.Reject, ObjectiveHandoffProtocol.parse(event))
    }
    reject("v", 0)
    reject("v", 1.5)
    reject("v", "1")
    reject("extra", true)
    reject("objectiveId", null)
    reject("objectiveId", "../other")
    reject("commodoreId", 1)
    reject("handoffId", "a".repeat(129))
    reject("commodoreName", " \uFEFF")
    reject("commodoreName", "a".repeat(81))
    reject("objectiveTitle", "a".repeat(201))
    reject("objectiveTitle", "a\nb")
    reject("commodoreName", "a\u0085b")
    reject("sentAt", -1)
    reject("sentAt", 9_007_199_254_740_992L)
  }

  private val handoff = ObjectiveHandoffProtocol.parse(frame()) as ObjectiveHandoff
  private var posts = 0
  private var respond: () -> ConsoleJSONResponse = { response() }

  private fun response(owner: String = "c:1", archived: Boolean = false): ConsoleJSONResponse {
    val json = """{"objective":{"id":"obj-1","commodoreId":"$owner","title":"Shared title",
      "removed":null,"archived":$archived}}"""
    return ConsoleJSONResponse(200, json.encodeToByteArray())
  }

  private fun session(id: String, grade: String = ConsoleEntry.ACCESS_FULL) = ConsoleSessionHandle(
    activeConsoleId = id,
    accountKey = "account",
    sessionKey = "login-$id",
    accessGrade = grade,
    target = SavedConsole("", "", 0, "Synthetic", ""),
    client = object : ConsoleTransport by FleetRemoteClient() {
      override fun post(
        target: SavedConsole,
        cookies: Map<String, String>,
        route: ConsoleRoute,
        body: ByteArray,
        clientSendId: UUID?,
        request: RequestLifetime,
      ): ConsoleJSONResponse {
        assertEquals(ConsoleRoute.OBJECTIVE_GET, route)
        assertEquals("""{"objectiveId":"obj-1"}""", body.decodeToString())
        posts++
        return respond()
      }
    },
    cookies = emptyMap(),
    onUnauthorized = {},
  )

  @Test
  fun onlyATapFetchesTheObjectiveAndNavigatesToItsVerifiedOwner() = runBlocking {
    val login = session("one")
    val controller = ObjectiveHandoffController(login)
    val stack = ObjectiveHandoffStack()
    suspend fun tap() {
      controller.open(requireNotNull(controller.banner.value), { login }) {
        stack.push(it)
        true
      }
    }
    controller.receive(handoff)
    assertEquals(0, posts)
    assertNull(stack.top)
    respond = { response(owner = "same-title-other-owner") }
    tap()
    assertNull(stack.top)
    assertEquals(HandoffBanner.Status.FAILED, controller.banner.value?.status)
    respond = { throw IOException() }
    tap()
    assertNull(stack.top)
    assertEquals(HandoffBanner.Status.FAILED, controller.banner.value?.status)
    respond = { response(archived = true) }
    tap()
    assertEquals(3, posts)
    val first = requireNotNull(stack.top)
    assertEquals(handoff.target, first.selectionKey)
    assertTrue(first.archived)
    assertNull(controller.banner.value)
    controller.receive(handoff)
    respond = { response() }
    tap()
    val second = requireNotNull(stack.top)
    assertFalse(second.archived)
    stack.pop(first)
    assertTrue(stack.top === second)
    stack.pop(second)
    assertTrue(stack.top === first)
    stack.pop(first)
    assertNull(stack.top)
    assertNull(controller.banner.value)
  }

  @Test
  fun staleTapsAndResponsesCannotCrossLoginsOrReplaceANewerDelivery() = runBlocking {
    val login = session("one")
    var active = login
    val controller = ObjectiveHandoffController(login)
    val monitoring = ObjectiveHandoffController(session("two", ConsoleEntry.ACCESS_MONITORING))
    monitoring.receive(handoff)
    assertNull(monitoring.banner.value)
    suspend fun tap() {
      controller.open(requireNotNull(controller.banner.value), { active }) { error("Unexpected navigation") }
    }
    controller.receive(handoff)
    active = session("two")
    tap()
    assertNull(controller.banner.value)
    assertEquals(0, posts)
    active = login
    controller.receive(handoff)
    respond = {
      controller.dismiss(requireNotNull(controller.banner.value))
      response()
    }
    tap()
    assertNull(controller.banner.value)
    controller.receive(handoff)
    respond = {
      controller.receive(handoff)
      response()
    }
    tap()
    assertEquals(HandoffBanner.Status.PENDING, controller.banner.value?.status)
    respond = {
      active = session("three")
      response()
    }
    tap()
    assertNull(controller.banner.value)
    assertEquals(3, posts)
  }

  @Test
  fun socketLossAndSessionInvalidationClearPendingBanners() {
    val login = session("one")
    val controller = ObjectiveHandoffController(login)
    val frames = Channel<ConversationEvent>(Channel.UNLIMITED)
    val hub = CommodoreEventHub(
      eventsProvider = { frames.consumeAsFlow() },
      reportRoster = { _, _ -> },
      isSessionValid = { login.isValid },
      observeInvalidation = login::onInvalidate,
      dispatcher = Dispatchers.Unconfined,
      handoffs = controller,
    )
    val release = hub.acquireForegroundLease()
    frames.trySend(PhoneHandoffFrame(handoff))
    assertNull(controller.banner.value)
    frames.trySend(ConversationEvent.Opened)
    frames.trySend(PhoneHandoffFrame(handoff))
    assertEquals(handoff, controller.banner.value?.handoff)
    frames.close()
    assertNull(controller.banner.value)
    release()
    controller.receive(handoff)
    login.invalidate()
    assertNull(controller.banner.value)
    controller.receive(handoff)
    assertNull(controller.banner.value)
  }
}
